/**
 * Botning yagona jadvali (--watch rejimi).
 *  - interval ish: oldingi yugurish tugagandan keyin har N daqiqada (lead sikli)
 *  - soat bo'yicha ish: smena paytida har N daqiqada (minute % N === 0), smenadan tashqari har N soatda
 * Har bir ish mustaqil: uzoq lead sikli monday-sync'ni kutdirmaydi. Bitta ish o'zi bilan
 * ustma-ust tushmaydi (oldingisi tugamagan bo'lsa — o'tkazib yuboriladi). Xato faqat logga yoziladi.
 */

/** tz bo'yicha { dow, hour, minute } */
function clockParts(tz, date = new Date()) {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(date);
  const get = (t) => f.find((p) => p.type === t)?.value;
  const dows = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return { dow: dows[get('weekday')], hour: Number(get('hour')) % 24, minute: Number(get('minute')) };
}

const toMin = (hhmm) => {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + (m || 0);
};

function inShift(shift, { dow, hour, minute }) {
  if (!shift.days.includes(dow)) return false;
  const now = hour * 60 + minute;
  const a = toMin(shift.start), b = toMin(shift.end);
  return a <= b ? now >= a && now < b // 09:00-18:00
    : now >= a || now < b;            // tungi smena: 20:00-06:00
}

/** Hozir yugurish kerakmi — sababi yoki null */
function clockDue(schedule, p) {
  if (inShift(schedule.shift, p)) return p.minute % schedule.everyMinutes === 0 ? 'smena' : null;
  if (p.minute === 0 && p.hour % schedule.offHours === 0) return 'smenadan tashqari';
  return null;
}

const keyOf = (p) => `${p.dow}-${p.hour}-${p.minute}`;

function createScheduler({ tickMs = 20000, log = console, now = () => new Date() } = {}) {
  const jobs = [];
  let timer = null;

  /** Ishni ishga tushiradi; hech qachon reject qilmaydi. */
  function launch(job, reason) {
    if (job.running) {
      log.log(`[${job.name}] oldingi yugurish tugamagan, o'tkazib yuborildi`);
      return job.running;
    }
    job.running = (async () => {
      try {
        await job.run(reason);
      } catch (e) {
        log.error(`[${job.name}] XATO: ${e.stack || e.message}`);
      } finally {
        job.running = null;
        job.lastEnd = now().getTime();
      }
    })();
    return job.running;
  }

  function tick() {
    for (const j of jobs) {
      if (j.everyMs) {
        if (!j.running && now().getTime() - j.lastEnd >= j.everyMs) launch(j, 'interval');
        continue;
      }
      const p = clockParts(j.schedule.timezone, now());
      const reason = clockDue(j.schedule, p);
      if (!reason) continue;
      const key = keyOf(p);
      if (key === j.lastKey) continue; // bir daqiqada ikki marta bo'lmasin
      j.lastKey = key;
      launch(j, reason);
    }
  }

  return {
    /** { name, run, everyMs } yoki { name, run, schedule } */
    add(job) { jobs.push({ lastEnd: 0, lastKey: '', running: null, ...job }); },
    /** Hamma ish darrov bir marta, keyin jadval bo'yicha. Qaytgan promise — birinchi yugurishlar tugashi. */
    start() {
      const first = jobs.map((j) => {
        if (j.schedule) j.lastKey = keyOf(clockParts(j.schedule.timezone, now()));
        return launch(j, 'ishga tushdi');
      });
      timer = setInterval(tick, tickMs);
      return Promise.all(first);
    },
    stop() { clearInterval(timer); },
    tick,
  };
}

module.exports = { createScheduler, clockParts, inShift, clockDue };
