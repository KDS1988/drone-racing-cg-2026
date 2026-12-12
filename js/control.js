/* =====================================================================
   Пульт управления графикой.
   - читает 4 листа Google Sheets (CSV-экспорт), разбирает их в таблицы
   - формирует данные титров, применяет ручные правки
   - отправляет состояние графике (сервер / BroadcastChannel)
   ===================================================================== */
(function () {
  'use strict';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  var U = CG.upperRu;

  /* =================================================================== */
  /* Хранилище настроек пульта                                           */
  /* =================================================================== */
  var LS_KEY = 'drone-cg-panel-v1';
  var DEFAULT_STORE = {
    config: clone(CG.DEFAULT_CONFIG),
    start: { tag: '', line1: CG.DEFAULT_CONFIG.eventTitle, line2: 'Личный и командный зачёт' },
    geo: { city: 'Город', date: 'Дата проведения' },
    profile: {
      one: { size: 'std', look: 'pro', latinMode: 'auto', latin: '', extra: '', tag: 'Профайл пилота', team: '', name: 'Имя ФАМИЛИЯ', photo: '', z: 100, x: 50, y: 20, plate1: CG.DEFAULT_CONFIG.eventTitle, plate2: 'Личный зачёт' },
      duo: { size: 'std', look: 'pro', extra1: '', extra2: '', tag: 'Команда', team: '', name1: 'Имя ФАМИЛИЯ', photo1: '', z1: 100, x1: 50, y1: 20, name2: 'Имя ФАМИЛИЯ', photo2: '', z2: 100, x2: 50, y2: 20, plate1: CG.DEFAULT_CONFIG.eventTitle, plate2: 'Командный зачёт' }
    },
    lowers: [
      { name: 'Имя ФАМИЛИЯ', role: 'Главный судья соревнований' },
      { name: 'Имя ФАМИЛИЯ', role: 'Представитель Федерации гонок дронов России' }
    ],
    tables: {},           // itemId → { title, subtitle, rpp, page, sort, hideEmpty, hiddenCols:{}, hiddenRows:{}, ovr:{rowId:{col:val}}, flip }
    titleOrder: {},
    hiddenTitles: {},
    selected: 'start',
    logos: { items: [], interval: 5, plate: 'white' }   // карусель логотипов (правый нижний угол)
  };
  var store;
  try { store = JSON.parse(localStorage.getItem(LS_KEY)) || {}; } catch (e) { store = {}; }
  store = Object.assign(clone(DEFAULT_STORE), store);
  var oldSheetsVersion = (store.config && store.config.sheetsVersion) || 0;
  store.config = Object.assign(clone(CG.DEFAULT_CONFIG), store.config || {});
  var previousBooks = ['1np8-5BWWoadGkBZ2pqfEHBzXOesoQN1hMA-1ylbv8Xo', '1XR4bUiHKdA0MMtmi-vHocZyL1uXBP6Ou66xEmqDhw2A'];
  var migrateBook = Number(oldSheetsVersion) < 4 && previousBooks.indexOf(store.config.sheetId) >= 0;
  if (migrateBook) {
    store.config.sheetId = CG.DEFAULT_CONFIG.sheetId;
    store.config.source = 'google';
    store.tables = {};
  }
  if (Number(oldSheetsVersion) < 3 || !Array.isArray(store.config.sheets)) {
    store.config.sheets = clone(CG.DEFAULT_CONFIG.sheets);
    store.tables = {};
  }
  store.config.sheetsVersion = CG.DEFAULT_CONFIG.sheetsVersion;
  function updateDefaultStart(start) {
    if (!start || !/^(?:первенство|чемпионат) россии по гонкам дронов$/i.test(start.line1)) return false;
    start.line1 = DEFAULT_STORE.start.line1;
    if (start.line2 === 'Юниоры · Юниорки · Личный и командный зачёт') {
      start.line2 = DEFAULT_STORE.start.line2;
      if (start.tag === 'Класс 75') start.tag = DEFAULT_STORE.start.tag;
    }
    return true;
  }
  var updatedStart = Number(oldSheetsVersion) < 4 && updateDefaultStart(store.start);
  CG.DEFAULT_CONFIG.sheets.forEach(function (d) {
    var saved = store.config.sheets.find(function (s) { return s.key === d.key; });
    if (!saved) store.config.sheets.push(clone(d));
    else if (migrateBook) saved.gid = d.gid;
  });
  function prepareProfiles(profile) {
    profile = profile || {};
    if (profile.one !== null) profile.one = Object.assign(clone(DEFAULT_STORE.profile.one), profile.one || {});
    if (profile.duo !== null) profile.duo = Object.assign(clone(DEFAULT_STORE.profile.duo), profile.duo || {});
    if (!profile.v) {
      profile.v = 2;
      if (profile.one) profile.one.look = 'pro';
      if (profile.duo) profile.duo.look = 'pro';
    }
    if (!Array.isArray(profile.copies)) profile.copies = [];
    return profile;
  }
  store.profile = prepareProfiles(store.profile);
  if (!store.collapsed) store.collapsed = {};
  if (!store.titleOrder || typeof store.titleOrder !== 'object' || Array.isArray(store.titleOrder)) store.titleOrder = {};
  if (!store.hiddenTitles || typeof store.hiddenTitles !== 'object' || Array.isArray(store.hiddenTitles)) store.hiddenTitles = {};
  if (!store.logos || !Array.isArray(store.logos.items)) store.logos = { items: [], interval: 5, plate: 'white' };
  store.director = Object.assign({ enabled: true, changeSeconds: 5 }, store.director || {});
  var saveTimer = null;
  function writeSettings(settings) {
    var saved = Object.assign({}, settings);
    if (saved.profileKey) delete saved.profile;
    localStorage.setItem(LS_KEY, JSON.stringify(saved));
  }
  function save() { clearTimeout(saveTimer); saveTimer = setTimeout(function () { try { writeSettings(store); } catch (e) {} }, 250); }
  if (migrateBook || updatedStart || oldSheetsVersion !== CG.DEFAULT_CONFIG.sheetsVersion) save();
  var cfg = store.config;
  if (!cfg.titleRanges || Array.isArray(cfg.titleRanges) || typeof cfg.titleRanges !== 'object') cfg.titleRanges = {};
  Object.keys(cfg.titleRanges).forEach(function (key) {
    var layout = cfg.titleRanges[key];
    if (!layout || !Array.isArray(layout.bindings) || !layout.bindings.every(function (b) { return b && typeof b.id === 'string'; })) {
      delete cfg.titleRanges[key];
    }
  });
  if (!cfg.fbUrl) cfg.fbUrl = CG.DEFAULT_CONFIG.fbUrl || '';
  // на GitHub Pages сервера нет — по умолчанию облачный режим
  if (!cfg.transport) cfg.transport = /github\.io$/.test(location.hostname) ? 'firebase' : 'auto';
  if (!cfg.room) {
    cfg.room = 'cg-' + Array.from(crypto.getRandomValues(new Uint8Array(16)), function (value) {
      return value.toString(16).padStart(2, '0');
    }).join('');
    save();
  }
  function useFirebase() { return cfg.transport === 'firebase' && CG.normFbUrl(cfg.fbUrl) && CG.normRoom(cfg.room); }
  function graphicsUrl() {
    var base = location.href.replace(/[?#].*$/, '').replace(/control\.html$/, '');
    if (useFirebase()) return base + '?fb=' + encodeURIComponent(CG.normFbUrl(cfg.fbUrl)) + '&room=' + encodeURIComponent(CG.normRoom(cfg.room));
    return base;
  }

  /* =================================================================== */
  /* Данные листов                                                       */
  /* =================================================================== */
  var DATA = {};  // key → { parsed, at, err, hash, busy, last }
  /** листы, которые показываются в пульте (включены в настройках; в демо — только те, для которых есть демо-файл) */
  function activeSheets() {
    if (cfg.source === 'raceApi') return [];
    return cfg.sheets.filter(function (s) {
      if (s.on === false || !CG.sheetCsvUrl(cfg, s)) return false;
      if (cfg.source === 'file' && OFFLINE.fileName && offlineCsv(s) == null) return false; // листа нет в файле — не показываем
      return true;
    });
  }
  function resetSheet(s) { DATA[s.key] = { parsed: null, at: 0, err: null, hash: '', busy: false, last: 0 }; }
  cfg.sheets.forEach(resetSheet);
  function sheetByKey(k) { return cfg.sheets.filter(function (s) { return s.key === k; })[0]; }
  function titleLayoutKey(book, gid) { return book + ':' + gid; }
  function titleLayout(book, gid, layouts) { return layouts[titleLayoutKey(book, gid)] || CG.defaultTitleLayout(book, gid); }
  function sheetSource(s) {
    if (!s || s.on === false || !CG.sheetCsvUrl(cfg, s) || cfg.source === 'raceApi') return '';
    if (cfg.source === 'file' && OFFLINE.fileName && offlineCsv(s) == null) return '';
    if (cfg.source !== 'google') return cfg.source + ':' + s.key;
    var key = titleLayoutKey(cfg.sheetId, s.gid), custom = cfg.titleRanges[key];
    return 'google:' + key + (custom ? ':' + hashStr(JSON.stringify(custom)) : '');
  }

  /* ---------- live API гонки: один JSON-снимок со всеми четырьмя пилотами ---------- */
  var RACE = { data: null, at: 0, err: null, busy: false, last: 0, hash: '' };
  var DIRECTOR = { eventUntil: 0 };
  function raceChanged() {
    renderList();
    refreshOnAir();
    updatePreview(false);
    if (String(store.selected || '').indexOf('race:') === 0 && !$('#editor').contains(document.activeElement)) renderEditor();
  }
  function raceRequest(url) {
    return fetch(url, { cache: 'no-store', headers: { Accept: 'application/json' } }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }
  function raceFingerprint(j) {
    // history может быть большим архивом и не влияет на live CG; сравниваем только текущий снимок.
    return JSON.stringify({ revision: j.revision, status: j.status, elapsedMs: j.elapsedMs, targets: j.targets,
      players: j.players, ranking: j.ranking, events: (j.events || []).slice(-12) });
  }
  function loadRace(force) {
    if (RACE.busy) return Promise.resolve();
    RACE.busy = true; RACE.last = Date.now();
    raceRequest(cfg.raceApiUrl || CG.DEFAULT_CONFIG.raceApiUrl).catch(function (e) {
      if (bus && bus.mode === 'server') return raceRequest('api/race');
      throw e;
    }).then(function (j) {
      if (!j || !Array.isArray(j.players)) throw new Error('API вернул неожиданный JSON: нет массива players');
      if (j.schemaVersion != null && j.schemaVersion !== 1) throw new Error('Неподдерживаемая версия API: ' + j.schemaVersion);
      if (j.status && ['ready', 'running', 'paused', 'finished'].indexOf(j.status) < 0) throw new Error('Неизвестный статус гонки: ' + j.status);
      RACE.err = null; RACE.at = Date.now();
      var hash = raceFingerprint(j);
      if (force || hash !== RACE.hash) {
        var previous = RACE.data;
        RACE.hash = hash; RACE.data = j;
        updateDirector(j, previous);
        raceChanged();
      }
    }).catch(function (e) {
      RACE.err = e && e.message ? e.message : String(e);
    }).then(function () { RACE.busy = false; renderStatus(); });
  }


  /* ---------- автоматический режиссёр: лидер, обгоны, победитель ---------- */
  function racePlayers(data) {
    var map = {};
    (data && data.players || []).forEach(function (p) { map[p.id] = p; });
    return map;
  }
  function raceOrder(data) {
    var map = racePlayers(data), ids = [];
    (data && data.ranking || []).forEach(function (id) { if (map[id] && ids.indexOf(id) < 0) ids.push(id); });
    (data && data.players || []).forEach(function (p) { if (ids.indexOf(p.id) < 0) ids.push(p.id); });
    return ids;
  }
  function progressSignature(player) {
    if (!player) return '';
    if (player.finished && player.finishMs != null) return 'F:' + player.finishMs;
    return [player.stage].concat(player.counts || []).join(':');
  }
  function findPositionChange(previous, current) {
    if (!previous || !current) return null;
    var oldOrder = raceOrder(previous), newOrder = raceOrder(current), oldPos = {};
    oldOrder.forEach(function (id, i) { oldPos[id] = i; });
    var nowPlayers = racePlayers(current);
    for (var i = 0; i < newOrder.length; i++) {
      var id = newOrder[i], from = oldPos[id];
      if (from == null || from <= i) continue;
      var p = nowPlayers[id], crossed = oldOrder.slice(i, from);
      var meaningful = crossed.every(function (otherId) {
        return progressSignature(p) !== progressSignature(nowPlayers[otherId]);
      });
      if (meaningful) return { player: p, from: from + 1, to: i + 1, isLeader: i === 0 };
    }
    return null;
  }
  function setDirectorLayer(mode, player, extra) {
    if (!player) { state.race = null; sendState('race'); return; }
    var d = {
      mode: mode, player: {
        id: player.id, name: player.name || 'Участник', color: player.color || 'blue',
        stage: player.stage, finished: !!player.finished, counts: player.counts || [],
        finishMs: player.finishMs, bestLapMs: player.bestLapMs
      },
      elapsedMs: RACE.data && RACE.data.elapsedMs,
      targets: RACE.data && RACE.data.targets || [10, 5, 3],
      status: RACE.data && RACE.data.status
    };
    Object.assign(d, extra || {});
    state.race = { key: 'auto-director', type: 'raceDirector', take: 1, data: d, label: 'Автоматический режиссёр', operator: operatorId };
    sendState('race');
  }
  function updateDirector(data, previous) {
    if (!store.director.enabled || cfg.source !== 'raceApi') {
      if (state.race) { state.race = null; sendState('race'); }
      DIRECTOR.eventUntil = 0; return;
    }
    var order = raceOrder(data), players = racePlayers(data), leader = players[order[0]];
    if (!leader || data.status === 'ready') {
      if (state.race) { state.race = null; sendState('race'); }
      DIRECTOR.eventUntil = 0; return;
    }
    if (data.status === 'finished') {
      setDirectorLayer('winner', leader);
      DIRECTOR.eventUntil = 0; return;
    }
    if (data.status === 'running' && previous && previous.status === 'running') {
      var change = findPositionChange(previous, data);
      if (change) {
        setDirectorLayer(change.isLeader ? 'newLeader' : 'position', change.player, {
          from: change.from, to: change.to, leaderName: leader.name || ''
        });
        DIRECTOR.eventUntil = Date.now() + Math.max(2, Math.min(15, +store.director.changeSeconds || 5)) * 1000;
        return;
      }
    }
    if (state.race && state.race.data && (state.race.data.mode === 'position' || state.race.data.mode === 'newLeader')) {
      if (Date.now() < DIRECTOR.eventUntil) return;
    }
    setDirectorLayer('leader', leader, { paused: data.status === 'paused' });
    DIRECTOR.eventUntil = 0;
  }
  function directorTick() {
    if (!store.director.enabled || cfg.source !== 'raceApi' || !RACE.data) return;
    var mode = state.race && state.race.data && state.race.data.mode;
    if ((mode === 'position' || mode === 'newLeader') && Date.now() >= DIRECTOR.eventUntil) {
      var order = raceOrder(RACE.data), p = racePlayers(RACE.data)[order[0]];
      if (RACE.data.status === 'finished') setDirectorLayer('winner', p);
      else if (p) setDirectorLayer('leader', p, { paused: RACE.data.status === 'paused' });
    }
  }
  function setDirectorEnabled(enabled) {
    store.director.enabled = !!enabled; save();
    if (store.director.enabled && RACE.data) updateDirector(RACE.data, null);
    else if (state.race && canRefreshLayer(state.race)) { state.race = null; sendState('race'); }
    renderDirectorStatus();
  }
  function renderDirectorStatus() {
    var b = $('#btnDirector');
    if (!b) return;
    var active = !!store.director.enabled && cfg.source === 'raceApi';
    b.textContent = active ? 'АВТОРЕЖИССЁР: ВКЛ' : 'АВТОРЕЖИССЁР: ВЫКЛ';
    b.className = active ? 'btn take' : 'btn';
    b.title = active ? 'Автоматический показ лидера и смены позиций включён' : 'Нажмите, чтобы включить автоматического режиссёра';
    b.disabled = cfg.source !== 'raceApi';
  }

  function hashStr(s) { var h = 0, i; for (i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return s.length + ':' + h; }

  function fetchText(url) {
    return fetch(url, { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.text();
    }).then(function (t) {
      if (/^\s*<(!doctype|html)/i.test(t)) throw new Error('нет доступа к таблице (откройте доступ по ссылке)');
      return t;
    });
  }

  /* ---------- офлайн-источник: выгрузка таблицы в .xlsx ---------- */
  var OFF_KEY = 'drone-cg-offline';
  var OFFLINE = { byName: {}, fileName: '', at: 0 };
  try { OFFLINE = JSON.parse(localStorage.getItem(OFF_KEY)) || OFFLINE; } catch (e) {}
  function offlineCsv(s) {
    var want = CG.low(s.name).replace(/\s+/g, ' ');
    for (var n in OFFLINE.byName) if (CG.low(n).replace(/\s+/g, ' ') === want) return OFFLINE.byName[n];
    return null;
  }
  function loadXlsxLib() {
    if (window.XLSX) return Promise.resolve();
    return new Promise(function (res, rej) {
      var sc = document.createElement('script'); sc.src = 'js/vendor/xlsx.full.min.js';
      sc.onload = res; sc.onerror = function () { rej(new Error('не удалось загрузить js/vendor/xlsx.full.min.js')); };
      document.head.appendChild(sc);
    });
  }
  function importXlsx(file) {
    return loadXlsxLib().then(function () { return file.arrayBuffer(); }).then(function (buf) {
      var wb = XLSX.read(buf, { type: 'array' }), byName = {}, n = 0;
      wb.SheetNames.forEach(function (name) {
        byName[name] = XLSX.utils.sheet_to_csv(wb.Sheets[name], { blankrows: true });
        n++;
      });
      OFFLINE = { byName: byName, fileName: file.name, at: Date.now() };
      try { localStorage.setItem(OFF_KEY, JSON.stringify(OFFLINE)); } catch (e) { toast('Файл загружен, но не сохранён в браузере (слишком большой) — после перезагрузки пульта загрузите его снова', true); }
      cfg.sheets.forEach(resetSheet);
      if (clearChangedSheetTitle()) { sendState('center'); setupFlip(); }
      renderList(); reloadAll();
      var found = cfg.sheets.filter(function (sh) { return sh.on !== false && offlineCsv(sh); }).length;
      toast('Загружен «' + file.name + '»: листов в файле ' + n + ', в пульте ' + found);
    });
  }

  function loadSheet(s) {
    var d = DATA[s.key];
    if (d.busy) return Promise.resolve();
    d.busy = true; d.last = Date.now();
    var sheetId = cfg.sheetId, gid = s.gid, source = cfg.source;
    var layout = source === 'google' ? titleLayout(sheetId, gid, cfg.titleRanges) : null;
    var url = CG.sheetCsvUrl(cfg, s);
    if (!url) { d.busy = false; return Promise.resolve(); }
    var p = cfg.source === 'file'
      ? (offlineCsv(s) != null ? Promise.resolve(offlineCsv(s)) : Promise.reject(new Error(OFFLINE.fileName ? 'нет листа «' + s.name + '» в файле' : 'загрузите файл .xlsx')))
      : fetchText(url).catch(function (e) {
      if (DATA[s.key] === d && cfg.source === 'google' && bus && bus.mode === 'server') {
        return fetchText('api/sheet?id=' + encodeURIComponent(sheetId) + '&gid=' + encodeURIComponent(gid));
      }
      throw e;
    });
    return p.then(function (txt) {
      if (DATA[s.key] !== d) return;
      var hsh = hashStr(txt);
      var changed = hsh !== d.hash;
      if (changed) {
        d.parsed = CG.parseSheet(CG.parseCSV(txt), s, source === 'google' ? sheetId : null, layout);
        d.hash = hsh;
      }
      d.err = null; d.at = Date.now();
      if (changed) onDataChanged(s.key);
    }).catch(function (e) {
      d.err = e.message || String(e);
    }).then(function () { d.busy = false; if (DATA[s.key] === d) renderStatus(); });
  }

  function hotSheets() {
    var hot = {};
    [state.center, state.bottom, state.corner].forEach(function (it) { if (it && it.sheet) hot[it.sheet] = 1; });
    var sel = itemById(store.selected); if (sel && sel.sheet) hot[sel.sheet] = 1;
    return hot;
  }
  function pollTick() {
    if (cfg.source === 'raceApi') {
      var raceIv = Math.max(500, Math.min(10000, +cfg.racePollMs || 1000));
      if (!RACE.busy && Date.now() - RACE.last >= raceIv) loadRace(false);
      directorTick();
      return;
    }
    var now = Date.now(), hot = hotSheets();
    activeSheets().forEach(function (s) {
      var d = DATA[s.key];
      var iv = (hot[s.key] ? cfg.pollActive : cfg.pollAll) * 1000;
      if (!d.busy && now - d.last >= iv) loadSheet(s);
    });
  }
  function reloadAll() {
    if (cfg.source === 'raceApi') { RACE.hash = ''; loadRace(true); return; }
    activeSheets().forEach(function (s) { DATA[s.key].hash = ''; loadSheet(s); });
  }

  /* =================================================================== */
  /* Каталог титров                                                      */
  /* =================================================================== */
  /** «Класс 330 · Личный зачёт · Юниоры» — берётся из самого листа (строка «КЛАСС 330 ЛИЧНЫЙ ЗАЧЁТ») */
  function sheetSubtitle(s) {
    var p = DATA[s.key] && DATA[s.key].parsed;
    return [(p && p.cls) || s.cls, (p && p.comp) || s.comp, (p && p.category) || s.cat].filter(Boolean).join(' · ');
  }
  /** «330 ЛЗ М» */
  function sheetShort(s) { var p = DATA[s.key] && DATA[s.key].parsed; return (p && p.short) || s.name; }
  function sheetGroupTitle(s) {
    var p = DATA[s.key] && DATA[s.key].parsed;
    return sheetShort(s) + ' · ' + ((p && p.comp) || s.comp) + ' · ' + ((p && p.category) || s.cat);
  }
  function pilotsIn(b) { return b.rows.filter(function (r) { return r.pilotsRaw.length; }).length; }
  function headerCell(b) {
    var column = '';
    for (var n = b.col + 1; n > 0; n = Math.floor((n - 1) / 26)) {
      column = String.fromCharCode(65 + (n - 1) % 26) + column;
    }
    return column + (b.row + 1);
  }
  function profileLabel(type, data) {
    function pilotName(name) { return name && name.trim() !== 'Имя ФАМИЛИЯ' ? name.trim() : ''; }
    if (type === 'pilot') return pilotName(data.name) || 'Профайл пилота';
    return (data.team || '').trim() || [pilotName(data.name1), pilotName(data.name2)].filter(Boolean).join(' / ') || 'Профайл команды';
  }
  function catalog() {
    var showEmpty = cfg.hideEmptyTitles === false;
    var items = [
      { id: 'start', type: 'start', layer: 'center', label: 'Стартовый титр', group: 'common' },
      { id: 'geo', type: 'geo', layer: 'bottom', label: 'Геотитр', group: 'common' },
      { id: 'logos', type: 'logos', layer: 'corner', label: 'Карусель логотипов', group: 'common', count: (store.logos.items || []).length }
    ];
    var names = {};
    profileEntries().forEach(function (profile) {
      if (!profile.data) return;
      var label = profileLabel(profile.type, profile.data), key = profile.type + ':' + label;
      names[key] = (names[key] || 0) + 1;
      items.push({ id: profile.id, type: profile.type, layer: 'center', group: 'profiles', profile: profile.data,
        label: label + (names[key] > 1 ? ' (' + names[key] + ')' : '') });
    });
    store.lowers.forEach(function (l, i) {
      items.push({ id: 'lower:' + i, type: 'lower', layer: 'bottom', label: 'Подпись: ' + (l.name || '—'), group: 'lowers', idx: i });
    });
    if (cfg.source === 'raceApi' && CG.RACE) items = items.concat(CG.RACE.catalog(RACE.data));
    activeSheets().forEach(function (s) {
      var p = DATA[s.key].parsed;
      if (!p) return;
      if (p.quali && (showEmpty || p.quali.items.length)) {
        items.push({ id: 'q:' + s.key, type: 'table', layer: 'center', sheet: s.key, kind: 'quali', label: 'Общая таблица', group: s.key,
          count: p.quali.items.length });
      }
      var blocks = showEmpty ? p.blocks : p.blocks.filter(pilotsIn);
      blocks.forEach(function (b) {
        var label = b.binding ? b.label : CG.cap(b.label.toLowerCase()).replace(/группа/g, 'Группа').replace(/итог/, 'Итог');
        if (blocks.some(function (other) { return other !== b && other.label === b.label; })) label += ' (' + headerCell(b) + ')';
        items.push({ id: 'b:' + s.key + ':' + b.id, type: 'table', layer: 'center', sheet: s.key, kind: 'block', blockId: b.id,
          label: label, group: s.key, count: pilotsIn(b) });
      });
    });
    return items;
  }
  function menuGroupKey(group) {
    var sheet = sheetByKey(group);
    if (!sheet) return group;
    return cfg.source === 'google' ? group + ':google:' + titleLayoutKey(cfg.sheetId, sheet.gid) : group + ':' + cfg.source;
  }
  function menuTitleKey(id) {
    var table = /^[qb]:(\w+)/.exec(id || '');
    return table ? menuGroupKey(table[1]) + ':' + id : id;
  }
  function isTitleHidden(id) { return Object.prototype.hasOwnProperty.call(store.hiddenTitles, menuTitleKey(id)); }
  var ITEMS = [];
  function itemById(id) {
    if (isTitleHidden(id)) return null;
    for (var i = 0; i < ITEMS.length; i++) if (ITEMS[i].id === id) return ITEMS[i];
    // элемент блока может появиться позже (данные не загружены)
    var m = /^([qb]):(\w+)(?::(.*))?$/.exec(id || '');
    if (m) return { id: id, type: 'table', layer: 'center', sheet: m[2], kind: m[1] === 'q' ? 'quali' : 'block', blockId: m[3], label: id, group: m[2] };
    return null;
  }

  /* =================================================================== */
  /* Таблицы: построение данных для графики                              */
  /* =================================================================== */
  function tcfg(id) {
    if (!store.tables[id]) store.tables[id] = {};
    var t = store.tables[id];
    if (t.hiddenCols == null) t.hiddenCols = null; // null = по умолчанию
    t.hiddenRows = t.hiddenRows || {};
    t.ovr = t.ovr || {};
    if (t.hideEmpty == null) t.hideEmpty = true;
    if (t.page == null) t.page = 0;
    if (t.sort == null) t.sort = '';
    return t;
  }

  /** «сырой» вид таблицы: все колонки, все строки, значения из листа */
  function rawTable(item) {
    if (item.kind === 'race' && CG.RACE) return CG.RACE.table(RACE.data, item.id);
    var s = sheetByKey(item.sheet), p = DATA[item.sheet] && DATA[item.sheet].parsed;
    if (!s || !p) return null;
    var known = p.known, team = p.mode === 'team';
    if (item.kind === 'quali') {
      if (p.quali) team = p.quali.team;
      var has = (p.quali && p.quali.has) || {};
      var cols = [{ key: 'idx', label: '№', role: 'idx' }];
      if (has.rating != null) cols.push({ key: 'rating', label: 'Рейтинг региона', role: 'rating' });
      cols.push({ key: 'pilot', label: team ? 'Пилоты' : 'Пилот', role: 'pilot' });
      if (has.region != null) cols.push({ key: 'region', label: 'Регион', role: 'region' });
      if (has.okrug != null) cols.push({ key: 'okrug', label: 'Округ', role: 'okrug' });
      if (team && has.laps != null) cols.push({ key: 'laps', label: 'Круги квал.', role: 'laps' });
      if (has.time != null) cols.push({ key: 'time', label: 'Время квал.', role: 'time' });
      if (team && has.teamTime != null) cols.push({ key: 'teamTime', label: 'Время команды', role: 'time' });
      if (has.placeQ != null) cols.push({ key: 'placeQ', label: 'Место квал.', role: 'place2' });
      if (has.placeG != null) cols.push({ key: 'placeG', label: 'Место групп.', role: 'place2' });
      if (has.penalty != null) cols.push({ key: 'penalty', label: 'Штраф', role: 'score' });
      if (has.grade != null) cols.push({ key: 'grade', label: 'Разряд', role: 'num' });
      var rows = (p.quali ? p.quali.items : []).map(function (it) {
        return { id: it.rowId, cells: {
          idx: it.idx, rating: it.rating, pilot: it.pilotsRaw.map(function (x) { return CG.formatName(x, known); }).join(' | '),
          region: it.region, okrug: it.okrug, laps: it.laps, time: it.time, teamTime: it.teamTime,
          placeQ: it.placeQ, placeG: it.placeG, penalty: it.penalty, grade: it.grade } };
      });
      return { columns: cols, rows: rows, title: 'Общая таблица', defaultHidden: {}, team: team };
    }
    var b = p.blocks.filter(function (x) { return x.id === item.blockId; })[0];
    if (!b) return null;
    if (b.binding) team = b.team;
    var defHidden = {};
    var bcols = b.columns.map(function (c) {
      var label = c.role === 'pilot' ? (team ? 'Пилоты' : 'Пилот') : CG.cap(c.label);
      if (c.role === 'channel' && !(team && b.stage === 'Финал')) defHidden[c.key] = 1;
      return { key: c.key, label: label, role: c.role };
    });
    var pilotKey = (bcols.filter(function (c) { return c.role === 'pilot'; })[0] || {}).key;
    var brows = b.rows.map(function (r) {
      var cells = Object.assign({}, r.cells);
      if (pilotKey) cells[pilotKey] = r.pilotsRaw.map(function (x) { return CG.formatName(x, known); }).join(' | ');
      return { id: r.rowId, cells: cells, hasPilot: r.pilotsRaw.length > 0 };
    });
    return { columns: bcols, rows: brows, title: b.label, defaultHidden: defHidden, team: team, block: b };
  }

  var ZERO_RE = /^0+([.,:]0+)*$/;
  function displayVal(col, v) {
    v = v == null ? '' : String(v).trim();
    if (col.role !== 'pilot' && v.indexOf(' | ') >= 0) {   // значения двух пилотов команды
      var parts = v.split(' | ').map(function (x) { var d = displayVal(col, x); return d; });
      return parts.some(Boolean) ? parts.map(function (x) { return x || '—'; }).join(' | ') : '';
    }
    if (CG.isPlaceholder(v)) return '';
    if ((col.role === 'time' || col.role === 'total' || col.role === 'laps' || col.role === 'score') && ZERO_RE.test(v)) return '';
    return v;
  }
  function sortVal(v) {
    v = String(v == null ? '' : v).trim().replace(',', '.');
    if (!v) return Infinity;
    var m = /^(\d+):(\d+(?:\.\d+)?)$/.exec(v);
    if (m) return (+m[1]) * 60 + (+m[2]);
    var n = parseFloat(v);
    return isNaN(n) ? v : n;
  }

  /** данные для графики (с правками, скрытием, сортировкой, страницами) */
  function tablePayload(item) {
    var raw = rawTable(item), t = tcfg(item.id), s = sheetByKey(item.sheet);
    if (!raw || (!s && item.kind !== 'race')) return null;
    var hiddenCols = t.hiddenCols || raw.defaultHidden;
    var pilotKey = (raw.columns.filter(function (c) { return c.role === 'pilot'; })[0] || {}).key;
    var placeKeys = raw.columns.filter(function (c) { return CG.low(c.label) === 'место'; }).map(function (c) { return c.key; });
    var rows = raw.rows.map(function (r) {
      var cells = Object.assign({}, r.cells), o = t.ovr[r.id] || {};
      // «х», ошибки и нулевые заготовки формул («0», «0,00») в эфир не выводим
      raw.columns.forEach(function (c) { if (!Object.prototype.hasOwnProperty.call(o, c.key)) cells[c.key] = displayVal(c, cells[c.key]); });
      Object.keys(o).forEach(function (k) { cells[k] = o[k]; });
      return { id: r.id, cells: cells, hasPilot: r.hasPilot !== false || !!(o[pilotKey]) };
    }).filter(function (r) {
      if (t.hiddenRows[r.id]) return false;
      if (t.hideEmpty && !(r.cells[pilotKey] || '').trim()) return false;
      return true;
    });
    // пустые колонки (ни одного значения) скрываем, пилот остаётся всегда
    var cols = raw.columns.filter(function (c) {
      if (hiddenCols[c.key]) return false;
      if (t.hideEmptyCols === false || c.role === 'pilot') return true;
      return rows.some(function (r) { return String(r.cells[c.key] == null ? '' : r.cells[c.key]).trim() !== ''; });
    });
    if (t.sort) {
      rows = rows.map(function (r, i) { return { r: r, i: i }; }).sort(function (a, b) {
        var x = sortVal(a.r.cells[t.sort]), y = sortVal(b.r.cells[t.sort]);
        if (typeof x === 'number' && typeof y === 'number') return (x - y) || (a.i - b.i);
        return String(x).localeCompare(String(y), 'ru') || (a.i - b.i);
      }).map(function (o) { return o.r; });
    }
    if (item.kind === 'block' && placeKeys.length) {
      var pk = placeKeys[placeKeys.length - 1];
      rows.forEach(function (r) { var v = parseInt(r.cells[pk], 10); if (v >= 1 && v <= 3) r.hl = v; });
    }
    var rpp = Math.max(1, +t.rpp || (item.kind === 'quali' ? 16 : 24));
    var pages = Math.max(1, Math.ceil(rows.length / rpp));
    var page = Math.min(Math.max(0, t.page || 0), pages - 1);
    var pageRows = rows.slice(page * rpp, page * rpp + rpp).map(function (r) {
      var cells = {}; cols.forEach(function (c) { cells[c.key] = r.cells[c.key] == null ? '' : r.cells[c.key]; });
      return { id: r.id, cells: cells, hl: r.hl || 0 };
    });
    return {
      title: t.title != null && t.title !== '' ? t.title : (item.kind === 'race' || (raw.block && raw.block.binding) ?
        raw.title : CG.cap(raw.title.toLowerCase())),
      subtitle: t.subtitle != null && t.subtitle !== '' ? t.subtitle : (s ? sheetSubtitle(s) : (raw.subtitle || '')),
      team: raw.team, columns: cols, rows: pageRows, page: page, pages: pages,
      pos: { h: t.posH || 'c', v: t.posV || 'c', scale: +t.scale || 100 }
    };
  }

  function payloadFor(item) {
    if (!item) return null;
    if (item.type === 'start') return clone(store.start);
    if (item.type === 'geo') return clone(store.geo);
    if (item.profile) return clone(item.profile);
    if (item.type === 'lower') return clone(store.lowers[item.idx] || {});
    if (item.type === 'logos') return { items: (store.logos.items || []).map(function (l) { return { src: l.src, scale: (l.scale || 100) / 100 }; }), interval: +store.logos.interval || 5, plate: store.logos.plate || 'white' };
    if (item.type === 'table') return tablePayload(item);
    return null;
  }

  /* =================================================================== */
  /* Состояние эфира                                                     */
  /* =================================================================== */
  var state = { center: null, bottom: null, corner: null, race: null };
  var takeN = Date.now() * 1000 + Math.floor(Math.random() * 1000);
  var bus = null, sendTimer = null, operatorId = newProfileId(), dirtyLayers = {};
  var broadcast = Promise.resolve();
  try {
    operatorId = sessionStorage.getItem('drone-cg-operator') || operatorId;
    sessionStorage.setItem('drone-cg-operator', operatorId);
  } catch (e) {}

  function makeLayerItem(item) {
    var data = payloadFor(item);
    if (!data) return null;
    var layer = { key: item.id, type: item.type, take: takeN++, data: data, sheet: item.sheet || null, label: itemLabel(item) };
    if (bus && bus.mode === 'firebase') layer.operator = operatorId;
    if (item.sheet) layer.sheetSource = sheetSource(sheetByKey(item.sheet));
    return layer;
  }
  function itemLabel(item) {
    if (!item) return '';
    if (item.type === 'table') { var s = sheetByKey(item.sheet); return (s ? sheetShort(s) + ' · ' : '') + item.label; }
    return item.label;
  }
  function sendState() {
    Array.prototype.forEach.call(arguments, function (layer) { dirtyLayers[layer] = true; });
    clearTimeout(sendTimer);
    sendTimer = setTimeout(function () {
      if (!bus) return;
      var update = { rev: Date.now(), ver: CG.VERSION };
      if (bus.mode === 'firebase') {
        update.rev = takeN++;
        Object.keys(dirtyLayers).forEach(function (layer) {
          update[layer] = state[layer] ? Object.assign({}, state[layer]) : null;
        });
        broadcast = broadcast.then(function () { return bus.send(update, true); });
      } else bus.send(Object.assign(update, state));
      dirtyLayers = {};
    }, 30);
    renderOnAir();
  }
  function take(id) {
    var item = itemById(id);
    if (!item) return;
    var li = makeLayerItem(item);
    if (!li) { toast('Нет данных для «' + item.label + '»', true); return; }
    state[item.layer] = li;
    sendState(item.layer); renderList(); setupFlip();
  }
  function out(layer) { state[layer] = null; sendState(layer); renderList(); setupFlip(); }
  function isOnAir(id) {
    return ['center', 'bottom', 'corner'].some(function (layer) {
      var active = state[layer];
      return active && active.key === id && (!/^lower:/.test(id) || canRefreshLayer(active));
    });
  }
  function toggle(id) { var it = itemById(id); if (!it) return; if (isOnAir(id)) out(it.layer); else take(id); }

  function clearChangedSheetTitle() {
    var current = state.center;
    if (!current || !current.sheet || !canRefreshLayer(current)) return false;
    var source = sheetSource(sheetByKey(current.sheet));
    if (source && current.sheetSource === source) return false;
    state.center = null;
    return true;
  }

  /** пересчитать данные титров в эфире (после правки / обновления таблицы) */
  function canRefreshLayer(layer) {
    return !bus || bus.mode !== 'firebase' || layer.operator === operatorId;
  }
  function refreshOnAir(sharedProfileId) {
    var changed = [];
    ['center', 'bottom', 'corner'].forEach(function (L) {
      var cur = state[L];
      if (!cur || (!canRefreshLayer(cur) && cur.key !== sharedProfileId)) return;
      if (isTitleHidden(cur.key) ||
          (cur.sheet && DATA[cur.sheet] && DATA[cur.sheet].parsed && !ITEMS.some(function (item) { return item.id === cur.key; }))) {
        state[L] = null; changed.push(L); setupFlip(); return;
      }
      var item = itemById(cur.key); if (!item) return;
      var d = payloadFor(item); if (!d) return;
      var label = itemLabel(item);
      if (JSON.stringify(d) !== JSON.stringify(cur.data) || cur.label !== label) { cur.data = d; cur.label = label; changed.push(L); }
    });
    if (changed.length) sendState.apply(null, changed);
  }

  /* автолистание страниц таблицы в эфире */
  var flipTimer = null;
  function setupFlip() {
    clearInterval(flipTimer); flipTimer = null;
    var c = state.center; if (!c || c.type !== 'table' || !canRefreshLayer(c)) return;
    var t = tcfg(c.key), sec = +t.flip || 0;
    if (!sec || (c.data && c.data.pages < 2)) return;
    flipTimer = setInterval(function () {
      var cur = state.center; if (!cur || cur.type !== 'table') return;
      var tt = tcfg(cur.key); tt.page = ((cur.data.page || 0) + 1) % cur.data.pages; save();
      refreshOnAir(); updatePreview(); if (store.selected === cur.key) renderEditor();
    }, Math.max(3, sec) * 1000);
  }

  /* =================================================================== */
  /* Превью                                                              */
  /* =================================================================== */
  var pvwFrame = $('#pvwFrame'), pvwReady = false, pvwTake = 1000000;
  pvwFrame.addEventListener('load', function () { pvwReady = true; updatePreview(true); });
  function updatePreview(retake) {
    var item = itemById(store.selected);
    $('#pvwName').textContent = item ? itemLabel(item) : '—';
    if (!pvwReady || !pvwFrame.contentWindow || !pvwFrame.contentWindow.__cgApply) return;
    var st = { center: null, bottom: null, corner: null, race: state.race };
    if (item) {
      var d = payloadFor(item);
      if (d) {
        if (retake) pvwTake++;
        st[item.layer] = { key: item.id, type: item.type, take: pvwTake, data: d };
      }
    }
    pvwFrame.contentWindow.__cgApply(st);
  }

  /* =================================================================== */
  /* Рендер: статус                                                      */
  /* =================================================================== */
  function renderStatus() {
    renderDirectorStatus();
    if (cfg.source === 'raceApi') {
      var rp = $('#pData');
      if (RACE.err) { rp.className = 'pill bad'; rp.textContent = 'ДАННЫЕ: API · ОШИБКА'; rp.title = RACE.err; }
      else if (RACE.data) { rp.className = 'pill ok'; rp.textContent = 'ДАННЫЕ: API · ' + new Date(RACE.at).toLocaleTimeString('ru-RU'); rp.title = 'revision: ' + RACE.data.revision + ' · статус: ' + RACE.data.status; }
      else { rp.className = 'pill warn'; rp.textContent = 'ДАННЫЕ: ОЖИДАНИЕ API…'; rp.title = cfg.raceApiUrl || ''; }
      $('#pDemo').hidden = true;
      return;
    }
    var errs = [], newest = 0, loaded = 0;
    activeSheets().forEach(function (s) {
      var d = DATA[s.key];
      if (d.err) errs.push(s.name + ': ' + d.err);
      if (d.parsed) {
        loaded++;
        d.parsed.bindingErrors.forEach(function (message) { errs.push(s.name + ': ' + message); });
      }
      newest = Math.max(newest, d.at);
    });
    var p = $('#pData');
    if (errs.length) { p.className = 'pill bad'; p.textContent = 'ДАННЫЕ: ОШИБКА'; p.title = errs.join('\n'); }
    else if (loaded) {
      p.className = 'pill ok';
      p.textContent = cfg.source === 'file'
        ? 'ДАННЫЕ: ФАЙЛ · ' + (OFFLINE.fileName || '—') + ' · ' + (OFFLINE.at ? new Date(OFFLINE.at).toLocaleTimeString('ru-RU') : '')
        : 'ДАННЫЕ: ' + (cfg.source === 'demo' ? 'ДЕМО' : 'GOOGLE') + ' · ' + new Date(newest).toLocaleTimeString('ru-RU');
      p.title = 'Листов загружено: ' + loaded;
    } else { p.className = 'pill warn'; p.textContent = 'ДАННЫЕ: ЗАГРУЗКА…'; }
    $('#pDemo').hidden = cfg.source !== 'demo';
    $$('.grp h4 .st').forEach(function (el) {
      var d = DATA[el.dataset.k]; if (!d) return;
      var error = d.err || (d.parsed && d.parsed.bindingErrors.join('\n'));
      el.textContent = error ? '⚠ ошибка' : (d.at ? new Date(d.at).toLocaleTimeString('ru-RU') : '…');
      el.title = error || '';
    });
  }
  function syncStatus(mode, ok) {
    var p = $('#pSync');
    if (mode === 'server') { p.className = 'pill ' + (ok ? 'ok' : 'bad'); p.textContent = ok ? 'СВЯЗЬ: СЕРВЕР' : 'СВЯЗЬ: НЕТ СЕРВЕРА'; p.title = 'Пульт и графика синхронизируются через server.js'; }
    else if (mode === 'firebase') { p.className = 'pill ' + (ok ? 'ok' : 'bad'); p.textContent = ok ? 'СВЯЗЬ: FIREBASE' : 'СВЯЗЬ: FIREBASE ✕'; p.title = ok ? 'Облачная синхронизация, комната ' + cfg.room : ('Нет связи с Firebase' + (arguments[2] ? ': ' + arguments[2] : '')); }
    else { p.className = 'pill warn'; p.textContent = 'СВЯЗЬ: ЛОКАЛЬНО'; p.title = 'Без сервера: графика обновляется только в этом же браузере. Для vMix запустите node server.js'; }
  }

  /* =================================================================== */
  /* Рендер: список титров                                               */
  /* =================================================================== */
  function groupTitles(group, items) {
    var remaining = new Map(items.filter(function (item) { return item.group === group; }).map(function (item) { return [item.id, item]; }));
    var ordered = [];
    var order = group === 'profiles' && roomProfiles ? roomProfiles.view().order : store.titleOrder[menuGroupKey(group)];
    if (Array.isArray(order)) order.forEach(function (id) {
      if (remaining.has(id)) { ordered.push(remaining.get(id)); remaining.delete(id); }
    });
    return ordered.concat(Array.from(remaining.values()));
  }
  function moveTitle(item, step) {
    var visible = groupTitles(item.group, ITEMS);
    var index = visible.indexOf(item);
    var neighbour = visible[index + step];
    if (!neighbour) return;
    var nextId = item.id;
    if (item.type === 'lower') {
      moveLower(item.idx, neighbour.idx);
      nextId = 'lower:' + neighbour.idx;
    } else {
      var key = menuGroupKey(item.group);
      var savedOrder = item.group === 'profiles' && roomProfiles ? roomProfiles.view().order : store.titleOrder[key];
      var order = Array.isArray(savedOrder) ? savedOrder.slice() : [];
      catalog().forEach(function (entry) {
        if (entry.group === item.group && order.indexOf(entry.id) < 0) order.push(entry.id);
      });
      var current = order.indexOf(item.id), target = order.indexOf(neighbour.id);
      order[current] = neighbour.id;
      order[target] = item.id;
      if (item.group === 'profiles' && roomProfiles) roomProfiles.queue({ order: order });
      else store.titleOrder[key] = order;
      save(); renderList();
    }
    var row = $('.item[data-id="' + CSS.escape(nextId) + '"]', $('#list'));
    if (!row) return;
    var button = $('[data-move-title="' + step + '"]:not(:disabled)', row) || $('[data-move-title]:not(:disabled)', row);
    if (button) button.focus({ preventScroll: true });
  }
  function removeTitle(item) {
    var air = isOnAir(item.id);
    var profile = item.group === 'profiles';
    var permanent = profile || item.type === 'lower';
    var action = permanent ? 'Удалить' : 'Убрать из меню';
    if ((permanent || air) && !confirm(action + ' «' + item.label + '»?' + (air ? ' Титр будет снят с эфира.' : ''))) return;
    if (item.type === 'lower') { removeLower(item.idx); return; }
    var visible = groupTitles(item.group, ITEMS), index = visible.indexOf(item);
    var next = visible[index + 1] || visible[index - 1] || ITEMS.find(function (entry) { return entry.id !== item.id; });
    if (profile) {
      removeProfile(item.id);
    } else {
      store.hiddenTitles[menuTitleKey(item.id)] = itemLabel(item);
    }
    if (air) { state[item.layer] = null; sendState(item.layer); setupFlip(); }
    if (store.selected === item.id) select(next ? next.id : '');
    else { save(); renderList(); }
  }
  function renderList() {
    var allItems = catalog();
    ITEMS = allItems.filter(function (item) { return !isTitleHidden(item.id); });
    var html = '';
    var groups = [{ k: 'common', t: 'Общие' }, { k: 'profiles', t: 'Профайлы' }, { k: 'lowers', t: 'Нижние подписи' }].concat(
      cfg.source === 'raceApi' ? [{ k: 'race', t: 'Живая гонка' }] : activeSheets().map(function (s) {
        return { k: s.key, t: sheetGroupTitle(s), sheet: true };
      })
    );
    groups.forEach(function (g) {
      var its = groupTitles(g.k, ITEMS);
      var collapsed = !!store.collapsed[g.k];
      var hasAir = its.some(function (i) { return isOnAir(i.id); });
      html += '<div class="grp' + (collapsed ? ' collapsed' : '') + '"><h4 data-grp="' + g.k + '"><i class="tw">' + (collapsed ? '▸' : '▾') + '</i>' +
        esc(g.t) + (hasAir ? ' <b class="airdot">●</b>' : '') + (g.sheet ? '<span class="st" data-k="' + g.k + '">…</span>' : '') + '</h4>';
      if (collapsed) { html += '</div>'; return; }
      if (g.k === 'profiles') html += profileMenu();
      if (g.k === 'lowers' && !its.length) html += '<div class="hint">Добавьте подписи в редакторе</div>';
      if (!its.length && allItems.some(function (item) { return item.group === g.k; })) {
        html += '<div class="hint">Титры скрыты. Их можно вернуть в настройках.</div>';
      } else if (g.sheet && !its.length) {
        var emptyHint = cfg.hideEmptyTitles === false ? 'Нет распознанных таблиц' : 'Пока нет заполненных таблиц';
        html += '<div class="hint">' + (DATA[g.k].parsed ? emptyHint : 'загрузка…') + '</div>';
      }
      its.forEach(function (it, index) {
        var air = isOnAir(it.id);
        var removal = g.k === 'profiles' || g.k === 'lowers' ? 'Удалить' : 'Убрать из меню';
        html += '<div class="item' + (store.selected === it.id ? ' sel' : '') + (air ? ' air' : '') + '" data-id="' + esc(it.id) + '">' +
          '<span class="nm" title="' + esc(it.label) + '">' + esc(it.label) + '</span>' +
          (it.count != null ? '<span class="cnt">' + it.count + '</span>' : '') +
          '<div class="title-actions">' +
          '<button class="btn" type="button" data-move-title="-1" aria-label="Переместить выше: ' + esc(it.label) + '" title="Выше"' + (index === 0 ? ' disabled' : '') + '>↑</button>' +
          '<button class="btn" type="button" data-move-title="1" aria-label="Переместить ниже: ' + esc(it.label) + '" title="Ниже"' + (index === its.length - 1 ? ' disabled' : '') + '>↓</button>' +
          '<button class="btn" type="button" data-remove-title aria-label="' + removal + ': ' + esc(it.label) + '" title="' + removal + '">×</button></div>' +
          '<button class="btn" type="button" data-toggle="' + esc(it.id) + '">' + (air ? 'OUT' : 'IN') + '</button></div>';
      });
      if (g.k === 'lowers') html += '<div class="item" data-id="lowers-edit"><span class="nm" style="color:var(--blue)">✎ Редактировать список подписей</span></div>';
      html += '</div>';
    });
    $('#list').innerHTML = html;
    renderStatus();
  }
  $('#list').addEventListener('click', function (e) {
    var gh = e.target.closest('[data-grp]');
    if (gh) { var k = gh.dataset.grp; store.collapsed[k] = !store.collapsed[k]; save(); renderList(); return; }
    var add = e.target.closest('[data-add-profile]');
    if (add) { addProfile(add.dataset.addProfile); return; }
    if (e.target.closest('[data-import-room-profiles]')) { importRoomProfiles(); return; }
    var tg = e.target.closest('[data-toggle]');
    if (tg) { e.stopPropagation(); toggle(tg.dataset.toggle); return; }
    var it = e.target.closest('.item'); if (!it) return;
    var id = it.dataset.id;
    var move = e.target.closest('[data-move-title]');
    if (move) { moveTitle(itemById(id), Number(move.dataset.moveTitle)); return; }
    if (e.target.closest('[data-remove-title]')) { removeTitle(itemById(id)); return; }
    if (id === 'lowers-edit') id = store.lowers.length ? 'lower:0' : 'lowers';
    select(id);
  });

  function select(id) {
    store.selected = id; save();
    renderList(); renderEditor(); updatePreview(true);
    var it = itemById(id);
    if (it && it.sheet) loadSheet(sheetByKey(it.sheet));
    else if (it && it.kind === 'race') loadRace(false);
  }

  function renderOnAir() {
    $('#oaCenter').textContent = state.center ? state.center.label || state.center.key : '—';
    $('#oaBottom').textContent = state.bottom ? state.bottom.label || state.bottom.key : '—';
    $('#oaCorner').textContent = state.corner ? state.corner.label || state.corner.key : '—';
    $('#pgmName').textContent = [state.center && state.center.label, state.bottom && state.bottom.label, state.corner && state.corner.label].filter(Boolean).join('  +  ') || '—';
    var sel = itemById(store.selected);
    var b = $('#btnTake');
    if (sel && isOnAir(sel.id)) { b.textContent = '■ OUT — СНЯТЬ'; b.className = 'btn danger'; }
    else { b.textContent = 'IN ▶ В ЭФИР'; b.className = 'btn take'; }
    b.disabled = !sel || sel.id === 'lowers';
  }

  /* =================================================================== */
  /* Рендер: редактор                                                    */
  /* =================================================================== */
  function field(label, key, val, ph) {
    return '<label>' + esc(label) + '<input data-f="' + key + '" value="' + esc(val) + '" placeholder="' + esc(ph || '') + '"></label>';
  }
  function onEdited() { save(); refreshOnAir(); updatePreview(false); }

  function renderEditor() {
    var ed = $('#editor'), item = itemById(store.selected);
    if (store.selected === 'lowers' || (item && item.type === 'lower')) return renderLowers(ed, item);
    if (!item) { ed.innerHTML = '<div class="hint">Выберите титр слева.</div>'; renderOnAir(); return; }
    if (item.type === 'start') {
      ed.innerHTML = '<h3>Стартовый титр <small>заглушка 1440×810 по центру</small></h3><div class="fields">' +
        field('Плашка (красная)', 'tag', store.start.tag, 'Класс 75') +
        field('Строка 1 — дисциплина', 'line1', store.start.line1) +
        field('Строка 2', 'line2', store.start.line2) + '</div>' +
        '<div class="hint">Пустая плашка скрывается. Текст редактируется «на лету», в том числе в эфире.</div>';
      bindFields(ed, store.start);
    } else if (item.type === 'pilot' || item.type === 'duo') {
      renderProfileEditor(ed, item);
    } else if (item.type === 'geo') {
      ed.innerHTML = '<h3>Геотитр <small>650×100, внизу слева</small></h3><div class="fields">' +
        field('Город', 'city', store.geo.city) + field('Дата', 'date', store.geo.date) + '</div>';
      bindFields(ed, store.geo);
    } else if (item.type === 'logos') { retrimOld(); renderLogosEditor(ed); }
    else if (item.type === 'table') renderTableEditor(ed, item);
    renderOnAir();
  }

  /* =================================================================== */
  /* Профайлы пилота / команды: тексты и ручная загрузка фото            */
  /* =================================================================== */
  var profileDb, profileSaveTimer, profileWrite = Promise.resolve(), roomProfiles;
  var profileLibraryId = newProfileId();
  function newProfileId() { return 'profile-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10); }
  function localProfileEntries() {
    return [{ id: 'pilot', type: 'pilot', data: store.profile.one },
      { id: 'duo', type: 'duo', data: store.profile.duo }].concat(store.profile.copies);
  }
  function profileEntries() {
    if (!roomProfiles) return localProfileEntries();
    if (!roomProfiles.ready) return [];
    var entries = roomProfiles.view().entries || {};
    return ['pilot', 'duo'].concat(Object.keys(entries).filter(function (id) { return /^profile-[\w-]+$/.test(id); }).sort())
      .map(function (id) {
        var saved = entries[id] || {};
        if (saved.removed) return null;
        var defaults = id === 'pilot' ? DEFAULT_STORE.profile.one : id === 'duo' ? DEFAULT_STORE.profile.duo : null;
        var data = saved.data && typeof saved.data === 'object' ? saved.data : null;
        if (defaults && !data) data = defaults;
        else if (defaults && Object.keys(defaults).some(function (key) { return !(key in data); })) {
          data = Object.assign({}, defaults, data);
        }
        var type = defaults ? id : saved.type;
        if (!data || (type !== 'pilot' && type !== 'duo')) return null;
        return { id: id, type: type, data: data };
      }).filter(Boolean);
  }
  function profileMenu() {
    var disabled = roomProfiles && !roomProfiles.ready ? ' disabled' : '';
    var html = '<div class="row"><button class="btn sm" type="button" data-add-profile="pilot"' + disabled +
      '>+ Пилот</button><button class="btn sm" type="button" data-add-profile="duo"' + disabled + '>+ Команда</button></div>';
    if (!roomProfiles) return html;
    var status = roomProfiles.error || (!roomProfiles.connected ? (roomProfiles.ready ? 'Связь с комнатой потеряна' : 'Загрузка профайлов комнаты…') :
      roomProfiles.initializing ? 'Переносим профайлы в комнату…' : roomProfiles.busy() ? 'Сохраняем в комнате…' : 'Общие профайлы комнаты');
    html += '<div class="hint">' + esc(status) + '</div>';
    if (roomProfiles.ready && roomProfiles.legacy && !roomProfiles.initializing && !roomProfiles.importing) {
      html += '<div class="row"><button class="btn sm" type="button" data-import-room-profiles>Добавить профайлы из этого браузера</button></div>';
    }
    return html;
  }
  function profileSnapshot() {
    var entries = {}, local = localProfileEntries();
    local.forEach(function (entry) {
      var isBase = entry.id === 'pilot' || entry.id === 'duo';
      if (isBase && entry.data === null) entries[entry.id] = { removed: true };
      else if (entry.data && (!isBase || Object.keys(entry.data).some(function (key) {
        return entry.data[key] !== DEFAULT_STORE.profile[entry.id === 'pilot' ? 'one' : 'duo'][key];
      }))) entries[entry.id] = { type: entry.type, data: entry.data };
    });
    var order = (store.titleOrder.profiles || []).slice();
    if (!Object.keys(entries).length && !order.length) return null;
    local.forEach(function (entry) { if (entry.data && order.indexOf(entry.id) < 0) order.push(entry.id); });
    return { version: 1, entries: entries, order: order };
  }
  function importRoomProfiles() {
    if (!roomProfiles.legacy) return;
    var view = roomProfiles.view(), present = view.entries || {}, ids = {};
    var changes = {};
    var legacy = roomProfiles.legacy;
    Object.keys(legacy.entries).forEach(function (id) {
      var entry = legacy.entries[id];
      var current = present[id];
      if (current && current.type === entry.type && current.data && entry.data &&
          Object.keys(current.data).length === Object.keys(entry.data).length &&
          Object.keys(entry.data).every(function (key) { return current.data[key] === entry.data[key]; })) return;
      if (entry.removed && present[id]) return;
      ids[id] = present[id] ? newProfileId() : id;
      changes['entries/' + ids[id]] = entry;
    });
    var order = (view.order || []).slice();
    legacy.order.concat(Object.keys(ids)).forEach(function (id) {
      if (ids[id] && order.indexOf(ids[id]) < 0 && !legacy.entries[id].removed) order.push(ids[id]);
    });
    if (order.length) changes.order = order;
    if (Object.keys(changes).length) {
      roomProfiles.importing = true;
      roomProfiles.queue(changes, function () { roomProfiles.importing = false; roomProfiles.migrated(); });
    } else roomProfiles.migrated();
    renderList();
  }
  function profileStorage(action, key, value) {
    if (!profileDb) profileDb = new Promise(function (resolve, reject) {
      var request = indexedDB.open('drone-cg-profiles', 1);
      request.onupgradeneeded = function () { request.result.createObjectStore('libraries'); };
      request.onsuccess = function () { resolve(request.result); };
      request.onerror = function () { reject(request.error); };
      request.onblocked = function () { reject(new Error('Хранилище профайлов занято')); };
    });
    return profileDb.then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction('libraries', action === 'get' ? 'readonly' : 'readwrite');
        var records = tx.objectStore('libraries');
        var request = action === 'put' ? records.put(value, key) : records[action](key);
        tx.oncomplete = function () { resolve(request.result); };
        tx.onabort = function () { reject(tx.error); };
      });
    });
  }
  function saveProfiles() {
    clearTimeout(profileSaveTimer);
    profileSaveTimer = setTimeout(function () {
      profileWrite = profileWrite.then(function () {
        var key = store.profileKey || profileLibraryId;
        return profileStorage('put', key, store.profile).then(function () {
          if (store.profileKey) return;
          store.profileKey = key;
          try { writeSettings(store); } catch (e) { delete store.profileKey; throw e; }
        }, function (e) {
          // На старом браузере остаётся прежнее хранилище с его ограничением размера.
          if (store.profileKey) throw e;
          writeSettings(store);
        });
      }).catch(function () { toast('Профайлы не сохранились в браузере. Скачайте резервную копию в настройках.', true); });
    }, 250);
  }
  function addProfile(type, source) {
    if (roomProfiles && !roomProfiles.ready) return;
    var entry = { id: newProfileId(), type: type, data: clone(source || DEFAULT_STORE.profile[type === 'duo' ? 'duo' : 'one']) };
    if (roomProfiles) roomProfiles.queue({ ['entries/' + entry.id]: { type: type, data: entry.data } });
    else { store.profile.copies.push(entry); saveProfiles(); }
    select(entry.id);
  }
  function removeProfile(id) {
    if (roomProfiles) {
      var changes = { ['entries/' + id]: id === 'pilot' || id === 'duo' ? { removed: true } : null };
      var order = roomProfiles.view().order;
      if (Array.isArray(order)) changes.order = order.filter(function (key) { return key !== id; });
      roomProfiles.queue(changes);
      return;
    }
    if (id === 'pilot') store.profile.one = null;
    else if (id === 'duo') store.profile.duo = null;
    else store.profile.copies = store.profile.copies.filter(function (entry) { return entry.id !== id; });
    if (Array.isArray(store.titleOrder.profiles)) store.titleOrder.profiles = store.titleOrder.profiles.filter(function (key) { return key !== id; });
    saveProfiles();
  }
  function editRoomProfile(item, data, fields) {
    if (!itemById(item.id)) return;
    var path = 'entries/' + item.id, changes = {};
    fields.forEach(function (name) { changes[path + '/data/' + name] = data[name]; });
    roomProfiles.queue(changes);
  }
  function startRoomProfiles() {
    var scope = CG.normFbUrl(cfg.fbUrl) + '/cg/' + encodeURIComponent(CG.normRoom(cfg.room));
    if (!store.profileSource) { store.profileSource = scope; save(); }
    if (!useFirebase() || bus.mode !== 'firebase') return;
    var legacy = store.profileSource === scope && store.profileShared !== scope ? profileSnapshot() : null;
    roomProfiles = new CGRoomProfiles(scope + '/profiles.json', function () {
      var selected = itemById(store.selected);
      renderList();
      var current = itemById(store.selected);
      if ((!current || !current.profile) && (!selected || !selected.profile)) return;
      if ((!current || !selected || current.profile !== selected.profile) && !$('#editor').contains(document.activeElement)) renderEditor();
      updatePreview(false);
    }, legacy, function () { store.profileShared = scope; save(); });
    window.addEventListener('beforeunload', function (event) {
      if (!roomProfiles.busy()) return;
      event.preventDefault();
      event.returnValue = '';
    });
  }
  var PHOTO_MAX = 1100;        // длинная сторона обычного фото (JPEG), px
  var PHOTO_MAX_CUT = 1300;    // длинная сторона фото без фона (WebP/PNG), px
  var PHOTO_MAX_CHARS = 1400000; // потолок размера одного фото (знаков data-URL)
  /** сжать фото: с прозрачным фоном — WebP (или PNG), без — JPEG */
  function photoFromFile(file) {
    return new Promise(function (res, rej) {
      var fr = new FileReader();
      fr.onerror = function () { rej(new Error('не удалось прочитать файл: ' + file.name)); };
      fr.onload = function () {
        var img = new Image();
        img.onerror = function () { rej(new Error('не картинка: ' + file.name)); };
        img.onload = function () {
          var W = img.naturalWidth, H = img.naturalHeight;
          // есть ли прозрачность: смотрим уменьшенную копию
          var hasAlpha = false;
          try {
            var sk = Math.min(1, 160 / Math.max(W, H)), sc = document.createElement('canvas');
            sc.width = Math.max(1, Math.round(W * sk)); sc.height = Math.max(1, Math.round(H * sk));
            var sx = sc.getContext('2d'); sx.drawImage(img, 0, 0, sc.width, sc.height);
            var px = sx.getImageData(0, 0, sc.width, sc.height).data;
            for (var i = 3; i < px.length; i += 4) { if (px[i] < 250) { hasAlpha = true; break; } }
          } catch (e) { hasAlpha = false; }
          function encode(maxSide) {
            var k = Math.min(1, maxSide / Math.max(W, H));
            var cv = document.createElement('canvas');
            cv.width = Math.max(1, Math.round(W * k)); cv.height = Math.max(1, Math.round(H * k));
            var cx = cv.getContext('2d'); cx.imageSmoothingQuality = 'high';
            if (!hasAlpha) { cx.fillStyle = '#1c142e'; cx.fillRect(0, 0, cv.width, cv.height); }
            cx.drawImage(img, 0, 0, cv.width, cv.height);
            if (!hasAlpha) return cv.toDataURL('image/jpeg', 0.86);
            var u = cv.toDataURL('image/webp', 0.9);
            return u.indexOf('data:image/webp') === 0 ? u : cv.toDataURL('image/png');   // Safari не кодирует WebP — тогда PNG
          }
          var side = hasAlpha ? PHOTO_MAX_CUT : PHOTO_MAX, out = encode(side);
          while (out.length > PHOTO_MAX_CHARS && side > 500) { side = Math.round(side * 0.8); out = encode(side); }
          res(out);
        };
        img.src = fr.result;
      };
      fr.readAsDataURL(file);
    });
  }
  function photoThumbStyle(o, n) {
    var x = o['x' + n], y = o['y' + n], z = +o['z' + n] || 100;
    x = (x === '' || x == null) ? 50 : x; y = (y === '' || y == null) ? 20 : y;
    return 'object-position:' + x + '% ' + y + '%;transform-origin:' + x + '% ' + y + '%;transform:scale(' + (z / 100) + ')';
  }
  function photoBlock(o, n, label, duo) {
    var src = o[n === '' ? 'photo' : 'photo' + n];
    return '<div class="pfph' + (duo ? ' wide' : '') + '" data-n="' + n + '">' +
      '<div class="pfthumb">' + (src ? '<img src="' + src + '" alt="" style="' + photoThumbStyle(o, n) + '">' : '<span>нет фото</span>') + '</div>' +
      '<div class="pfctl"><b>' + esc(label) + '</b>' +
      '<div class="row"><label class="btn file">' + (src ? 'Заменить фото' : 'Загрузить фото') + '<input type="file" accept="image/*" hidden data-pfup="' + n + '"></label>' +
      (src ? '<button class="btn sm danger" data-pfdel="' + n + '">Убрать</button>' : '') + '</div>' +
      '<div class="pfsl"><span class="lbl">Масштаб</span><input type="range" min="100" max="300" step="5" data-pfk="z" value="' + esc(o['z' + n] || 100) + '"></div>' +
      '<div class="pfsl"><span class="lbl">Влево · вправо</span><input type="range" min="0" max="100" step="1" data-pfk="x" value="' + esc(o['x' + n] == null || o['x' + n] === '' ? 50 : o['x' + n]) + '"></div>' +
      '<div class="pfsl"><span class="lbl">Вверх · вниз</span><input type="range" min="0" max="100" step="1" data-pfk="y" value="' + esc(o['y' + n] == null || o['y' + n] === '' ? 20 : o['y' + n]) + '"></div>' +
      '</div></div>';
  }
  function renderProfileEditor(ed, item) {
    var duo = item.type === 'duo', o = roomProfiles ? Object.assign({}, item.profile) : item.profile;
    var lookSel = '<label>Стиль титра<select id="pfLook"><option value="pro"' + (o.look !== 'frame' && o.look !== 'cut' ? ' selected' : '') + '>Мотоспорт — фото без фона (рекомендуется)</option>' +
      '<option value="cut"' + (o.look === 'cut' ? ' selected' : '') + '>Вырез на цветной сцене</option>' +
      '<option value="frame"' + (o.look === 'frame' ? ' selected' : '') + '>Фото в рамке</option></select></label>';
    var latSel = duo ? '' : '<label>Строка латиницей<select id="pfLat"><option value="auto"' + (o.latinMode !== 'off' ? ' selected' : '') + '>Показывать</option>' +
      '<option value="off"' + (o.latinMode === 'off' ? ' selected' : '') + '>Скрыть</option></select></label>';
    var sizeSel = '<label>Размер титра<select id="pfSize"><option value="std"' + (o.size !== 'full' ? ' selected' : '') + '>Как стартовый — 1440×810 по центру</option>' +
      '<option value="full"' + (o.size === 'full' ? ' selected' : '') + '>На весь экран — 1920×1080</option></select></label>';
    var html = '<h3>' + (duo ? 'Профайл команды · 2 пилота' : 'Профайл пилота') + ' <small>' + (o.size === 'full' ? '1920×1080 на весь экран' : '1440×810 по центру · как стартовый титр') + '</small></h3>' +
      '<div class="row"><button id="pfDuplicate" class="btn sm" type="button">Дублировать профайл</button></div><div class="fields">' + lookSel + sizeSel +
      field('Плашка (красная)', 'tag', o.tag, duo ? 'Команда' : 'Профайл пилота') +
      field('Название команды', 'team', o.team, 'Название команды') +
      (duo ? field('Пилот 1 — Имя ФАМИЛИЯ', 'name1', o.name1) + field('Пилот 1 — доп. строка (регион, позывной)', 'extra1', o.extra1) + field('Пилот 2 — Имя ФАМИЛИЯ', 'name2', o.name2) + field('Пилот 2 — доп. строка (регион, позывной)', 'extra2', o.extra2)
        : field('Пилот — Имя ФАМИЛИЯ', 'name', o.name) + latSel + field('Латиницей (пусто — автотранслит)', 'latin', o.latin) + field('Доп. строка (регион, позывной)', 'extra', o.extra)) +
      field('Плашка: строка 1', 'plate1', o.plate1) + field('Плашка: строка 2', 'plate2', o.plate2) + '</div>' +
      '<div class="pfphotos">' + (duo ? photoBlock(o, '1', 'Фото пилота 1', true) + photoBlock(o, '2', 'Фото пилота 2', true) : photoBlock(o, '', 'Фото пилота', false)) + '</div>' +
      '<div class="hint">В стиле «Мотоспорт» верхняя полоса собирается из двух строк нижней плашки (через //), красный тег и плашка команды — из тега и названия команды. Слово «Команда» в теге скрывается само, когда заполнено название команды (свой текст плашки остаётся). Фамилия, набранная ЗАГЛАВНЫМИ, выводится крупно (если заглавных нет — фамилией считается последнее слово). Лучше всего работают PNG с прозрачным фоном (человек по пояс, нижний край кадра ставится на кромку титра); прозрачность сохраняется. Фото сжимается автоматически, ' +
      (roomProfiles ? 'хранится в общей комнате' : 'хранится в этом браузере') + ' и попадает в резервную копию (.json). ' +
      'Масштаб и положение подгоняют кадр под рамку; изменения сразу видны в превью и в эфире.</div>';
    ed.innerHTML = html;
    var changed = function (fields) {
      if (roomProfiles) editRoomProfile(item, o, Array.isArray(fields) ? fields : [fields]);
      else saveProfiles();
      renderList(); refreshOnAir(roomProfiles ? item.id : undefined); updatePreview(false);
    };
    bindFields(ed, o, changed);
    $('#pfDuplicate', ed).onclick = function () { addProfile(item.type, o); };
    $('#pfSize', ed).onchange = function () { o.size = this.value; changed('size'); renderEditor(); };
    $('#pfLook', ed).onchange = function () { o.look = this.value; changed('look'); renderEditor(); };
    var lt = $('#pfLat', ed); if (lt) lt.onchange = function () { o.latinMode = this.value; changed('latinMode'); };
    $$('.pfph', ed).forEach(function (box) {
      var n = box.dataset.n, pk = 'photo' + n;
      var up = $('[data-pfup]', box);
      up.onchange = function () {
        var f = this.files && this.files[0]; if (!f) return;
        photoFromFile(f).then(function (src) {
          o[pk] = src; o['z' + n] = 100; o['x' + n] = 50; o['y' + n] = 20;
          changed([pk, 'z' + n, 'x' + n, 'y' + n]);
          if (store.selected === item.id) renderEditor();
        }).catch(function (e) { toast(e.message, true); });
      };
      var del = $('[data-pfdel]', box);
      if (del) del.onclick = function () { o[pk] = ''; changed(pk); renderEditor(); };
      $$('[data-pfk]', box).forEach(function (r) {
        r.oninput = function () {
          o[r.dataset.pfk + n] = +r.value;
          var im = $('.pfthumb img', box); if (im) im.setAttribute('style', photoThumbStyle(o, n));
          changed(r.dataset.pfk + n);
        };
      });
    });
  }
  function bindFields(ed, obj, changed) {
    $$('input[data-f]', ed).forEach(function (inp) {
      inp.addEventListener('input', function () {
        obj[inp.dataset.f] = inp.value;
        if (changed) changed(inp.dataset.f);
        else { onEdited(); if (obj === store.lowers[+inp.dataset.i]) renderListSoon(); }
      });
    });
  }
  var listSoon = null;
  function renderListSoon() { clearTimeout(listSoon); listSoon = setTimeout(renderList, 400); }

  function renderLowers(ed, item) {
    var html = '<h3>Нижние подписи <small>1400×120 · «Имя ФАМИЛИЯ» — фамилия заглавными выделяется жирным</small></h3><div class="lt-list">';
    store.lowers.forEach(function (l, i) {
      var id = 'lower:' + i, air = isOnAir(id);
      html += '<div class="lt' + (air ? ' air' : '') + (store.selected === id ? ' sel' : '') + '" data-i="' + i + '">' +
        '<span class="drag" draggable="true" data-drag="' + i + '" title="Перетащите, чтобы поменять порядок">⠿</span>' +
        '<input data-i="' + i + '" data-k="name" value="' + esc(l.name) + '" placeholder="Имя ФАМИЛИЯ">' +
        '<input data-i="' + i + '" data-k="role" value="' + esc(l.role) + '" placeholder="Должность">' +
        '<button class="btn sm" data-mv="' + i + '" data-d="-1" title="Выше"' + (i === 0 ? ' disabled' : '') + '>▲</button>' +
        '<button class="btn sm" data-mv="' + i + '" data-d="1" title="Ниже"' + (i === store.lowers.length - 1 ? ' disabled' : '') + '>▼</button>' +
        '<button class="btn sm" data-pv="' + i + '">Превью</button>' +
        '<button class="btn sm ' + (air ? 'danger' : 'take') + '" data-tk="' + i + '">' + (air ? 'OUT' : 'IN') + '</button>' +
        '<button class="btn sm" data-del="' + i + '" title="Удалить">✕</button></div>';
    });
    html += '</div><div class="row"><button class="btn" id="ltAdd">+ Добавить подпись</button>' +
      '<span class="hint">Порядок: кнопки ▲ ▼, перетаскивание за ⠿ или Alt+↑/↓ в поле имени. Порядок в списке слева меняется так же.</span></div>';
    ed.innerHTML = html;
    $$('.lt input', ed).forEach(function (inp) {
      inp.addEventListener('input', function () {
        var i = +inp.dataset.i; store.lowers[i][inp.dataset.k] = inp.value;
        if (store.selected !== 'lower:' + i) { store.selected = 'lower:' + i; }
        onEdited(); renderListSoon();
      });
      inp.addEventListener('keydown', function (e) {
        if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
        var i = +inp.dataset.i, j = i + (e.key === 'ArrowUp' ? -1 : 1);
        if (j < 0 || j >= store.lowers.length) return;
        e.preventDefault(); moveLower(i, j);
        var el = $('.lt input[data-i="' + j + '"][data-k="' + inp.dataset.k + '"]'); if (el) el.focus();
      });
      inp.addEventListener('focus', function () { var id = 'lower:' + inp.dataset.i; if (store.selected !== id) { store.selected = id; save(); updatePreview(true); renderList(); $$('.lt', ed).forEach(function (r) { r.classList.toggle('sel', r.dataset.i === inp.dataset.i); }); renderOnAir(); } });
    });
    $$('[data-mv]', ed).forEach(function (b) { b.onclick = function () { var i = +b.dataset.mv; moveLower(i, i + (+b.dataset.d)); }; });
    // перетаскивание строк за «⠿»
    var dragFrom = null;
    $$('[data-drag]', ed).forEach(function (h) {
      h.addEventListener('dragstart', function (e) { dragFrom = +h.dataset.drag; e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', String(dragFrom)); } catch (er) {} h.closest('.lt').classList.add('dragging'); });
      h.addEventListener('dragend', function () { dragFrom = null; $$('.lt', ed).forEach(function (r) { r.classList.remove('dragging', 'dropup', 'dropdown'); }); });
    });
    $$('.lt', ed).forEach(function (row) {
      row.addEventListener('dragover', function (e) {
        if (dragFrom == null) return; e.preventDefault();
        var r = row.getBoundingClientRect(), up = e.clientY < r.top + r.height / 2;
        $$('.lt', ed).forEach(function (x) { if (x !== row) x.classList.remove('dropup', 'dropdown'); });
        row.classList.toggle('dropup', up); row.classList.toggle('dropdown', !up);
      });
      row.addEventListener('drop', function (e) {
        if (dragFrom == null) return; e.preventDefault();
        var to = +row.dataset.i, r = row.getBoundingClientRect();
        if (e.clientY >= r.top + r.height / 2) to++;
        if (to > dragFrom) to--;
        var from = dragFrom; dragFrom = null;
        moveLower(from, to);
      });
    });
    $$('[data-pv]', ed).forEach(function (b) { b.onclick = function () { store.selected = 'lower:' + b.dataset.pv; save(); renderList(); renderEditor(); updatePreview(true); }; });
    $$('[data-tk]', ed).forEach(function (b) { b.onclick = function () { toggle('lower:' + b.dataset.tk); renderEditor(); }; });
    $$('[data-del]', ed).forEach(function (b) { b.onclick = function () { removeLower(Number(b.dataset.del)); }; });
    $('#ltAdd', ed).onclick = function () {
      store.lowers.push({ name: '', role: '' }); store.selected = 'lower:' + (store.lowers.length - 1); save(); renderList(); renderEditor(); updatePreview(true);
      var el = $('.lt:last-child input', ed); if (el) el.focus();
    };
    renderOnAir();
  }
  function removeLower(index) {
    store.lowers.splice(index, 1);
    if (state.bottom && /^lower:/.test(state.bottom.key) && canRefreshLayer(state.bottom)) {
      var airing = Number(state.bottom.key.slice(6));
      if (airing === index) state.bottom = null;
      else if (airing > index) state.bottom.key = 'lower:' + (airing - 1);
      if (airing >= index) sendState('bottom');
    }
    if (store.selected === 'lower:' + index) {
      store.selected = store.lowers.length ? 'lower:' + Math.min(index, store.lowers.length - 1) : 'lowers';
    } else if (/^lower:/.test(store.selected)) {
      var selected = Number(store.selected.slice(6));
      if (selected > index) store.selected = 'lower:' + (selected - 1);
    }
    save(); renderList(); renderEditor(); updatePreview(true);
  }
  /** переставить подпись i на место j (эфир и выбор следуют за подписью) */
  function moveLower(i, j) {
    var n = store.lowers.length;
    if (i === j || i < 0 || j < 0 || i >= n || j >= n) return;
    var it = store.lowers.splice(i, 1)[0]; store.lowers.splice(j, 0, it);
    var remap = function (k) { return k === i ? j : (i < k && k <= j) ? k - 1 : (j <= k && k < i) ? k + 1 : k; };
    if (state.bottom && /^lower:/.test(state.bottom.key) && canRefreshLayer(state.bottom)) {
      var previousKey = state.bottom.key;
      state.bottom.key = 'lower:' + remap(Number(previousKey.slice(6)));
      if (state.bottom.key !== previousKey) sendState('bottom');
    }
    if (/^lower:/.test(store.selected || '')) store.selected = 'lower:' + remap(+store.selected.split(':')[1]);
    save(); renderList(); renderEditor();
    var el = document.querySelector('.lt[data-i="' + j + '"]'); if (el) { el.classList.add('moved'); el.scrollIntoView({ block: 'nearest' }); }
  }
  /* ---------- карусель логотипов ---------- */
  // обрезаем пустые поля (прозрачные или однотонный фон по углам) и приводим к 600×360 —
  // чтобы все логотипы одинаково заполняли плашку карусели
  function trimLogo(src) {
    return new Promise(function (res, rej) {
      var img = new Image();
      img.onload = function () {
        var w = img.naturalWidth || img.width || 600, h = img.naturalHeight || img.height || 360;
        var k0 = Math.min(1600 / w, 1600 / h, w < 400 ? 4 : 1); // SVG/мелкие — растрируем крупнее
        w = Math.max(1, Math.round(w * k0)); h = Math.max(1, Math.round(h * k0));
        var cv = document.createElement('canvas'); cv.width = w; cv.height = h;
        var cx = cv.getContext('2d'); cx.drawImage(img, 0, 0, w, h);
        var d; try { d = cx.getImageData(0, 0, w, h).data; } catch (e) { d = null; }
        var x0 = 0, y0 = 0, x1 = w - 1, y1 = h - 1;
        if (d) {
          var at = function (x, y) { var i = (y * w + x) * 4; return [d[i], d[i + 1], d[i + 2], d[i + 3]]; };
          var c = at(0, 0), transp = c[3] < 20;
          var bg = transp ? null : c;
          var isContent = function (i) {
            if (d[i + 3] < 20) return false;
            if (transp) return true;
            return Math.abs(d[i] - bg[0]) + Math.abs(d[i + 1] - bg[1]) + Math.abs(d[i + 2] - bg[2]) > 60;
          };
          var minX = w, minY = h, maxX = -1, maxY = -1;
          for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) {
            if (isContent((y * w + x) * 4)) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
          }
          if (maxX >= 0) { x0 = minX; y0 = minY; x1 = maxX; y1 = maxY; }
          // непрозрачный фон (JPG на белом) — делаем фон прозрачным, чтобы логотип лёг на подложку
          if (!transp && bg[0] > 235 && bg[1] > 235 && bg[2] > 235) {
            var id = cx.getImageData(0, 0, w, h), dd = id.data;
            for (var j = 0; j < dd.length; j += 4) {
              var dist = Math.abs(dd[j] - bg[0]) + Math.abs(dd[j + 1] - bg[1]) + Math.abs(dd[j + 2] - bg[2]);
              if (dist < 24) dd[j + 3] = 0; else if (dist < 60) dd[j + 3] = Math.round(dd[j + 3] * (dist - 24) / 36);
            }
            cx.putImageData(id, 0, 0);
          }
        }
        var cw = x1 - x0 + 1, ch = y1 - y0 + 1;
        var k = Math.min(600 / cw, 360 / ch);
        var out = document.createElement('canvas'); out.width = Math.max(1, Math.round(cw * k)); out.height = Math.max(1, Math.round(ch * k));
        var ox = out.getContext('2d'); ox.imageSmoothingQuality = 'high';
        ox.drawImage(cv, x0, y0, cw, ch, 0, 0, out.width, out.height);
        res(out.toDataURL('image/png'));
      };
      img.onerror = function () { rej(new Error('не удалось прочитать картинку')); };
      img.src = src;
    });
  }
  function shrinkImage(file) {
    return new Promise(function (res, rej) {
      var fr = new FileReader();
      fr.onload = function () { trimLogo(fr.result).then(res, function () { rej(new Error('не картинка: ' + file.name)); }); };
      fr.onerror = rej;
      fr.readAsDataURL(file);
    });
  }
  // логотипы, загруженные до появления обрезки, — обрабатываем один раз
  function retrimOld() {
    var L = store.logos, todo = (L.items || []).filter(function (l) { return !l.trim; });
    if (!todo.length) return;
    Promise.all(todo.map(function (l) { return trimLogo(l.src).then(function (src) { l.src = src; l.trim = 1; }, function () { l.trim = 1; }); }))
      .then(function () { save(); refreshOnAir(); updatePreview(false); if (store.selected === 'logos') renderEditor(); });
  }
  function renderLogosEditor(ed) {
    var L = store.logos;
    var html = '<h3>Карусель логотипов <small>левый нижний угол · по одному логотипу · геотитр и подпись сдвигаются вправо, смена каждые N секунд</small></h3>' +
      '<div class="opts">' +
      '<div class="grpbox"><span class="lbl">Смена, сек</span><input type="number" min="2" max="60" id="lgInt" value="' + esc(L.interval || 5) + '"></div>' +
      '<div class="grpbox"><span class="lbl">Подложка</span><select id="lgPlate">' +
      [['white', 'белая'], ['dark', 'тёмная'], ['none', 'без подложки']].map(function (o) { return '<option value="' + o[0] + '"' + (L.plate === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') +
      '</select></div>' +
      '<label class="btn file">+ Добавить логотипы<input type="file" id="lgAdd" accept="image/*" multiple hidden></label>' +
      '</div><div class="lglist">';
    (L.items || []).forEach(function (l, i) {
      html += '<div class="lg"><div class="lgimg ' + esc(L.plate || 'white') + '"><img src="' + l.src + '" alt="" style="transform:scale(' + ((l.scale || 100) / 100) + ')"></div><div class="lgname" title="' + esc(l.name) + '">' + esc(l.name) + '</div>' +
        '<div class="lgsc"><span class="lbl">Размер</span><input type="range" min="50" max="130" step="5" data-lsc="' + i + '" value="' + esc(l.scale || 100) + '"><b>' + esc(l.scale || 100) + '%</b></div>' +
        '<div class="row"><button class="btn sm" data-lmv="' + i + '" data-d="-1" title="Раньше">◀</button><button class="btn sm" data-lmv="' + i + '" data-d="1" title="Позже">▶</button>' +
        '<button class="btn sm danger" data-ldel="' + i + '" title="Удалить">✕</button></div></div>';
    });
    if (!(L.items || []).length) html += '<div class="hint">Логотипов пока нет — нажмите «Добавить логотипы» (PNG с прозрачностью, SVG или JPG).</div>';
    html += '</div><p class="hint">Пустые поля вокруг логотипа обрезаются автоматически, белый фон JPG становится прозрачным — логотип заполняет плашку. Если какой-то визуально крупнее или мельче остальных, подправьте «Размер». Логотипы хранятся в этом браузере и сохраняются в резервную копию настроек (.json). Изменения сразу уходят в эфир, если карусель включена.</p>';
    ed.innerHTML = html;
    var changed = function () { save(); refreshOnAir(); updatePreview(false); renderList(); renderEditor(); };
    $('#lgInt', ed).oninput = function () { L.interval = Math.max(2, +this.value || 5); save(); refreshOnAir(); updatePreview(false); };
    $('#lgPlate', ed).onchange = function () { L.plate = this.value; changed(); };
    $('#lgAdd', ed).onchange = function () {
      var files = Array.prototype.slice.call(this.files || []);
      Promise.all(files.map(function (f) { return shrinkImage(f).then(function (src) { return { name: f.name.replace(/\.[^.]+$/, ''), src: src, trim: 1, scale: 100 }; }); }))
        .then(function (arr) {
          L.items = (L.items || []).concat(arr);
          try { localStorage.setItem(LS_KEY, JSON.stringify(store)); } catch (e) { toast('Не хватает места в браузере для логотипов — используйте файлы поменьше', true); }
          changed();
        }).catch(function (e) { toast(e.message, true); });
    };
    $$('[data-lsc]', ed).forEach(function (r) {
      r.oninput = function () {
        var l = L.items[+r.dataset.lsc]; l.scale = +r.value;
        r.nextElementSibling.textContent = r.value + '%';
        r.closest('.lg').querySelector('.lgimg img').style.transform = 'scale(' + (l.scale / 100) + ')';
        save(); refreshOnAir(); updatePreview(false);
      };
    });
    $$('[data-ldel]', ed).forEach(function (b) { b.onclick = function () { L.items.splice(+b.dataset.ldel, 1); changed(); }; });
    $$('[data-lmv]', ed).forEach(function (b) {
      b.onclick = function () {
        var i = +b.dataset.lmv, j = i + (+b.dataset.d);
        if (j < 0 || j >= L.items.length) return;
        var t = L.items[i]; L.items[i] = L.items[j]; L.items[j] = t; changed();
      };
    });
  }

  function renderTableEditor(ed, item) {
    var s = sheetByKey(item.sheet), d = DATA[item.sheet], t = tcfg(item.id);
    var raw = rawTable(item);
    var stamp = item.kind === 'race'
      ? (RACE.err ? '⚠ ' + RACE.err : RACE.at ? 'API · ' + new Date(RACE.at).toLocaleTimeString('ru-RU') : 'ожидание API…')
      : (d && d.err ? '⚠ ' + d.err : d && d.at ? 'обновлено ' + new Date(d.at).toLocaleTimeString('ru-RU') : 'загрузка…');
    var head = '<h3>' + (s ? esc(sheetGroupTitle(s)) + ' · ' : '') + esc(item.label) + ' <small>' + esc(stamp) + '</small></h3>';
    if (!raw) { ed.innerHTML = head + '<div class="hint">Данные листа ещё не загружены или блок не найден в таблице.</div>'; return; }
    var pl = tablePayload(item);
    var hiddenCols = t.hiddenCols || raw.defaultHidden;
    var html = head + '<div class="fields">' +
      '<label>Заголовок<input data-t="title" value="' + esc(t.title || '') + '" placeholder="' + esc(pl.title) + '"></label>' +
      '<label>Подзаголовок<input data-t="subtitle" value="' + esc(t.subtitle || '') + '" placeholder="' + esc(pl.subtitle) + '"></label></div>';
    html += '<div class="opts">' +
      '<div class="grpbox"><span class="lbl">Строк на стр.</span><input type="number" min="1" max="40" data-t="rpp" value="' + esc(t.rpp || (item.kind === 'quali' ? 16 : 24)) + '"></div>' +
      '<div class="grpbox"><span class="lbl">Страница</span><button class="btn sm" data-pg="-1">◀</button><b>' + (pl.page + 1) + ' / ' + pl.pages + '</b><button class="btn sm" data-pg="1">▶</button></div>' +
      '<div class="grpbox"><span class="lbl">Автолистание, сек</span><input type="number" min="0" max="120" data-t="flip" value="' + esc(t.flip || 0) + '"></div>' +
      '<div class="grpbox"><span class="lbl">Сортировка</span><select data-t="sort"><option value="">как в таблице</option>' +
      raw.columns.filter(function (c) { return c.role !== 'pilot' && c.role !== 'color'; }).map(function (c) {
        return '<option value="' + c.key + '"' + (t.sort === c.key ? ' selected' : '') + '>по «' + esc(c.label) + '»</option>';
      }).join('') + '</select></div>' +
      '<label class="chk"><input type="checkbox" data-t="hideEmpty"' + (t.hideEmpty ? ' checked' : '') + '>скрывать строки без пилота</label>' +
      '<label class="chk"><input type="checkbox" data-t="hideEmptyCols"' + (t.hideEmptyCols !== false ? ' checked' : '') + '>скрывать пустые колонки</label>' +
      '</div>';
    var pbtn = function (k, val, txt, tip) { var cur = t[k] || 'c'; return '<button class="btn sm' + (cur === val ? ' on' : '') + '" data-pos="' + k + '" data-v="' + val + '" title="' + tip + '">' + txt + '</button>'; };
    html += '<div class="opts posopts"><span class="lbl">Положение в кадре:</span>' +
      '<div class="grpbox seg">' + pbtn('posH', 'l', '◧ слева', 'Прижать к левому краю') + pbtn('posH', 'c', '▣ центр', 'По центру') + pbtn('posH', 'r', 'справа ◨', 'Прижать к правому краю') + '</div>' +
      '<div class="grpbox seg">' + pbtn('posV', 't', '⬒ верх', 'Прижать к верху') + pbtn('posV', 'c', 'середина', 'По центру') + pbtn('posV', 'b', '⬓ низ', 'Прижать к низу') + '</div>' +
      '<div class="grpbox"><span class="lbl">Масштаб</span><input type="range" min="50" max="100" step="5" id="tScale" value="' + esc(t.scale || 100) + '"><b id="tScaleV">' + esc(t.scale || 100) + '%</b></div>' +
      '<button class="btn sm" id="posReset" title="Центр, 100%">сброс</button></div>';
    html += '<div class="opts"><span class="lbl">Колонки в эфире:</span>' + raw.columns.map(function (c) {
      var on = !hiddenCols[c.key];
      return '<label class="chk' + (on ? '' : ' off') + '"><input type="checkbox" data-col="' + c.key + '"' + (on ? ' checked' : '') + '>' + esc(c.label) + '</label>';
    }).join('') + '<button class="btn sm" id="colsReset">по умолчанию</button></div>';

    html += '<div class="wrapdata"><table class="data"><thead><tr><th title="Показывать строку">👁</th>' +
      raw.columns.map(function (c) { return '<th class="' + (hiddenCols[c.key] ? 'hidcol' : '') + '">' + esc(c.label) + '</th>'; }).join('') + '</tr></thead><tbody>';
    raw.rows.forEach(function (r) {
      var o = t.ovr[r.id] || {}, hid = !!t.hiddenRows[r.id];
      html += '<tr class="' + (hid ? 'hid' : '') + '" data-r="' + r.id + '"><td class="vis"><input type="checkbox" data-vis="' + r.id + '"' + (hid ? '' : ' checked') + '></td>';
      raw.columns.forEach(function (c) {
        var sv = r.cells[c.key] == null ? '' : String(r.cells[c.key]);
        var has = Object.prototype.hasOwnProperty.call(o, c.key);
        var v = has ? o[c.key] : sv;
        html += '<td class="w-' + c.role + (hiddenCols[c.key] ? ' hidcol' : '') + '"><input data-r="' + r.id + '" data-c="' + c.key + '" value="' + esc(v) + '"' +
          (has ? ' class="ovr" title="В таблице: ' + esc(sv || '(пусто)') + ' · двойной клик — вернуть"' : ' title="Из таблицы"') + '></td>';
      });
      html += '</tr>';
    });
    if (!raw.rows.length) html += '<tr><td colspan="' + (raw.columns.length + 1) + '" class="hint" style="padding:12px">Строк нет — данные появятся, как только судьи заполнят таблицу.</td></tr>';
    html += '</tbody></table></div>';
    html += '<div class="row"><span class="hint">Правки подсвечены жёлтым и имеют приоритет над таблицей. Двойной клик по ячейке — вернуть значение из таблицы.</span>' +
      '<button class="btn sm danger" id="ovrReset">Сбросить все правки</button></div>';
    ed.innerHTML = html;

    // события
    $$('[data-t]', ed).forEach(function (inp) {
      var ev = inp.tagName === 'SELECT' || inp.type === 'checkbox' ? 'change' : 'input';
      inp.addEventListener(ev, function () {
        var k = inp.dataset.t;
        if (inp.type === 'checkbox') t[k] = inp.checked;
        else if (inp.type === 'number') t[k] = inp.value === '' ? null : +inp.value;
        else t[k] = inp.value;
        if (k === 'rpp' || k === 'sort') t.page = 0;
        onEdited();
        if (k === 'flip') setupFlip();
        if (k !== 'title' && k !== 'subtitle') renderEditorKeepFocus(inp);
      });
    });
    $$('[data-pg]', ed).forEach(function (b) {
      b.onclick = function () {
        var p2 = tablePayload(item);
        t.page = (p2.page + (+b.dataset.pg) + p2.pages) % p2.pages; onEdited(); renderEditor();
      };
    });
    $$('[data-col]', ed).forEach(function (inp) {
      inp.addEventListener('change', function () {
        if (!t.hiddenCols) t.hiddenCols = Object.assign({}, raw.defaultHidden);
        if (inp.checked) delete t.hiddenCols[inp.dataset.col]; else t.hiddenCols[inp.dataset.col] = 1;
        onEdited(); renderEditor();
      });
    });
    $$('[data-pos]', ed).forEach(function (bt) {
      bt.onclick = function () { t[bt.dataset.pos] = bt.dataset.v; onEdited(); renderEditor(); };
    });
    $('#tScale', ed).oninput = function () { t.scale = +this.value; $('#tScaleV', ed).textContent = this.value + '%'; onEdited(); };
    $('#posReset', ed).onclick = function () { t.posH = 'c'; t.posV = 'c'; t.scale = 100; onEdited(); renderEditor(); };
    $('#colsReset', ed).onclick = function () { t.hiddenCols = null; onEdited(); renderEditor(); };
    $$('[data-vis]', ed).forEach(function (inp) {
      inp.addEventListener('change', function () {
        if (inp.checked) delete t.hiddenRows[inp.dataset.vis]; else t.hiddenRows[inp.dataset.vis] = 1;
        inp.closest('tr').classList.toggle('hid', !inp.checked); onEdited();
      });
    });
    $$('input[data-c]', ed).forEach(function (inp) {
      inp.addEventListener('input', function () { setOvr(item, raw, inp); onEdited(); });
      inp.addEventListener('dblclick', function () {
        var o = t.ovr[inp.dataset.r];
        if (o && Object.prototype.hasOwnProperty.call(o, inp.dataset.c)) {
          delete o[inp.dataset.c]; if (!Object.keys(o).length) delete t.ovr[inp.dataset.r];
          onEdited(); renderEditor();
        }
      });
    });
    $('#ovrReset', ed).onclick = function () { t.ovr = {}; onEdited(); renderEditor(); };
  }
  function setOvr(item, raw, inp) {
    var t = tcfg(item.id), r = inp.dataset.r, c = inp.dataset.c;
    var row = raw.rows.filter(function (x) { return x.id === r; })[0];
    var sv = row && row.cells[c] != null ? String(row.cells[c]) : '';
    t.ovr[r] = t.ovr[r] || {};
    if (inp.value === sv) { delete t.ovr[r][c]; inp.classList.remove('ovr'); }
    else { t.ovr[r][c] = inp.value; inp.classList.add('ovr'); }
    if (!Object.keys(t.ovr[r]).length) delete t.ovr[r];
  }
  function renderEditorKeepFocus(inp) {
    var sel = inp && inp.dataset && inp.dataset.t;
    renderEditor();
    if (sel) { var el = $('[data-t="' + sel + '"]', $('#editor')); if (el) { el.focus(); if (el.setSelectionRange && el.type === 'text') { var n = el.value.length; el.setSelectionRange(n, n); } } }
  }

  /** обновились данные листа: обновить список/редактор аккуратно (не сбивая ввод) */
  function onDataChanged(key) {
    renderList();
    var item = itemById(store.selected);
    if (item && item.sheet === key) {
      var ae = document.activeElement, ed = $('#editor');
      if (ae && ed.contains(ae) && ae.tagName === 'INPUT') refreshEditorValues(item);
      else renderEditor();
    }
    refreshOnAir(); updatePreview(false);
  }
  function refreshEditorValues(item) {
    var raw = rawTable(item), t = tcfg(item.id); if (!raw) return;
    $$('input[data-c]', $('#editor')).forEach(function (inp) {
      if (inp === document.activeElement) return;
      var row = raw.rows.filter(function (x) { return x.id === inp.dataset.r; })[0]; if (!row) return;
      var o = t.ovr[row.id] || {};
      if (!Object.prototype.hasOwnProperty.call(o, inp.dataset.c)) inp.value = row.cells[inp.dataset.c] == null ? '' : row.cells[inp.dataset.c];
    });
  }

  /* =================================================================== */
  /* Верхняя панель, настройки                                           */
  /* =================================================================== */
  $('#btnTake').onclick = function () { var it = itemById(store.selected); if (it) toggle(it.id); };
  $$('[data-out]').forEach(function (b) { b.onclick = function () { out(b.dataset.out); }; });
  $('#btnClear').onclick = function () { state.center = null; state.bottom = null; state.corner = null; sendState('center', 'bottom', 'corner'); renderList(); setupFlip(); };
  $('#btnReload').onclick = reloadAll;
  $('#btnLogout').onclick = function () { if (confirm('Выйти из пульта на этом компьютере?')) CGAuth.logout(); };
  $('#srcSel').value = cfg.source;
  function syncFileBtn() { $('#btnFile').hidden = cfg.source !== 'file'; }
  syncFileBtn();
  $('#xlsxIn').onchange = function () {
    var f = this.files[0]; this.value = '';
    if (f) importXlsx(f).catch(function (e) { toast('Не удалось прочитать файл: ' + e.message, true); });
  };
  $('#srcSel').onchange = function () {
    cfg.source = this.value; save(); syncFileBtn();
    if (clearChangedSheetTitle()) { sendState('center'); setupFlip(); }
    if (cfg.source !== 'raceApi' && state.race && canRefreshLayer(state.race)) { state.race = null; sendState('race'); }
    renderDirectorStatus();
    if (cfg.source === 'file' && !OFFLINE.fileName) setTimeout(function () { $('#xlsxIn').click(); }, 50);
    cfg.sheets.forEach(resetSheet);
    renderList(); renderEditor(); reloadAll();
  };

  var modal = $('#settings');
  var draftTitleRanges, draftHiddenTitles;
  function renderHiddenTitles() {
    var ids = Object.keys(draftHiddenTitles);
    $('#sHiddenTitles').hidden = !ids.length;
    $('#sHiddenList').innerHTML = ids.map(function (id) {
      return '<div class="row"><span>' + esc(draftHiddenTitles[id]) + '</span>' +
        '<button class="btn sm" type="button" data-restore-title="' + esc(id) + '">Вернуть</button></div>';
    }).join('');
  }
  $('#sHiddenList').onclick = function (e) {
    var button = e.target.closest('[data-restore-title]');
    if (!button) return;
    delete draftHiddenTitles[button.dataset.restoreTitle];
    renderHiddenTitles();
  };
  var lastTitleSheet = '330KZM';
  var titlePresets = ['Общая таблица', 'Квалификация', 'Квалификация · Группа 1', 'Квалификация · Группа 2',
    'Квалификация · Группа 3', 'Квалификация · Группа 4', 'Групповой этап', 'Полуфинал', 'Финал'];
  function settingsBookId() {
    var value = $('#sSheetId').value.trim(), m = /\/d\/([\w-]+)/.exec(value);
    return m ? m[1] : value;
  }
  function titleSettings(mutating) {
    var i = Number($('#sTitleSheet').value), sheet = cfg.sheets[i];
    var book = settingsBookId(), gid = $('[data-gid="' + i + '"]').value.replace(/\D/g, '');
    var key = titleLayoutKey(book, gid);
    var layout = titleLayout(book, gid, draftTitleRanges);
    if (mutating && !draftTitleRanges[key]) draftTitleRanges[key] = layout;
    return { key: key, layout: layout, sheet: sheet, enabled: $('[data-on="' + i + '"]').checked,
      current: book === cfg.sheetId && gid === String(sheet.gid) };
  }
  function renderTitleSettings() {
    var current = titleSettings(), layout = current.layout;
    var parsed = current.current && cfg.source === 'google' && DATA[current.sheet.key].parsed;
    var names = titlePresets.concat(parsed ? parsed.blocks.map(function (b) { return b.binding ? b.label : CG.cap(b.label.toLowerCase()); }) : []);
    $('#sTitleNames').innerHTML = names.filter(function (name, i) {
      return names.findIndex(function (other) { return CG.titleKey(other) === CG.titleKey(name); }) === i;
    }).map(function (name) { return '<option value="' + esc(name) + '"></option>'; }).join('');
    $('#sTitleAuto').checked = layout.auto !== false;
    var hint = !current.enabled ? 'Включите этот лист в списке выше, чтобы его титры появились в пульте.' :
      (parsed ? parsed.bindingErrors.join('\n') : '');
    $('#sTitleErrors').hidden = !hint;
    $('#sTitleErrors').textContent = hint;
    $('#sTitleRanges').innerHTML = layout.bindings.map(function (b, i) {
      var formats = [['auto', 'Авто по зачёту'], ['single', 'Одна строка'], ['pair', 'Две строки']];
      return '<div class="title-range" data-title-row="' + i + '">' +
        '<label>Титр<input data-title-field="title" list="sTitleNames" value="' + esc(b.title) + '" placeholder="Название титра"></label>' +
        '<label>Диапазон<input data-title-field="range" value="' + esc(b.range) + '" placeholder="L11:S27" spellcheck="false"></label>' +
        '<label>Строк на участника или команду<select data-title-field="rows">' + formats.map(function (f) {
          return '<option value="' + f[0] + '"' + ((b.rows || 'auto') === f[0] ? ' selected' : '') + '>' + f[1] + '</option>';
        }).join('') + '</select></label>' +
        '<button type="button" class="btn sm" data-title-remove aria-label="Удалить привязку">✕</button></div>';
    }).join('');
  }
  $('#sTitleSheet').onchange = function () { lastTitleSheet = titleSettings().sheet.key; renderTitleSettings(); };
  $('#sSheetId').addEventListener('change', renderTitleSettings);
  $('#sGids').addEventListener('change', renderTitleSettings);
  $('#sTitleAuto').onchange = function () { titleSettings(true).layout.auto = this.checked; };
  $('#sTitleAdd').onclick = function () {
    var bindings = titleSettings(true).layout.bindings;
    bindings.push({ id: 'range-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8), title: '', range: '' });
    renderTitleSettings();
    $('[data-title-row="' + (bindings.length - 1) + '"] input').focus();
  };
  $('#sTitleDefault').onclick = function () { delete draftTitleRanges[titleSettings().key]; renderTitleSettings(); };
  $('#sTitleRanges').addEventListener('input', function (e) {
    if (!e.target.dataset.titleField) return;
    var row = e.target.closest('[data-title-row]');
    titleSettings(true).layout.bindings[+row.dataset.titleRow][e.target.dataset.titleField] = e.target.value;
  });
  $('#sTitleRanges').addEventListener('click', function (e) {
    if (!e.target.hasAttribute('data-title-remove')) return;
    titleSettings(true).layout.bindings.splice(+e.target.closest('[data-title-row]').dataset.titleRow, 1);
    renderTitleSettings();
  });
  function validateTitleSettings() {
    var failure;
    Object.keys(draftTitleRanges).some(function (key) {
      var names = [];
      return draftTitleRanges[key].bindings.some(function (b) {
        var title = CG.norm(b.title), range = CG.titleRange(b.range), name = CG.titleKey(title);
        if (!title) failure = 'Введите название титра.';
        else if (!range) failure = 'Проверьте диапазон титра «' + title + '». Пример: L11:S27.';
        else if (names.indexOf(name) >= 0) failure = 'Для «' + title + '» укажите один диапазон на листе.';
        if (failure) return true;
        names.push(name); b.title = title; b.range = range.notation;
        return false;
      });
    });
    return failure;
  }
  function clearMappedEdits(s, before, after) {
    function byTitle(layout) {
      var entries = {};
      layout.bindings.forEach(function (b) {
        var key = CG.titleKey(b.title) === 'общая таблица' ? 'q:' + s.key : 'b:' + s.key + ':' + b.id;
        entries[key] = b.range + ':' + (b.rows || 'auto');
      });
      return entries;
    }
    var old = byTitle(before), next = byTitle(after);
    Object.keys(Object.assign({}, old, next)).forEach(function (key) {
      var preset = store.tables[key];
      if (preset && old[key] !== next[key]) { preset.ovr = {}; preset.hiddenRows = {}; preset.hiddenCols = null; }
    });
  }
  $('#btnDirector').onclick = function () { setDirectorEnabled(!store.director.enabled); };
  $('#btnSettings').onclick = function () {
    $('#sSheetId').value = cfg.sheetId;
    $('#sHideEmptyTitles').checked = cfg.hideEmptyTitles !== false;
    $('#sRaceApiUrl').value = cfg.raceApiUrl || CG.DEFAULT_CONFIG.raceApiUrl;
    $('#sRacePollMs').value = cfg.racePollMs || 1000;
    $('#sDirectorEnabled').checked = !!store.director.enabled;
    $('#sDirectorDuration').value = store.director.changeSeconds || 5;
    $('#sPollA').value = cfg.pollActive; $('#sPollB').value = cfg.pollAll;
    $('#sTransport').value = cfg.transport; $('#sFbUrl').value = cfg.fbUrl || ''; $('#sRoom').value = cfg.room || '';
    $('#sVmixUrl').value = graphicsUrl();
    $('#sGids').innerHTML = '<div class="sheetlist">' + cfg.sheets.map(function (s, i) {
      return '<div class="sh"><label class="chk"><input type="checkbox" data-on="' + i + '"' + (s.on !== false ? ' checked' : '') + '>' + esc(s.name) + '</label>' +
        '<input data-gid="' + i + '" value="' + esc(s.gid) + '" title="gid листа"></div>';
    }).join('') + '</div>';
    draftTitleRanges = clone(cfg.titleRanges);
    draftHiddenTitles = clone(store.hiddenTitles);
    renderHiddenTitles();
    $('#sTitleSheet').innerHTML = cfg.sheets.map(function (s, i) {
      return '<option value="' + i + '">' + esc(s.name) + '</option>';
    }).join('');
    var titleSheet = cfg.sheets.findIndex(function (s) { return s.key === lastTitleSheet; });
    $('#sTitleSheet').value = Math.max(0, titleSheet);
    renderTitleSettings();
    modal.hidden = false;
  };
  $('#sCancel').onclick = function () { modal.hidden = true; };
  $('#sSave').onclick = function () {
    var sheetId = settingsBookId();
    var raceApiUrl = $('#sRaceApiUrl').value.trim() || CG.DEFAULT_CONFIG.raceApiUrl;
    var fbUrl = CG.normFbUrl($('#sFbUrl').value);
    var transport = $('#sTransport').value;
    var room = CG.normRoom($('#sRoom').value) || cfg.room;
    var connectionChanged = transport !== cfg.transport || fbUrl !== cfg.fbUrl || room !== cfg.room;
    if (!/^[\w-]+$/.test(sheetId)) { toast('Укажите корректный ID Google-таблицы', true); return; }
    if (!/^https?:\/\//i.test(raceApiUrl)) { toast('Укажите корректный URL API', true); return; }
    if (transport === 'firebase' && !fbUrl) { toast('Укажите адрес Firebase', true); return; }
    if (connectionChanged && roomProfiles && roomProfiles.busy()) {
      toast('Дождитесь сохранения профайлов перед сменой комнаты', true);
      return;
    }
    var titleError = validateTitleSettings();
    if (titleError) { toast(titleError, true); return; }
    var workbookChanged = cfg.sheetId !== sheetId;
    var previousLayouts = cfg.titleRanges;
    cfg.titleRanges = draftTitleRanges;
    store.hiddenTitles = draftHiddenTitles;
    cfg.sheetId = sheetId;
    cfg.hideEmptyTitles = $('#sHideEmptyTitles').checked;
    cfg.raceApiUrl = raceApiUrl;
    cfg.racePollMs = Math.max(500, Math.min(10000, +$('#sRacePollMs').value || 1000));
    store.director.enabled = $('#sDirectorEnabled').checked;
    store.director.changeSeconds = Math.max(2, Math.min(15, +$('#sDirectorDuration').value || 5));
    cfg.pollActive = Math.max(1, +$('#sPollA').value || 3);
    cfg.pollAll = Math.max(5, +$('#sPollB').value || 30);
    $$('[data-gid]').forEach(function (inp) {
      var sheet = cfg.sheets[+inp.dataset.gid], gid = inp.value.replace(/\D/g, '');
      var key = titleLayoutKey(sheetId, gid);
      if (workbookChanged || sheet.gid !== gid) {
        resetSheet(sheet);
        if (cfg.source === 'google') {
          delete store.tables['q:' + sheet.key];
          Object.keys(store.tables).forEach(function (id) {
            if (id.indexOf('b:' + sheet.key + ':') === 0) delete store.tables[id];
          });
        }
      } else if (cfg.source === 'google' && JSON.stringify(previousLayouts[key]) !== JSON.stringify(cfg.titleRanges[key])) {
        resetSheet(sheet);
        clearMappedEdits(sheet, titleLayout(sheetId, gid, previousLayouts), titleLayout(sheetId, gid, cfg.titleRanges));
      }
      sheet.gid = gid;
    });
    $$('[data-on]').forEach(function (inp) {
      var sheet = cfg.sheets[+inp.dataset.on];
      if (sheet.on !== inp.checked) resetSheet(sheet);
      sheet.on = inp.checked;
    });
    if (clearChangedSheetTitle()) { sendState('center'); setupFlip(); }
    renderList(); renderEditor();
    cfg.transport = transport;
    cfg.fbUrl = fbUrl;
    cfg.room = room;
    modal.hidden = true;
    if (connectionChanged) {
      clearTimeout(saveTimer);
      try { writeSettings(store); } catch (e) { toast('Не удалось сохранить подключение в браузере', true); return; }
      location.reload();
      return;
    }
    save();
    if (cfg.source === 'raceApi' && RACE.data) updateDirector(RACE.data, null);
    else if (state.race && canRefreshLayer(state.race)) { state.race = null; sendState('race'); }
    renderDirectorStatus();
    reloadAll();
  };
  ['#sTransport', '#sFbUrl', '#sRoom'].forEach(function (id) {
    $(id).addEventListener('input', function () {
      var keep = { t: cfg.transport, u: cfg.fbUrl, r: cfg.room };
      cfg.transport = $('#sTransport').value; cfg.fbUrl = CG.normFbUrl($('#sFbUrl').value); cfg.room = CG.normRoom($('#sRoom').value) || keep.r;
      $('#sVmixUrl').value = graphicsUrl();
      cfg.transport = keep.t; cfg.fbUrl = keep.u; cfg.room = keep.r;
    });
  });
  $('#sCopy').onclick = function () {
    var inp = $('#sVmixUrl'); inp.select();
    (navigator.clipboard ? navigator.clipboard.writeText(inp.value) : Promise.reject()).then(function () { toast('Ссылка скопирована'); })
      .catch(function () { document.execCommand('copy'); toast('Ссылка скопирована'); });
  };
  $('#sExport').onclick = function () {
    var backup = Object.assign({}, store);
    delete backup.profileKey;
    delete backup.profileSource;
    delete backup.profileShared;
    if (roomProfiles && roomProfiles.ready) {
      backup.profile = { v: 2, one: null, duo: null, copies: [] };
      profileEntries().forEach(function (entry) {
        if (entry.id === 'pilot') backup.profile.one = entry.data;
        else if (entry.id === 'duo') backup.profile.duo = entry.data;
        else backup.profile.copies.push(entry);
      });
      backup.titleOrder = Object.assign({}, store.titleOrder, { profiles: roomProfiles.view().order || [] });
    }
    var blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'drone-cg-settings.json'; a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
  };
  $('#sImport').onchange = function () {
    var f = this.files[0]; if (!f) return;
    f.text().then(function (txt) {
      var o = JSON.parse(txt);
      delete o.profileKey;
      clearTimeout(saveTimer); clearTimeout(profileSaveTimer);
      return profileWrite.then(function () {
        var oldKey = store.profileKey, nextKey = newProfileId();
        return profileStorage('put', nextKey, prepareProfiles(o.profile)).then(function () {
          o.profileKey = nextKey; writeSettings(o);
        }, function () { writeSettings(o); }).then(function () {
          if (oldKey) return profileStorage('delete', oldKey).catch(function () {});
        });
      }).then(function () { location.reload(); });
    }).catch(function (e) { toast('Не удалось прочитать файл: ' + e.message, true); });
  };
  $('#sReset').onclick = function () {
    if (!confirm('Сбросить все настройки пульта (тексты, правки, подписи)?')) return;
    clearTimeout(saveTimer); clearTimeout(profileSaveTimer);
    profileWrite.then(function () {
      localStorage.removeItem(LS_KEY);
      if (store.profileKey) return profileStorage('delete', store.profileKey).catch(function () {});
    }).then(function () { location.reload(); });
  };

  function toast(msg, err) {
    var el = document.createElement('div'); el.className = 'toast' + (err ? ' err' : ''); el.textContent = msg;
    document.body.appendChild(el); setTimeout(function () { el.remove(); }, 3500);
  }

  /* =================================================================== */
  /* Старт                                                               */
  /* =================================================================== */
  function startPanel() {
    // Состояние эфира берём с сервера (если пульт перезагрузили во время эфира)
    bus = new CG.Bus(function (st) {
      if (!st) return;
      if (bus.mode === 'firebase') {
        var previousTake = state.center && state.center.take;
        Object.keys(state).forEach(function (layer) {
          if (!dirtyLayers[layer]) state[layer] = st[layer] ? Object.assign({}, st[layer]) : null;
        });
        if (previousTake !== (state.center && state.center.take)) setupFlip();
        renderList(); renderOnAir();
        return;
      }
      if (!bus._gotInitial) {
        bus._gotInitial = true;
        state.center = st.center || null; state.bottom = st.bottom || null; state.corner = st.corner || null; state.race = st.race || null;
        var changed = clearChangedSheetTitle();
        if (state.center && state.center.type === 'start') changed = updateDefaultStart(state.center.data) || changed;
        if (changed) sendState('center');
        refreshOnAir();
        renderList(); renderOnAir(); setupFlip();
      }
    }, syncStatus, useFirebase() ? { fb: CG.normFbUrl(cfg.fbUrl), room: CG.normRoom(cfg.room) } : null);
    startRoomProfiles();
    // монитор PROGRAM подключаем тем же способом, что и vMix
    $('#pgmFrame').src = (useFirebase() ? graphicsUrl() + '&' : 'index.html?') + 'checker=1';

    renderList(); renderEditor(); renderOnAir(); renderDirectorStatus();
    reloadAll();
    setInterval(pollTick, 1000);
    setInterval(renderStatus, 5000);
    window.__cg = { store: store, DATA: DATA, state: state, tablePayload: tablePayload, itemById: itemById, take: take, out: out, select: select };
  }
  if (store.profileKey) {
    profileStorage('get', store.profileKey).then(function (profile) {
      if (!profile) throw new Error('Профайлы не найдены');
      store.profile = prepareProfiles(profile);
    }).catch(function () { toast('Не удалось загрузить сохранённые профайлы.', true); }).then(startPanel);
  } else startPanel();
})();
