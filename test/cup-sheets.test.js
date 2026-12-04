const assert = require('node:assert/strict');
const test = require('node:test');
const CG = require('../js/core.js');

function findSheet(name) {
  return CG.DEFAULT_CONFIG.sheets.find(sheet => sheet.name === name);
}

test('Cup team roster reads column B and combines each pair of pilots', () => {
  const sheet = findSheet('330 КЗ М');
  assert.equal(new URL(CG.sheetCsvUrl(CG.DEFAULT_CONFIG, sheet)).searchParams.get('gid'), '1391772719');
  assert.equal(CG.DEFAULT_CONFIG.sheetId, '1hE-3fbLFbXTHFF-0ONRjyVi-jYw-YVRCluGbRtIOdGk');
  const parsed = CG.parseSheet([
    ['№', 'ФИО', 'Регион', 'Дата рождения', 'Возраст', 'Время Квал.', 'Место\nКвал.', 'Место\nГрупп.', 'Разряд'],
    ['1', 'Иванов Иван', 'Регион', '', '', '30,10', '1', '2', 'КМС'],
    ['', 'Петров Пётр', 'Регион', '', '', '32,20', '', '', 'МС']
  ], sheet);
  assert.equal(parsed.quali.items.length, 1);
  const [team] = parsed.quali.items;
  assert.deepEqual(team.pilotsRaw, ['Иванов Иван', 'Петров Пётр']);
  assert.equal(team.region, 'Регион');
  assert.equal(team.time, '30,10 | 32,20');
  assert.equal(team.placeQ, '1');
  assert.equal(team.placeG, '2');
  assert.equal(team.grade, 'КМС | МС');
});

test('Cup 330 КЗ М reads its four official ranges and excludes other blocks', () => {
  const sheet = findSheet('330 КЗ М');
  const grid = Array.from({ length: 940 }, () => []);
  function write(row, col, ...values) {
    values.forEach((value, i) => { grid[row - 1][col - 1 + i] = value; });
  }
  const qual = ['Место', 'Пилот', 'Канал', 'Цвет', 'Круги', 'Лучший круг', 'Время', 'Нарушения'];
  write(6, 6, 'КЛАСС 330 КОМАНДНЫЙ ЗАЧЁТ');
  write(10, 1, '№', 'ФИО', 'Регион');
  write(11, 1, '1', 'Абрамов Андрей', 'Регион');
  write(11, 12, ...qual, 'Соседняя колонка');
  write(12, 13, 'Иванов Иван');
  write(13, 13, 'Петров Пётр');
  write(28, 13, 'Пилот за пределами первой группы');
  write(30, 12, ...qual);
  write(31, 13, 'Орлов Олег');
  write(49, 12, ...qual);
  write(65, 13, 'Зотов Захар');
  write(9, 22, 'Финал');
  write(12, 22, 'Место', 'Пилот', 'Канал', 'Цвет', 'Круги', 'Время', 'Дроны', 'Питстопы', 'Нарушения', 'Штраф', 'Соседняя колонка');
  write(13, 23, 'Антонов Антон', 'L7');
  write(28, 23, 'Фёдоров Фёдор');
  write(29, 23, 'Пилот за пределами финала');
  write(885, 31, 'Квалификация 1 группа');
  write(886, 31, ...qual);
  write(887, 32, 'Пилот из нижнего блока');

  const p = CG.parseSheet(grid, sheet, CG.DEFAULT_CONFIG.sheetId);
  assert.equal(p.quali.items.length, 1);
  assert.deepEqual(p.blocks.map(b => [b.stage, b.group, b.row + 1, b.col + 1]), [
    ['Квалификация', '1', 11, 12], ['Квалификация', '2', 30, 12],
    ['Квалификация', '3', 49, 12], ['Финал', null, 12, 22]
  ]);
  assert.deepEqual(p.blocks.map(b => b.rows.flatMap(r => r.pilotsRaw)), [
    ['Иванов Иван', 'Петров Пётр'], ['Орлов Олег'], ['Зотов Захар'], ['Антонов Антон', 'Фёдоров Фёдор']
  ]);
  assert.equal(p.blocks[0].columns.at(-1).label, 'Нарушения');
  assert.equal(p.blocks[3].columns.at(-1).label, 'Штраф');
  assert.equal(p.blocks[3].rows[0].cells.c23, 'L7');
  assert(CG.parseSheet(grid, sheet, 'another-book').blocks.some(b => b.row + 1 === 886));
});

test('older roster with rating in B keeps its column C mapping', () => {
  const parsed = CG.parseSheet([
    ['№', 'Рейтинг региона', 'ФИО', 'Регион', 'Округ', 'Время Квал.'],
    ['1', '7', 'Иванов Иван', 'Регион', 'Округ', '30,10']
  ], findSheet('75 ЛЗ М'));
  const [pilot] = parsed.quali.items;
  assert.equal(pilot.rating, '7');
  assert.equal(pilot.okrug, 'Округ');
  assert.equal(pilot.time, '30,10');
});

