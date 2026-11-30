(() => {
  'use strict';

  const STORAGE_KEY = 'focus_log_data_v1';
  const SYNC_KEY = 'focus_log_sync_v1';
  const UI_KEY = 'focus_log_ui_v1';
  const GIST_FILENAME = 'focus-log-data.json';

  const PALETTE = [
    '#4f6d8c',
    '#588157',
    '#c97b4b',
    '#8e6c88',
    '#b88b3a',
    '#4a8580',
    '#9c5a5a',
    '#6b705c',
  ];

  const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

  const DEFAULT_CATEGORIES = [
    { id: 'cat_paper', name: '看论文', color: '#4f6d8c', updatedAt: 1 },
    { id: 'cat_book', name: '看书', color: '#588157', updatedAt: 1 },
    { id: 'cat_study', name: '学习', color: '#c97b4b', updatedAt: 1 },
  ];

  // State
  let data = loadData();
  let syncConfig = loadSyncConfig();
  let ui = loadUiPrefs();

  const now = new Date();
  let viewYear = now.getFullYear();
  let viewMonth = now.getMonth(); // 0-indexed
  let activeCategoryId = ensureActiveCategory();
  let expandedDate = null;
  let selectedSwatchColor = PALETTE[3];

  let syncState = 'idle'; // idle | syncing | synced | error
  let lastSyncTime = 0;
  let lastSyncError = '';
  let syncTimer = null;
  let toastTimer = null;
  let lastAddedEntryId = null;

  // DOM
  const $ = (id) => document.getElementById(id);
  const prevMonthBtn = $('prevMonthBtn');
  const nextMonthBtn = $('nextMonthBtn');
  const monthTitleBtn = $('monthTitleBtn');
  const monthTotalEl = $('monthTotal');
  const statsBtn = $('statsBtn');
  const statsPanel = $('statsPanel');
  const statToday = $('statToday');
  const statWeek = $('statWeek');
  const statMonth = $('statMonth');
  const statsBar = $('statsBar');
  const statsLegend = $('statsLegend');
  const syncBtn = $('syncBtn');
  const syncDot = $('syncDot');
  const themeBtn = $('themeBtn');
  const themeIcon = $('themeIcon');
  const categoryListEl = $('categoryList');
  const manageCatBtn = $('manageCatBtn');
  const dayListEl = $('dayList');

  const toastEl = $('toast');
  const toastTextEl = $('toastText');
  const toastUndoBtn = $('toastUndoBtn');

  const catModal = $('catModal');
  const addCatForm = $('addCatForm');
  const colorPickerEl = $('colorPicker');
  const newCatInput = $('newCatInput');
  const catManageListEl = $('catManageList');

  const syncModal = $('syncModal');
  const syncStatusText = $('syncStatusText');
  const syncNowBtn = $('syncNowBtn');
  const syncModeSelect = $('syncModeSelect');
  const serverConfigEl = $('serverConfig');
  const serverUrlInput = $('serverUrlInput');
  const gistConfigEl = $('gistConfig');
  const gistTokenInput = $('gistTokenInput');
  const gistIdInput = $('gistIdInput');
  const saveSyncBtn = $('saveSyncBtn');
  const exportBtn = $('exportBtn');
  const importBtn = $('importBtn');
  const importFileInput = $('importFileInput');

  // Utilities
  function pad(n) {
    return String(n).padStart(2, '0');
  }

  function formatDateKey(date) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  function todayKey() {
    return formatDateKey(new Date());
  }

  function formatHours(val) {
    const rounded = Math.round(val * 10) / 10;
    return `${rounded}h`;
  }

  function genId(prefix) {
    if (window.crypto && crypto.randomUUID) {
      return `${prefix}_${crypto.randomUUID().slice(0, 12)}`;
    }
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function loadData() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.categories) && Array.isArray(parsed.entries)) {
          return {
            version: 1,
            categories: parsed.categories,
            entries: parsed.entries,
            notes: parsed.notes || {},
          };
        }
      }
    } catch (_) {}
    return {
      version: 1,
      categories: DEFAULT_CATEGORIES.map((c) => ({ ...c })),
      entries: [],
      notes: {},
    };
  }

  function saveData() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  }

  function loadSyncConfig() {
    try {
      const raw = localStorage.getItem(SYNC_KEY);
      if (raw) return JSON.parse(raw);
    } catch (_) {}
    return { mode: 'none', serverUrl: '', gistToken: '', gistId: '', explicit: false };
  }

  function saveSyncConfig() {
    localStorage.setItem(SYNC_KEY, JSON.stringify(syncConfig));
  }

  function loadUiPrefs() {
    try {
      const raw = localStorage.getItem(UI_KEY);
      if (raw) return JSON.parse(raw);
    } catch (_) {}
    return { theme: 'auto', activeCategoryId: null, showStats: false };
  }

  function saveUiPrefs() {
    localStorage.setItem(UI_KEY, JSON.stringify(ui));
  }

  function getActiveCategories() {
    return data.categories.filter((c) => !c.deleted);
  }

  function getCategoryById(id) {
    return data.categories.find((c) => c.id === id) || null;
  }

  function ensureActiveCategory() {
    const activeList = getActiveCategories();
    if (ui.activeCategoryId && activeList.some((c) => c.id === ui.activeCategoryId)) {
      return ui.activeCategoryId;
    }
    if (activeList.length > 0) {
      ui.activeCategoryId = activeList[0].id;
      return activeList[0].id;
    }
    const fallback = { id: 'cat_study', name: '学习', color: '#4f6d8c', updatedAt: Date.now() };
    data.categories.push(fallback);
    saveData();
    ui.activeCategoryId = fallback.id;
    return fallback.id;
  }

  // Merge Engine (CRDT-style LWW by id / date)
  function mergeData(local, remote) {
    if (!remote || typeof remote !== 'object') return local;

    const catMap = new Map();
    for (const c of local.categories || []) catMap.set(c.id, c);
    for (const c of remote.categories || []) {
      const existing = catMap.get(c.id);
      if (!existing || (c.updatedAt || 0) > (existing.updatedAt || 0)) {
        catMap.set(c.id, c);
      }
    }

    const entryMap = new Map();
    for (const e of local.entries || []) entryMap.set(e.id, e);
    for (const e of remote.entries || []) {
      const existing = entryMap.get(e.id);
      if (!existing || (e.updatedAt || 0) > (existing.updatedAt || 0)) {
        entryMap.set(e.id, e);
      }
    }

    const notes = { ...(local.notes || {}) };
    for (const [dateKey, noteObj] of Object.entries(remote.notes || {})) {
      const existing = notes[dateKey];
      if (!existing || (noteObj.updatedAt || 0) > (existing.updatedAt || 0)) {
        notes[dateKey] = noteObj;
      }
    }

    const entries = Array.from(entryMap.values()).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    const categories = Array.from(catMap.values());

    return { version: 1, categories, entries, notes };
  }

  // Theme
  function applyTheme() {
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    const isDark = ui.theme === 'dark' || (ui.theme === 'auto' && prefersDark);
    document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
    themeIcon.innerHTML = isDark
      ? '<circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>'
      : '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>';
  }

  // Toast
  function showToast(text, undoEntryId = null) {
    clearTimeout(toastTimer);
    toastTextEl.textContent = text;
    lastAddedEntryId = undoEntryId;
    toastUndoBtn.hidden = !undoEntryId;
    toastEl.hidden = false;
    toastTimer = setTimeout(() => {
      toastEl.hidden = true;
      lastAddedEntryId = null;
    }, 3500);
  }

  // Data Mutations
  function addHours(dateKey, hours) {
    const cat = getCategoryById(activeCategoryId) || getActiveCategories()[0];
    const ts = Date.now();
    const entry = {
      id: genId('e'),
      date: dateKey,
      hours,
      categoryId: cat.id,
      createdAt: ts,
      updatedAt: ts,
    };
    data.entries.push(entry);
    saveData();
    renderAll(dateKey);
    showToast(`+${hours}h · ${cat.name}`, entry.id);
    scheduleSync();
  }

  function deleteEntry(entryId) {
    const entry = data.entries.find((e) => e.id === entryId);
    if (!entry || entry.deleted) return;
    entry.deleted = true;
    entry.updatedAt = Date.now();
    saveData();
    renderAll();
    scheduleSync();
  }

  function updateNote(dateKey, text) {
    const trimmed = text;
    const prev = data.notes[dateKey]?.text || '';
    if (prev === trimmed) return;
    data.notes[dateKey] = {
      text: trimmed,
      updatedAt: Date.now(),
    };
    saveData();
    // Update only the note indicator icon without destroying the active textarea
    const itemEl = dayListEl.querySelector(`.day-item[data-date="${dateKey}"]`);
    if (itemEl) {
      const ind = itemEl.querySelector('.note-indicator');
      if (ind) {
        const hasText = trimmed.trim().length > 0;
        ind.classList.toggle('has-note', hasText);
        ind.hidden = !hasText;
      }
    }
    scheduleSync();
  }

  function addCategory(name, color) {
    const trimmed = name.trim();
    if (!trimmed) return;
    const existing = getActiveCategories().find((c) => c.name === trimmed);
    if (existing) {
      selectCategory(existing.id);
      return;
    }
    const cat = {
      id: genId('cat'),
      name: trimmed,
      color,
      updatedAt: Date.now(),
    };
    data.categories.push(cat);
    saveData();
    selectCategory(cat.id);
    renderCatManageList();
    scheduleSync();
  }

  function deleteCategory(catId) {
    const active = getActiveCategories();
    if (active.length <= 1) {
      showToast('至少保留一个分类');
      return;
    }
    const cat = getCategoryById(catId);
    if (!cat) return;
    cat.deleted = true;
    cat.updatedAt = Date.now();
    saveData();
    activeCategoryId = ensureActiveCategory();
    renderAll();
    renderCatManageList();
    scheduleSync();
  }

  function selectCategory(catId) {
    activeCategoryId = catId;
    ui.activeCategoryId = catId;
    saveUiPrefs();
    renderCategories();
  }

  // Calculations
  function getActiveEntries() {
    return data.entries.filter((e) => !e.deleted);
  }

  function getEntriesByDateMap() {
    const map = new Map();
    for (const e of getActiveEntries()) {
      if (!map.has(e.date)) map.set(e.date, []);
      map.get(e.date).push(e);
    }
    return map;
  }

  function getWeekStartDate(refDate) {
    const d = new Date(refDate.getFullYear(), refDate.getMonth(), refDate.getDate());
    const day = d.getDay(); // 0=Sun
    const diff = day === 0 ? -6 : 1 - day; // Monday as start of week
    d.setDate(d.getDate() + diff);
    return d;
  }

  // Rendering
  function renderHeader(entries) {
    const cur = new Date();
    const isCurYear = viewYear === cur.getFullYear();
    const isCurMonth = isCurYear && viewMonth === cur.getMonth();
    monthTitleBtn.textContent = isCurYear
      ? `${viewMonth + 1}月`
      : `${viewYear}年${viewMonth + 1}月`;

    nextMonthBtn.disabled = isCurMonth;
    nextMonthBtn.style.opacity = isCurMonth ? '0.28' : '1';
    nextMonthBtn.style.pointerEvents = isCurMonth ? 'none' : 'auto';

    const prefix = `${viewYear}-${pad(viewMonth + 1)}-`;
    const total = entries
      .filter((e) => e.date.startsWith(prefix))
      .reduce((sum, e) => sum + e.hours, 0);
    monthTotalEl.textContent = formatHours(total);
  }

  function renderStats(entries) {
    statsBtn.classList.toggle('active', !!ui.showStats);
    statsPanel.hidden = !ui.showStats;
    if (!ui.showStats) return;

    const todayStr = todayKey();
    const weekStart = getWeekStartDate(new Date());
    const weekStartStr = formatDateKey(weekStart);
    const monthPrefix = `${viewYear}-${pad(viewMonth + 1)}-`;

    let todaySum = 0;
    let weekSum = 0;
    let monthSum = 0;
    const catTotals = new Map();

    for (const e of entries) {
      if (e.date === todayStr) todaySum += e.hours;
      if (e.date >= weekStartStr && e.date <= todayStr) weekSum += e.hours;
      if (e.date.startsWith(monthPrefix)) {
        monthSum += e.hours;
        catTotals.set(e.categoryId, (catTotals.get(e.categoryId) || 0) + e.hours);
      }
    }

    statToday.textContent = formatHours(todaySum);
    statWeek.textContent = formatHours(weekSum);
    statMonth.textContent = formatHours(monthSum);

    statsBar.innerHTML = '';
    statsLegend.innerHTML = '';

    if (monthSum <= 0) {
      statsLegend.innerHTML = '<span class="stat-label">本月暂无记录</span>';
      return;
    }

    const sorted = Array.from(catTotals.entries()).sort((a, b) => b[1] - a[1]);
    for (const [catId, hrs] of sorted) {
      const cat = getCategoryById(catId) || { name: '其他', color: '#888888' };
      const pct = (hrs / monthSum) * 100;

      const seg = document.createElement('div');
      seg.className = 'stats-bar-seg';
      seg.style.width = `${pct}%`;
      seg.style.background = cat.color;
      statsBar.appendChild(seg);

      const item = document.createElement('span');
      item.className = 'legend-item';
      item.innerHTML = `<span class="dot" style="background:${cat.color}"></span>${escapeHtml(cat.name)} ${formatHours(hrs)}`;
      statsLegend.appendChild(item);
    }
  }

  function renderCategories() {
    const cats = getActiveCategories();
    const activeCat = getCategoryById(activeCategoryId) || cats[0];
    if (activeCat) {
      document.documentElement.style.setProperty('--active-cat', activeCat.color);
    }

    categoryListEl.innerHTML = '';
    for (const cat of cats) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `cat-chip${cat.id === activeCategoryId ? ' active' : ''}`;
      btn.innerHTML = `<span class="dot" style="background:${cat.color}"></span><span>${escapeHtml(cat.name)}</span>`;
      btn.addEventListener('click', () => selectCategory(cat.id));
      categoryListEl.appendChild(btn);
    }
  }

  function renderDayList(entriesByDate, bumpDateKey = null) {
    const cur = new Date();
    const isCurMonth = viewYear === cur.getFullYear() && viewMonth === cur.getMonth();
    const maxDay = isCurMonth
      ? cur.getDate()
      : new Date(viewYear, viewMonth + 1, 0).getDate();
    const todayStr = todayKey();

    const frag = document.createDocumentFragment();

    for (let d = maxDay; d >= 1; d--) {
      const dateObj = new Date(viewYear, viewMonth, d);
      const dateKey = formatDateKey(dateObj);
      const dayEntries = entriesByDate.get(dateKey) || [];
      const total = dayEntries.reduce((sum, e) => sum + e.hours, 0);
      const noteText = data.notes[dateKey]?.text || '';
      const hasNote = noteText.trim().length > 0;
      const isToday = dateKey === todayStr;
      const isExpanded = expandedDate === dateKey;

      const item = document.createElement('div');
      item.className = 'day-item';
      item.dataset.date = dateKey;
      if (total === 0) item.classList.add('empty');
      if (isToday) item.classList.add('today');
      if (isExpanded) item.classList.add('expanded');

      // Row
      const row = document.createElement('div');
      row.className = 'day-row';

      // Date column
      const dateCol = document.createElement('div');
      dateCol.className = 'day-date-col';
      dateCol.innerHTML = `<span class="day-date">${viewMonth + 1}月${d}日</span><span class="day-weekday">${isToday ? '今天' : WEEKDAYS[dateObj.getDay()]}</span>`;

      // Summary column
      const summary = document.createElement('div');
      summary.className = 'day-summary';

      const hoursEl = document.createElement('span');
      hoursEl.className = `day-hours${total === 0 ? ' zero' : ''}`;
      hoursEl.textContent = total > 0 ? formatHours(total) : '—';
      if (bumpDateKey === dateKey) {
        hoursEl.classList.add('bump');
        setTimeout(() => hoursEl.classList.remove('bump'), 180);
      }
      summary.appendChild(hoursEl);

      if (total > 0) {
        const catMap = new Map();
        for (const e of dayEntries) {
          catMap.set(e.categoryId, (catMap.get(e.categoryId) || 0) + e.hours);
        }
        const bar = document.createElement('div');
        bar.className = 'day-bar';
        for (const [catId, hrs] of catMap.entries()) {
          const cat = getCategoryById(catId) || { color: '#888888' };
          const seg = document.createElement('span');
          seg.className = 'day-bar-seg';
          seg.style.flex = String(hrs);
          seg.style.background = cat.color;
          bar.appendChild(seg);
        }
        summary.appendChild(bar);
      }

      const noteInd = document.createElement('span');
      noteInd.className = `note-indicator${hasNote ? ' has-note' : ''}`;
      noteInd.hidden = !hasNote;
      noteInd.title = '有备注';
      noteInd.innerHTML = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>';
      summary.appendChild(noteInd);

      // Action buttons (+0.5, +1)
      const actions = document.createElement('div');
      actions.className = 'day-actions';

      const btnHalf = document.createElement('button');
      btnHalf.type = 'button';
      btnHalf.className = 'add-btn';
      btnHalf.textContent = '+0.5';
      btnHalf.setAttribute('aria-label', `${viewMonth + 1}月${d}日加0.5小时`);
      btnHalf.addEventListener('click', (ev) => {
        ev.stopPropagation();
        addHours(dateKey, 0.5);
      });

      const btnOne = document.createElement('button');
      btnOne.type = 'button';
      btnOne.className = 'add-btn add-btn-primary';
      btnOne.textContent = '+1';
      btnOne.setAttribute('aria-label', `${viewMonth + 1}月${d}日加1小时`);
      btnOne.addEventListener('click', (ev) => {
        ev.stopPropagation();
        addHours(dateKey, 1);
      });

      actions.append(btnHalf, btnOne);

      row.append(dateCol, summary, actions);
      row.addEventListener('click', () => {
        expandedDate = expandedDate === dateKey ? null : dateKey;
        renderAll();
      });

      item.appendChild(row);

      // Expanded detail drawer
      if (isExpanded) {
        const detail = document.createElement('div');
        detail.className = 'day-detail';

        if (dayEntries.length > 0) {
          const chips = document.createElement('div');
          chips.className = 'entry-chips';
          for (const e of dayEntries) {
            const cat = getCategoryById(e.categoryId) || { name: '其他', color: '#888888' };
            const chip = document.createElement('span');
            chip.className = 'entry-chip';
            chip.innerHTML = `<span class="dot" style="background:${cat.color}"></span><span>${escapeHtml(cat.name)} ${formatHours(e.hours)}</span>`;

            const del = document.createElement('button');
            del.type = 'button';
            del.className = 'entry-chip-del';
            del.title = '删除此条';
            del.textContent = '×';
            del.addEventListener('click', () => deleteEntry(e.id));

            chip.appendChild(del);
            chips.appendChild(chip);
          }
          detail.appendChild(chips);
        }

        const textarea = document.createElement('textarea');
        textarea.className = 'note-input';
        textarea.rows = 1;
        textarea.placeholder = '备注...';
        textarea.value = noteText;

        const autoResize = () => {
          textarea.style.height = 'auto';
          textarea.style.height = `${Math.max(36, textarea.scrollHeight)}px`;
        };
        textarea.addEventListener('input', () => {
          autoResize();
          updateNote(dateKey, textarea.value);
        });
        detail.appendChild(textarea);

        item.appendChild(detail);
        requestAnimationFrame(autoResize);
      }

      frag.appendChild(item);
    }

    dayListEl.innerHTML = '';
    dayListEl.appendChild(frag);
  }

  function renderAll(bumpDateKey = null) {
    const entries = getActiveEntries();
    const byDate = getEntriesByDateMap();
    renderHeader(entries);
    renderStats(entries);
    renderCategories();
    renderDayList(byDate, bumpDateKey);
  }

  function escapeHtml(str) {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // Category Modal
  function renderColorPicker() {
    colorPickerEl.innerHTML = '';
    for (const color of PALETTE) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `color-swatch${color === selectedSwatchColor ? ' selected' : ''}`;
      btn.style.background = color;
      btn.addEventListener('click', () => {
        selectedSwatchColor = color;
        renderColorPicker();
      });
      colorPickerEl.appendChild(btn);
    }
  }

  function renderCatManageList() {
    catManageListEl.innerHTML = '';
    for (const cat of getActiveCategories()) {
      const li = document.createElement('li');
      li.className = 'cat-manage-item';
      li.innerHTML = `<span class="cat-manage-left"><span class="dot" style="background:${cat.color}"></span><span>${escapeHtml(cat.name)}</span></span>`;

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'cat-del-btn';
      delBtn.textContent = '删除';
      delBtn.addEventListener('click', () => deleteCategory(cat.id));

      li.appendChild(delBtn);
      catManageListEl.appendChild(li);
    }
  }

  function openCatModal() {
    renderColorPicker();
    renderCatManageList();
    catModal.hidden = false;
    newCatInput.focus();
  }

  // Sync Engine
  function updateSyncIndicator() {
    syncBtn.classList.toggle('syncing', syncState === 'syncing');

    if (syncConfig.mode === 'none') {
      syncDot.hidden = true;
      syncStatusText.textContent = '仅本地保存';
      syncNowBtn.hidden = true;
      return;
    }

    syncDot.hidden = false;
    syncDot.className = `sync-dot ${syncState === 'synced' ? 'synced' : syncState === 'error' ? 'error' : 'pending'}`;
    syncNowBtn.hidden = false;

    const modeLabel = syncConfig.mode === 'gist' ? 'GitHub Gist' : '局域网服务';
    if (syncState === 'syncing') {
      syncStatusText.textContent = `${modeLabel} · 同步中...`;
    } else if (syncState === 'synced') {
      const t = new Date(lastSyncTime);
      syncStatusText.textContent = `${modeLabel} · 已同步 ${pad(t.getHours())}:${pad(t.getMinutes())}`;
    } else if (syncState === 'error') {
      syncStatusText.textContent = `${modeLabel} · ${lastSyncError || '同步失败'}`;
    } else {
      syncStatusText.textContent = `${modeLabel} · 等待同步`;
    }
  }

  function scheduleSync() {
    if (syncConfig.mode === 'none') return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      performSync(true);
    }, 1500);
  }

  async function syncWithServer() {
    const base = (syncConfig.serverUrl || '').trim().replace(/\/$/, '');
    const url = `${base}/api/sync`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const remoteMerged = await res.json();
    data = mergeData(data, remoteMerged);
    saveData();
  }

  async function syncWithGist() {
    const token = (syncConfig.gistToken || '').trim();
    if (!token) throw new Error('请填写 Token');

    const headers = {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    };

    let gistId = (syncConfig.gistId || '').trim();

    // Auto-find existing gist if ID not set
    if (!gistId) {
      const listRes = await fetch('https://api.github.com/gists?per_page=100', { headers });
      if (!listRes.ok) {
        if (listRes.status === 401) throw new Error('Token 无效');
        throw new Error(`HTTP ${listRes.status}`);
      }
      const gists = await listRes.json();
      const found = gists.find((g) => g.files && g.files[GIST_FILENAME]);
      if (found) {
        gistId = found.id;
        syncConfig.gistId = gistId;
        saveSyncConfig();
        gistIdInput.value = gistId;
      }
    }

    if (!gistId) {
      // Create new private gist
      const createRes = await fetch('https://api.github.com/gists', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          description: 'Focus Log Sync Data',
          public: false,
          files: {
            [GIST_FILENAME]: { content: JSON.stringify(data, null, 2) },
          },
        }),
      });
      if (!createRes.ok) throw new Error(`创建失败 (${createRes.status})`);
      const created = await createRes.json();
      syncConfig.gistId = created.id;
      saveSyncConfig();
      gistIdInput.value = created.id;
      return;
    }

    // Fetch remote gist
    const getRes = await fetch(`https://api.github.com/gists/${gistId}`, { headers });
    if (!getRes.ok) {
      if (getRes.status === 401) throw new Error('Token 无效');
      if (getRes.status === 404) throw new Error('Gist 不存在');
      throw new Error(`读取失败 (${getRes.status})`);
    }
    const gist = await getRes.json();
    const file = gist.files && gist.files[GIST_FILENAME];
    let remoteRaw = '';
    if (file) {
      if (file.truncated && file.raw_url) {
        const rawRes = await fetch(file.raw_url);
        remoteRaw = await rawRes.text();
      } else {
        remoteRaw = file.content || '';
      }
    }

    let remoteData = null;
    if (remoteRaw) {
      try {
        remoteData = JSON.parse(remoteRaw);
      } catch (_) {}
    }

    const merged = mergeData(data, remoteData);
    const mergedStr = JSON.stringify(merged, null, 2);

    data = merged;
    saveData();

    // Push back if changed
    if (mergedStr !== remoteRaw) {
      const patchRes = await fetch(`https://api.github.com/gists/${gistId}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          files: {
            [GIST_FILENAME]: { content: mergedStr },
          },
        }),
      });
      if (!patchRes.ok) throw new Error(`写入失败 (${patchRes.status})`);
    }
  }

  async function performSync(silent = false) {
    if (syncConfig.mode === 'none') return;
    if (syncState === 'syncing') return;

    syncState = 'syncing';
    lastSyncError = '';
    updateSyncIndicator();

    try {
      if (syncConfig.mode === 'server') {
        await syncWithServer();
      } else if (syncConfig.mode === 'gist') {
        await syncWithGist();
      }
      syncState = 'synced';
      lastSyncTime = Date.now();
      activeCategoryId = ensureActiveCategory();
      renderAll();
      if (!silent) showToast('已同步');
    } catch (err) {
      syncState = 'error';
      lastSyncError = err.message || '网络错误';
      if (!silent) showToast(`同步失败：${lastSyncError}`);
    }
    updateSyncIndicator();
  }

  async function autoDetectLocalServer() {
    if (syncConfig.explicit) return;
    if (!location.protocol.startsWith('http')) return;
    const host = location.hostname;
    const isLocalHost =
      host === 'localhost' ||
      host === '127.0.0.1' ||
      /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(host);
    if (!isLocalHost) return;
    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 1500);
      const res = await fetch('/api/health', { signal: controller.signal });
      clearTimeout(t);
      if (res.ok) {
        const info = await res.json();
        if (info && info.ok) {
          syncConfig.mode = 'server';
          syncConfig.serverUrl = '';
          saveSyncConfig();
          updateSyncIndicator();
          performSync(true);
        }
      }
    } catch (_) {}
  }

  function renderSyncModalFields() {
    const mode = syncModeSelect.value;
    serverConfigEl.hidden = mode !== 'server';
    gistConfigEl.hidden = mode !== 'gist';
  }

  function openSyncModal() {
    syncModeSelect.value = syncConfig.mode || 'none';
    serverUrlInput.value = syncConfig.serverUrl || '';
    gistTokenInput.value = syncConfig.gistToken || '';
    gistIdInput.value = syncConfig.gistId || '';
    renderSyncModalFields();
    updateSyncIndicator();
    syncModal.hidden = false;
  }

  // Export / Import
  function exportJson() {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `focus-log-${todayKey()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function importJson(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const imported = JSON.parse(String(reader.result));
        if (!Array.isArray(imported.entries)) throw new Error();
        data = mergeData(data, imported);
        saveData();
        activeCategoryId = ensureActiveCategory();
        renderAll();
        showToast('已导入并合并');
        scheduleSync();
      } catch (_) {
        showToast('文件格式不正确');
      }
    };
    reader.readAsText(file);
  }

  // Event Bindings
  prevMonthBtn.addEventListener('click', () => {
    viewMonth -= 1;
    if (viewMonth < 0) {
      viewMonth = 11;
      viewYear -= 1;
    }
    expandedDate = null;
    renderAll();
  });

  nextMonthBtn.addEventListener('click', () => {
    const cur = new Date();
    if (viewYear === cur.getFullYear() && viewMonth === cur.getMonth()) return;
    viewMonth += 1;
    if (viewMonth > 11) {
      viewMonth = 0;
      viewYear += 1;
    }
    expandedDate = null;
    renderAll();
  });

  monthTitleBtn.addEventListener('click', () => {
    const cur = new Date();
    viewYear = cur.getFullYear();
    viewMonth = cur.getMonth();
    expandedDate = null;
    renderAll();
  });

  statsBtn.addEventListener('click', () => {
    ui.showStats = !ui.showStats;
    saveUiPrefs();
    renderStats(getActiveEntries());
  });

  syncBtn.addEventListener('click', openSyncModal);

  themeBtn.addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme');
    ui.theme = current === 'dark' ? 'light' : 'dark';
    saveUiPrefs();
    applyTheme();
  });

  manageCatBtn.addEventListener('click', openCatModal);

  addCatForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!newCatInput.value.trim()) return;
    addCategory(newCatInput.value, selectedSwatchColor);
    newCatInput.value = '';
    // Cycle next color for convenience
    const nextIdx = (PALETTE.indexOf(selectedSwatchColor) + 1) % PALETTE.length;
    selectedSwatchColor = PALETTE[nextIdx];
    renderColorPicker();
  });

  toastUndoBtn.addEventListener('click', () => {
    if (lastAddedEntryId) {
      deleteEntry(lastAddedEntryId);
      lastAddedEntryId = null;
      toastEl.hidden = true;
      showToast('已撤销');
    }
  });

  syncModeSelect.addEventListener('change', renderSyncModalFields);

  syncNowBtn.addEventListener('click', () => performSync(false));

  saveSyncBtn.addEventListener('click', async () => {
    syncConfig = {
      mode: syncModeSelect.value,
      serverUrl: serverUrlInput.value.trim(),
      gistToken: gistTokenInput.value.trim(),
      gistId: gistIdInput.value.trim(),
      explicit: true,
    };
    saveSyncConfig();
    updateSyncIndicator();
    if (syncConfig.mode !== 'none') {
      await performSync(false);
    } else {
      syncState = 'idle';
      updateSyncIndicator();
      showToast('已切换为仅本地');
    }
  });

  exportBtn.addEventListener('click', exportJson);
  importBtn.addEventListener('click', () => importFileInput.click());
  importFileInput.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) importJson(file);
    importFileInput.value = '';
  });

  // Modal close handlers
  document.querySelectorAll('.modal-close').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = $(btn.dataset.close);
      if (target) target.hidden = true;
    });
  });

  [catModal, syncModal].forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) backdrop.hidden = true;
    });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      catModal.hidden = true;
      syncModal.hidden = true;
      return;
    }
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.key >= '1' && e.key <= '9') {
      const idx = Number(e.key) - 1;
      const cats = getActiveCategories();
      if (cats[idx]) selectCategory(cats[idx].id);
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && syncConfig.mode !== 'none') {
      if (Date.now() - lastSyncTime > 10000) {
        performSync(true);
      }
    }
  });

  // Init
  applyTheme();
  renderAll();
  updateSyncIndicator();

  if (syncConfig.mode !== 'none') {
    performSync(true);
  } else {
    autoDetectLocalServer();
  }
})();
