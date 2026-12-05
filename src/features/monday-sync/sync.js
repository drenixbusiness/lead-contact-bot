/**
 * monday-sync: Monday (3 board) -> Google Sheets "DRIVER HIRING (NEW)" — UPSERT.
 *
 * Driver ismi bo'yicha qator topiladi. Bitta driver bir nechta guruh/boardda uchrasa,
 * priority kattasi olinadi va YANGI QATOR OCHILMAYDI. Faqat FIELD_MAP ustunlariga tegadi.
 *
 *   node src/index.js monday-sync --dry          hech narsa yozmaydi
 *   node src/index.js monday-sync --dry --audit  har bir maydon qayerdan kelgani
 *   node src/index.js monday-sync                yozadi
 *   node src/index.js monday-sync status         oxirgi natija
 */
const fs = require('fs');
const cfg = require('../../config');
const { BOARD_RULES, GROUPS, MONDAY_COLUMNS, VALUE_MAP, FIELD_MAP, SETTINGS } = require('./config');

/* ═══════════════ Yordamchilar ═══════════════ */

const normName = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** "High Priority" == "high  priority" */
const normGroup = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
/** Monday ustun nomi: probelsiz, kichik harf, '$' SAQLANADI ("$MVR" != "MVR") */
const normCol = (s) => String(s).toLowerCase().replace(/\s+/g, '');
/** Sheets diapazoni uchun varaq nomi: 'DRIVER HIRING (NEW)' (ichidagi ' -> '') */
const q = (title) => `'${String(title).replace(/'/g, "''")}'`;

const GROUP_BY_NAME = new Map(Object.entries(GROUPS).map(([k, v]) => [normGroup(k), { ...v, title: k }]));

/** Guruh qoidasi: avval board qoidasi (BOARD_RULES[id].groups), keyin umumiy GROUPS. */
function groupOf(title, boardId, rules = BOARD_RULES, groups = GROUP_BY_NAME) {
  const own = rules[String(boardId)]?.groups;
  if (own) {
    const t = normGroup(title);
    for (const [k, v] of Object.entries(own)) {
      if (k !== '*' && normGroup(k) === t) return { ...v, title };
    }
    if (own['*']) return { ...own['*'], title };
    return undefined; // boardda qoida bor, lekin bu guruh unga kirmaydi
  }
  return groups.get(normGroup(title));
}

function colLetter(i) {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** "$1,250.00" -> 1250 ; bo'sh -> null */
function parseNumber(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = parseFloat(String(v).replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? n : null;
}

/** "2025-07-16..." | "07/16/2025" (MM/DD) | "16.07.2025" (DD.MM) -> "2025-07-16" ; o'qib bo'lmasa null */
function parseDate(v) {
  if (v === null || v === undefined || v === '') return null;
  const s = String(v).trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})([/.])(\d{1,2})\2(\d{4})/);
  if (m) {
    const [, a, sep, b, y] = m;
    const [mm, dd] = sep === '.' ? [b, a] : [a, b];
    return `${y}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}`;
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

function sameValue(type, a, b) {
  if (type === 'number') {
    const x = parseNumber(a), y = parseNumber(b);
    if (x === null && y === null) return true;
    if (x === null || y === null) return false;
    return Math.abs(x - y) < 0.005;
  }
  if (type === 'date') return parseDate(a) === parseDate(b);
  return String(a ?? '').trim() === String(b ?? '').trim();
}

/** Yozish uchun: raqam -> number, sana -> "YYYY-MM-DD", matn -> trim */
function toCell(type, v) {
  if (type === 'number') return parseNumber(v);
  if (type === 'date') return parseDate(v);
  return String(v ?? '').trim();
}

/** Lug'at: kalit trim + kichik harf bo'yicha; topilmasa Monday qiymati (trim) */
function mapValue(dict, v) {
  if (!v) return '';
  const key = String(v).trim().toLowerCase();
  const t = VALUE_MAP[dict] || {};
  const hit = Object.keys(t).find((k) => k.trim().toLowerCase() === key);
  return hit ? t[hit] : String(v).trim();
}

/* ═══════════════ Monday ═══════════════ */

const ITEM_FIELDS = `
  id
  name
  group { id title }
  column_values {
    id text value
    ... on MirrorValue { display_value }
    ... on BoardRelationValue { display_value }
    ... on FormulaValue { display_value }
  }
`;

async function monday(query, variables = {}, retries = 3) {
  for (let a = 0; a <= retries; a++) {
    const res = await fetch('https://api.monday.com/v2', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: cfg.mondaySync.token, 'API-Version': '2024-10' },
      body: JSON.stringify({ query, variables }),
    });
    if ((res.status === 429 || res.status >= 500) && a < retries) {
      const wait = Number(res.headers.get('retry-after') || 0) * 1000 || 2000 * (a + 1);
      console.warn(`  Monday ${res.status}, ${wait}ms kutish...`);
      await new Promise((r) => setTimeout(r, wait));
      continue;
    }
    const body = await res.json();
    if (body.errors) throw new Error('Monday: ' + JSON.stringify(body.errors));
    return body.data;
  }
  throw new Error('Monday: urinishlar tugadi');
}

