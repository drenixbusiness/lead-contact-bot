/**
 * "RingCentral" tab: leadlar bilan bo'lgan har bir call va SMS — alohida qator, har doim pastdan davom etadi.
 * Ma'lumot rcstore'dan olinadi; yozilganlari store'da belgilanadi (w=1), shuning uchun takrorlanmaydi.
 */
const cfg = require('./config');
const { openTab } = require('./sheets');
const { save } = require('./rcstore');
const { fmtDate } = require('./util');

const COLS = {
  type: 'Type',
  status: 'status (inbound/outbound/missed)',
  time: 'call start time/message time',
  duration: 'call duration',
  person: 'person called',
  driverId: 'driver id',
  leadName: 'lead name',
  note: 'sms/note',
};

function fmtDuration(sec) {
  if (sec == null) return '';
  // "4 min 32 sec" — Sheets buni vaqt deb o'zgartirib yubormaydi
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return [h && `${h} h`, (h || m) && `${m} min`, `${s} sec`].filter(Boolean).join(' ');
}

/** Bir raqam bir nechta board'da bo'lishi mumkin — yozuv vaqtigacha kelgan eng oxirgi lead olinadi. */
function leadPicker(leads) {
  const byPhone = new Map();
  for (const l of leads) {
    if (!l.phone) continue;
    if (!byPhone.has(l.phone)) byPhone.set(l.phone, []);
    byPhone.get(l.phone).push(l);
  }
  for (const a of byPhone.values()) a.sort((x, y) => x.arrival - y.arrival);
  return (phone, t) => {
    const a = byPhone.get(phone);
    if (!a) return null;
    let pick = a[0];
    for (const l of a) if (l.arrival.getTime() <= t) pick = l;
    return pick;
  };
}

/** Takrorni aniqlash kaliti: harf/raqamdan boshqasi olib tashlanadi (Sheets "+1 601..." ni o'zgartirib yuborishi mumkin).
    Driver id kalitga kirmaydi — lead board'dan o'chsa, u keyin bo'sh chiqadi. */
const dupKey = (...a) => a.map((x) => String(x ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '')).join('|');
const recKey = (r, tz) => dupKey(r.k, fmtDate(new Date(r.t), tz), r.k === 'Call' ? fmtDuration(r.dur) : '', r.hr, r.st, r.note);

/**
 * Sheet'da ALLAQACHON bor yozuvlar (masalan, boshqa kompyuterdagi bot yozgan) — qaytadan yozilmaydi.
 * Har bir sheet qatori faqat bitta yozuvni "yopadi" (bir daqiqada ikki xil qo'ng'iroq yo'qolmaydi).
 * Qaytaradi: Set(sheet'da topilgan yozuvlar)
 */
function findExisting(sheetRows, col, todo, tz) {
  const ci = (k) => col(COLS[k]);
  const have = new Map();
  for (const v of sheetRows) {
    const k = dupKey(v[ci('type')], v[ci('time')], v[ci('duration')], v[ci('person')], v[ci('status')], v[ci('note')]);
    have.set(k, (have.get(k) || 0) + 1);
  }
  const found = new Set();
  for (const [, r] of todo) {
    const k = recKey(r, tz);
    const c = have.get(k);
    if (c) { have.set(k, c - 1); found.add(r); }
  }
  return found;
}

let sheetChecked = false; // jarayon ishga tushgandan keyingi birinchi yozishda sheet bilan solishtiriladi
const RECHECK_OVER = 200;  // yoki bir martada shuncha ko'p yozuv chiqsa (masalan, tarix qayta yuklanganda)

async function writeActivity(st, leads, opts = {}) {
  const tz = cfg.bot.tz;
  const tab = await openTab(cfg.rc.activityTab);
  const missing = Object.values(COLS).filter((c) => tab.col(c) === undefined);
  if (missing.length) console.warn(`! "${tab.title}" tab'ida bu ustunlar topilmadi: ${missing.join(', ')}`);

  const pick = leadPicker(leads);
  let todo = Object.entries(st.recs).filter(([, r]) => !r.w).sort((a, b) => a[1].t - b[1].t);
  if (todo.length && (!sheetChecked || todo.length > RECHECK_OVER)) {
    const found = findExisting(await tab.readAll(), tab.col, todo, tz);
    if (found.size) {
      console.log(`RingCentral tab: ${found.size} ta yozuv sheet'da allaqachon bor — qayta yozilmaydi`);
      if (!opts.dry) { for (const r of found) r.w = 1; save(st); }
      todo = todo.filter(([, r]) => !found.has(r));
    }
    if (!opts.dry) sheetChecked = true;
  }
  const rows = [];
  for (const [, r] of todo) {
    const lead = pick(r.ph, r.t);
    rows.push({
      [COLS.type]: r.k,
      [COLS.status]: r.st,
      [COLS.time]: fmtDate(new Date(r.t), tz),
      [COLS.duration]: r.k === 'Call' ? fmtDuration(r.dur) : '',
      [COLS.person]: r.hr,
      [COLS.driverId]: lead ? lead.id : '',
      [COLS.leadName]: lead ? lead.name : '',
      [COLS.note]: r.note,
    });
  }
  const nCalls = todo.filter(([, r]) => r.k === 'Call').length;
  console.log(`RingCentral tab: yangi ${rows.length} qator (call: ${nCalls}, sms: ${rows.length - nCalls})`);
  if (opts.dry || !rows.length) return rows.length;

  // katta hajmni bo'lib yozamiz, har bo'lakdan keyin store'ni belgilaymiz
  for (let i = 0; i < rows.length; i += 2000) {
    await tab.appendObjects(rows.slice(i, i + 2000));
    for (const [, r] of todo.slice(i, i + 2000)) r.w = 1;
    save(st);
  }
  return rows.length;
}

module.exports = { writeActivity, fmtDuration, leadPicker, findExisting, COLS };
