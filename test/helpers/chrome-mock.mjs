// In-memory stand-ins for the extension APIs the library modules use.
// Only behaviour the tests rely on is modelled.

import { __setApi } from '../../extension/lib/api.js';

function storageArea() {
  let data = {};
  return {
    async get(keys) {
      if (keys == null) return structuredClone(data);
      const list = Array.isArray(keys) ? keys : [keys];
      const out = {};
      for (const k of list) if (k in data) out[k] = structuredClone(data[k]);
      return out;
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) data[k] = structuredClone(v);
    },
    async remove(keys) {
      for (const k of Array.isArray(keys) ? keys : [keys]) delete data[k];
    },
    _dump: () => structuredClone(data),
    _reset: () => {
      data = {};
    },
  };
}

export function createHistory(visits = []) {
  // visits: [{ url, visitTime }]
  const list = visits.map((v) => ({ ...v }));
  const calls = [];
  return {
    calls,
    list,
    async getVisits({ url }) {
      return list.filter((v) => v.url === url).map((v) => ({ visitTime: v.visitTime }));
    },
    async deleteUrl({ url }) {
      calls.push(['deleteUrl', url]);
      for (let i = list.length - 1; i >= 0; i--) if (list[i].url === url) list.splice(i, 1);
    },
    async deleteRange({ startTime, endTime }) {
      calls.push(['deleteRange', startTime, endTime]);
      for (let i = list.length - 1; i >= 0; i--) if (list[i].visitTime >= startTime && list[i].visitTime <= endTime) list.splice(i, 1);
    },
  };
}

export function createDnr({ enabled = [] } = {}) {
  const state = { enabled: new Set(enabled), dynamic: [], session: [], actionOptions: null, matched: [] };
  return {
    state,
    async getEnabledRulesets() {
      return [...state.enabled];
    },
    async updateEnabledRulesets({ enableRulesetIds = [], disableRulesetIds = [] }) {
      for (const id of disableRulesetIds) state.enabled.delete(id);
      for (const id of enableRulesetIds) state.enabled.add(id);
    },
    async updateDynamicRules({ removeRuleIds = [], addRules = [] }) {
      state.dynamic = state.dynamic.filter((r) => !removeRuleIds.includes(r.id)).concat(structuredClone(addRules));
    },
    async getDynamicRules() {
      return structuredClone(state.dynamic);
    },
    async updateSessionRules({ removeRuleIds = [], addRules = [] }) {
      state.session = state.session.filter((r) => !removeRuleIds.includes(r.id)).concat(structuredClone(addRules));
    },
    async getSessionRules() {
      return structuredClone(state.session);
    },
    async setExtensionActionOptions(options) {
      state.actionOptions = options;
    },
    async getMatchedRules({ tabId, minTimeStamp = 0 }) {
      return { rulesMatchedInfo: state.matched.filter((m) => m.tabId === tabId && m.timeStamp >= minTimeStamp) };
    },
  };
}

export function createScripting() {
  const registered = new Map();
  return {
    registered,
    executeResult: 0,
    async registerContentScripts(scripts) {
      for (const s of scripts) {
        if (registered.has(s.id)) throw new Error(`Duplicate script ID '${s.id}'`);
        registered.set(s.id, structuredClone(s));
      }
    },
    async getRegisteredContentScripts({ ids } = {}) {
      return [...registered.values()].filter((s) => !ids || ids.includes(s.id)).map((s) => structuredClone(s));
    },
    async unregisterContentScripts({ ids }) {
      for (const id of ids) registered.delete(id);
    },
    async updateContentScripts(scripts) {
      for (const s of scripts) {
        if (!registered.has(s.id)) throw new Error(`No script with ID '${s.id}'`);
        registered.set(s.id, { ...registered.get(s.id), ...structuredClone(s) });
      }
    },
    async executeScript() {
      return [{ result: this.executeResult }];
    },
  };
}

export function createAlarms() {
  const alarms = new Map();
  return {
    alarms,
    async create(name, info) {
      alarms.set(name, { name, ...info, scheduledTime: info.when ?? Date.now() + (info.delayInMinutes ?? info.periodInMinutes ?? 0) * 60_000 });
    },
    async get(name) {
      return alarms.get(name);
    },
    async clear(name) {
      return alarms.delete(name);
    },
    async getAll() {
      return [...alarms.values()];
    },
  };
}

/** Install a fresh mock as the library's `api`. Returns it for inspection. */
export function installMock(overrides = {}) {
  const local = storageArea();
  const mock = {
    runtime: { id: 'test-extension', getURL: (p = '') => `chrome-extension://test-extension/${p}` },
    storage: { local, session: storageArea() },
    alarms: createAlarms(),
    history: createHistory(),
    declarativeNetRequest: createDnr(),
    scripting: createScripting(),
    ...overrides,
  };
  __setApi(mock);
  return mock;
}
