'use strict';

// Phone version of the desktop app's window.budget bridge.
// Data is kept in this browser's localStorage, on the phone only.
(function () {
  const KEY = 'paycheck-budget';

  function today() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function id() {
    if (window.crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    return Date.now().toString(36) + Math.random().toString(36).slice(2);
  }

  function defaults() {
    const cat = (name, savings = false) => ({ id: id(), name, budget: 0, savings, entries: [] });
    return {
      version: 1,
      paycheck: 0,
      periodStart: today(),
      categories: [cat('Savings', true), cat('Eating out'), cat('Gas'), cat('Shopping')],
      history: [],
    };
  }

  function valid(d) {
    return (
      d && typeof d === 'object' && Array.isArray(d.categories) && Array.isArray(d.history) &&
      typeof d.paycheck === 'number' && typeof d.periodStart === 'string'
    );
  }

  const SYNC_KEY = 'paycheck-budget-sync';

  window.budget = {
    device: 'iPhone',
    async load() {
      const raw = localStorage.getItem(KEY);
      if (!raw) return defaults();
      try {
        const data = JSON.parse(raw);
        if (valid(data)) return data;
        throw new Error('Invalid data');
      } catch {
        // Keep the unreadable copy instead of overwriting it.
        localStorage.setItem(`${KEY}.corrupt-${Date.now()}`, raw);
        return defaults();
      }
    },
    async save(data) {
      localStorage.setItem(KEY, JSON.stringify(data));
      return true;
    },
    // Sync settings stay on this phone only.
    async getSyncConfig() {
      try {
        const cfg = JSON.parse(localStorage.getItem(SYNC_KEY));
        return cfg && cfg.repo && cfg.token ? cfg : null;
      } catch {
        return null;
      }
    },
    async setSyncConfig(cfg) {
      if (cfg) localStorage.setItem(SYNC_KEY, JSON.stringify(cfg));
      else localStorage.removeItem(SYNC_KEY);
      return true;
    },
  };

  // Ask iOS to keep this site's data instead of clearing it when space is low.
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  }
})();
