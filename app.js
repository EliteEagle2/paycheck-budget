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
    el('div', { class: 'sub', text: budgetNote })
  );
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
      el('span', { class: 'cat-name' }, cat.name, cat.savings ? el('span', { class: 'badge', text: 'Savings' }) : null),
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
      openCats.delete(cat.id);
      commit();
    },
  });

  return el('div', { class: 'cat' }, el('div', { class: 'edit-row' }, nameInput, budgetInput, savingsBox, removeBtn));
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
  const budgetWrap = moneyInput({ placeholder: '0.00', 'aria-label': 'New category budget' });
  const budgetInput = budgetWrap.querySelector('input');
  const savingsInput = el('input', { type: 'checkbox' });

  return el(
    'div',
    { class: 'cat add-cat' },
    el('span', { class: 'section-title', text: 'Add a category' }),
    el(
      'form',
      {
        class: 'edit-row',
        onsubmit: (e) => {
          e.preventDefault();
          const name = nameInput.value.trim();
          if (!name) {
            flagInvalid(nameInput);
            return;
          }
          let budget = 0;
          if (budgetInput.value.trim()) {
            budget = parseMoney(budgetInput.value);
            if (budget == null) {
              flagInvalid(budgetInput);
              return;
            }
          }
          state.categories.push({ id: newId(), name, budget, savings: savingsInput.checked, entries: [] });
          focusAfterRender = '[data-new-cat]';
          commit();
        },
      },
      nameInput,
      budgetWrap,
      el('label', { class: 'check' }, savingsInput, 'Savings'),
      el('button', { type: 'submit', class: 'btn', text: 'Add' })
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
  for (const c of state.categories) c.entries = [];
  state.periodStart = today();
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
  root.replaceChildren(view === 'budget' ? renderBudget() : renderHistory());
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
  try {
    state = await window.budget.load();
  } catch (err) {
    console.error(err);
    document.getElementById('view').replaceChildren(
      el('div', { class: 'card' }, el('div', { class: 'empty', text: 'Could not load your budget.' }))
    );
    return;
  }
  render();
}

init();
