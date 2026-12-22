'use strict';

// All money is stored as integer cents.

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const money = (c) => currency.format((c || 0) / 100);
const plain = (c) => ((c || 0) / 100).toFixed(2);

let state = null;
let view = 'budget';
let editing = false;
const openCats = new Set(); // category ids whose entry list is expanded
let focusAfterRender = null; // selector to focus after the next render
let sync = null; // GitHub sync engine (sync.js)
let syncStatus = { state: 'off' };
let syncMessage = ''; // feedback shown on the Sync screen
let syncDraftRepo = ''; // keeps the typed repo if connecting fails

// Sync bookkeeping: when things change, and what was deleted.
const touch = (cat) => {
  cat.updatedAt = Date.now();
};
const bury = (id) => {
  state.deleted[id] = Date.now();
};

// ---- helpers ------------------------------------------------------------

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'value' || key === 'checked') node[key] = value;
    else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function parseMoney(text) {
  const t = String(text).replace(/[$,\s]/g, '');
  if (t === '' || t === '.' || !/^\d*\.?\d*$/.test(t)) return null;
  const n = Math.round(parseFloat(t) * 100);
  return Number.isFinite(n) ? n : null;
}

// "12.5%" -> 12.5, or null if it isn't a percentage from 0 to 100
function parsePercent(text) {
  const t = String(text).replace(/[%\s]/g, '');
  if (t === '' || t === '.' || !/^\d*\.?\d*$/.test(t)) return null;
  const n = parseFloat(t);
  return n <= 100 ? n : null;
}

const showPercent = (p) => (typeof p === 'number' ? String(Math.round(p * 100) / 100) : '');

