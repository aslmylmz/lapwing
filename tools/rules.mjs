/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * Compiles extension/data/trackers.js into declarativeNetRequest rulesets.
 *
 * Priorities (higher wins between allow/block/redirect; modifyHeaders
 * rules apply only above the winning allow rule):
 *   3000  gpc            Sec-GPC: 1 everywhere, including allowlisted
 *                        sites and the decoy tab (a consistent signal)
 *   2000  session rule   decoy tab exemption (lib/shield.js)
 *   1000  dynamic rule   per-site allowlist (lib/shield.js)
 *      2  surrogates     GA/GTM -> shims/ga.js
 *      1  blocking, tracking-parameter stripping
 */

import { TRACKERS, SURROGATES, TRACKING_PARAMS, RESOURCE_TYPES } from '../extension/data/trackers.js';

export const PRIORITY = Object.freeze({ gpc: 3000, decoy: 2000, allowlist: 1000, surrogate: 2, block: 1, params: 1 });

function blockRules(category) {
  const rules = [];
  let id = 1;
  if (category.domains.length) {
    rules.push({
      id: id++,
      priority: PRIORITY.block,
      action: { type: 'block' },
      condition: { requestDomains: [...category.domains].sort(), domainType: 'thirdParty' },
    });
  }
  for (const filter of category.filters) {
    rules.push({
      id: id++,
      priority: PRIORITY.block,
      action: { type: 'block' },
      condition: { urlFilter: filter, domainType: 'thirdParty' },
    });
  }
  return rules;
}

export function buildRulesets() {
  const sets = {};
  sets.gpc = [
    {
      id: 1,
      priority: PRIORITY.gpc,
      action: { type: 'modifyHeaders', requestHeaders: [{ header: 'Sec-GPC', operation: 'set', value: '1' }] },
      condition: { resourceTypes: [...RESOURCE_TYPES] },
    },
  ];
  // One small rule per parameter rather than one regexFilter: Chrome drops a
  // regex rule whose compiled program exceeds 2 KB, which an alternation of
  // every parameter does. "^" matches the "?" or "&" before the name, so
  // "xutm_source=" does not match. Each rule strips the whole list at once.
  sets.params = TRACKING_PARAMS.map((param, i) => ({
    id: i + 1,
    priority: PRIORITY.params,
    action: { type: 'redirect', redirect: { transform: { queryTransform: { removeParams: [...TRACKING_PARAMS] } } } },
    condition: { urlFilter: `^${param}=`, resourceTypes: ['main_frame'] },
  }));
  sets.surrogates = SURROGATES.map((s, i) => ({
    id: i + 1,
    priority: PRIORITY.surrogate,
    action: { type: 'redirect', redirect: { extensionPath: s.path } },
    condition: { urlFilter: s.filter, resourceTypes: ['script'], domainType: 'thirdParty' },
  }));
  for (const [name, category] of Object.entries(TRACKERS)) sets[name] = blockRules(category);
  return sets;
}

export const RULESET_IDS = Object.freeze(['gpc', 'params', 'surrogates', ...Object.keys(TRACKERS)]);
