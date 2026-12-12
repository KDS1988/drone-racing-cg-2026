/*!
 * Гонки дронов — Кубок России 2026 · CG-пакет
 * core.js — общий модуль: конфиг, CSV, разбор листов Google Sheets, имена, шина синхронизации.
 * Работает и в браузере (window.CG), и в Node (require) — для тестов.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CG = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ------------------------------------------------------------------ */
  /* Конфигурация по умолчанию                                           */
  /* ------------------------------------------------------------------ */
  var CUP_SHEET_ID = '1hE-3fbLFbXTHFF-0ONRjyVi-jYw-YVRCluGbRtIOdGk';
  var DEFAULT_CONFIG = {
    sheetId: CUP_SHEET_ID,
    fbUrl: 'https://kds88-title-default-rtdb.europe-west1.firebasedatabase.app', // облачная синхронизация (Firebase RTDB)
    source: 'google',          // 'google' | 'demo' | 'file' | 'raceApi'
    raceApiUrl: 'https://sf.fgdrrace.ru/api',
    racePollMs: 1000,          // частота опроса live API
    pollActive: 3,             // сек — опрос листа, который в эфире / в редакторе
    pollAll: 30,               // сек — фоновый опрос остальных листов
    hideEmptyTitles: true,
    eventTitle: 'Кубок России 2026',
    sheetsVersion: 4,
    sheets: null              // заполняется из SHEET_CATALOG
  };

  /* Все листы судейской таблицы (имя → gid). on — показывать в пульте. */
  var SHEET_CATALOG = [
    ['75 ЛЗ М', '1000505927'], ['75 ЛЗ Ж', '920113390'], ['75 КЗ М', '1035349723'], ['75 КЗ Ж', '1134263816'],
    ['200 ЛЗ М', '691904425'], ['200 ЛЗ Ж', '1033755617'], ['200 КЗ М', '936846371'], ['200 КЗ Ж', '1512937086'],
    ['330 ЛЗ М', '1782500014'], ['330 ЛЗ Ж', '2107423122'], ['330 КЗ М', '1391772719'], ['330 КЗ Ж', '855223771'],
    ['ТС ЛЗ М', '2029195399'], ['ТС ЛЗ Ж', '250962065'], ['ТС КЗ М', '77532805'], ['ТС КЗ Ж', '404817593']
  ];
  function sheetFromName(name, gid) {
    var m = /^(\S+)\s+(ЛЗ|КЗ)\s+(М|Ж)/i.exec(String(name).trim()) || [];
    var team = /кз/i.test(m[2] || '');
    var key = String(name).replace(/ТС/g, 'TS').replace(/ЛЗ/g, 'LZ').replace(/КЗ/g, 'KZ').replace(/М/g, 'M').replace(/Ж/g, 'W').replace(/[^\w]/g, '');
    return {
      key: key, name: name, gid: String(gid || ''), mode: team ? 'team' : 'individual',
      cls: m[1] ? (/^\d+$/.test(m[1]) ? 'Класс ' + m[1] : m[1]) : '',
      comp: team ? 'Командный зачёт' : 'Личный зачёт',
      cat: /ж/i.test(m[3] || '') ? 'Женщины' : 'Мужчины',
      on: !/^ТС/i.test(name)
    };
  }
  DEFAULT_CONFIG.sheets = SHEET_CATALOG.map(function (x) { return sheetFromName(x[0], x[1]); });
  var DEMO_KEYS = { '75LZM': 1, '75LZW': 1, '75KZM': 1, '75KZW': 1 };

  function sheetCsvUrl(cfg, sheet) {
    if (cfg.source === 'demo') return DEMO_KEYS[sheet.key] ? 'demo/' + sheet.key + '.csv' : null;
    if (cfg.source === 'file') return 'file:' + sheet.key;   // офлайн: лист из загруженного .xlsx
    return 'https://docs.google.com/spreadsheets/d/' + encodeURIComponent(cfg.sheetId) +
      '/export?format=csv&gid=' + encodeURIComponent(sheet.gid) + '&_=' + Date.now();
  }

  /* ------------------------------------------------------------------ */
  /* CSV                                                                 */
  /* ------------------------------------------------------------------ */
  function parseCSV(text) {
    var rows = [], row = [], f = '', q = false, i, c;
    text = String(text || '').replace(/^﻿/, '');
    for (i = 0; i < text.length; i++) {
      c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; }
        else f += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(f); f = ''; }
      else if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; }
      else if (c !== '\r') f += c;
    }
    if (f !== '' || row.length) { row.push(f); rows.push(row); }
    return rows;
  }

  /* ------------------------------------------------------------------ */
  /* Утилиты                                                             */
  /* ------------------------------------------------------------------ */
  function norm(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }
  function low(s) { return norm(s).toLowerCase().replace(/ё/g, 'е'); }
  function isPlaceholder(v) { var t = low(v); return t === '' || t === 'х' || t === 'x' || t === '-' || t === '—'; }
  function isErr(v) { return /^#(REF|N\/A|DIV\/0|VALUE|NAME|NUM|ERROR)/i.test(norm(v)); }
  function clean(v) { v = norm(v); return isErr(v) ? '' : v; }
  function upperRu(s) { return String(s).toLocaleUpperCase('ru-RU'); }
  function cap(s) { s = String(s || ''); return s ? s.charAt(0).toLocaleUpperCase('ru-RU') + s.slice(1) : s; }

  /* ------------------------------------------------------------------ */
  /* Имена: «Фамилия Имя Отчество» → «Имя ФАМИЛИЯ»                       */
  /* ------------------------------------------------------------------ */
  function isAllCaps(w) { return w.length > 1 && w === upperRu(w) && /[А-ЯЁA-Z]/.test(w); }

  function formatName(raw, known) {
    var s = norm(raw);
    if (!s || isPlaceholder(s)) return '';
    if (s.indexOf('|') >= 0) {
      return s.split('|').map(function (p) { return formatName(p, known); }).filter(Boolean).join(' | ');
    }
    var w = s.split(' ');
    if (w.length === 1) return upperRu(w[0]);
    // Уже в формате «Имя ФАМИЛИЯ»
    if (w.length === 2 && isAllCaps(w[1]) && !isAllCaps(w[0])) return w[0] + ' ' + w[1];
    if (w.length === 2 && known) {
      if (known[low(w[1])] && !known[low(w[0])]) return cap(w[0]) + ' ' + upperRu(w[1]); // «Имя Фамилия»
    }
    // По умолчанию: первое слово — фамилия (формат судейской таблицы)
    return cap(w[1]) + ' ' + upperRu(w[0]);
  }

  /* ------------------------------------------------------------------ */
  /* Роли колонок (для ширины / стиля)                                   */
  /* ------------------------------------------------------------------ */
  function colRole(label) {
    var l = low(label);
    if (l === '№') return 'idx';
    if (/^рейтинг/.test(l)) return 'rating';
    if (l === 'ранг') return 'rank';
    if (isPilotHeader(l) || /^пилот/.test(l)) return 'pilot';
    if (l === 'округ') return 'okrug';
    if (l === 'регион') return 'region';
    if (l === 'место' || l === 'команда') return 'place';
    if (/^место/.test(l)) return 'place2';
    if (l === 'цвет') return 'color';
    if (l === 'канал') return 'channel';
    if (/^время/.test(l) || /лучший круг/.test(l)) return 'time';
    if (l === 'сумма') return 'total';
    if (/^(1|2|3|4|5|доп\.?|штраф)$/.test(l)) return 'score';
    if (/круг/.test(l)) return 'laps';
    if (l === 'группа') return 'group';
    return 'num';
  }

  /* ------------------------------------------------------------------ */
  /* Разбор листа                                                        */
  /* ------------------------------------------------------------------ */
  var STAGE_RE = [
    [/квалификац/i, 'Квалификация'],
    [/четвертьфинал/i, 'Четвертьфинал'],
    [/полуфинал/i, 'Полуфинал'],
    [/групповой\s*этап/i, 'Групповой этап'],
    [/финал/i, 'Финал']
  ];
  var GROUP_RE = /группа\s*(\d+)|(\d+)\s*группа/i;
  function defaultTitleLayout(bookId, gid) {
    if (bookId !== CUP_SHEET_ID || String(gid) !== '1391772719') return { auto: true, bindings: [] };
    return { auto: false, bindings: [
      { id: 'Квалификация|1|c11', title: 'Квалификация · Группа 1', range: 'L11:S27' },
      { id: 'Квалификация|2|c11', title: 'Квалификация · Группа 2', range: 'L30:S46' },
      { id: 'Квалификация|3|c11', title: 'Квалификация · Группа 3', range: 'L49:S65' },
      { id: 'Финал|c21', title: 'Финал', range: 'V12:AE28' }
    ] };
  }
  function titleKey(title) { return low(title).replace(/\s*[·–—-]\s*/g, ' '); }
  function isPilotHeader(label) { return /^(фио|ф\.\s*и\.\s*о\.?|пилот(?:ы)?|участник(?:и)?)$/.test(low(label)); }
  function titleRange(value) {
    var match = /^\$?([A-Z]{1,3})\$?([1-9]\d{0,7})\s*:\s*\$?([A-Z]{1,3})\$?([1-9]\d{0,7})$/.exec(norm(value).toUpperCase());
    if (!match) return null;
    function column(letters) { return letters.split('').reduce(function (n, letter) { return n * 26 + letter.charCodeAt(0) - 64; }, 0); }
    var firstCol = column(match[1]) - 1, colEnd = column(match[3]);
    var firstRow = Number(match[2]) - 1, rowEnd = Number(match[4]);
    if (firstCol >= colEnd || firstRow + 1 >= rowEnd) return null;
    return { firstRow: firstRow, rowEnd: rowEnd, firstCol: firstCol, colEnd: colEnd,
      notation: match[1] + match[2] + ':' + match[3] + match[4] };
  }
  function groupOf(v) { var m = GROUP_RE.exec(norm(v)); return m ? (m[1] || m[2]) : null; }
  function isLabel(v) { v = norm(v); return !!v && (!!groupOf(v) || !!stageOf(v) || /^(команда|место|ранг)$/i.test(v)); }

  /** значения двух пилотов команды: «9 | 10», пропуск — «—» */
  function joinPilots(arr) {
    var v = (arr || []).map(function (x) { return isPlaceholder(x) ? '' : x; });
    if (!v.some(Boolean)) return '';
    if (v.length < 2 || !v[1] && !v[0]) return v[0] || '';
    return v.map(function (x) { return x || '—'; }).join(' | ');
  }
  function stageOf(v) {
    var s = norm(v);
    for (var i = 0; i < STAGE_RE.length; i++) if (STAGE_RE[i][0].test(s)) return STAGE_RE[i][1];
    return null;
  }

  function parseSheet(grid, sheet, bookId, titleLayout) {
    var G = function (r, c) { return grid[r] && grid[r][c] != null ? norm(grid[r][c]) : ''; };
    var nRows = grid.length, nCols = 0, r, c;
    for (r = 0; r < nRows; r++) nCols = Math.max(nCols, grid[r].length);
    var team = sheet.mode === 'team';
    var out = { key: sheet.key, mode: sheet.mode, category: sheet.cat, cls: sheet.cls, comp: sheet.comp, title: '', quali: null,
      blocks: [], known: {}, bindingErrors: [] };
    var layout = titleLayout || defaultTitleLayout(bookId, sheet.gid);
    var bindings = layout.bindings || [];
    var generalBinding = bindings.find(function (b) { return titleKey(b.title) === 'общая таблица'; });
    function invalidBinding(binding, message) { out.bindingErrors.push(binding.title + ' (' + binding.range + ') — ' + message); }
    function findBoundHeader(binding, requireNumber) {
      var bound = titleRange(binding.range);
      if (!bound) { invalidBinding(binding, 'некорректный диапазон'); return null; }
      bound.rowEnd = Math.min(bound.rowEnd, nRows);
      bound.colEnd = Math.min(bound.colEnd, nCols);
      for (var row = bound.firstRow; row < bound.rowEnd; row++) {
        var cols = grid[row].slice(bound.firstCol, bound.colEnd);
        if (cols.some(isPilotHeader) && (!requireNumber || cols.some(function (value) { return norm(value) === '№'; }))) {
          bound.row = row; return bound;
        }
      }
      invalidBinding(binding, requireNumber ? 'нет шапки с «№» и «ФИО»' : 'нет шапки с «Пилот» или «ФИО»');
      return null;
    }

    // Категория / заголовок
    for (r = 0; r < Math.min(nRows, 14); r++) {
      for (c = 0; c < Math.min(nCols, 30); c++) {
        var v = G(r, c);
        if (/^(юниор(ы|ки)|мужчины|женщины|юноши|девушки)$/i.test(v) && c === 0) out.category = cap(v.toLowerCase());
        if (/^класс\s/i.test(v) && !out.title) out.title = v;
      }
    }
    // «КЛАСС 330 ЛИЧНЫЙ ЗАЧЁТ» → класс, зачёт и режим берём из самого листа
    var tm = /класс\s+(\S+)/i.exec(out.title);
    var simulator = /^ТС(?:\s|$)/i.test(sheet.name) || /^класс технический симулятор/i.test(out.title);
    if (simulator) out.cls = 'Технический симулятор';
    else if (tm) out.cls = 'Класс ' + tm[1];
    if (/командн/i.test(out.title)) { team = true; out.mode = 'team'; out.comp = 'Командный зачёт'; }
    else if (/личн/i.test(out.title)) { team = false; out.mode = 'individual'; out.comp = 'Личный зачёт'; }
    var classShort = simulator ? 'ТС' : (tm ? tm[1] : (sheet.cls || '').replace(/^класс\s*/i, ''));
    out.short = classShort + ' ' + (team ? 'КЗ' : 'ЛЗ') + ' ' + (/юниорк|женщин|девушк/i.test(out.category) ? 'Ж' : 'М');

    /* ---------- Квалификация (основная таблица слева) ---------- */
    var qBound = generalBinding && findBoundHeader(generalBinding, true);
    var hr = qBound ? qBound.row : -1;
    var qFirstCol = qBound ? qBound.firstCol : 0;
    var qRowEnd = qBound ? qBound.rowEnd : nRows;
    var qColEnd = qBound ? qBound.colEnd : nCols;
    var qTeam = generalBinding && generalBinding.rows && generalBinding.rows !== 'auto' ? generalBinding.rows === 'pair' : team;
    // У Кубка ФИО в B, у Чемпионата в C, в симуляторе в D после двух ID.
    for (r = 0; !generalBinding && r < Math.min(nRows, 40); r++) {
      if (G(r, 0) === '№' && [1, 2, 3].some(function (c) { return low(G(r, c)) === 'фио'; })) { hr = r; break; }
    }
    if (hr >= 0) {
      var qcols = {}, lastQ = qFirstCol;
      for (c = qFirstCol; c < qColEnd; c++) {
        var h = low(G(hr, c));
        if (!h) { if (!qBound && c > 3) break; else continue; }
        lastQ = c;
        if (h === '№') qcols.idx = c;
        else if (/^рейтинг/.test(h)) qcols.rating = c;
        else if (isPilotHeader(h)) qcols.fio = c;
        else if (h === 'регион') qcols.region = c;
        else if (h === 'округ') qcols.okrug = c;
        else if (/^круги/.test(h)) qcols.laps = c;
        else if (/^время (команд|квал\.? общее)/.test(h)) qcols.teamTime = c;
        else if (/^время/.test(h)) qcols.time = c;
        else if (/^место квал/.test(h)) qcols.placeQ = c;
        else if (/^место групп/.test(h)) qcols.placeG = c;
        else if (h === 'штраф') qcols.penalty = c;
        else if (h === 'разряд') qcols.grade = c;
      }
      var items = [], cur = null, empty = 0;
      var rowEmpty = function (rr) { for (var k = qFirstCol; k <= lastQ; k++) if (G(rr, k)) return false; return true; };
      for (r = hr + 1; r < qRowEnd; r++) {
        if (rowEmpty(r)) { if (!qBound && ++empty >= 2) break; continue; }
        empty = 0;
        var idx = clean(G(r, qcols.idx)), fio = clean(G(r, qcols.fio));
        if (idx) {
          cur = {
            rowId: 'r' + r, idx: idx,
            rating: clean(G(r, qcols.rating)), region: clean(G(r, qcols.region)), okrug: clean(G(r, qcols.okrug)),
            laps: qcols.laps != null ? clean(G(r, qcols.laps)) : null,
            time: qcols.time != null ? clean(G(r, qcols.time)) : null,
            placeQ: qcols.placeQ != null ? clean(G(r, qcols.placeQ)) : null,
            placeG: qcols.placeG != null ? clean(G(r, qcols.placeG)) : null,
            teamTime: qcols.teamTime != null ? clean(G(r, qcols.teamTime)) : null,
            penalty: clean(G(r, qcols.penalty)),
            pilotsRaw: [], times: [], grades: []
          };
          items.push(cur);
        }
        if (cur && (idx || qTeam) && !isPlaceholder(fio)) {
          cur.pilotsRaw.push(fio);
          cur.times.push(clean(G(r, qcols.time)));
          cur.grades.push(clean(G(r, qcols.grade)));
        }
      }
      items = items.filter(function (it) { return it.pilotsRaw.length > 0 && (qBound || !/^\d{3,}$/.test(it.idx)); });
      items.forEach(function (it) {
        if (qTeam && qcols.time != null) it.time = joinPilots(it.times);
        it.grade = qTeam ? joinPilots(it.grades) : it.grades[0];
        it.pilotsRaw.forEach(function (p) { var w = norm(p).split(' '); if (w[0]) out.known[low(w[0])] = 1; });
        if (isPlaceholder(it.rating)) it.rating = '';
        if (isPlaceholder(it.okrug)) it.okrug = '';
      });
      out.quali = { has: qcols, items: items, team: qTeam };
    }

    /* ---------- Блоки заездов (квалификация, полуфиналы, группы, финалы) ---------- */
    var findStage = function (r0, c0) {
      var stage = null, group = null;
      for (var rr = r0 - 1; rr >= 0; rr--) {
        var lv = G(rr, c0);
        if (!lv) continue;
        if (!group && groupOf(lv)) group = groupOf(lv);
        var st = stageOf(lv);
        if (st) { stage = st; break; }
      }
      return { stage: stage || 'Заезд', group: group };
    };
    var pilotOk = function (p) { return !isPlaceholder(p) && !isErr(p) && /[A-Za-zА-Яа-яЁё]/.test(p); };
    function readBlocks(bound, binding) {
      var startCol = bound ? bound.firstCol : 1;
      var scanEnd = bound ? startCol + 1 : nCols;
      var rowEnd = bound ? bound.rowEnd : nRows;
      var colEnd = bound ? bound.colEnd : nCols;
      var headingEnd = bound ? bound.row + 1 : nRows;
      var blockTeam = binding && binding.rows && binding.rows !== 'auto' ? binding.rows === 'pair' : team;
      for (var r = bound ? bound.row : 0; r < headingEnd; r++) {
        for (var c = startCol; c < scanEnd; c++) {
          var a = low(G(r, c)), b = low(G(r, c + 1));
          var isPilotHdr = (b === 'ранг' || b === 'фио' || b === 'пилот' || b === 'пилоты');
          var simulatorFinal = simulator && a === 'ранг' && b === 'пилот' && low(G(r, c + 2)) === 'никнейм';
          var grouped = !bound && a === 'группа' && b !== 'ранг' && isPilotHdr;
          if (!bound && !(((a === 'место' || a === 'команда') && isPilotHdr) || grouped || simulatorFinal)) continue;
          var sg = binding ? null : findStage(r, c), rr;
          var stage = binding ? (stageOf(binding.title) || 'Заезд') : sg.stage;
          var group = binding ? groupOf(binding.title) : sg.group;
          // колонки
          var cols = [], cc = c;
          // В квалификации 75 КЗ Ж у второй группы три пустых заголовка перед «Нарушениями».
          // Пустая колонка после трёх карт присутствует и в финале симулятора ЛЗ.
          var teamQualHeaders = ['место', 'пилот', 'канал', 'цвет'];
          var teamQual = team && stage === 'Квалификация' && low(G(r, c + 7)) === 'нарушения' &&
            teamQualHeaders.every(function (header, i) { return low(G(r, c + i)) === header; });
          var lastHeader = bound ? colEnd - 1 : (teamQual ? c + 7 : (simulatorFinal ? c + 8 : c));
          while (cc < colEnd && (G(r, cc) || cc <= lastHeader)) {
            var lab = G(r, cc);
            if (lab) cols.push({ c: cc, key: 'c' + cc, label: lab, role: colRole(lab) });
            cc++;
          }
          var hasSum = cols.some(function (x) { return x.role === 'total'; });
          var pilotCol = cols.filter(function (x) { return x.role === 'pilot'; })[0];
          var placeCol = bound ? cols.find(function (x) { return x.role === 'place'; }) : cols[0];
          var rankCol = cols.filter(function (x) { return x.role === 'rank'; })[0];
          var sumCol = cols.filter(function (x) { return x.role === 'total'; })[0];
          var blockEmpty = function (rr2) { for (var k = 0; k < cols.length; k++) if (G(rr2, cols[k].c)) return false; return true; };
          var cellsOf = function (rr2) { var o = {}; cols.forEach(function (x) { o[x.key] = clean(G(rr2, x.c)); }); return o; };

          if (grouped) {
            // «Группа | Пилот | Канал | Цвет | Лучший круг»: группы идут подряд, метка группы — в первой колонке
            var gcols = cols.slice(1), byGroup = {}, gOrder = [], curG = group || '1', emp0 = 0;
            for (rr = r + 1; rr < rowEnd && rr < r + 400; rr++) {
              var lv0 = G(rr, c);
              if (lv0 && stageOf(lv0) && !groupOf(lv0)) break;
              if (lv0 && groupOf(lv0)) curG = groupOf(lv0);
              if (blockEmpty(rr)) { if (++emp0 >= 6) break; continue; }
              emp0 = 0;
              if (!byGroup[curG]) { byGroup[curG] = []; gOrder.push(curG); }
              var cl = cellsOf(rr); delete cl[placeCol.key];
              byGroup[curG].push({ rowId: 'r' + rr, cells: cl, pilotsRaw: pilotCol && pilotOk(cl[pilotCol.key]) ? [cl[pilotCol.key]] : [] });
            }
            gOrder.forEach(function (gN) {
              out.blocks.push({ id: stage + '|' + gN + '|c' + c, stage: stage, group: gN, col: c, row: r, columns: gcols, rows: byGroup[gN], team: false });
            });
            c = cc; continue;
          }

          var rowsOut = [];
          var stopAt = function (rr2) { var v2 = G(rr2, c); return !bound && v2 && isLabel(v2) && !/^\d+$/.test(v2); };
          var paired = blockTeam && (!hasSum || simulatorFinal || (binding && binding.rows === 'pair'));
          if (!paired) {
            // В финале до внесения результатов может быть заполнен только пилот.
            var emptyRows = 0;
            for (rr = r + 1; rr < rowEnd; rr++) {
              if (stopAt(rr)) break;
              var ok = (sumCol && G(rr, sumCol.c)) || (placeCol && G(rr, placeCol.c)) || (rankCol && G(rr, rankCol.c)) ||
                (pilotCol && pilotOk(G(rr, pilotCol.c)));
              if (!ok) { if (!bound && ++emptyRows >= 8) break; continue; }
              emptyRows = 0;
              var cells = cellsOf(rr);
              rowsOut.push({ rowId: 'r' + rr, cells: cells, pilotsRaw: pilotCol && pilotOk(cells[pilotCol.key]) ? [cells[pilotCol.key]] : [] });
            }
          } else {
            // командный: команда = ровно 2 строки шаблона (пилот 1 / пилот 2), считаем парами от заголовка.
            // Общие для команды ячейки (место, канал, цвет, время команды) могут стоять в любой из двух строк;
            // личные (круги, лучший круг) — у каждого пилота свои.
            var emp = 0, raws = [];
            for (rr = r + 1; rr < rowEnd && (bound || rr < r + 120); rr += 2) {
              if (stopAt(rr)) break;
              var two = rr + 1 >= rowEnd || stopAt(rr + 1) ? [rr] : [rr, rr + 1];
              if (two.every(blockEmpty)) { if (!bound && ++emp >= 8) break; continue; }
              emp = 0;
              var t = { rowId: 'r' + rr, cells: {}, pilotsRaw: [], vals: {} };
              cols.forEach(function (x) { if (x !== pilotCol) t.vals[x.key] = two.map(function (q) { return clean(G(q, x.c)); }); });
              two.forEach(function (q) { var pv = pilotCol ? G(q, pilotCol.c) : ''; if (pilotOk(pv)) t.pilotsRaw.push(pv); });
              raws.push(t);
              if (stopAt(rr + 1)) break;
            }
            // колонка «личная», если хоть у одной команды есть значение во второй строке
            var personal = {};
            cols.forEach(function (x) {
              if (x === pilotCol || x === placeCol || x.role === 'color' || x.role === 'channel') return;
              personal[x.key] = raws.some(function (t) { var v = t.vals[x.key]; return v && v[1] && !isPlaceholder(v[1]); });
            });
            raws.forEach(function (t) {
              cols.forEach(function (x) {
                if (x === pilotCol) return;
                var v = t.vals[x.key];
                t.cells[x.key] = personal[x.key] ? joinPilots(v) : (v[0] || v[1] || '');
              });
              delete t.vals;
              rowsOut.push(t);
            });
            rowsOut.forEach(function (t) { if (pilotCol) t.cells[pilotCol.key] = t.pilotsRaw.join(' | '); });
          }
          var id = binding ? binding.id : stage + (group ? '|' + group : '') + '|c' + c;
          out.blocks.push({ id: id, stage: stage, group: group, col: c, row: r, columns: cols, rows: rowsOut,
            team: bound ? Boolean(paired) : team, binding: binding });
          c = cc; // пропускаем колонки блока
        }
      }
    }
    if (layout.auto !== false) readBlocks(null, null);
    var mapped = bindings.filter(function (b) { return b !== generalBinding; });
    var mappedAreas = mapped.map(function (b) {
      var bound = findBoundHeader(b, false);
      if (bound) readBlocks(bound, b);
      return bound;
    }).filter(Boolean);
    // имена пилотов из заездов тоже помогают распознать формат «Фамилия Имя»
    // Сортировка блоков: по этапу, затем по группе
    var order = { 'Квалификация': 0, 'Групповой этап': 1, 'Четвертьфинал': 2, 'Полуфинал': 3, 'Финал': 4, 'Заезд': 5 };
    out.blocks.sort(function (x, y) {
      return (order[x.stage] - order[y.stage]) || ((x.group ? +x.group : 0) - (y.group ? +y.group : 0)) || (x.col - y.col);
    });
    // для итогового списка «Групповой этап» без группы — понятное имя
    var perStage = {};
    out.blocks.forEach(function (bk) { perStage[bk.stage] = (perStage[bk.stage] || 0) + 1; });
    out.blocks.forEach(function (bk) {
      var showGroup = bk.group && !(bk.stage === 'Финал' && perStage[bk.stage] === 1);
      bk.label = bk.binding ? bk.binding.title : upperRu(bk.stage) + (showGroup ? ' · ГРУППА ' + bk.group :(bk.stage === 'Групповой этап' && team && bk.columns.length <= 3 ? ' · ИТОГ' : ''));
    });
    out.blocks = out.blocks.filter(function (block) {
      if (block.binding) return true;
      if (mapped.some(function (b) { return b.id === block.id || titleKey(b.title) === titleKey(block.label); })) return false;
      return !mappedAreas.some(function (bound) {
        return bound.row === block.row && bound.firstCol <= block.col && block.col < bound.colEnd;
      });
    });
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* Цвета пилотов                                                       */
  /* ------------------------------------------------------------------ */
  var COLORS = {
    'красный': '#ff2d3d', 'red': '#ff2d3d',
    'оранжевый': '#ff8a1f', 'orange': '#ff8a1f',
    'желтый': '#ffd60a', 'yellow': '#ffd60a',
    'зеленый': '#22e35b', 'green': '#22e35b',
    'голубой': '#3cd4ff', 'cyan': '#3cd4ff', 'light blue': '#3cd4ff',
    'синий': '#2a5bff', 'blue': '#2a5bff',
    'пурпурный': '#ff2bd6', 'фуксия': '#ff2bd6', 'малиновый': '#e0115f', 'magenta': '#ff2bd6',
    'фиолетовый': '#8a4dff', 'purple': '#8a4dff', 'violet': '#8a4dff',
    'розовый': '#ff6fb5', 'pink': '#ff6fb5',
    'белый': '#ffffff', 'white': '#ffffff'
  };
  function colorOf(v) {
    var k = low(v);
    if (!k) return null;
    if (COLORS[k]) return COLORS[k];
    if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(k)) return k;
    for (var n in COLORS) if (n && k.indexOf(n) === 0) return COLORS[n];
    return null;
  }

  /* ------------------------------------------------------------------ */
  /* Шина синхронизации: сервер (SSE) или BroadcastChannel               */
  /* ------------------------------------------------------------------ */
  function normFbUrl(u) {
    u = String(u || '').trim().replace(/\/+$/, '');
    if (!u) return '';
    if (!/^https?:\/\//.test(u)) u = 'https://' + u;
    return u;
  }
  function normRoom(r) { return String(r || '').trim().replace(/[^\w-]/g, '').slice(0, 64); }
  function qsParam(name) {
    if (typeof location === 'undefined') return '';
    var m = new RegExp('[?&]' + name + '=([^&#]*)').exec(location.search);
    return m ? decodeURIComponent(m[1]) : '';
  }

  /**
   * opts: { fb: 'https://…firebasedatabase.app', room: 'ключ' } — облачный режим (Firebase Realtime DB, REST+SSE).
   * Без opts: параметры ?fb=…&room=… из адреса страницы; иначе локальный server.js; иначе BroadcastChannel.
   */
  function Bus(onState, onStatus, opts) {
    this.onState = onState || function () {};
    this.onStatus = onStatus || function () {};
    this.mode = null;
    this.lastRev = -1;
    var self = this;
    opts = opts || {};
    var forced = qsParam('bus') || null;
    var fb = normFbUrl(opts.fb || qsParam('fb')), room = normRoom(opts.room || qsParam('room'));
    if (forced !== 'bc' && forced !== 'server' && fb && room) { this._firebase(fb, room); return; }
    var httpOk = typeof location !== 'undefined' && /^https?:$/.test(location.protocol);
    if (forced !== 'bc' && httpOk) {
      fetch('api/state', { cache: 'no-store' }).then(function (r) {
        if (!r.ok) throw new Error('no server');
        return r.json();
      }).then(function (st) { self._server(st); })
        .catch(function () { self._bc(); });
    } else self._bc();
  }
  Bus.prototype._deliver = function (st) {
    if (!st || typeof st !== 'object') return;
    if (st.rev != null && st.rev === this.lastRev) return;
    this.lastRev = st.rev;
    this.onState(st);
  };
  Bus.prototype._server = function (initial) {
    var self = this;
    this.mode = 'server';
    if (initial && initial.rev != null) this._deliver(initial);
    var connect = function () {
      var es = new EventSource('api/events');
      es.onopen = function () { self.onStatus('server', true); };
      es.onmessage = function (e) { try { self._deliver(JSON.parse(e.data)); } catch (err) {} };
      es.onerror = function () { self.onStatus('server', false); };
      self.es = es;
    };
    connect();
  };
  Bus.prototype._firebase = function (fb, room) {
    var self = this;
    this.mode = 'firebase';
    this.fbRef = fb + '/cg/' + encodeURIComponent(room) + '/state.json';
    var es = null, retry = null;
    var connect = function () {
      try { if (es) es.close(); } catch (e) {}
      es = new EventSource(self.fbRef);
      self.es = es;
      var onData = function (e) {
        try {
          var msg = JSON.parse(e.data);
          if (!msg) return;
          // кэш состояния: PUT заменяет, PATCH дополняет (пульт шлёт только изменённые слои — логотипы не гоняются каждый раз)
          var c = self._cache || {};
          if (msg.path === '/') {
            if (e.type === 'put') c = msg.data || {};
            else Object.keys(msg.data || {}).forEach(function (k) { if (msg.data[k] == null) delete c[k]; else c[k] = msg.data[k]; });
          } else if (/^\/[^\/]+$/.test(msg.path)) {
            var k1 = msg.path.slice(1);
            if (msg.data == null) delete c[k1]; else c[k1] = msg.data;
          } else { self._refetch(); return; }
          self._cache = c;
          self._deliver(c);
        } catch (er) {}
      };
      es.addEventListener('put', onData);
      es.addEventListener('patch', onData);
      es.addEventListener('keep-alive', function () { self.onStatus('firebase', true); });
      es.addEventListener('cancel', function () { self.onStatus('firebase', false, 'доступ запрещён правилами базы'); });
      es.onopen = function () { self.onStatus('firebase', true); };
      es.onerror = function () {
        self.onStatus('firebase', false);
        if (es.readyState === 2) { clearTimeout(retry); retry = setTimeout(connect, 2000); }
      };
    };
    connect();
  };
  Bus.prototype._refetch = function () {
    var self = this;
    fetch(this.fbRef, { cache: 'no-store' }).then(function (r) { return r.json(); })
      .then(function (st) { self._cache = st || {}; self._deliver(self._cache); }).catch(function () {});
  };
  Bus.prototype._bc = function () {
    var self = this;
    this.mode = 'local';
    try {
      this.bc = new BroadcastChannel('drone-cg-2026');
      this.bc.onmessage = function (e) { self._deliver(e.data); };
    } catch (e) {}
    // storage-событие как резерв (разные вкладки того же браузера)
    try {
      window.addEventListener('storage', function (e) {
        if (e.key === 'drone-cg-state' && e.newValue) { try { self._deliver(JSON.parse(e.newValue)); } catch (er) {} }
      });
      var saved = localStorage.getItem('drone-cg-state');
      if (saved) setTimeout(function () { self._deliver(JSON.parse(saved)); }, 0);
    } catch (e) {}
    this.onStatus('local', true);
  };
  Bus.prototype.send = function (st, partial) {
    if (this.mode === 'firebase') {
      var self = this, last = this._sent || {}, diff = {}, cur = {};
      if (partial) {
        return fetch(this.fbRef, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(st) })
          .then(function (r) { if (!r.ok) self.onStatus('firebase', false, 'запись запрещена (HTTP ' + r.status + ')'); return r.ok; })
          .catch(function () { self.onStatus('firebase', false); return false; });
      }
      Object.keys(st).concat(Object.keys(last)).forEach(function (k) {
        var j = JSON.stringify(st[k] == null ? null : st[k]);
        cur[k] = j;
        if (last[k] !== j) diff[k] = st[k] == null ? null : st[k];
      });
      var full = !this._sent;            // первая запись после загрузки — целиком
      this._sent = cur;
      return fetch(this.fbRef, { method: full ? 'PUT' : 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(full ? st : diff) })
        .then(function (r) { if (!r.ok) { self._sent = null; self.onStatus('firebase', false, 'запись запрещена (HTTP ' + r.status + ')'); } return r.ok; })
        .catch(function () { self._sent = null; self.onStatus('firebase', false); return false; });
    }
    if (this.mode === 'server') {
      return fetch('api/state', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(st) })
        .then(function (r) { return r.ok; }).catch(function () { return false; });
    }
    try { if (this.bc) this.bc.postMessage(st); } catch (e) {}
    try { localStorage.setItem('drone-cg-state', JSON.stringify(st)); } catch (e) {}
    return Promise.resolve(true);
  };

  return {
    VERSION: '20261212a',   // меняется при каждом выпуске (и в ?v= в html) — графика сама перезагрузится, если пульт новее
    DEFAULT_CONFIG: DEFAULT_CONFIG, SHEET_CATALOG: SHEET_CATALOG, sheetFromName: sheetFromName,
    defaultTitleLayout: defaultTitleLayout, titleRange: titleRange, titleKey: titleKey,
    sheetCsvUrl: sheetCsvUrl,
    parseCSV: parseCSV,
    parseSheet: parseSheet,
    formatName: formatName,
    colRole: colRole,
    colorOf: colorOf,
    normFbUrl: normFbUrl, normRoom: normRoom,
    norm: norm, low: low, upperRu: upperRu, cap: cap, isPlaceholder: isPlaceholder,
    Bus: Bus
  };
});
