/* NoteClean — unit tests for Excel compatibility: formulas (core/formula.js),
 * number formats (core/numfmt.js) and .xlsx export (ui/sheetexport.js).
 * Run: node --test tests/excel.test.js */
'use strict';
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

for (const f of ['core/util', 'core/numfmt', 'core/formula', 'core/zip', 'core/kdf', 'core/crypto', 'core/vault', 'core/store',
  'ui/noteimport', 'ui/sheetimport', 'ui/sheetexport', 'ui/docxcrypt']) {
  require(path.join(__dirname, '..', 'web', f + '.js'));
}
const NC = globalThis.NC;
const FX = NC.formula, NF = NC.numfmt, SI = NC.sheetImport, SE = NC.sheetExport;
const FAST_KDF = { alg: 'pbkdf2-sha512', it: 1000, dkLen: 32 };

const DATA = [
  ['10', 'яблоко', '2025-01-31', '5'],
  ['20', 'груша', '2024-02-29', '3'],
  ['30', 'Яблоко', '2025-12-15', '8'],
  ['', 'apple pie', '', 'TRUE']
];
function sheet(data, extra) {
  return { title: 'T', rows: data.length, cols: Math.max(...data.map((r) => r.length)), data, ...extra };
}
/* видимый результат формулы рядом с DATA */
function calc(f, opts) {
  const s = sheet(DATA.map((r) => r.slice()).concat([['=' + f]]));
  return FX.evaluator(opts).text(s, 4, 0);
}
function check(table) { for (const [f, want] of Object.entries(table)) assert.equal(calc(f), want, f); }

test('formula: operator precedence, types and comparisons follow Excel', () => {
  check({
    '-2^2': '4', '2^3^2': '64', '2^-1': '0.5', '50%*4': '2', '"a"&1&TRUE': 'a1TRUE', '"a""b"': 'a"b',
    '"A"="a"': 'TRUE', '0.1+0.2=0.3': 'TRUE', 'A4=0': 'TRUE', 'A4=""': 'TRUE', '"b">5': 'TRUE', '1/0': '#DIV/0!',
    'B1+1': '#VALUE!', 'NOPE(1)': '#NAME?', 'Z99': '0', 'SUM(A1:A4,"5")': '65', 'COUNT(A1:D4)': '9', '{1,2;3,4}': '1'
  });
});

test('formula: conditions, lookup, text, dates and Russian function names', () => {
  check({
    'SUMIF(A1:A3,">10")': '50', 'SUMIFS(D1:D3,B1:B3,"яблоко",A1:A3,">10")': '8', 'COUNTIF(B1:B4,"*пл*")': '0',
    'COUNTIF(B1:B4,"?блоко")': '2', 'COUNTIF(A6:A9,"")': '4', 'SUMPRODUCT((A1:A3>10)*D1:D3)': '11',
    'VLOOKUP("груша",B1:D3,3,FALSE)': '3', 'IFERROR(VLOOKUP("нет",B1:D3,3,0),"—")': '—', 'INDEX(A1:D3,2,2)': 'груша',
    'MATCH(25,A1:A3)': '2', 'XLOOKUP("груша",B1:B3,D1:D3)': '3', 'SUM(OFFSET(A1,1,0,2,1))': '50', 'SUM(INDIRECT("A1:A3"))': '60',
    'LOOKUP(2,1/(A1:A3=20),D1:D3)': '3', 'IFS(A1>50,1,A1>5,2)': '2', 'IF(A1>50,1)': 'FALSE',
    'C1+1': '2025-02-01', 'C3-C1': '318', 'EOMONTH(C1,1)': '2025-02-28', 'EDATE(C2,-12)': '2023-02-28',
    'DATEDIF(C2,C1,"m")': '11', 'WEEKDAY(C1,2)': '5', 'NETWORKDAYS(C1,C1+10)': '7', 'TEXT(C1,"dd.mm.yyyy")': '31.01.2025',
    'ROUND(2.345,2)': '2.35', 'ROUND(-2.5,0)': '-3', 'MOD(-3,2)': '1', 'PMT(0.01,12,-1000)': '88.8487886783',
    'IPMT(0.01,3,12,-1000,0,1)': '8.3318211362', 'СУММ(A1:A3)': '60', 'ЕСЛИ(A1>5;"да";"нет")': 'да',
    'СЧЁТЕСЛИ(B1:B4;"груша")': '1', 'ТЕКСТ(0,5;"0")': '#VALUE!', 'ИСТИНА': 'TRUE'
  });
});

