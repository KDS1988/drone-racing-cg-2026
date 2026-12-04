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