async function fetchBoard(boardId) {
  const first = await monday(
    `query ($id: [ID!]) {
       boards (ids: $id) {
         name
         columns { id title type }
         items_page (limit: 100) { cursor items { ${ITEM_FIELDS} } }
       }
     }`,
    { id: [String(boardId)] }
  );
  const board = first.boards?.[0];
  if (!board) throw new Error('Board topilmadi: ' + boardId);
  const items = [...board.items_page.items];
  let cursor = board.items_page.cursor;
  while (cursor) {
    const next = await monday(
      `query ($c: String!) { next_items_page (cursor: $c, limit: 100) { cursor items { ${ITEM_FIELDS} } } }`,
      { c: cursor }
    );
    items.push(...next.next_items_page.items);
    cursor = next.next_items_page.cursor;
  }
  return { name: board.name, columns: board.columns, items };
}

/** MONDAY_COLUMNS nomzodlarini shu boarddagi haqiqiy ustun id lariga bog'laydi (logga yozadi). */
function resolveColumns(columns, boardName, log = console) {
  const resolved = {}, missing = [];
  for (const [key, candidates] of Object.entries(MONDAY_COLUMNS)) {
    const list = Array.isArray(candidates) ? candidates : [candidates];
    let hit = null;
    for (const cand of list) {
      hit = columns.find((x) => x.id === cand) || columns.find((x) => normCol(x.title) === normCol(cand));
      if (hit) break;
    }
    if (hit) resolved[key] = hit.id;
    else missing.push(`${key} (${list.join(' / ')})`);
  }

  log.log(`\nMonday ustunlari — "${boardName}":`);
  for (const [k, id] of Object.entries(resolved)) log.log(`  ${k.padEnd(15)} -> "${columns.find((c) => c.id === id).title}"`);
  const used = {};
  for (const [k, id] of Object.entries(resolved)) (used[id] ||= []).push(k);
  Object.entries(used).filter(([, ks]) => ks.length > 1).forEach(([id, ks]) =>
    log.warn(`  DIQQAT: ${ks.join(' va ')} bitta ustunga tushdi -> ${id}`));
  if (missing.length) {
    log.warn('  TOPILMADI (bu ustunlarga TEGILMAYDI):');
    missing.forEach((m) => log.warn(`    ${m}`));
  }
  return resolved;
}

/* ═══════════════ Dedup ═══════════════ */

/** entries: [{ item, colId, boardId, boardName }] -> { wanted, dropped, skipped } */
function pickDrivers(entries) {
  const picked = new Map(); // normName -> entry
  const dropped = [];
  const skipped = {};
  for (const e of entries) {
    const g = groupOf(e.item.group.title, e.boardId);
    if (!g) {
      const k = `${e.boardName} / ${e.item.group.title}`;
      skipped[k] = (skipped[k] || 0) + 1;
      continue;
    }
    const key = normName(e.item.name);
    if (!key) continue; // ismsiz item
    const cur = { ...e, group: g };
    const prev = picked.get(key);
    if (!prev) { picked.set(key, cur); continue; }
    if (g.priority >= prev.group.priority) {
      picked.set(key, cur);
      dropped.push(`${e.item.name}: ${prev.item.group.title} -> ${e.item.group.title} olindi`);
    } else {
      dropped.push(`${e.item.name}: ${e.item.group.title} tashlandi, ${prev.item.group.title} qoldi`);
    }
  }
  return { wanted: [...picked.values()], dropped, skipped };
}