test('formula: every Russian alias points to a real function', () => {
  const src = require('fs').readFileSync(path.join(__dirname, '..', 'web', 'core', 'formula.js'), 'utf8');
  const block = src.slice(src.indexOf('var RU = Object.create(null);'), src.indexOf("split(' ').forEach(function (w, i, a)"));
  const words = [...block.matchAll(/'([^']+)'/g)].map((m) => m[1]).join('').trim().split(/ +/);
  assert.equal(words.length % 2, 0);
  const known = new Set(FX.functions());
  for (let i = 1; i < words.length; i += 2) assert.ok(known.has(words[i]), words[i - 1] + ' → ' + words[i]);
});

test('formula: cross-sheet references, cycles and chains of 20 000 cells', () => {
  const other = sheet([['7'], ['8']]);
  const resolve = (n) => (n === 'Мой лист' || n === 'Лист2' ? other : null);
  assert.equal(calc("SUM('Мой лист'!A1:A2)+Лист2!A1", { resolve }), '22');
  assert.equal(calc('Нет!A1', { resolve }), '#REF!');

  const cyc = sheet([['=B1', '=A1', '=IFERROR(A1,"x")']]);
  assert.equal(FX.evaluator().text(cyc, 0, 0), '#CIRC!');
  assert.equal(FX.evaluator().text(sheet([['=A1']]), 0, 0), '#CIRC!');

  const n = 20000, rows = [];
  for (let i = 0; i < n; i++) rows.push([i === n - 1 ? '1' : '=A' + (i + 2) + '+1']);
  assert.equal(FX.evaluator().text(sheet(rows), 0, 0), String(n));
  const ring = rows.slice(); ring[n - 1] = ['=A1'];
  assert.equal(FX.evaluator().text(sheet(ring), 0, 0), '#CIRC!');
});

test('formula: inspect rejects what Excel would refuse to open', () => {
  for (const bad of ['A1+', 'FOO(1)', 'ROUND(1)', 'name1', 'SUM(A1', '[1]Sheet!A1', "Sheet1:Sheet3!A1", 'Table1[Col]']) {
    assert.equal(FX.inspect(bad).ok, false, bad);
  }
  assert.equal(FX.inspect('SUM(A1:A3)').array, false);
  assert.equal(FX.inspect('SUM(A1:A3*B1:B3)').array, true);
  assert.equal(FX.inspect('SUMPRODUCT(A1:A3*B1:B3)').array, false);
  assert.equal(FX.inspect('A1:A3*2').array, true);
});

