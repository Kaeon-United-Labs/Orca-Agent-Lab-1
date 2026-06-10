/* Orca operator console — vanilla JS, no build step (spec 2.5.1). */
(() => {
  'use strict';

  const POLL_MS = 5000;

  const els = {
    loginView: document.getElementById('login-view'),
    consoleView: document.getElementById('console-view'),
    loginForm: document.getElementById('login-form'),
    loginError: document.getElementById('login-error'),
    password: document.getElementById('password'),
    logout: document.getElementById('logout'),
    nodeId: document.getElementById('node-id'),
    sync: document.getElementById('sync-status'),
    taskForm: document.getElementById('task-form'),
    taskContent: document.getElementById('task-content'),
    noteForm: document.getElementById('note-form'),
    noteContent: document.getElementById('note-content'),
    taskList: document.getElementById('task-list'),
    taskCount: document.getElementById('task-count'),
    emptyState: document.getElementById('empty-state'),
    ledgerError: document.getElementById('ledger-error'),
  };

  const STATE_COLORS = {
    unclaimed: 'var(--state-unclaimed)',
    claimed: 'var(--state-claimed)',
    complete: 'var(--state-complete)',
    failed: 'var(--state-failed)',
    released: 'var(--state-released)',
  };

  const NOTE_COLORS = {
    claim: 'var(--state-claimed)',
    completion: 'var(--state-complete)',
    failure: 'var(--state-failed)',
    release: 'var(--state-released)',
  };

  let pollTimer = null;
  const openNotes = new Set(); // task ids whose notes are expanded

  // ---- auth flow ----

  async function boot() {
    const session = await api('GET', '/api/session');
    if (session && session.authenticated) showConsole();
    else showLogin();
  }

  function showLogin() {
    stopPolling();
    els.consoleView.classList.add('hidden');
    els.loginView.classList.remove('hidden');
    els.password.focus();
  }

  function showConsole() {
    els.loginView.classList.add('hidden');
    els.consoleView.classList.remove('hidden');
    refresh();
    startPolling();
  }

  els.loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    els.loginError.textContent = '';
    const result = await api('POST', '/api/login', { password: els.password.value });
    if (result && result.ok) {
      els.password.value = '';
      showConsole();
    } else {
      els.loginError.textContent = (result && result.error) || 'Sign-in failed. Try again.';
    }
  });

  els.logout.addEventListener('click', async () => {
    await api('POST', '/api/logout');
    showLogin();
  });

  // ---- polling and rendering (spec 2.5.3: no full page reloads) ----

  function startPolling() {
    stopPolling();
    pollTimer = setInterval(refresh, POLL_MS);
  }

  function stopPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
  }

  async function refresh() {
    const data = await api('GET', '/api/tasks');
    if (!data) return;
    if (data.unauthorized) return showLogin();
    if (data.error) {
      els.ledgerError.textContent = data.error;
      return;
    }
    els.ledgerError.textContent = '';
    els.nodeId.textContent = data.nodeId || '';
    render(data.tasks || []);
    els.sync.textContent = 'synced ' + new Date().toLocaleTimeString();
  }

  function render(tasks) {
    els.taskCount.textContent = tasks.length === 1 ? '1 entry' : tasks.length + ' entries';
    els.emptyState.classList.toggle('hidden', tasks.length > 0);

    const list = document.createElement('div');
    // Newest first reads better for an operator watching activity.
    for (const task of [...tasks].reverse()) {
      list.appendChild(renderTask(task));
    }
    els.taskList.replaceChildren(...list.children);
  }

  function renderTask(task) {
    const card = el('article', 'task');
    card.style.setProperty('--state-color', STATE_COLORS[task.state] || STATE_COLORS.unclaimed);

    const top = el('div', 'task-top');
    const content = el('p', 'task-content');
    content.textContent = task.content;
    const chip = el('span', 'state-chip');
    chip.textContent = task.state;
    top.append(content, chip);
    card.appendChild(top);

    const meta = el('p', 'task-meta');
    const bits = [];
    if (task.author) bits.push('by ' + task.author);
    if (task.time) bits.push(formatTime(task.time));
    bits.push('id ' + task.id);
    meta.textContent = bits.join('  ·  ');
    card.appendChild(meta);

    if (task.notes && task.notes.length > 0) {
      const details = el('details', 'notes');
      if (openNotes.has(task.id)) details.open = true;
      details.addEventListener('toggle', () => {
        if (details.open) openNotes.add(task.id);
        else openNotes.delete(task.id);
      });
      const summary = el('summary');
      summary.textContent =
        task.notes.length === 1 ? '1 note' : task.notes.length + ' notes';
      details.appendChild(summary);
      for (const note of task.notes) details.appendChild(renderNote(note));
      card.appendChild(details);
    }

    return card;
  }

  function renderNote(note) {
    const row = el('div', 'note');
    const kind = el('span', 'note-kind');
    kind.textContent = note.subtype || 'note';
    if (note.subtype && NOTE_COLORS[note.subtype]) {
      kind.style.setProperty('--note-color', NOTE_COLORS[note.subtype]);
    }
    const body = el('div', 'note-body');
    const text = el('p');
    text.textContent = note.content;
    const byline = el('div', 'note-byline');
    byline.textContent =
      (note.author || 'unknown') + (note.time ? '  ·  ' + formatTime(note.time) : '');
    body.append(text, byline);
    row.append(kind, body);
    return row;
  }

  // ---- submissions (spec 2.5.4) ----

  bindSubmit(els.taskForm, els.taskContent, '/api/tasks', 'task');
  bindSubmit(els.noteForm, els.noteContent, '/api/notes', 'note');

  function bindSubmit(form, textarea, url, errorKey) {
    const errorEl = form.querySelector('[data-error-for="' + errorKey + '"]');
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      errorEl.textContent = '';
      const content = textarea.value.trim();
      if (!content) {
        errorEl.textContent = 'Write something first.';
        return;
      }
      const result = await api('POST', url, { content });
      if (result && result.unauthorized) return showLogin();
      if (result && result.id) {
        textarea.value = '';
        refresh();
      } else {
        errorEl.textContent = (result && result.error) || 'Could not append the entry.';
      }
    });
  }

  // ---- helpers ----

  async function api(method, url, body) {
    try {
      const response = await fetch(url, {
        method,
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
        credentials: 'same-origin',
      });
      if (response.status === 401 && url !== '/api/login') {
        return { unauthorized: true };
      }
      return await response.json();
    } catch {
      return null;
    }
  }

  function el(tag, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    return node;
  }

  function formatTime(ms) {
    const date = new Date(ms);
    const delta = Date.now() - ms;
    const minutes = Math.round(delta / 60000);
    let relative;
    if (minutes < 1) relative = 'just now';
    else if (minutes < 60) relative = minutes + 'm ago';
    else if (minutes < 60 * 24) relative = Math.round(minutes / 60) + 'h ago';
    else relative = date.toLocaleDateString();
    return date.toLocaleString() + ' (' + relative + ')';
  }

  boot();
})();