/* ═══════════════ Farqlarni hisoblash ═══════════════ */

/**
 * grid — Sheets varag'i (FORMATTED_VALUE). O'zgartiriladi (yangi qatorlar band qilinadi).
 * Qaytaradi: { updates: [{range, values, col, row, header, name}], rep }
 */
function planChanges({ grid, wanted, sheetName, dry = false, audit = false, colTitle = new Map(), log = console }) {
  const headerIdx = SETTINGS.headerRow - 1;
  const header = grid[headerIdx] || [];
  if (!header.length) throw new Error(`Sarlavha qatori (${SETTINGS.headerRow}) bo'sh`);

  const colOf = (t) => header.findIndex((h) => String(h).trim().toLowerCase() === String(t).trim().toLowerCase());
  const nameCol = colOf(SETTINGS.nameHeader);
  const noCol = colOf(SETTINGS.noHeader);
  if (nameCol < 0) throw new Error(`"${SETTINGS.nameHeader}" ustuni topilmadi`);

  const fields = FIELD_MAP.map((f) => ({ ...f, col: colOf(f.header) }));
  fields.filter((f) => f.col < 0).forEach((f) => log.warn(`Eslatma: Sheetsda "${f.header}" ustuni yo'q`));

  // mavjud qatorlar indeksi
  const rowOfName = new Map();
  const sheetDupes = [];
  for (let r = headerIdx + 1; r < grid.length; r++) {
    const nm = normName((grid[r] || [])[nameCol]);
    if (!nm) continue;
    if (rowOfName.has(nm)) sheetDupes.push(`${grid[r][nameCol]} (qator ${r + 1})`);
    else rowOfName.set(nm, r);
  }
  if (sheetDupes.length) log.warn(`\nSheetsda dublikat ism: ${sheetDupes.join(', ')} — birinchisi ishlatiladi`);

  // yangi driver uchun navbatdagi BO'SH qator (band qatorlar har safar o'tkazib yuboriladi)
  const rowEmpty = (r) => !String((grid[r] || [])[nameCol] || '').trim();
  let nextFree = headerIdx + 1;
  const takeFreeRow = () => {
    while (nextFree < grid.length && !rowEmpty(nextFree)) nextFree++;
    return nextFree++;
  };

  const updates = [];
  const rep = { added: 0, updated: 0, unchanged: 0, cells: 0 };
  const cellRef = (c, r) => `${q(sheetName)}!${colLetter(c)}${r + 1}`;

  for (const { item, colId, group, boardName } of wanted) {
    const raw = Object.fromEntries(item.column_values.map((cv) => [cv.id, cv.display_value ?? cv.text ?? '']));
    let touched = [];
    const ctx = {
      group,
      col: (key) => { touched.push(key); return colId[key] ? raw[colId[key]] || '' : ''; },
      map: mapValue,
    };

    const nm = normName(item.name);
    let row = rowOfName.get(nm);
    let isNew = false;
    if (row === undefined) {
      row = takeFreeRow();
      isNew = true;
      grid[row] = grid[row] || [];
      rowOfName.set(nm, row);
      if (noCol >= 0 && !String(grid[row][noCol] || '').trim()) {
        updates.push({ range: cellRef(noCol, row), values: [[row - headerIdx]], col: noCol, row, header: SETTINGS.noHeader, name: item.name, isNew: true });
      }
    }

    let changed = 0;
    if (audit) log.log(`\n--- ${item.name}  [${boardName || ''} / ${item.group.title}]`);

    for (const f of fields) {
      if (f.col < 0) continue;
      touched = [];
      const src = f.value(item, ctx);
      let next = toCell(f.type, src);
      const curr = (grid[row] || [])[f.col];

      /* Manba bormi?
         - birorta kalit o'qilmagan (guruhdan kelgan)   -> bor
         - o'qilgan kalitlardan biri shu boardda bor    -> bor
         - o'qilgan kalitlarning hech biri boardda yo'q -> YO'Q */
      const sourceKnown = touched.length === 0 || touched.some((k) => colId[k]);
      const empty = next === null || next === '';

      if (audit) {
        const from = touched.length
          ? touched.map((k) => (colId[k] ? `"${colTitle.get(colId[k]) || colId[k]}"` : `${k}:YO'Q`)).join(', ')
          : 'guruh';
        log.log(`   ${f.header.padEnd(20)} | monday: ${String(src ?? '').padEnd(14)} | sheets: ${String(curr ?? '').padEnd(14)} | manba: ${from}`);
      }

      if (empty) {
        if (!sourceKnown) continue;     // Monday'da ustun yo'q -> Sheets qiymatiga tegilmaydi
        if (!SETTINGS.mirror) continue; // mirror o'chiq -> eski qiymat qoladi
        next = '';                      // mirror: Sheets katagi tozalanadi
      }
      if (sameValue(f.type, curr, next)) continue;
      if (String(curr ?? '').trim() && !SETTINGS.overwriteExisting) continue;

      updates.push({ range: cellRef(f.col, row), values: [[next]], col: f.col, row, header: f.header, name: item.name, isNew });
      changed++;
      if (dry || audit) {
        const mark = next === '' ? 'TOZALASH' : `"${next}"`;
        log.log(`  ${isNew ? '+' : '~'} ${item.name.padEnd(22)} | ${f.header.padEnd(20)} "${curr ?? ''}" -> ${mark}`);
      }
    }

    rep.cells += changed;
    if (isNew) rep.added++;
    else if (changed) rep.updated++;
    else rep.unchanged++;
  }
  return { updates, rep };
}

