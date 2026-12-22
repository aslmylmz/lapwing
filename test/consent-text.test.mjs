import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// consent-text.js is a classic content script: run it in a fresh context.
function load(file) {
  const context = vm.createContext({});
  vm.runInContext(readFileSync(new URL(`../extension/content/${file}`, import.meta.url), 'utf8'), context, { filename: file });
  return context;
}
const { classify, rejectScore, isSettings, isSave, isRequired } = load('consent-text.js').__tmnConsentText;

const REJECT = [
  'Reject all', 'Reject All Cookies', 'Decline', 'Decline optional cookies', 'Deny', 'Refuse',
  'Only necessary', 'Only necessary cookies', 'Use necessary cookies only', 'Necessary cookies only',
  'Accept only essential cookies', 'Allow essential cookies only', 'Continue without accepting', 'Do not accept',
  "Don't agree", 'Opt out', 'I disagree',
  // German, French, Spanish, Italian, Dutch, Portuguese
  'Alle ablehnen', 'Ablehnen', 'Nur notwendige Cookies', 'Nur erforderliche Cookies akzeptieren', 'Nicht einverstanden',
  'Tout refuser', 'Refuser', 'Continuer sans accepter', 'Uniquement les nécessaires',
  'Rechazar todo', 'Rechazar', 'Solo las necesarias',
  'Rifiuta tutti', 'Rifiuta', 'Solo necessari',
  'Alles weigeren', 'Weigeren', 'Alleen noodzakelijk',
  'Rejeitar tudo', 'Recusar', 'Apenas os necessários',
  // Turkish, Polish, Nordic, Finnish, Czech
  'Tümünü reddet', 'Reddet', 'Kabul etmiyorum', 'Sadece gerekli çerezler', 'Yalnızca zorunlu',
  'Odrzuć wszystkie', 'Tylko niezbędne', 'Avvisa alla', 'Avböj', 'Endast nödvändiga', 'Afvis alle', 'Kun nødvendige',
  'Hylkää kaikki', 'Vain välttämättömät', 'Odmítnout vše', 'Pouze nezbytné',
];

const ACCEPT = [
  'Accept all', 'Accept All Cookies', 'Allow all', 'Allow all cookies', 'Agree to all', 'Enable all', 'Accept',
  'I agree', 'Agree', 'Got it', 'OK', 'Okay', 'Allow', 'Continue', 'Yes, I accept', 'Accept and continue',
  'Accept all (including necessary)', 'Accept all and close', 'Accept all, including strictly necessary',
  'Alle akzeptieren', 'Alles akzeptieren', 'Akzeptieren', 'Zustimmen', 'Einverstanden',
  'Tout accepter', 'Accepter', "J'accepte", 'Aceptar todo', 'Aceptar', 'Accetta tutti', 'Accetto',
  'Alles accepteren', 'Akkoord', 'Aceitar tudo', 'Concordo',
  'Tümünü kabul et', 'Kabul et', 'Onayla', 'Anladım', 'Tamam',
  'Zaakceptuj wszystkie', 'Akceptuj', 'Godkänn alla', 'Acceptera alla', 'Hyväksy kaikki', 'Tillad alle',
  'Přijmout vše', 'Souhlasím',
];

const OTHER = ['Settings', 'Cookie settings', 'Manage preferences', 'Learn more', 'Privacy policy', 'More options', 'Customize', 'Einstellungen', 'Ayarlar', '', null, 'x'.repeat(81)];

test('rejection wording in many languages is recognised', () => {
  for (const label of REJECT) assert.equal(classify(label), 'reject', label);
});

test('acceptance wording is never taken for a rejection', () => {
  for (const label of ACCEPT) assert.equal(classify(label), 'accept', label);
  for (const label of ACCEPT) assert.equal(rejectScore(label), 0, label);
});

test('neutral buttons and overly long labels are ignored', () => {
  for (const label of OTHER) assert.equal(classify(label), 'other', String(label).slice(0, 30));
});

test('an explicit "reject all" outranks "reject", which outranks "only necessary"', () => {
  assert.equal(rejectScore('Reject all'), 3);
  assert.equal(rejectScore('Tümünü reddet'), 3);
  assert.equal(rejectScore('Alle ablehnen'), 3);
  assert.equal(rejectScore('Decline'), 2);
  assert.equal(rejectScore('Reddet'), 2);
  assert.equal(rejectScore('Only necessary'), 1);
  assert.equal(rejectScore('Sadece gerekli çerezler'), 1);
  assert.equal(rejectScore('Settings'), 0);
  const ranked = ['Only necessary', 'Reject all', 'Decline', 'Accept all'].sort((a, b) => rejectScore(b) - rejectScore(a));
  assert.deepEqual(ranked, ['Reject all', 'Decline', 'Only necessary', 'Accept all']);
});