test('numfmt: literals and Excel format codes', () => {
  assert.equal(NF.parseLiteral('2024-02-30').v, '2024-02-30');
  assert.equal(NF.parseLiteral('31.01.2025').v, 45688);
  assert.equal(NF.parseLiteral('12.5%').v, 0.125);
  assert.equal(NF.parseLiteral('1900-01-01').v, 1);
  assert.equal(NF.parseLiteral('1900-03-01').v, 61);
  const cases = [
    [1234567.891, '#,##0.00', '1,234,567.89'], [-5, '0;(0)', '(5)'], [0, '0;-0;"—"', '—'], [0.256, '0.0%', '25.6%'],
    [1234567, '#,##0,"K"', '1,235K'], [12345, '0.00E+00', '1.23E+04'], [12.5, '# ?/?', '12 1/2'], [7, '000', '007'],
    [1234.5, '#,##0.00\\ "₽"', '1,234.50 ₽'], [1234.5, '_-* #,##0.00\\ [$€-407]_-', ' 1,234.50 € '], [79991234567, '+0 (000) 000-00-00', '+7 (999) 123-45-67'],
    [45688, 'dd.mm.yyyy', '31.01.2025'], [45688.75, 'd mmm yy h:mm AM/PM', '31 Jan 25 6:00 PM'], [1.5, '[h]:mm', '36:00'],
    [45688, '[$-419]d mmmm yyyy "г."', '31 января 2025 г.'], [5, '[>3]"много";"мало"', 'много'], [3.14159, 'General', '3.14159'],
    ['abc', '0;0;0;"<"@">"', '<abc>'], [1.005, '0.00', '1.01'], [45688.52, 'hh:mm:ss.00', '12:28:48.00']
  ];
  for (const [v, code, want] of cases) assert.equal(NF.format(v, code), want, code);
  assert.equal(NF.format(1234.5, '#,##0.0', 'ru'), '1\u00a0234.5');
});

async function roundTrip(sheets, opts) {
  const resolve = (n) => sheets.find((s) => ((s.xl && s.xl.name) || s.title).toLowerCase() === n.toLowerCase()) || null;
  return SI.parseBuffer(SE.build(sheets, { resolve, ...opts }), 'out.xlsx');
}

test('export: values, formulas, styles, merges and sizes survive export → import', async () => {
  const main = sheet([
    ['Шапка', '', '', ''],
    ['1234.5', '0.25', '2025-01-31', '007'],
    ['=SUM(A2:A2)*2', '=СУММ(\'Курс $\'!A1:A2)', '=C2+1', '=foo('],
    ['a\nb <&> _x0041_', 'TRUE', '#N/A', '=MAXIFS(A2:A2;B2:B2;">0")'],
    ['+79991234567', '4276123412341234567', '=SUM(A2:B2*A2:B2)', '12:30']
  ], {
    title: 'Main', merges: [[0, 0, 0, 3]], colWidths: [120, 64, 96, 64], rowHeights: [40, 20, 20, 20, 20],
    styles: [{ b: 1, bg: '#ffff00', c: '#ff0000', al: 'center', bd: '1213' }, { nf: '#,##0.00' }, { nf: '0%' }, { wr: 1, va: 'top', st: 1 }],
    cellStyles: { '0,0': 0, '1,0': 1, '1,1': 2, '3,0': 3 }
  });
  const res = await roundTrip([main, sheet([['1'], ['2']], { title: 'Курс $' })]);
  const s = res.sheets[0], style = (rc) => s.styles[s.cellStyles[rc]] || {};
  assert.equal(res.lost, 0);
  assert.deepEqual(s.data, [
    ['Шапка', '', '', ''],
    ['1234.5', '0.25', '2025-01-31', '007'],
    ['=SUM(A2:A2)*2', "=SUM('Курс $'!A1:A2)", '=C2+1', '=foo('],
    ['a\nb <&> _x0041_', 'TRUE', '#N/A', '=MAXIFS(A2:A2,B2:B2,">0")'],
    ['+79991234567', '4276123412341234567', '=SUM(A2:B2*A2:B2)', '12:30']
  ]);
  assert.deepEqual(s.merges, [[0, 0, 0, 3]]);
  assert.deepEqual(s.colWidths, main.colWidths);
  assert.deepEqual(s.rowHeights, main.rowHeights);
  assert.deepEqual(style('0,0'), { b: 1, c: '#ff0000', bg: '#ffff00', al: 'center', bd: '1213' });
  assert.equal(style('1,0').nf, '#,##0.00');
  assert.equal(style('1,1').nf, '0%');
  assert.deepEqual(style('3,0'), { st: 1, wr: 1, va: 'top' });
  /* текст, похожий на число или формулу, остаётся текстом */
  for (const rc of ['1,3', '2,3', '4,0', '4,1']) assert.equal(style(rc).nf, '@', rc);
  assert.equal(FX.evaluator().text(s, 2, 3), '=foo(');
});

