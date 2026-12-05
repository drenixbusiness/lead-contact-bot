/**
 * monday-sync sozlamalari: Monday (Onboarding / Loaded / Terminated JM) -> Sheets "DRIVER HIRING (NEW)".
 * Kalitlar .env da (MONDAY_SYNC_*), bu yerda faqat mantiq sozlamalari.
 */

/* ---------- Boardlar ---------- */
/* Guruh nomlari HAMMA boardda bir xil ishlaydi (pastdagi GROUPS).
   Boardga alohida qoida kerak bo'lsa: { label, groups: { 'Guruh': {...}, '*': {...} } }
   groups berilgan boardda faqat o'sha guruhlar olinadi; '*' — qolgan hamma guruh. */
const BOARD_RULES = {
  '5101744790': { label: 'Onboarding JM' },
  '5101791229': { label: 'Loaded JM' },
  '5101747165': { label: 'Terminated JM' },
};

/* ---------- Guruhlar -> bosqich ---------- */
/* priority: driver bir nechta joyda bo'lsa, KATTASI g'olib.
   hireStatus: "Hire status" ga yoziladi ('' -> katak bo'sh / tozalanadi).
   Ro'yxatda YO'Q guruhlar (Low Priority, Notifications, Refused, Returned...) olinmaydi. */
const GROUPS = {
  'High priority': { priority: 1, hireStatus: '', terminated: false },
  'Hired':         { priority: 2, hireStatus: 'Hired', terminated: false },
  'Loaded':        { priority: 3, hireStatus: '', terminated: false },
  'Rejected':      { priority: 4, hireStatus: 'Rejected', terminated: false },
  'Terminated':    { priority: 5, hireStatus: '', terminated: true },
};

/* ---------- Monday ustunlari ---------- */
/* Nomzodlar tartib bilan: avval ustun id si, keyin nomi (kichik harf, probelsiz, '$' saqlanadi). */
const MONDAY_COLUMNS = {
  date:            ['Date', 'date_mkrbh5r0'],
  source:          ['Source', 'HR', 'color_mkra3nmw'], // "Who hired" manbai
  hireDate:        ['Hire date', 'Hire Date', 'Hired Date'],
  loadedDate:      ['Loaded date', 'Loaded Date'],
  plate:           ['Plate'],
  terminationDate: ['Termination date', 'Termination Date', 'Term Date'],
  terminationNote: ['Reason/Note of Termination', 'Reason of Termination', 'Termination Reason'],
  vin:             ['Vin', 'VIN', 'text_mm5zcsww'],
  mvrPts:          ['MVR pts', 'text_mm5znc1k'],
  truckPts:        ['Truck pts', 'text_mm5zx1bt'],
  mvrCost:         ['$MVR', 'text_mm5zf1rw'],
  clearingCost:    ['$Clearing House', 'text_mm5z36tx'],
  drugCost:        ['$Drug Test', 'text_mm5zjrsc'],
  decalsCost:      ['$Company Decals', 'text_mm5zxns8'],
  iftaCost:        ['$Ifta', 'text_mm5z1z9x'],
  eldCost:         ['$ELD', 'text_mm5z2c4f'],
  fuelCard:        ['$Fuel Card', 'text_mm5z46hr'],
  shipmentCost:    ['$Ship Cost', 'text_mm5z4v3t'],
};

/* ---------- Qiymat lug'atlari ---------- */
/* Kalit: Monday qiymati (trim + kichik harf). Topilmasa — Monday qiymati o'zi yoziladi. */
const VALUE_MAP = {
  whoHired: {
    alex: 'ALEX', isaac: 'ISAAC', winston: 'WINSTON',
    nick: 'NICK', fred: 'FRED', michael: 'MICHAEL',
  },
};

/* ---------- Sheets ustunlari (FAQAT shularga yoziladi) ---------- */
/* Total pts, $ Total hiring (formula), On Boarding Status (qo'lda), Source, Name — TEGILMAYDI. */
const FIELD_MAP = [
  { header: 'Driver name',      type: 'text',   value: (i) => (i.name || '').trim() },
  { header: 'VIN',              type: 'text',   value: (i, c) => c.col('vin') },
  { header: 'Plate',            type: 'text',   value: (i, c) => c.col('plate') },
  { header: 'MVR pts',          type: 'number', value: (i, c) => c.col('mvrPts') },
  { header: 'Truck pts',        type: 'number', value: (i, c) => c.col('truckPts') },
  { header: '$ MVR',            type: 'number', value: (i, c) => c.col('mvrCost') },
  { header: '$ Clearing House', type: 'number', value: (i, c) => c.col('clearingCost') },
  { header: '$ Drug test',      type: 'number', value: (i, c) => c.col('drugCost') },
  { header: '$ Company Decals', type: 'number', value: (i, c) => c.col('decalsCost') },
  { header: '$ IFTA stickers',  type: 'number', value: (i, c) => c.col('iftaCost') },
  { header: '$ ELD',            type: 'number', value: (i, c) => c.col('eldCost') },
  { header: '$ Fuel card',      type: 'number', value: (i, c) => c.col('fuelCard') },
  { header: '$ Shipment cost',  type: 'number', value: (i, c) => c.col('shipmentCost') },
  { header: 'Hire Date',        type: 'date',   value: (i, c) => c.col('hireDate') },
  { header: 'Loaded Date',      type: 'date',   value: (i, c) => c.col('loadedDate') },
  { header: 'Hire status',      type: 'text',   value: (i, c) => c.group.hireStatus },
  { header: 'Who hired',        type: 'text',   value: (i, c) => c.map('whoHired', c.col('source')) },
  { header: 'Termination',      type: 'text',   value: (i, c) => (c.group.terminated ? 'Terminated' : '') },
  { header: 'Termination Date', type: 'date',   value: (i, c) => (c.group.terminated ? c.col('terminationDate') : '') },
  // Terminated JM -> "Reason/Note of Termination"
  { header: 'Termination reason', type: 'text', value: (i, c) => (c.group.terminated ? c.col('terminationNote') : '') },
  // dedupda tanlangan (eng yuqori bosqichdagi) itemning ID si
  { header: 'Monday ID',        type: 'number', value: (i) => i.id },
];

/* ---------- Jadval ---------- */
const SCHEDULE = {
  timezone: 'Asia/Tashkent',
  // smena: shu oraliqda har everyMinutes daqiqada; start > end bo'lsa tungi smena (yarim tundan o'tadi)
  shift: { days: [0, 1, 2, 3, 4, 5, 6], start: '00:00', end: '24:00' }, // 0 = Yakshanba
  everyMinutes: 10,
  offHours: 2, // smenadan tashqari: har necha soatda (soat boshida)
};

/* ---------- Sozlamalar ---------- */
const SETTINGS = {
  headerRow: 1,
  nameHeader: 'Driver name',
  noHeader: 'No',
  matchMode: 'exact',      // taxminiy (fuzzy) moslashtirish o'chiq
  mirror: true,            // Monday ustuni bor, lekin bo'sh -> Sheets katagi tozalanadi
  overwriteExisting: true, // Monday qiymati qo'lda yozilganidan ustun turadi
  writeChunk: 500,
};

module.exports = { BOARD_RULES, GROUPS, MONDAY_COLUMNS, VALUE_MAP, FIELD_MAP, SCHEDULE, SETTINGS };