/* ═══════════════ Dropdown himoyasi ═══════════════ */

/** Yoziladigan kataklardagi qat'iy (strict) ONE_OF_LIST qoidalari: Map("ustun:qator" -> Set) */
async function listRules(sheets, sheetId, sheetName, updates) {
  const span = new Map(); // ustun -> [min qator, max qator]
  for (const u of updates) {
    const v = u.values[0][0];
    if (v === '' || v === null) continue; // tozalashga dropdown xalaqit bermaydi
    const s = span.get(u.col);
    span.set(u.col, s ? [Math.min(s[0], u.row), Math.max(s[1], u.row)] : [u.row, u.row]);
  }
  const rules = new Map();
  if (!span.size) return rules;

  const res = await sheets.spreadsheets.get({
    spreadsheetId: sheetId,
    ranges: [...span].map(([c, [a, b]]) => `${q(sheetName)}!${colLetter(c)}${a + 1}:${colLetter(c)}${b + 1}`),
    fields: 'sheets(data(startRow,startColumn,rowData(values(dataValidation))))',
  });
  for (const d of res.data.sheets?.[0]?.data || []) {
    (d.rowData || []).forEach((rd, i) => {
      (rd.values || []).forEach((cell, j) => {
        const dv = cell.dataValidation;
        if (!dv?.strict || dv.condition?.type !== 'ONE_OF_LIST') return;
        const allowed = new Set((dv.condition.values || []).map((x) => String(x.userEnteredValue ?? '')));
        rules.set(`${(d.startColumn || 0) + j}:${(d.startRow || 0) + i}`, allowed);
      });
    });
  }
  return rules;
}

/** Dropdown ro'yxatida AYNAN (registri bilan) yo'q qiymatlar. Tozalash doim ruxsat. */
function blockedBy(updates, rules) {
  return new Set(updates.filter((u) => {
    const allowed = rules.get(`${u.col}:${u.row}`);
    const v = u.values[0][0];
    return allowed && v !== '' && v !== null && !allowed.has(String(v));
  }));
}

function blockedReport(blocked) {
  const byVal = {};
  for (const u of blocked) (byVal[`${u.header}: "${u.values[0][0]}"`] ||= []).push(u.name);
  return Object.entries(byVal).map(([k, names]) => `${k} -> ${names.join(', ')}`);
}

/* ═══════════════ Yozish ═══════════════ */

/** API ga FAQAT {range, values} yuboriladi (ichki maydonlar "Unknown name" xatosini beradi). */
function writeCells(sheets, sheetId, list) {
  return sheets.spreadsheets.values.batchUpdate({
    spreadsheetId: sheetId,
    requestBody: { valueInputOption: 'USER_ENTERED', data: list.map(({ range, values }) => ({ range, values })) },
  });
}