test('objecting to "legitimate interest" processing counts as a rejection', () => {
  for (const label of ['Object to all', 'Object all', 'I object', 'Alle widersprechen', "S'opposer à tout", 'Oponerse a todo', 'Opporsi a tutto', 'Bezwaar maken', 'Itiraz et']) {
    assert.equal(classify(label), 'reject', label);
  }
  assert.equal(rejectScore('Object to all'), 3);
});

test('buttons that open the purposes are recognised, never accept or save buttons', () => {
  const OPENERS = [
    'Manage options', 'Manage preferences', 'Cookie settings', 'Customize', 'Customise', 'More options', 'Let me choose',
    'Einstellungen', 'Anpassen', 'Paramètres', 'Personnaliser', 'Gérer mes choix', 'Configurar', 'Personalizar',
    'Impostazioni', 'Personalizza', 'Instellingen', 'Voorkeuren', 'Definições', 'Ayarlar', 'Çerez tercihleri',
    'Ustawienia', 'Inställningar', 'Indstillinger', 'Innstillinger', 'Asetukset', 'Nastavení',
  ];
  for (const label of OPENERS) assert.equal(isSettings(label), true, label);
  for (const label of ['Accept all', 'Allow selection', 'Confirm my choices', 'Save preferences', 'Einstellungen speichern', 'Reject all', 'Learn more', 'Privacy policy', 'OK', '', 'x'.repeat(81)]) {
    assert.equal(isSettings(label), false, label);
  }
});

test('save buttons are recognised; "accept/allow all" never counts as saving', () => {
  const SAVES = [
    'Save', 'Save preferences', 'Save my choices', 'Confirm my choices', 'Confirm choices', 'Accept selected', 'Allow selection', 'Done',
    'Auswahl speichern', 'Auswahl erlauben', 'Einstellungen speichern', 'Enregistrer', 'Confirmer mes choix', 'Guardar preferencias',
    'Salva le scelte', 'Voorkeuren opslaan', 'Salvar', 'Tercihleri kaydet', 'Seçimlerimi onayla', 'Zapisz', 'Spara', 'Gem', 'Lagre', 'Tallenna', 'Uložit',
  ];
  for (const label of SAVES) assert.equal(isSave(label), true, label);
  for (const label of ['Accept all', 'Save and accept all', 'Allow all', 'Alle akzeptieren', 'Tümünü kabul et', 'Accept', 'OK', 'Manage options', '']) {
    assert.equal(isSave(label), false, label);
  }
});

test('purposes that cannot be refused are told apart from optional ones', () => {
  for (const label of ['Strictly necessary', 'Necessary cookies', 'Essential', 'Required', 'Technisch notwendig', 'Nécessaires', 'Zorunlu çerezler', 'Gerekli', 'Noodzakelijk', 'Functionele cookies', 'Niezbędne']) {
    assert.equal(isRequired(label), true, label);
  }
  for (const label of ['Analytics', 'Advertising', 'Personalised ads', 'Functional', 'Marketing', 'Statistics', 'Personalised content (legitimate interest)', 'Pazarlama', '']) {
    assert.equal(isRequired(label), false, label);
  }
});

test('the CMP rule table is well-formed and never targets accept buttons', () => {
  const rules = load('consent-rules.js').__tmnConsentRules;
  assert.ok(Array.isArray(rules) && rules.length >= 30, 'covers the major CMPs');
  const ids = rules.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length, 'unique rule ids');
  const ACCEPTISH = /accept|allow-?all|agree|consent-?all|opt-?in|allowall|acceptall/i;
  const NEGATED = /reject|decline|deny|necessary|essential|refuse|disagree|only|save|selection|selected|without/i;
  for (const rule of rules) {
    assert.ok(typeof rule.name === 'string' && rule.name, rule.id);
    assert.ok(typeof rule.detect === 'string' && rule.detect.trim(), `${rule.id}: detect selector`);
    assert.ok(rule.reject?.length || rule.settings || rule.api || rule.rejectText, `${rule.id}: has a way to reject`);
    // Direct reject selectors may mention "accept"/"agree" only in a negated form
    // ("disagree", "accept_only_essential", "continue-without-agreeing"); save
    // buttons may say "accept selected" because the optional purposes were unticked first.
    for (const sel of [...(rule.reject ?? []), ...(rule.settings?.reject ?? []), ...(rule.settings?.save ?? [])]) {
      if (ACCEPTISH.test(sel)) assert.match(sel, NEGATED, `${rule.id}: suspicious selector ${sel}`);
    }
    for (const key of ['frame', 'host']) if (rule[key]) assert.doesNotThrow(() => new RegExp(rule[key]), `${rule.id}.${key}`);
  }
});