test('settings bind two titles from the same header row and recognise a header inside a range', () => {
  const parsed = CG.parseSheet([
    ['', 'Место', 'Пилот', 'Цвет', '', 'ФИО', 'Регион'],
    ['', '1', 'Иванов Иван', 'красный', '', 'Орлов Олег', 'Москва'],
    ['', '2', 'Петров Пётр', 'синий', '', 'Лебедев Лев', 'Тула'],
    [],
    ['', 'Место', 'Пилот'],
    ['', '1', 'Фёдоров Фёдор']
  ], findSheet('330 КЗ М'), CG.DEFAULT_CONFIG.sheetId, {
    auto: true, bindings: [
      { id: 'rank', title: 'Отбор', range: '$B$1:$D$3', rows: 'single' },
      { id: 'list', title: 'Пилоты по регионам', range: 'F1:G3', rows: 'single' },
      { id: 'late', title: 'Финал', range: 'B4:C6', rows: 'single' }
    ]
  });
  assert.equal(parsed.bindingErrors.length, 0);
  assert.equal(parsed.blocks.length, 3);
  assert.deepEqual(parsed.blocks.find(b => b.id === 'rank').rows.map(row => row.pilotsRaw), [['Иванов Иван'], ['Петров Пётр']]);
  const regions = parsed.blocks.find(b => b.id === 'list');
  assert.equal(regions.columns[1].role, 'region');
  assert.equal(regions.rows[1].cells.c6, 'Тула');
  assert.equal(parsed.blocks.find(b => b.id === 'late').rows[0].pilotsRaw[0], 'Фёдоров Фёдор');
});

test('manual ranges can replace the roster and report unrecognised headings', () => {
  const parsed = CG.parseSheet([
    ['№', 'ФИО', 'Регион', '', '№', 'Участник', 'Регион'],
    ['1', 'Иванов Иван', 'Москва', '', '104', 'Орлов Олег', 'Тула'],
    ['', '', '', '', '105', 'Лебедев Лев', 'Омск']
  ], findSheet('330 КЗ М'), CG.DEFAULT_CONFIG.sheetId, {
    auto: false, bindings: [
      { id: 'roster', title: 'Общая таблица', range: 'E1:G3', rows: 'single' },
      { id: 'broken', title: 'Финал', range: 'C1:D3' }
    ]
  });
  assert.deepEqual(parsed.quali.items.map(row => row.pilotsRaw[0]), ['Орлов Олег', 'Лебедев Лев']);
  assert.equal(parsed.quali.team, false);
  assert.equal(parsed.blocks.length, 0);
  assert.match(parsed.bindingErrors[0], /Финал \(C1:D3\).*нет шапки/);
  assert.equal(CG.titleRange('A1:A1'), null);
  assert.equal(CG.titleRange('D3:B9'), null);
  assert.equal(CG.titleRange('$ae$886:$al$902').notation, 'AE886:AL902');
});

test('team qualifying table keeps violations after a gap in its headings', () => {
  const parsed = CG.parseSheet([
    ['', 'Квалификация 2 группа'],
    ['', 'Место', 'Пилот', 'Канал', 'Цвет', '', '', '', 'Нарушения'],
    ['', '', 'Иванов Иван', 'R1', 'красный', '', '', '', 'Предупреждение'],
    ['', '', 'Петров Пётр']
  ], findSheet('75 КЗ Ж'));
  const [group] = parsed.blocks;
  assert.equal(group.label, 'КВАЛИФИКАЦИЯ · ГРУППА 2');
  assert.equal(group.rows[0].cells.c8, 'Предупреждение');
});

test('simulator finals read map scores and final place after blank heading cells', () => {
  const parsed = CG.parseSheet([
    ['КЛАСС ТЕХНИЧЕСКИЙ СИМУЛЯТОР ЛИЧНЫЙ ЗАЧЁТ', 'Финал'],
    ['', 'Ранг', 'Пилот', 'Никнейм', '1', '2', '3', '', 'Сумма', 'Место'],
    [], [], [], [],
    ['', '1', 'Иванов Иван', 'Пилот', '13', '15', '17', '', '45', '1']
  ], findSheet('ТС ЛЗ М'));
  assert.equal(parsed.short, 'ТС ЛЗ М');
  const [final] = parsed.blocks;
  assert.equal(final.stage, 'Финал');
  assert.equal(final.rows[0].cells.c8, '45');
  assert.equal(final.rows[0].cells.c9, '1');
});

test('team simulator final displays both pilots on a single row', () => {
  const parsed = CG.parseSheet([
    ['', 'Финал'],
    ['', 'Ранг', 'Пилот', 'Никнейм', '1', '2', '3', 'Сумма', 'Место'],
    ['', '1', 'Иванов Иван', 'Первый', '13', '15', '17', '90', '1'],
    ['', '', 'Петров Пётр', 'Второй', '12', '16', '17']
  ], findSheet('ТС КЗ М'));
  const [final] = parsed.blocks;
  assert.equal(final.rows.length, 1);
  assert.deepEqual(final.rows[0].pilotsRaw, ['Иванов Иван', 'Петров Пётр']);
  assert.equal(final.rows[0].cells.c4, '13 | 12');
  assert.equal(final.rows[0].cells.c7, '90');
});