/** Yangi qatorlar grid'dan chiqib ketsa — qator qo'shamiz. */
async function ensureRows(sheets, sheetId, sheetName, maxRow) {
  const meta = await sheets.spreadsheets.get({ spreadsheetId: sheetId, fields: 'sheets.properties(sheetId,title,gridProperties.rowCount)' });
  const p = meta.data.sheets.find((s) => s.properties.title === sheetName)?.properties;
  if (!p || p.gridProperties.rowCount >= maxRow + 1) return;
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: sheetId,
    requestBody: { requests: [{ appendDimension: { sheetId: p.sheetId, dimension: 'ROWS', length: maxRow + 1 - p.gridProperties.rowCount + 50 } }] },
  });
}

/** 500 tadan; bo'lak rad etilsa — ustunma-ustun qayta. */
async function writeAll(sheets, sheetId, toWrite, log = console) {
  let written = 0;
  const failed = [];
  for (let i = 0; i < toWrite.length; i += SETTINGS.writeChunk) {
    const chunk = toWrite.slice(i, i + SETTINGS.writeChunk);
    try {
      await writeCells(sheets, sheetId, chunk);
      written += chunk.length;
    } catch (e) {
      log.warn(`  Yozishda xato: ${e.message}\n  Ustunma-ustun qayta urinilmoqda...`);
      const byCol = new Map();
      for (const u of chunk) {
        if (!byCol.has(u.col)) byCol.set(u.col, []);
        byCol.get(u.col).push(u);
      }
      for (const list of byCol.values()) {
        try {
          await writeCells(sheets, sheetId, list);
          written += list.length;
        } catch (e2) {
          failed.push(`${list[0].header} (${list.length} katak): ${e2.message}`);
        }
      }
    }
  }
  return { written, failed };
}

/* ═══════════════ Asosiy ═══════════════ */

function saveState(state) {
  try { fs.writeFileSync(cfg.mondaySync.stateFile, JSON.stringify(state, null, 2)); } catch { /* holat fayli majburiy emas */ }
}
function readState() {
  try { return JSON.parse(fs.readFileSync(cfg.mondaySync.stateFile, 'utf8')); } catch { return null; }
}