function newId() {
  if (window.crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return Date.now().toString(36) + Math.random().toString(36).slice(2);
}

function today() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function parseDay(ymd) {
  const [y, m, d] = String(ymd).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

const shortDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const longDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

function formatRange(start, end) {
  if (!start || !end) return start || end || 'Unknown dates';
  const a = parseDay(start);
  const b = parseDay(end);
  if (a.getFullYear() === b.getFullYear()) return `${shortDate.format(a)} – ${longDate.format(b)}`;
  return `${longDate.format(a)} – ${longDate.format(b)}`;
}

const spentOf = (cat) => cat.entries.reduce((sum, e) => sum + e.amount, 0);

let toastTimer;
function toast(message) {
  const t = document.getElementById('toast');
  t.textContent = message;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

async function persist() {
  try {
    await window.budget.save(state);
  } catch (err) {
    console.error(err);
    toast('Could not save your changes');
  }
  if (sync) sync.changed();
}

function commit() {
  persist();
  render();
}

function moneyInput(props) {
  return el(
    'span',
    { class: 'money' },
    el('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', spellcheck: 'false', ...props })
  );
}

function percentInput(props) {
  return el(
    'span',
    { class: 'percent' },
    el('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', spellcheck: 'false', ...props })
  );
}

function flagInvalid(input) {
  input.classList.add('invalid');
  input.focus();
  input.select();
  input.addEventListener('input', () => input.classList.remove('invalid'), { once: true });
}

// ---- budget view --------------------------------------------------------

function renderSummary() {
  const spentAll = state.categories.reduce((s, c) => s + spentOf(c), 0);
  const saved = state.categories.filter((c) => c.savings).reduce((s, c) => s + spentOf(c), 0);
  const budgeted = state.categories.reduce((s, c) => s + c.budget, 0);
  const left = state.paycheck - spentAll;

  const paycheckInput = moneyInput({
    class: 'paycheck-input',
    value: plain(state.paycheck),
    'aria-label': 'Paycheck amount',
    onchange: (e) => {
      const v = parseMoney(e.target.value);
      if (v == null) {
        e.target.value = plain(state.paycheck);
        return;
      }
      state.paycheck = v;
      state.updated.paycheck = Date.now();
      BudgetSync.fillPercents(state); // budgets follow the paycheck
      commit();
    },
    onkeydown: (e) => {
      if (e.key === 'Enter') e.target.blur();
    },
    onfocus: (e) => e.target.select(),
  });

  const unassigned = state.paycheck - budgeted;
  let budgetNote = `${money(budgeted)} budgeted`;
  if (unassigned > 0) budgetNote += ` · ${money(unassigned)} unassigned`;
  else if (unassigned < 0) budgetNote += ` · ${money(-unassigned)} more than your paycheck`;

  return el(
    'section',
    { class: 'summary' },
    el('div', { class: 'paycheck-row' }, el('span', { class: 'label', text: 'Paycheck' }), paycheckInput),
    el('div', { class: 'left-label', text: 'Left this paycheck' }),
    el('div', { class: 'left-amount' + (left < 0 ? ' negative' : ''), text: money(left) }),
    el('div', {
      class: 'sub',
      text: `${money(spentAll - saved)} spent · ${money(saved)} saved · since ${shortDate.format(parseDay(state.periodStart))}`,
    }),
    el('div', { class: 'sub', text: budgetNote }),
    el(
      'button',
      {
        type: 'button',
        class: 'sync-line sync-' + syncStatus.state,
        onclick: () => {
          view = 'sync';
          editing = false;
          render();
        },
      },
      el('span', { class: 'sync-dot' }),
      syncLabel()
    )
  );
}

// ---- sync ---------------------------------------------------------------

function timeAgo(ms) {
  if (!ms) return '';
  const mins = Math.round((Date.now() - ms) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const d = new Date(ms);
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay
    ? d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    : shortDate.format(d);
}

function syncLabel() {
  switch (syncStatus.state) {
    case 'syncing':
      return 'Syncing…';
    case 'ok':
      return `Synced ${timeAgo(syncStatus.at)}`;
    case 'offline':
      return 'Offline · will sync when connected';
    case 'error':
      return 'Sync problem · tap to fix';
    default:
      return 'Sync is off · set up';
  }
}

let typedInput = null; // the field the user last typed in

// True only while someone is part-way through typing in a field.
function busyEditing() {
  const a = document.activeElement;
  return Boolean(a && a === typedInput && a.isConnected && a.value !== '');
}

// Re-render without losing the cursor from an (empty) field.
function renderKeepingFocus() {
  const a = document.activeElement;
  const view = document.getElementById('view');
  const label = a && a.tagName === 'INPUT' && view.contains(a) ? a.getAttribute('aria-label') : null;
  render();
  if (label) {
    const again = [...view.querySelectorAll('input')].find((i) => i.getAttribute('aria-label') === label);
    if (again) again.focus();
  }
}

function onSyncStatus(s) {
  const prev = syncStatus.state;
  syncStatus = s;
  if (s.state === 'error') syncMessage = s.message;
  else if (s.state === 'ok' && prev !== 'ok') syncMessage = '';
  // Don't re-render under someone's fingers; the label refreshes on the next render.
  if (!busyEditing()) renderKeepingFocus();
}

function applyRemoteState(next) {
  if (busyEditing()) return false;
  state = next;
  window.budget.save(state).catch((err) => console.error(err));
  renderKeepingFocus();
  return true;
}

function renderSync() {
  const frag = document.createDocumentFragment();
  frag.append(
    el(
      'div',
      { class: 'section-head' },
      el('span', { class: 'section-title', text: 'Sync' }),
      el('button', {
        type: 'button',
        class: 'link-btn',
        text: 'Back to budget',
        onclick: () => {
          view = 'budget';
          render();
        },
      })
    )
  );

  const card = el('div', { class: 'card sync-card' });
  const connected = Boolean(sync && sync.repo);

  card.append(
    el('p', {
      class: 'sync-intro',
      text: connected
        ? 'This device is syncing with your private GitHub repo. Changes from your other devices show up within a minute or when you reopen the app.'
        : 'Keep your phone and computer in step. Your budget is saved to a private GitHub repo that only you can see.',
    })
  );

  if (connected) {
    card.append(
      el(
        'div',
        { class: 'sync-row' },
        el('span', { class: 'label', text: 'Repo' }),
        el('span', { class: 'sync-repo', text: sync.repo })
      ),
      el(
        'div',
        { class: 'sync-row' },
        el('span', { class: 'label', text: 'Status' }),
        el('span', { class: 'sync-line sync-' + syncStatus.state }, el('span', { class: 'sync-dot' }), syncLabel())
      )
    );
    if (syncMessage) card.append(el('p', { class: 'sync-error', text: syncMessage }));
    card.append(
      el(
        'div',
        { class: 'sync-actions' },
        el('button', {
          type: 'button',
          class: 'btn',
          text: 'Sync now',
          onclick: () => sync.syncNow(),
        }),
        el('button', {
          type: 'button',
          class: 'btn ghost',
          text: 'Turn off sync',
          onclick: async () => {
            const ok = window.confirm(
              'Turn off sync on this device?\n\nYour budget stays here and in GitHub; this device just stops syncing and forgets the token.'
            );
            if (!ok) return;
            await sync.disconnect();
            syncMessage = '';
            render();
          },
        })
      )
    );
    frag.append(card);
    return frag;
  }

  const repoInput = el('input', {
    type: 'text',
    placeholder: 'your-username/paycheck-budget-data',
    value: syncDraftRepo,
    autocomplete: 'off',
    autocapitalize: 'off',
    spellcheck: 'false',
    'aria-label': 'GitHub repo',
  });
  const tokenInput = el('input', {
    type: 'text',
    class: 'secret',
    placeholder: 'github_pat_…',
    autocomplete: 'off',
    autocapitalize: 'off',
    spellcheck: 'false',
    'aria-label': 'GitHub access token',
  });

  const form = el(
    'form',
    {
      class: 'sync-form',
      onsubmit: async (e) => {
        e.preventDefault();
        const repo = repoInput.value.trim().replace(/^https:\/\/github\.com\//, '').replace(/\/+$/, '');
        const token = tokenInput.value.trim();
        if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
          flagInvalid(repoInput);
          return;
        }
        if (!token) {
          flagInvalid(tokenInput);
          return;
        }
        syncMessage = '';
        syncDraftRepo = repo;
        await sync.connect(repo, token);
        if (syncStatus.state === 'error') {
          // Keep the form so the details can be corrected.
          const msg = syncMessage;
          await sync.disconnect();
          syncMessage = msg;
        } else {
          toast('Sync is on');
        }
        render();
      },
    },
    el('label', { class: 'field' }, el('span', { class: 'label', text: 'Repo' }), repoInput),
    el('label', { class: 'field' }, el('span', { class: 'label', text: 'Access token' }), tokenInput),
    syncMessage ? el('p', { class: 'sync-error', text: syncMessage }) : null,
    el('button', { type: 'submit', class: 'btn', text: 'Turn on sync' })
  );

  card.append(
    form,
    el(
      'ol',
      { class: 'sync-steps' },
      el('li', { text: 'On github.com, open Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token.' }),
      el('li', { text: 'Under Repository access, choose “Only select repositories” and pick your budget repo.' }),
      el('li', { text: 'Under Permissions, set Contents to “Read and write”. Generate it and paste it above.' }),
      el('li', { text: 'Do the same on your other device, using the same repo and token.' })
    )
  );
  frag.append(card);
  return frag;
}

function renderCategory(cat) {
  const spent = spentOf(cat);
  const budget = cat.budget;
  const ratio = budget > 0 ? spent / budget : spent > 0 ? Infinity : 0;

  let status;
  let over = false;
  if (cat.savings) {
    status =
      spent >= budget && budget > 0
        ? `${money(spent)} saved · goal met`
        : `${money(spent)} saved of ${money(budget)}`;
  } else if (spent > budget) {
    over = true;
    status = `${money(spent - budget)} over`;
  } else {
    status = `${money(budget - spent)} left of ${money(budget)}`;
  }

  const fill = el('div', { class: 'fill' });
  fill.style.width = `${Math.max(0, Math.min(100, ratio * 100))}%`;
  if (cat.savings) fill.classList.add('green');
  else if (over) fill.classList.add('red');
  else if (ratio >= 0.8) fill.classList.add('amber');

  const amountInput = el('input', {
    type: 'text',
    inputmode: 'decimal',
    placeholder: '0.00',
    autocomplete: 'off',
    'aria-label': `Amount for ${cat.name}`,
    'data-amount': cat.id,
  });
  const noteInput = el('input', {
    type: 'text',
    class: 'note',
    placeholder: 'Note (optional)',
    maxlength: '200',
    autocomplete: 'off',
    'aria-label': `Note for ${cat.name}`,
  });

  const form = el(
    'form',
    {
      class: 'add-row',
      onsubmit: (e) => {
        e.preventDefault();
        const amount = parseMoney(amountInput.value);
        if (amount == null || amount <= 0) {
          flagInvalid(amountInput);
          return;
        }
        cat.entries.push({ id: newId(), amount, note: noteInput.value.trim().slice(0, 200), date: new Date().toISOString() });
        focusAfterRender = `[data-amount="${CSS.escape(cat.id)}"]`;
        commit();
      },
    },
    el('span', { class: 'money' }, amountInput),
    noteInput,
    el('button', { type: 'submit', class: 'btn', text: 'Add' })
  );

  const node = el(
    'div',
    { class: 'cat' },
    el(
      'div',
      { class: 'cat-head' },
      el('span', { class: 'cat-name' }, cat.name, 
        typeof cat.percent === 'number' ? el('span', { class: 'cat-percent', text: `${showPercent(cat.percent)}%` }) : null,
        cat.savings ? el('span', { class: 'badge', text: 'Savings' }) : null
      ),
      el('span', { class: 'cat-status' + (over ? ' over' : ''), text: status })
    ),
    el('div', { class: 'bar' }, fill),
    form
  );

  if (cat.entries.length) {
    const isOpen = openCats.has(cat.id);
    const count = cat.entries.length;
    node.append(
      el(
        'button',
        {
          type: 'button',
          class: 'toggle' + (isOpen ? ' open' : ''),
          'aria-expanded': String(isOpen),
          onclick: () => {
            if (openCats.has(cat.id)) openCats.delete(cat.id);
            else openCats.add(cat.id);
            render();
          },
        },
        el('span', { class: 'chev', text: '▶' }),
        `${count} ${count === 1 ? 'entry' : 'entries'}`
      )
    );

    if (isOpen) {
      const items = [...cat.entries]
        .sort((a, b) => String(b.date).localeCompare(String(a.date)))
        .map((entry) => {
          const d = new Date(entry.date);
          return el(
            'li',
            { class: 'entry' },
            el('span', { class: 'entry-date', text: isNaN(d) ? '' : shortDate.format(d) }),
            el('span', { class: 'entry-note', text: entry.note || '—' }),
            el('span', { class: 'entry-amount', text: money(entry.amount) }),
            el('button', {
              type: 'button',
              class: 'icon-btn',
              title: 'Delete entry',
              'aria-label': 'Delete entry',
              text: '✕',
              onclick: () => {
                cat.entries = cat.entries.filter((x) => x.id !== entry.id);
                bury(entry.id);
                commit();
              },
            })
          );
        });
      node.append(el('ul', { class: 'entries' }, items));
    }
  }

  return node;
}

function renderCategoryEdit(cat) {
  const nameInput = el('input', {
    type: 'text',
    class: 'name-input',
    value: cat.name,
    maxlength: '60',
    'aria-label': 'Category name',
    onchange: (e) => {
      const name = e.target.value.trim();
      if (!name) {
        e.target.value = cat.name;
        return;
      }
      cat.name = name;
      touch(cat);
      persist();
    },
  });

  const percentWrap = percentInput({
    value: showPercent(cat.percent),
    placeholder: 'Fixed',
    'aria-label': `Percent of paycheck for ${cat.name}`,
    onfocus: (e) => e.target.select(),
    onchange: (e) => {
      const p = parsePercent(e.target.value);
      if (p == null) {
        e.target.value = showPercent(cat.percent);
        return;
      }
      cat.percent = p;
      BudgetSync.fillPercents(state);
      touch(cat);
      e.target.value = showPercent(p);
      budgetInput.querySelector('input').value = plain(cat.budget);
      updatePercentTotal();
      persist();
    },
  });

  const budgetInput = moneyInput({
    value: plain(cat.budget),
    'aria-label': `Budget for ${cat.name}`,
    onfocus: (e) => e.target.select(),
    onchange: (e) => {
      const v = parseMoney(e.target.value);
      if (v == null) {
        e.target.value = plain(cat.budget);
        return;
      }
      cat.budget = v;
      cat.percent = null; // typing dollars makes it a fixed amount
      percentWrap.querySelector('input').value = '';
      updatePercentTotal();
      touch(cat);
      e.target.value = plain(v);
      persist();
    },
  });

  const savingsBox = el(
    'label',
    { class: 'check', title: 'Count this category as savings' },
    el('input', {
      type: 'checkbox',
      checked: cat.savings,
      onchange: (e) => {
        cat.savings = e.target.checked;
        touch(cat);
        persist();
      },
    }),
    'Savings'
  );

  const removeBtn = el('button', {
    type: 'button',
    class: 'icon-btn',
    title: 'Remove category',
    'aria-label': `Remove ${cat.name}`,
    text: '✕',
    onclick: () => {
      if (cat.entries.length) {
        const n = cat.entries.length;
        const ok = window.confirm(
          `Remove "${cat.name}"? It has ${n} ${n === 1 ? 'entry' : 'entries'} this paycheck that will be deleted.`
        );
        if (!ok) return;
      }
      state.categories = state.categories.filter((c) => c.id !== cat.id);
      bury(cat.id);
      openCats.delete(cat.id);
      commit();
    },
  });

  return el(
    'div',
    { class: 'cat' },
    el('div', { class: 'edit-row' }, nameInput, removeBtn),
    el('div', { class: 'edit-row' }, percentWrap, budgetInput, savingsBox)
  );
}

function percentTotalText() {
  const total = state.categories.reduce((s, c) => s + (typeof c.percent === 'number' ? c.percent : 0), 0);
  const fixed = state.categories.reduce((s, c) => s + (typeof c.percent === 'number' ? 0 : c.budget), 0);
  let text = `${showPercent(total)}% of each paycheck`;
  if (fixed > 0) text += ` + ${money(fixed)} fixed`;
  if (total > 100) text += ' · that’s more than 100%';
  return text;
}

function updatePercentTotal() {
  const line = document.getElementById('percent-total');
  if (line) line.textContent = percentTotalText();
}

function renderAddCategory() {
  const nameInput = el('input', {
    type: 'text',
    class: 'name-input',
    placeholder: 'New category',
    maxlength: '60',
    autocomplete: 'off',
    'aria-label': 'New category name',
    'data-new-cat': '',
  });
  const percentWrap = percentInput({ placeholder: '0', 'aria-label': 'New category percent of paycheck' });
  const pctField = percentWrap.querySelector('input');
  const budgetWrap = moneyInput({ placeholder: 'or fixed', 'aria-label': 'New category fixed budget' });
  const budgetInput = budgetWrap.querySelector('input');
  const savingsInput = el('input', { type: 'checkbox' });

  return el(
    'div',
    { class: 'cat add-cat' },
    el('span', { class: 'section-title', text: 'Add a category' }),
    el(
      'form',
      {
        class: 'add-cat-form',
        onsubmit: (e) => {
          e.preventDefault();
          const name = nameInput.value.trim();
          if (!name) {
            flagInvalid(nameInput);
            return;
          }
          let budget = 0;
          let percent = 0;
          if (pctField.value.trim()) {
            percent = parsePercent(pctField.value);
            if (percent == null) {
              flagInvalid(pctField);
              return;
            }
          } else if (budgetInput.value.trim()) {
            percent = null;
            budget = parseMoney(budgetInput.value);
            if (budget == null) {
              flagInvalid(budgetInput);
              return;
            }
          }
          state.categories.push({
            id: newId(),
            name,
            budget,
            percent,
            savings: savingsInput.checked,
            updatedAt: Date.now(),
            entries: [],
          });
          BudgetSync.fillPercents(state);
          focusAfterRender = '[data-new-cat]';
          commit();
        },
      },
      el('div', { class: 'edit-row' }, nameInput),
      el(
        'div',
        { class: 'edit-row' },
        percentWrap,
        budgetWrap,
        el('label', { class: 'check' }, savingsInput, 'Savings'),
        el('button', { type: 'submit', class: 'btn', text: 'Add' })
      )
    )
  );
}

function startNewPaycheck() {
  const ok = window.confirm(
    'Start a new paycheck?\n\nThis saves the current period to History, clears all entries, and resets the start date to today.'
  );
  if (!ok) return;

  state.history.unshift({
    id: newId(),
    start: state.periodStart,
    end: today(),
    paycheck: state.paycheck,
    categories: state.categories.map((c) => ({
      name: c.name,
      budget: c.budget,
      spent: spentOf(c),
      savings: c.savings,
    })),
  });
  for (const c of state.categories) {
    for (const e of c.entries) bury(e.id);
    c.entries = [];
  }
  state.periodStart = today();
  state.updated.period = Date.now();
  openCats.clear();
  commit();
  toast('Saved to History. New paycheck started.');
}

function renderBudget() {
  const frag = document.createDocumentFragment();
  frag.append(renderSummary());

  frag.append(
    el(
      'div',
      { class: 'section-head' },
      el('span', { class: 'section-title', text: 'Categories' }),
      el('button', {
        type: 'button',
        class: 'link-btn',
        text: editing ? 'Done' : 'Edit categories',
        onclick: () => {
          // Commit any half-typed edit before leaving edit mode.
          if (document.activeElement) document.activeElement.blur();
          editing = !editing;
          render();
        },
      })
    )
  );

  const card = el('div', { class: 'card' });
  if (editing) {
    card.append(
      el(
        'div',
        { class: 'percent-info' },
        el('div', { id: 'percent-total', class: 'percent-total', text: percentTotalText() }),
        el('div', { text: 'Budgets fill in from these percentages whenever you enter a paycheck. Type a dollar amount instead to keep a category fixed.' })
      )
    );
    for (const cat of state.categories) card.append(renderCategoryEdit(cat));
    card.append(renderAddCategory());
  } else if (state.categories.length === 0) {
    card.append(el('div', { class: 'empty', text: 'No categories yet. Tap “Edit categories” to add one.' }));
  } else {
    for (const cat of state.categories) card.append(renderCategory(cat));
  }
  frag.append(card);

  if (!editing) {
    frag.append(
      el(
        'div',
        { class: 'footer' },
        el('button', { type: 'button', class: 'btn ghost', text: 'Start new paycheck', onclick: startNewPaycheck })
      )
    );
  }
  return frag;
}

// ---- history view -------------------------------------------------------

function renderHistory() {
  if (!state.history.length) {
    return el(
      'div',
      { class: 'card' },
      el('div', {
        class: 'empty',
        text: 'No past paychecks yet. When you start a new paycheck, the last one is saved here.',
      })
    );
  }

  const card = el('div', { class: 'card' });
  for (const h of state.history) {
    const spent = h.categories.reduce((s, c) => s + c.spent, 0);
    const saved = h.categories.filter((c) => c.savings).reduce((s, c) => s + c.spent, 0);
    const left = h.paycheck - spent;
    const over = h.categories.filter((c) => !c.savings && c.spent > c.budget);

    const note = over.length
      ? el(
          'div',
          { class: 'hist-note over' },
          'Over: ' + over.map((c) => `${c.name} (+${money(c.spent - c.budget)})`).join(', ')
        )
      : el('div', { class: 'hist-note ok', text: 'Stayed on budget' });

    card.append(
      el(
        'div',
        { class: 'hist' },
        el(
          'div',
          { class: 'hist-head' },
          el('span', { class: 'hist-range', text: formatRange(h.start, h.end) }),
          el('span', { class: 'hist-pay', text: `${money(h.paycheck)} paycheck` })
        ),
        el(
          'div',
          { class: 'hist-stats' },
          el(
            'div',
            {},
            el('div', { class: 'stat-label', text: 'Left' }),
            el('div', { class: 'stat-value' + (left < 0 ? ' negative' : ''), text: money(left) })
          ),
          el(
            'div',
            {},
            el('div', { class: 'stat-label', text: 'Saved' }),
            el('div', { class: 'stat-value saved', text: money(saved) })
          )
        ),
        note
      )
    );
  }
  return card;
}

// ---- shell --------------------------------------------------------------

function render() {
  const root = document.getElementById('view');
  const scroll = root.scrollTop;
  root.replaceChildren(view === 'budget' ? renderBudget() : view === 'sync' ? renderSync() : renderHistory());
  root.scrollTop = scroll;

  for (const tab of document.querySelectorAll('.tab')) {
    const active = tab.dataset.view === view;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
  }

  if (focusAfterRender) {
    const target = root.querySelector(focusAfterRender);
    focusAfterRender = null;
    if (target) target.focus();
  }
}

function setupTabs() {
  for (const tab of document.querySelectorAll('.tab')) {
    tab.addEventListener('click', () => {
      if (view === tab.dataset.view) return;
      view = tab.dataset.view;
      editing = false;
      document.getElementById('view').scrollTop = 0;
      render();
    });
  }
}

async function init() {
  setupTabs();
  document.getElementById('view').addEventListener('input', (e) => {
    typedInput = e.target;
  });
  try {
    state = BudgetSync.migrate(await window.budget.load());
  } catch (err) {
    console.error(err);
    document.getElementById('view').replaceChildren(
      el('div', { class: 'card' }, el('div', { class: 'empty', text: 'Could not load your budget.' }))
    );
    return;
  }
  render();

  sync = BudgetSync.createSync({
    device: window.budget.device || 'this device',
    getState: () => state,
    applyState: applyRemoteState,
    loadConfig: () => window.budget.getSyncConfig(),
    saveConfig: (cfg) => window.budget.setSyncConfig(cfg),
    onStatus: onSyncStatus,
  });
  sync.start();

  // Keep "Synced N min ago" current.
  setInterval(() => {
    if (view === 'budget' && !busyEditing()) {
      const line = document.querySelector('.summary .sync-line');
      if (line) line.lastChild.textContent = syncLabel();
    }
  }, 30000);
}

init();
