/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Wording classifier for consent buttons, shared by consent.js (loaded
 * just before it) and the unit tests. Labels are classified as:
 *   accept   "Accept all", "Agree", "Tümünü kabul et", "Alle akzeptieren"...
 *   reject   "Reject all", "Decline", "Only necessary", "Reddet", "Ablehnen"...
 *   other    everything else ("Settings", "Learn more")
 * "Accept/allow ALL" always wins over anything else in the label, so a
 * label like "Accept all (including necessary)" is never taken for a
 * rejection; then reject/necessary wording wins over plain "accept", so
 * "Accept only necessary" counts as a rejection.
 */
globalThis.__tmnConsentText = (() => {
  // Case-folding that also works for Turkish: "İ" lowercases to "i" plus a
  // combining dot, and the dotless "ı" is folded to "i", so "REDDEDİYORUM",
  // "YALNIZCA" and "yalnızca" all match the same pattern.
  const norm = (text) =>
    String(text ?? '')
      .toLowerCase()
      .replace(/\u0307/g, '')
      .replace(/ı/g, 'i')
      .replace(/\s+/g, ' ')
      .trim();
  const N = (re) => new RegExp(re.source.replace(/ı/g, 'i'), re.flags);

  const ACCEPT_ALL = N(
    /\b(accept|allow|agree to|enable) all\b|\balles? (akzeptieren|zulassen|erlauben|annehmen)|tout accepter|accepter tout|aceptar todo|aceptar todas|accetta tutti|accetto tutto|accetta tutto|alles accepteren|alle accepteren|aceitar tudo|aceitar todos|tümünü kabul|hepsini kabul|tüm çerezleri kabul|tümüne izin ver|hepsine izin ver|tüm çerezlere izin ver|tümünü onayla|zaakceptuj wszystk|akceptuj wszystk|godkänn alla|acceptera alla|hyväksy kaikki|accepter alle|tillad alle|přijmout vše|souhlasím se všemi/i,
  );
  const REJECT = N(
    /\b(reject|decline|deny|refuse|disagree|disallow|opt[- ]?out)\b|\bobject (to )?all\b|\bi object\b|widersprechen|widerspruch|s'opposer|je m'oppose|oponerse|me opongo|opporsi|mi oppongo|bezwaar maken|opor-se|oponho-me|itiraz et|sprzeciw|invänd|indsigelse|vastusta|vznést námitku|do not (accept|agree|consent)|don'?t (accept|agree|consent)|continue without|without (accepting|agreeing)|reddet|reddediyorum|kabul etmiyorum|kabul etme\b|izin verme\b|izin vermiyorum|onaylamıyorum|\bno,? thanks\b|nein,? danke|non,? merci|no,? gracias|no,? grazie|nee,? bedankt|hayır,? teşekkür|ablehnen|verweigern|nicht (akzeptieren|zustimmen|einverstanden)|refuser|continuer sans|rechazar|no acepto|rifiuta|rifiuto|non accetto|weigeren|afwijzen|rejeitar|recusar|odrzuć|nie zgadzam|avvisa|avböj|avslå|avvis|afvis|hylkää|odmítnout|nesouhlasím/i,
  );
  const NECESSARY = N(
    /\b(only|just)\b.*\b(necessary|essential|required|functional|technical)\b|\b(necessary|essential|required|functional|technical)\b.*\bonly\b|strictly necessary|use necessary|necessary cookies|essential cookies|nur (notwendige|erforderliche|essenzielle|technisch)|notwendige cookies|uniquement (les )?(nécessaires|essentiels)|nécessaires uniquement|solo (las )?(necesarias|necessari|essenziali|tecnici)|sadece (gerekli|zorunlu)|yalnızca (gerekli|zorunlu)|zorunlu çerez|gerekli çerez|(zorunlu|gerekli) olanlar|alleen (noodzakelijk|functioneel)|apenas (os )?(necessários|essenciais)|tylko (niezbędne|wymagane)|endast nödvändiga|kun nødvendige|vain välttämättömät|pouze nezbytné/i,
  );
  const ACCEPT = N(
    /\b(accept|agree|allow|consent|got it|ok|okay|i understand|continue|yes)\b|akzeptieren|zustimmen|einverstanden|erlauben|accepter|j'accepte|d'accord|aceptar|acepto|accetta|accetto|accepteren|akkoord|aceitar|concordo|kabul|onayla\b|onaylıyorum|anladım|tamam|\bizin ver\b|zgadzam|akceptuj|godkänn|acceptera|hyväksy|tillad|přijmout|souhlasím|rozumím/i,
  );
  const STRONG_REJECT = N(
    /reject all|decline all|deny all|refuse all|object to all|object all|alle(n)? widersprechen|s'opposer à tout|oponerse a todo|opporsi a tutto|tümünü reddet|hepsini reddet|tüm çerezleri reddet|alle ablehnen|tout refuser|rechazar todo|rechazar todas|rifiuta tutti|rifiuta tutto|alles weigeren|alle weigeren|rejeitar tudo|rejeitar todos|odrzuć wszystk|avvisa alla|afvis alle|hylkää kaikki|odmítnout vše/i,
  );
  function classify(text) {
    const t = norm(text);
    if (!t || t.length > 80) return 'other';
    if (ACCEPT_ALL.test(t)) return 'accept';
    if (REJECT.test(t) || NECESSARY.test(t)) return 'reject';
    if (ACCEPT.test(t)) return 'accept';
    return 'other';
  }

  // Opens a banner's second layer, where the purposes can be switched off.
  const SETTINGS = N(
    /\b(manage|customi[sz]e|settings|preferences|options|choices|configure|personali[sz]e|let me choose|set preferences|show purposes)\b|einstellungen|anpassen|verwalten|optionen|präferenzen|paramètres|paramétrer|personnaliser|gérer|préférences|configurar|configuración|personalizar|gestionar|administrar|opciones|preferencias|ajustes|impostazioni|personalizza|gestisci|opzioni|preferenze|instellingen|aanpassen|beheren|opties|voorkeuren|definições|configurações|gerir|gerenciar|opções|preferências|ayarlar|tercihler|özelleştir|yönet|seçenekler|ustawienia|dostosuj|zarządzaj|opcje|preferencje|inställningar|anpassa|hantera|alternativ|indstillinger|tilpas|administrer|innstillinger|tilpass|asetukset|mukauta|hallitse|nastavení|přizpůsobit|spravovat|možnosti|předvolby/i,
  );
  // Saves the selection made in a preferences panel (after unticking it).
  const SAVE = N(
    /\b(save|confirm|submit|apply|done)\b|accept (the |my )?(selected|selection|chosen)|allow (the |my )?(selected|selection)|speichern|bestätigen|übernehmen|auswahl (erlauben|akzeptieren|zulassen)|enregistrer|sauvegarder|valider|confirmer|accepter (la |ma )?sélection|guardar|confirmar|aceptar (la )?selecci[oó]n|permitir (la )?selecci[oó]n|salva|conferma|accetta (la )?selezion|consenti (la )?selezion|opslaan|bewaren|bevestig|selectie (toestaan|accepteren)|salvar|aceitar (a )?sele[cç][aã]o|permitir (a )?sele[cç][aã]o|kaydet|onayla\b|uygula|zapisz|potwierdź|zaakceptuj wybrane|spara|bekräfta|tillåt urval|godkänn valda|\bgem\b|bekræft|tillad valgte|lagre|bekreft|tillat valgte|tallenna|vahvista|hyväksy valitut|salli valitut|uložit|potvrdit|povolit vybrané|přijmout vybrané/i,
  );
  // Purposes a site may not let you refuse; their switches are left alone.
  const REQUIRED = N(
    /necessary|essential|required|strictly|technical|security|notwendig|erforderlich|essenziell|technisch|nécessaire|essentiel|indispensable|necesari|esencial|imprescindible|técnic|necessari|essenzial|tecnic|noodzakelijk|essentieel|functionele|necessári|essencia|gerekli|zorunlu|niezbędn|wymagan|nödvändig|nødvendig|välttämät|nezbytn|nutné/i,
  );

  const short = (text) => {
    const t = norm(text);
    return t && t.length <= 80 ? t : '';
  };
  /** A button that opens the purposes (and is neither an accept nor a save). */
  function isSettings(label) {
    const t = short(label);
    return Boolean(t) && SETTINGS.test(t) && !SAVE.test(t) && classify(t) === 'other';
  }
  /** A button that saves the current selection; never "accept/allow all". */
  function isSave(label) {
    const t = short(label);
    return Boolean(t) && SAVE.test(t) && !ACCEPT_ALL.test(t);
  }
  /** The label of a purpose that cannot be refused (strictly necessary cookies). */
  const isRequired = (label) => REQUIRED.test(norm(label));

  /** 3 = explicit "reject all", 2 = reject/decline, 1 = only necessary, 0 = not a rejection. */
  function rejectScore(label) {
    if (classify(label) !== 'reject') return 0;
    const t = norm(label);
    return STRONG_REJECT.test(t) ? 3 : REJECT.test(t) ? 2 : 1;
  }

  /** Accept-all wording, case-folded like the rest ("TÜMÜNÜ KABUL ET"). */
  const isAcceptAll = (label) => ACCEPT_ALL.test(norm(label));

  return Object.freeze({ classify, rejectScore, isSettings, isSave, isRequired, isAcceptAll, ACCEPT_ALL, norm });
})();
