'use strict';

// GitHub sync, shared by the desktop and iPhone apps.
// The budget is stored as budget.json in a private repo. Every change is merged
// item by item (entries, categories, history), so edits made on different
// devices, even offline, are combined instead of overwriting each other.
(function () {
  const API = 'https://api.github.com';
  const FILE = 'budget.json';
  const TOMBSTONE_DAYS = 400;

  const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const nameKey = (s) => String(s || '').trim().toLowerCase();

  // category.percent: a number = that share of the paycheck, null = fixed dollar
  // amount, missing = saved by an older version and not converted yet.
  function fillPercents(d) {
    const paycheck = Number(d.paycheck) || 0;
    const missing = d.categories.filter((c) => c.percent === undefined);
    if (missing.length) {
      for (const c of missing) {
        if (!c.budget) c.percent = 0;
        else if (paycheck > 0) c.percent = c.budget <= paycheck ? (c.budget / paycheck) * 100 : null;
      }
    }
    return applyPercents(d);
  }

  // Work out each percentage category's dollar budget from the paycheck.
  function applyPercents(d) {
    for (const c of d.categories) {
      if (typeof c.percent === 'number') c.budget = Math.round(((Number(d.paycheck) || 0) * c.percent) / 100);
    }
    return d;
  }

  // Fill in fields that older saves don't have.
  function migrate(d) {
    if (!d.updated || typeof d.updated !== 'object') d.updated = {};
    d.updated.paycheck = Number(d.updated.paycheck) || 0;
    d.updated.period = Number(d.updated.period) || 0;
    if (!d.deleted || typeof d.deleted !== 'object' || Array.isArray(d.deleted)) d.deleted = {};
    if (!Array.isArray(d.categories)) d.categories = [];
    if (!Array.isArray(d.history)) d.history = [];
    for (const c of d.categories) {
      c.updatedAt = Number(c.updatedAt) || 0;
      if (!Array.isArray(c.entries)) c.entries = [];
    }
    return fillPercents(d);
  }

  function isUntouched(d) {
    return (
      d.paycheck === 0 &&
      d.history.length === 0 &&
      d.categories.every((c) => c.budget === 0 && c.entries.length === 0)
    );
  }

  function unionById(items) {
    const seen = new Set();
    const out = [];
    for (const it of items) {
      if (!it || seen.has(it.id)) continue;
      seen.add(it.id);
      out.push(it);
    }
    return out;
  }

  // Deterministic JSON so two equal budgets always compare equal.
  function stable(v) {
    if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
    if (v && typeof v === 'object') {
      return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
    }
    return JSON.stringify(v);
  }

  function merge(localIn, remoteIn, firstSync) {
    // Categories whose percentage was dropped by a device on an older version.
    const lost = (d) => new Set((d.categories || []).filter((c) => c.percent === undefined).map((c) => c.id));
    const lostLocal = lost(localIn);
    const lostRemote = lost(remoteIn);
    const local = migrate(clone(localIn));
    const remote = migrate(clone(remoteIn));

    if (firstSync) {
      // A brand-new device just takes what's already synced.
      if (isUntouched(local)) return remote;
      // Otherwise line up categories that have the same name on both sides.
      const remoteIds = new Set(remote.categories.map((c) => c.id));
      const localIds = new Set(local.categories.map((c) => c.id));
      const byName = new Map();
      for (const c of remote.categories) if (!localIds.has(c.id)) byName.set(nameKey(c.name), c.id);
      for (const c of local.categories) {
        if (remoteIds.has(c.id)) continue;
        const id = byName.get(nameKey(c.name));
        if (id) {
          c.id = id;
          byName.delete(nameKey(c.name));
        }
      }
    }

    const cutoff = Date.now() - TOMBSTONE_DAYS * 864e5;
    const deleted = {};
    for (const src of [remote.deleted, local.deleted]) {
      for (const [id, ts] of Object.entries(src)) {
        const t = Number(ts) || 0;
        if (t >= cutoff && t > (deleted[id] || 0)) deleted[id] = t;
      }
    }
    const alive = (x) => !has(deleted, x.id);

    const out = { version: 1 };
    out.paycheck = local.updated.paycheck > remote.updated.paycheck ? local.paycheck : remote.paycheck;
    out.periodStart = local.updated.period > remote.updated.period ? local.periodStart : remote.periodStart;
    out.updated = {
      paycheck: Math.max(local.updated.paycheck, remote.updated.paycheck),
      period: Math.max(local.updated.period, remote.updated.period),
    };

    const localMap = new Map(local.categories.map((c) => [c.id, c]));
    const remoteMap = new Map(remote.categories.map((c) => [c.id, c]));
    const order = [
      ...remote.categories.map((c) => c.id),
      ...local.categories.map((c) => c.id).filter((id) => !remoteMap.has(id)),
    ];
    out.categories = unionById(order.map((id) => ({ id })))
      .filter(alive)
      .map(({ id }) => {
        const l = localMap.get(id);
        const r = remoteMap.get(id);
        const base = !l ? r : !r ? l : l.updatedAt > r.updatedAt ? l : r;
        const entries = unionById([...(r ? r.entries : []), ...(l ? l.entries : [])])
          .filter(alive)
          .sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.id).localeCompare(String(b.id)));
        const cat = {
          id,
          name: base.name,
          budget: base.budget,
          savings: base.savings,
          updatedAt: Math.max(l ? l.updatedAt : 0, r ? r.updatedAt : 0),
          entries,
        };
        let percent = base.percent;
        const other = base === l ? r : l;
        const baseLost = (base === l ? lostLocal : lostRemote).has(id);
        const otherLost = (base === l ? lostRemote : lostLocal).has(id);
        if (other && baseLost && !otherLost && (l.updatedAt === r.updatedAt || l.budget === r.budget)) {
          percent = other.percent;
        }
        if (percent !== undefined) cat.percent = percent;
        return cat;
      });

    out.history = unionById([...remote.history, ...local.history])
      .filter(alive)
      .sort(
        (a, b) =>
          String(b.end).localeCompare(String(a.end)) ||
          String(b.start).localeCompare(String(a.start)) ||
          String(a.id).localeCompare(String(b.id))
      );
    out.deleted = deleted;
    return fillPercents(out);
  }

  // ---- base64 for UTF-8 text ----------------------------------------------

  function encode(text) {
    const bytes = new TextEncoder().encode(text);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  function decode(b64) {
    const bin = atob(String(b64).replace(/\s/g, ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  // ---- engine -------------------------------------------------------------

  class HttpError extends Error {
    constructor(status) {
      super(`GitHub returned ${status}`);
      this.status = status;
    }
  }

  function describeError(err) {
    if (err instanceof HttpError) {
      if (err.status === 401) return 'GitHub rejected the token. It may be mistyped or expired.';
      if (err.status === 403) return 'The token can’t write to this repo. It needs Contents: Read and write.';
      if (err.status === 404) return 'Repo not found. Check the name, and that the token has access to it.';
      return `GitHub error (${err.status}). Will try again.`;
    }
    return err && err.message ? err.message : 'Something went wrong.';
  }

  /**
   * options:
   *   device       label used in commit messages
   *   getState()   current budget
   *   applyState(s) replace the budget with a merged one; return false if the
   *                user is mid-edit (sync retries shortly)
   *   loadConfig() / saveConfig(cfg)  per-device settings { repo, token, lastSyncedAt }
   *   onStatus(s)  { state: 'off' | 'syncing' | 'ok' | 'offline' | 'error', at?, message? }
   */
  function createSync(options) {
    let cfg = null;
    let timer = null;
    let running = false;
    let again = false;
    let status = { state: 'off' };

    const setStatus = (s) => {
      status = s;
      options.onStatus(s);
    };

    async function api(path, init = {}) {
      const headers = {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${cfg.token}`,
        'X-GitHub-Api-Version': '2022-11-28',
      };
      if (init.body) headers['Content-Type'] = 'application/json';
      return fetch(API + path, { ...init, cache: 'no-store', headers });
    }

    const fileUrl = () => `/repos/${cfg.repo}/contents/${FILE}`;

    async function pull() {
      const res = await api(fileUrl());
      if (res.status === 404) {
        const repo = await api(`/repos/${cfg.repo}`);
        if (!repo.ok) throw new HttpError(repo.status);
        return { data: null, sha: null }; // repo exists, no budget yet
      }
      if (!res.ok) throw new HttpError(res.status);
      const json = await res.json();
      return { data: JSON.parse(decode(json.content)), sha: json.sha };
    }

    async function push(data, sha) {
      const body = {
        message: `Update budget from ${options.device}`,
        content: encode(JSON.stringify(data, null, 1)),
      };
      if (sha) body.sha = sha;
      const res = await api(fileUrl(), { method: 'PUT', body: JSON.stringify(body) });
      if (res.status === 409 || res.status === 422) return false; // someone else wrote first
      if (!res.ok) throw new HttpError(res.status);
      return true;
    }

    async function run() {
      if (!cfg) return;
      if (running) {
        again = true;
        return;
      }
      running = true;
      clearTimeout(timer);
      setStatus({ state: 'syncing', at: cfg.lastSyncedAt });
      try {
        let done = false;
        for (let attempt = 0; attempt < 4 && !done; attempt++) {
          const { data: remote, sha } = await pull();
          if (!cfg) return; // disconnected meanwhile
          const firstSync = !cfg.lastSyncedAt;
          const snapshot = options.getState();
          const snapshotKey = stable(snapshot);
          const merged = remote ? merge(snapshot, remote, firstSync) : migrate(clone(snapshot));
          if (!remote || stable(merged) !== stable(remote)) {
            if (!(await push(merged, sha))) continue;
          }
          // Use the merged budget, folding in anything changed on this device
          // while we were talking to GitHub (that change triggers another sync).
          const current = options.getState();
          const currentKey = stable(current);
          const next = currentKey === snapshotKey ? merged : merge(current, merged, firstSync);
          if (stable(next) !== currentKey && options.applyState(next) === false) again = true;
          if (stable(next) !== stable(merged)) again = true;
          cfg.lastSyncedAt = Date.now();
          await options.saveConfig(cfg);
          done = true;
        }
        if (!done) throw new Error('Another device kept saving at the same time. Will try again.');
        setStatus({ state: 'ok', at: cfg.lastSyncedAt });
      } catch (err) {
        if (!cfg) return;
        if (err instanceof TypeError || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
          setStatus({ state: 'offline', at: cfg.lastSyncedAt });
        } else {
          console.error(err);
          setStatus({ state: 'error', at: cfg.lastSyncedAt, message: describeError(err) });
        }
      } finally {
        running = false;
        if (again && cfg) {
          again = false;
          schedule(2500);
        }
      }
    }

    function schedule(ms) {
      if (!cfg) return;
      clearTimeout(timer);
      timer = setTimeout(run, ms);
    }

    // Sync when the app comes back to the front, comes online, and every minute while open.
    const wake = () => {
      if (cfg && document.visibilityState === 'visible') schedule(300);
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    window.addEventListener('online', wake);
    setInterval(() => {
      if (cfg && document.visibilityState === 'visible' && !running) run();
    }, 60000);

    return {
      async start() {
        const saved = await options.loadConfig();
        if (saved && saved.repo && saved.token) {
          cfg = saved;
          await run();
        } else {
          setStatus({ state: 'off' });
        }
      },
      async connect(repo, token) {
        cfg = { repo, token, lastSyncedAt: 0 };
        await options.saveConfig(cfg);
        await run();
      },
      async disconnect() {
        cfg = null;
        clearTimeout(timer);
        await options.saveConfig(null);
        setStatus({ state: 'off' });
      },
      changed() {
        schedule(1500);
      },
      syncNow() {
        return run();
      },
      get repo() {
        return cfg ? cfg.repo : '';
      },
      get status() {
        return status;
      },
    };
  }

  window.BudgetSync = { createSync, merge, migrate, stable, fillPercents };
})();
