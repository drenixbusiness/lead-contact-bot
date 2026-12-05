const assert = require('assert');
const m = require('../src/features/monday-sync/sync');
const { inShift, clockDue, createScheduler } = require('../src/scheduler');

const quiet = { log() {}, warn() {}, error() {} };

// --- yordamchilar
assert.strictEqual(m.parseNumber('$1,250.00'), 1250);
assert.strictEqual(m.parseNumber(''), null);
assert.strictEqual(m.parseNumber(null), null);
assert.strictEqual(m.parseDate('2025-07-16T10:00:00Z'), '2025-07-16');
assert.strictEqual(m.parseDate('07/16/2025'), '2025-07-16'); // MM/DD/YYYY
assert.strictEqual(m.parseDate('16.07.2025'), '2025-07-16'); // DD.MM.YYYY
assert.strictEqual(m.parseDate('7/6/2025'), '2025-07-06');
assert.strictEqual(m.parseDate('nonsense'), null);
assert.strictEqual(m.parseDate(''), null);
assert.ok(m.sameValue('number', '1,250', 1250.001));
assert.ok(!m.sameValue('number', '', 0));
assert.ok(m.sameValue('date', '07/16/2025', '2025-07-16'));
assert.ok(m.sameValue('text', ' a ', 'a'));
assert.strictEqual(m.normName('  Ahmed  Ali-Williams '), 'ahmed ali williams');
assert.strictEqual(m.normCol('$ MVR'), '$mvr');
assert.notStrictEqual(m.normCol('$MVR'), m.normCol('MVR'));
assert.strictEqual(m.mapValue('whoHired', ' Alex '), 'ALEX');
assert.strictEqual(m.mapValue('whoHired', 'Kevin '), 'Kevin');
assert.strictEqual(m.mapValue('whoHired', ''), '');
assert.strictEqual(m.q("DRIVER HIRING (NEW)"), "'DRIVER HIRING (NEW)'");
assert.strictEqual(m.q("Bob's"), "'Bob''s'");
assert.strictEqual(m.colLetter(0), 'A');
assert.strictEqual(m.colLetter(27), 'AB');

// --- guruhlar: registr/probel, board qoidasi va '*'
assert.strictEqual(m.groupOf('high  Priority', '1').priority, 1);
assert.strictEqual(m.groupOf('Low Priority', '1'), undefined);
const rules = { 9: { groups: { Terminated: { priority: 5, hireStatus: '', terminated: true }, '*': { priority: 3, hireStatus: '' } } }, 8: { groups: { Hired: { priority: 2 } } } };
assert.strictEqual(m.groupOf('terminated', 9, rules).priority, 5);
assert.strictEqual(m.groupOf('Anything', 9, rules).priority, 3);
assert.strictEqual(m.groupOf('Loaded', 8, rules), undefined); // qoida bor, bu guruh yo'q

// --- ustunlar: id, keyin nom; '$' saqlanadi
const cols = [{ id: 'c1', title: 'MVR' }, { id: 'c2', title: '$ MVR' }, { id: 'text_mm5zcsww', title: 'Something' }];
const res = m.resolveColumns(cols, 'B', quiet);
assert.strictEqual(res.mvrCost, 'c2');
assert.strictEqual(res.vin, 'text_mm5zcsww');
assert.strictEqual(res.mvrPts, undefined);

// --- dedup: priority kattasi, teng bo'lsa keyingisi; ismsiz tashlanadi
const it = (id, name, group, cv = []) => ({ id, name, group: { title: group }, column_values: cv });
const ent = (item, boardId = '1') => ({ item, colId: {}, boardId, boardName: 'B' + boardId });
const d = m.pickDrivers([
  ent(it('1', 'Ahmed Ali Williams', 'Hired')),
  ent(it('2', 'AHMED ALI  WILLIAMS', 'Loaded')),
  ent(it('3', 'ahmed-ali williams', 'High priority')),
  ent(it('4', 'Zed', 'Hired')), ent(it('5', 'Zed', 'Hired')),
  ent(it('6', '  ', 'Hired')),
  ent(it('7', 'X', 'Notifications')),
]);
assert.deepStrictEqual(d.wanted.map((e) => e.item.id), ['2', '5']);
assert.strictEqual(d.dropped.length, 3);
assert.deepStrictEqual(d.skipped, { 'B1 / Notifications': 1 });