test('export: sheet names are valid for Excel and references follow them', async () => {
  const long = 'Очень длинное название таблицы: план/факт [2025]';
  const a = sheet([['1']], { title: long }), b = sheet([["='" + long + "'!A1+1"]], { title: long.toUpperCase() });
  /* имя со скобками нельзя записать в формуле — лист находим по имени книги */
  a.xl = { book: 'x', name: 'План' };
  b.data = [['=План!A1+1']];
  const res = await roundTrip([a, b]);
  assert.equal(res.sheets[0].name, 'План');
  assert.ok(res.sheets[1].name.length <= 31 && !/[[\]:*?/\\]/.test(res.sheets[1].name));
  assert.equal(res.sheets[1].data[0][0], "='План'!A1+1");
  const same = await roundTrip([sheet([['1']], { title: 'x' }), sheet([['2']], { title: 'X' })]);
  assert.deepEqual(same.sheets.map((s) => s.name), ['x', 'X (2)']);
  assert.throws(() => SE.build([sheet([['x'.repeat(32768)]])]), /xlsx-limit/);
});

test('import: unsupported formulas and missing sheets keep the last value and are counted', async () => {
  const x = SE.build([sheet([['5', '=A1*2'], ['=SUM(A1:A1)', '']])], {});
  /* подменяем формулы прямо в файле */
  const text = Buffer.from(x).toString('latin1');
  assert.ok(text.includes('<f>A1*2</f><v>10</v>'));
  const zip = (sheetXml, wb) => NC.zipStore([
    { name: 'xl/workbook.xml', data: Buffer.from(wb || '<workbook xmlns:r="r"><sheets><sheet name="S" r:id="rId1"/></sheets></workbook>') },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from('<Relationships><Relationship Id="rId1" Type="x/worksheet" Target="worksheets/sheet1.xml"/></Relationships>') },
    { name: 'xl/worksheets/sheet1.xml', data: Buffer.from('<worksheet><sheetData>' + sheetXml + '</sheetData></worksheet>') }]);
  const wb = '<workbook xmlns:r="r"><sheets><sheet name="S" r:id="rId1"/></sheets><definedNames>' +
    '<definedName name="Rate">S!$A$1</definedName><definedName name="Rel">S!A1</definedName></definedNames></workbook>';
  const res = await SI.parseBuffer(zip('<row r="1"><c r="A1"><v>5</v></c>' +
    '<c r="B1"><f>CUBEVALUE("x")</f><v>11</v></c><c r="C1"><f>Gone!A1</f><v>12</v></c>' +
    '<c r="D1"><f>Rate*2</f><v>10</v></c><c r="E1"><f>Rel*2</f><v>13</v></c>' +
    '<c r="F1"><f>_xlfn.CONCAT(A1,"x")</f><v>5x</v></c><c r="G1"><f>A1:A3*2</f><v>14</v></c>' +
    '<c r="H1" t="str"><v>=1+1</v></c><c r="I1" t="str"><v>0123</v></c></row>', wb), 'n.xlsx');
  assert.deepEqual(res.sheets[0].data[0], ['5', '11', '12', "=('S'!$A$1)*2", '13', '=CONCAT(A1,"x")', '14', '=1+1', '0123']);
  assert.equal(res.lost, 4);
  const s = res.sheets[0];
  assert.equal(s.styles[s.cellStyles['0,7']].nf, '@');
  assert.equal(s.styles[s.cellStyles['0,8']].nf, '@');
});