/** Bitta yugurish. Xato bo'lsa — tashlaydi (chaqiruvchi ushlaydi), holat faylga yoziladi. */
async function runMondaySync({ dry = false, audit = false, only = null } = {}) {
  const ms = cfg.mondaySync;
  const t0 = Date.now();
  const state = { startedAt: new Date().toISOString(), mode: dry ? (audit ? 'audit' : 'dry') : 'sync', ok: false };
  try {
    for (const [k, v] of Object.entries({ MONDAY_TOKEN: ms.token, MONDAY_SYNC_SHEET_ID: ms.sheetId, MONDAY_SYNC_SHEET_NAME: ms.sheetName })) {
      if (!v) throw new Error(`.env da ${k} yo'q`);
    }
    if (!ms.boardIds.length) throw new Error(".env da MONDAY_SYNC_BOARD_IDS yo'q");
    if (dry) console.log('\n*** DRY RUN — hech narsa yozilmaydi ***');

    /* 1. Monday */
    const entries = [];
    const allGroupTitles = new Set();
    const colTitle = new Map();
    for (const bid of ms.boardIds) {
      const board = await fetchBoard(bid);
      const colId = resolveColumns(board.columns, board.name);
      console.log(`"${board.name}" (${bid}): ${board.items.length} item`);
      board.columns.forEach((c) => colTitle.set(c.id, c.title));
      for (const item of board.items) {
        allGroupTitles.add(item.group.title);
        entries.push({ item, colId, boardId: bid, boardName: board.name });
      }
    }

    /* 2. Guruhlar + dedup */
    const { wanted, dropped, skipped } = pickDrivers(entries);
    const byGroup = {};
    wanted.forEach((e) => { byGroup[e.item.group.title] = (byGroup[e.item.group.title] || 0) + 1; });
    console.log('Olinadi:', Object.entries(byGroup).map(([g, n]) => `${g}=${n}`).join(', ') || '—');
    if (Object.keys(skipped).length) console.log('Olinmadi:', Object.entries(skipped).map(([g, n]) => `${g}=${n}`).join(', '));
    if (!wanted.length) {
      console.warn('\nDIQQAT: birorta ham item olinmadi.');
      console.warn(`  config dagi guruhlar: ${Object.keys(GROUPS).join(' | ')}`);
      console.warn(`  Boarddagi guruhlar:   ${[...allGroupTitles].join(' | ')}`);
    }
    if (dropped.length) {
      console.log(`\nBir nechta joyda uchragan ${dropped.length} driver:`);
      dropped.forEach((d) => console.log(`  ${d}`));
    }
    if (dry || audit) {
      console.log('\nHire status taqsimoti:');
      const byStatus = {};
      for (const e of wanted) (byStatus[`${e.boardName} / ${e.item.group.title} -> "${e.group.hireStatus}"`] ||= []).push(e.item.name);
      for (const [k, names] of Object.entries(byStatus)) {
        console.log(`  ${k}  (${names.length})`);
        if (audit) names.forEach((n) => console.log(`      ${n}`));
      }
    }

    /* 3. Sheets o'qish + farqlar */
    const { sheetsApi } = require('../../sheets');
    const sheets = sheetsApi();
    const read = await sheets.spreadsheets.values.get({
      spreadsheetId: ms.sheetId, range: q(ms.sheetName), valueRenderOption: 'FORMATTED_VALUE',
    });
    const grid = read.data.values || [];
    let { updates, rep } = planChanges({ grid, wanted, sheetName: ms.sheetName, dry, audit, colTitle });
    state.summary = rep;

    console.log(`\nYangi qator: ${rep.added} | Yangilandi: ${rep.updated} | O'zgarmadi: ${rep.unchanged} | Kataklar: ${rep.cells}`);
    if (only?.length) {
      // faqat ko'rsatilgan ustunlar, faqat MAVJUD qatorlarda (yangi qator ochilmaydi)
      const set = new Set(only.map((h) => h.trim().toLowerCase()));
      updates = updates.filter((u) => !u.isNew && set.has(u.header.toLowerCase()));
      state.only = only;
      console.log(`--only ${only.join(', ')}: ${updates.length} katak`);
    }
    if (!updates.length) {
      console.log("O'zgarish yo'q.");
    } else {
      /* 4. Dropdown tekshiruvi */
      const blocked = blockedBy(updates, await listRules(sheets, ms.sheetId, ms.sheetName, updates));
      state.blocked = blockedReport(blocked);
      if (blocked.size) {
        console.warn(`\nDIQQAT: ${blocked.size} ta qiymat Sheets dropdownida yo'q — YOZILMAYDI:`);
        state.blocked.forEach((l) => console.warn(`  ${l}`));
        console.warn("  Dropdownga qo'shing yoki features/monday-sync/config.js -> VALUE_MAP da moslang.");
      }
      const toWrite = updates.filter((u) => !blocked.has(u));

      /* 5. Yozish */
      if (dry) console.log('DRY RUN — yozilmadi.');
      else if (!toWrite.length) console.log('Yoziladigan katak qolmadi.');
      else {
        await ensureRows(sheets, ms.sheetId, ms.sheetName, Math.max(...toWrite.map((u) => u.row)));
        const { written, failed } = await writeAll(sheets, ms.sheetId, toWrite);
        state.written = written;
        console.log(`${written} ta katak yozildi.`);
        if (failed.length) throw new Error(`Yozilmagan ustunlar:\n  ${failed.join('\n  ')}`);
      }
    }
    state.ok = true;
    return state;
  } catch (e) {
    state.error = e.message;
    throw e;
  } finally {
    state.finishedAt = new Date().toISOString();
    state.seconds = Math.round((Date.now() - t0) / 1000);
    saveState(state);
  }
}

module.exports = {
  runMondaySync, readState,
  // testlar uchun
  normName, normGroup, normCol, groupOf, parseNumber, parseDate, sameValue, toCell, mapValue,
  resolveColumns, pickDrivers, planChanges, blockedBy, blockedReport, writeAll, colLetter, q,
};