// --- planChanges
const H = ['No', 'Driver name', 'VIN', 'Hire status', 'Who hired', 'Termination', 'Termination Date', 'Monday ID', '$ MVR', 'Total pts'];
const grid = [
  H,
  ['1', 'Ahmed Ali Williams', 'OLDVIN', '', 'ALEX', '', '', '3400001002', '50', '=X'],
  ['', '', '', '', '', '', '', '', '', ''], // bo'sh qator -> birinchi yangi driver
  ['3', 'Busy Row', '', '', '', '', '', '', '', ''],  // band -> o'tkazib yuboriladi
];
const colId = { vin: 'v', source: 's', terminationDate: 'td' }; // mvrCost boardda YO'Q
const cv = (o) => Object.entries(o).map(([id, text]) => ({ id, text }));
const G = (hireStatus, terminated = false, priority = 2) => ({ hireStatus, terminated, priority });
const wanted = [
  { item: it('3170429120', 'Ahmed Ali Williams', 'Hired', cv({ v: '', s: 'alex' })), colId, group: G('Hired') },
  { item: it('11', 'New One', 'Hired', cv({ v: 'VIN1', s: 'Kevin' })), colId, group: G('Hired') },
  { item: it('12', 'New Two', 'Terminated', cv({ v: '', s: '', td: '16.07.2025' })), colId, group: G('', true, 5) },
];
const { updates, rep } = m.planChanges({ grid, wanted, sheetName: 'DRIVER HIRING (NEW)', log: quiet });
const at = (name, header) => updates.find((u) => u.name === name && u.header === header);
assert.deepStrictEqual(rep, { added: 2, updated: 1, unchanged: 0, cells: 12 });
assert.deepStrictEqual(at('Ahmed Ali Williams', 'Monday ID').values, [[3170429120]]);
assert.deepStrictEqual(at('Ahmed Ali Williams', 'VIN').values, [['']]);         // manba bor, bo'sh -> tozalash
assert.strictEqual(at('Ahmed Ali Williams', '$ MVR'), undefined);                // manba yo'q -> tegilmaydi
assert.strictEqual(at('Ahmed Ali Williams', 'Who hired'), undefined);            // ALEX == ALEX
assert.strictEqual(at('New One', 'Driver name').range, "'DRIVER HIRING (NEW)'!B3");
assert.deepStrictEqual(at('New One', 'No').values, [[2]]);
assert.strictEqual(at('New Two', 'Driver name').range, "'DRIVER HIRING (NEW)'!B5"); // band qator 4 o'tkazildi
assert.deepStrictEqual(at('New Two', 'No').values, [[4]]);
assert.deepStrictEqual(at('New Two', 'Termination Date').values, [['2025-07-16']]);
assert.deepStrictEqual(at('New Two', 'Termination').values, [['Terminated']]);
assert.ok(!updates.some((u) => u.header === 'Total pts'));

// --- Termination reason: faqat terminated guruhda, "Reason/Note of Termination" dan; boshqalarda tozalanadi
{
  const g2 = [['Driver name', 'Termination reason'], ['Old Term', 'stale note'], ['Active', 'leftover']];
  const cid = { terminationNote: 'tn' };
  const w2 = [
    { item: it('21', 'Old Term', 'Terminated', cv({ tn: 'issue with the truck' })), colId: cid, group: G('', true, 5) },
    { item: it('22', 'Active', 'Hired', cv({ tn: 'x' })), colId: cid, group: G('Hired') },
  ];
  const r2 = m.planChanges({ grid: g2, wanted: w2, sheetName: 'S', log: quiet }).updates;
  assert.deepStrictEqual(r2.map((u) => [u.name, u.values[0][0]]), [['Old Term', 'issue with the truck'], ['Active', '']]);
}

// --- LEADS (NEW): State ustuni
assert.strictEqual(require('../src/index').buildRow({ state: 'TX', arrival: new Date() }, null, 'UTC').State, 'TX');

// --- dropdown: aynan (registri bilan); tozalash doim ruxsat
const whoCol = H.indexOf('Who hired');
const kevin = at('New One', 'Who hired');
const ruleMap = new Map([[`${whoCol}:${kevin.row}`, new Set(['ALEX', 'ISAAC'])]]);
const blocked = m.blockedBy(updates, ruleMap);
assert.deepStrictEqual([...blocked].map((u) => u.values[0][0]), ['Kevin']);
assert.deepStrictEqual(m.blockedReport(blocked), ['Who hired: "Kevin" -> New One']);
assert.strictEqual(m.blockedBy([{ col: whoCol, row: kevin.row, values: [['']] }], ruleMap).size, 0);

// --- yozish: faqat {range, values}; rad etilsa ustunma-ustun
(async () => {
  const sent = [];
  const fake = { spreadsheets: { values: { batchUpdate: async ({ requestBody }) => {
    sent.push(requestBody.data);
    if (requestBody.data.some((x) => x.range.includes('!E'))) throw new Error('validation');
  } } } };
  const list = [
    { range: 'S!B2', values: [['a']], col: 1, header: 'Driver name' },
    { range: 'S!E2', values: [['bad']], col: 4, header: 'Who hired' },
  ];
  const r = await m.writeAll(fake, 'id', list, quiet);
  assert.strictEqual(r.written, 1);
  assert.strictEqual(r.failed.length, 1);
  assert.ok(sent.every((data) => data.every((x) => Object.keys(x).join() === 'range,values')));

  // --- jadval
  const day = { days: [0, 1, 2, 3, 4, 5, 6], start: '00:00', end: '24:00' };
  const night = { days: [1], start: '20:00', end: '06:00' };
  assert.ok(inShift(day, { dow: 3, hour: 23, minute: 59 }));
  assert.ok(inShift(night, { dow: 1, hour: 2, minute: 0 }));
  assert.ok(!inShift(night, { dow: 1, hour: 12, minute: 0 }));
  const S = { shift: night, everyMinutes: 10, offHours: 2 };
  assert.strictEqual(clockDue(S, { dow: 1, hour: 21, minute: 30 }), 'smena');
  assert.strictEqual(clockDue(S, { dow: 1, hour: 21, minute: 35 }), null);
  assert.strictEqual(clockDue(S, { dow: 1, hour: 12, minute: 0 }), 'smenadan tashqari');
  assert.strictEqual(clockDue(S, { dow: 1, hour: 13, minute: 0 }), null);

  // xato boshqa ishni to'xtatmaydi; ishga tushishi bilan bir marta yuradi
  const ran = [];
  const sch = createScheduler({ tickMs: 1e9, log: quiet });
  sch.add({ name: 'bad', everyMs: 1e9, run: async () => { ran.push('bad'); throw new Error('boom'); } });
  sch.add({ name: 'ok', schedule: { timezone: 'Asia/Tashkent', shift: day, everyMinutes: 10, offHours: 2 }, run: async () => { ran.push('ok'); } });
  await sch.start();
  sch.stop();
  assert.deepStrictEqual(ran, ['bad', 'ok']);

  console.log('monday-sync testlari o\'tdi');
})().catch((e) => { console.error(e); process.exit(1); });