test('import: an empty patternFill keeps its place in the fill list', async () => {
  const res = await SI.parseBuffer(NC.zipStore([
    { name: 'xl/styles.xml', data: Buffer.from('<styleSheet><fills><fill><patternFill/></fill><fill><patternFill patternType="gray125"/></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FF1F4E78"/></patternFill></fill><fill/>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFDDEBF7"/></patternFill></fill></fills>' +
      '<cellXfs><xf/><xf fillId="2"/><xf fillId="4"/></cellXfs></styleSheet>') },
    { name: 'xl/worksheets/sheet1.xml', data: Buffer.from('<worksheet><sheetData><row r="1"><c r="A1" s="1"/><c r="B1" s="2"/></row></sheetData></worksheet>') }]), 'f.xlsx');
  assert.deepEqual(res.sheets[0].styles, [{ bg: '#1f4e78' }, { bg: '#ddebf7' }]);
});

test('import: shared formulas do not shift digits in sheet names', async () => {
  const xml = '<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c><c r="B1"><f t="shared" si="0" ref="B1:B2">Sheet1!A1+\'My A1\'!A1</f><v>2</v></c></row>' +
    '<row r="2"><c r="A2"><v>3</v></c><c r="B2"><f t="shared" si="0"/><v>4</v></c></row></sheetData></worksheet>';
  const res = await SI.parseBuffer(NC.zipStore([
    { name: 'xl/workbook.xml', data: Buffer.from('<workbook xmlns:r="r"><sheets><sheet name="Sheet1" r:id="a"/><sheet name="My A1" r:id="b"/></sheets></workbook>') },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from('<Relationships><Relationship Id="a" Type="x/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="b" Type="x/worksheet" Target="worksheets/sheet2.xml"/></Relationships>') },
    { name: 'xl/worksheets/sheet1.xml', data: Buffer.from(xml) }, { name: 'xl/worksheets/sheet2.xml', data: Buffer.from(xml) }]), 'b.xlsx');
  assert.equal(res.sheets[0].data[1][1], "=Sheet1!A2+'My A1'!A2");
});

test('store: merges, workbook links and new style fields are validated and travel in .ncdata', async () => {
  const store = new NC.store(await NC.vault.create('test-pass-1234', null, FAST_KDF), 'devA');
  const a = store.createSheet({
    title: 'Книга — Один', rows: 3, cols: 3, data: [["='Два'!A1"]], xl: { book: 'b1', name: 'Один', no: 0 },
    merges: [[0, 0, 1, 1], [1, 1, 2, 2], [2, 0, 9, 0], [2, 2, 2, 9], 'x', [0, -1, 1, 1]],
    styles: [{ nf: '0.00', bd: '1010', wr: 1, st: 1, va: 'top' }, { nf: 'a\nb', bd: '9999', va: 'x' }], cellStyles: { '0,0': 0 }
  });
  const b = store.createSheet({ title: 'Книга — Два', rows: 1, cols: 1, data: [['5']], xl: { book: 'b1', name: 'Два', no: 1 } });
  assert.deepEqual(a.merges, [[0, 0, 1, 1]]);
  assert.deepEqual(a.styles, [{ st: 1, wr: 1, va: 'top', bd: '1010', nf: '0.00' }, null]);
  assert.equal(store.sheetByName('два', a), b);
  assert.equal(store.sheetByName('Книга — Два', a), b);
  assert.equal(store.sheetByName('Два', null), null);

  const res = store.importData(JSON.parse(JSON.stringify(store.exportData({ sheets: true }))));
  assert.equal(res.sheets, 2);
  const copy = store.listSheets().find((s) => s.title === 'Книга — Один' && s.id !== a.id);
  assert.notEqual(copy.xl.book, 'b1');
  assert.deepEqual(copy.merges, a.merges);
  const linked = store.sheetByName('Два', copy);
  assert.ok(linked && linked !== b && linked.xl.book === copy.xl.book, 'копия ссылается на свою копию');

  store.updateSheet(a.id, { rows: 1 });
  assert.deepEqual(a.merges, [[0, 0, 0, 1]]);
});
