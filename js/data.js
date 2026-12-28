// Datenmodell, Speicher im Browser, Datums- und Feiertagshilfen
export const STORAGE_KEY = 'dienstplan.v1';
export const BACKUP_KEY = 'dienstplan.lastBackup';
export const AUTO_PREFIX = 'dienstplan.auto.'; // automatische Zwischenstände
export const BROKEN_PREFIX = 'dienstplan.defekt.'; // beiseitegelegte, unlesbare Daten
const AUTO_KEEP = 7;

export const WD = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
export const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];

// Fläche und Schrift je Kürzel für den Excel-Export, gleich wie in css/tokens.css
export const CODE_COLORS = {
  F: ['#FFF0B3', '#6B4E00'],
  S: ['#FFC794', '#7A3300'],
  N: ['#C9D1FF', '#2A2F8F'],
  U: ['#CDEFD8', '#1D5E36'],
  W: ['#FFFFFF', '#5B6472'],
  FB: ['#E3E7ED', '#3A4250'],
  BS: ['#E3E7ED', '#3A4250'],
  AB: ['#EDE3F5', '#5A2D7A'],
  FA: ['#F1F3F6', '#3A4250'],
};

// Abwesenheiten / besondere Tage (keine Dienste)
export const ABS_TYPES = {
  U: { name: 'Urlaub', credit: true },
  W: { name: 'Wunschfrei', credit: false, dashed: true },
  FB: { name: 'Fortbildung', credit: true },
  BS: { name: 'Berufsschule', credit: true },
  AB: { name: 'Abwesend', credit: true },
  FA: { name: 'Freizeitausgleich', credit: false },
};

export const RESTRICTIONS = {
  no_after_20: 'Keine Dienste nach 20 Uhr',
  max8h: 'Höchstens 8 Stunden pro Dienst',
  jarbschg: 'Jugendschutz (unter 18)',
};

export const QUALS = { PFK: 'Pflegefachkraft', PHK: 'Pflegehilfskraft', AZ: 'Auszubildende/r' };

export function defaultSettings() {
  return {
    station: 'Station',
    shifts: [
      { code: 'F', name: 'Früh', start: '06:00', end: '14:15', pause: 30 },
      { code: 'S', name: 'Spät', start: '13:45', end: '22:00', pause: 30 },
      { code: 'N', name: 'Nacht', start: '21:30', end: '06:30', pause: 45 },
    ],
    coverage: {
      weekday: { F: { total: 8, pfk: 5 }, S: { total: 7, pfk: 4 }, N: { total: 3, pfk: 2 } },
      weekend: { F: { total: 7, pfk: 4 }, S: { total: 6, pfk: 4 }, N: { total: 3, pfk: 2 } },
      hard: true,
      needLead: true,
      leadHard: false,
      azubiNotCounted: true,
    },
    rules: {
      maxNightsConsec: { on: true, hard: true, value: 3 },
      minOffAfterNights: { on: true, hard: false, value: 2 },
      maxWorkConsec: { on: true, hard: false, value: 6 },
      minFreeWeekends: { on: true, hard: false, value: 2 },
      hoursOver: { on: true, hard: false, value: 15.4 },
      hoursUnder: { on: true, hard: false, value: 7.7 },
      maxWishes: { on: true, hard: false, value: 3 },
    },
    minRest: 11,
    tariffHolidays: true,
    fullTime: 38.5,
    dvSource: '',
    excelMap: { F: 'F', S: 'S', N: 'N', U: 'U', W: 'WF', FB: 'FB', BS: 'BS', AB: '', FA: 'FA', '': '' },
    excelOpts: { label: false, hours: false, colors: true },
    gen: { fairNights: true, wishes: true, weekends: true, nightBlock: 3, keep: true },
  };
}

export function emptyState() {
  return { v: 1, settings: defaultSettings(), people: [], absences: [], plans: {}, nextId: 1 };
}

let lastRaw = null; // zuletzt gelesener oder geschriebener, lesbarer Stand
let lastSeen = null; // dasselbe, auch wenn der Stand unlesbar war

// Liest den Speicher. Unlesbare Daten werden beiseitegelegt, nie überschrieben.
export function load() {
  const raw = localStorage.getItem(STORAGE_KEY);
  lastSeen = raw;
  lastRaw = null;
  if (!raw) return { state: emptyState(), broken: null };
  try {
    const state = parseState(raw);
    lastRaw = raw;
    return { state, broken: null };
  } catch (e) {
    console.error(e);
    let key = brokenKeys().find((k) => localStorage.getItem(k) === raw);
    if (!key) {
      key = BROKEN_PREFIX + new Date().toISOString();
      try { localStorage.setItem(key, raw); } catch (err) { console.error(err); }
    }
    return { state: emptyState(), broken: raw };
  }
}

export function parseState(raw) {
  const s = JSON.parse(raw);
  if (!s || typeof s !== 'object' || !Array.isArray(s.people)) throw new Error('Daten unvollständig');
  return migrate(s);
}

// Hat ein anderer Tab seit dem letzten Lesen oder Schreiben gespeichert?
export const changedElsewhere = () => localStorage.getItem(STORAGE_KEY) !== lastSeen;

const keysWith = (prefix) => Object.keys(localStorage).filter((k) => k.startsWith(prefix)).sort().reverse();
export const autoKeys = () => keysWith(AUTO_PREFIX);
export const brokenKeys = () => keysWith(BROKEN_PREFIX);

// Hebt den bisherigen Stand auf: einmal pro Tag vor der ersten Änderung, mit force immer
export function keepAuto(force) {
  if (!lastRaw || JSON.parse(lastRaw).people.length === 0) return;
  const now = new Date().toISOString();
  if (!force && autoKeys().some((k) => k.startsWith(AUTO_PREFIX + now.slice(0, 10)))) return;
  try { localStorage.setItem(AUTO_PREFIX + now, lastRaw); } catch (e) { console.error(e); }
  autoKeys().slice(AUTO_KEEP).forEach((k) => localStorage.removeItem(k));
}

export function clearCopies() {
  [...autoKeys(), ...brokenKeys()].forEach((k) => localStorage.removeItem(k));
}

export function migrate(s) {
  const d = defaultSettings();
  s.settings = Object.assign({}, d, s.settings || {});
  s.settings.rules = Object.assign({}, d.rules, s.settings.rules || {});
  s.settings.coverage = Object.assign({}, d.coverage, s.settings.coverage || {});
  s.settings.excelMap = Object.assign({}, d.excelMap, s.settings.excelMap || {});
  s.settings.excelOpts = Object.assign({}, d.excelOpts, s.settings.excelOpts || {});
  s.settings.gen = Object.assign({}, d.gen, s.settings.gen || {});
  s.people = s.people || [];
  s.absences = s.absences || [];
  s.plans = s.plans || {};
  s.nextId = s.nextId || 1;
  s.people.forEach((p) => {
    p.allowed = p.allowed || { F: true, S: true, N: true };
    p.fixedOff = p.fixedOff || [];
    p.restrictions = p.restrictions || [];
    p.from = p.from || '';
    p.until = p.until || '';
    if (p.archived) p.until = p.until || lastWorked(s, p.id);
    delete p.archived;
  });
  // Ältere Pläne kennen keine Markierung „von Hand“: alles Vorhandene gilt als fest
  Object.values(s.plans).forEach((plan) => {
    plan.cells = plan.cells || {};
    if (plan.manual) return;
    plan.manual = {};
    Object.entries(plan.cells).forEach(([pid, row]) => row.forEach((c, i) => {
      if (c) (plan.manual[pid] = plan.manual[pid] || {})[i + 1] = 1;
    }));
  });
  return s;
}

// Letzter Tag mit Dienst, höchstens gestern (für früher archivierte Personen ohne Austrittsdatum)
function lastWorked(s, pid) {
  const yesterday = addDays(todayIso(), -1);
  let last = '';
  Object.entries(s.plans).forEach(([key, plan]) => ((plan.cells || {})[pid] || []).forEach((c, i) => {
    const iso = `${key}-${pad(i + 1)}`;
    if (c && iso <= yesterday && iso > last) last = iso;
  }));
  return last || yesterday;
}

export function save(state) {
  keepAuto(false);
  const raw = JSON.stringify(state);
  localStorage.setItem(STORAGE_KEY, raw);
  lastRaw = raw;
  lastSeen = raw;
}

export function newId(state, prefix) {
  return prefix + (state.nextId++);
}

// ---------- Datum ----------
export const pad = (n) => String(n).padStart(2, '0');
export const ymKey = (y, m) => `${y}-${pad(m + 1)}`; // m: 0-11
export function parseYm(key) {
  const [y, m] = key.split('-').map(Number);
  return { y, m: m - 1 };
}
export const daysInMonth = (y, m) => new Date(y, m + 1, 0).getDate();
export const weekdayIdx = (y, m, d) => (new Date(y, m, d).getDay() + 6) % 7; // 0=Mo
export const isoDate = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`;
export const todayIso = () => { const t = new Date(); return isoDate(t.getFullYear(), t.getMonth(), t.getDate()); };
export function addDays(iso, n) {
  const x = new Date(iso + 'T12:00:00');
  x.setDate(x.getDate() + n);
  return isoDate(x.getFullYear(), x.getMonth(), x.getDate());
}
export function shiftYm(key, delta) {
  const { y, m } = parseYm(key);
  const dt = new Date(y, m + delta, 1);
  return ymKey(dt.getFullYear(), dt.getMonth());
}

function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, mm = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * mm + 114) / 31), day = ((h + l - 7 * mm + 114) % 31) + 1;
  return new Date(y, month - 1, day);
}

const holidayCache = {};
// Gesetzliche Feiertage Sachsen (Fronleichnam nur in einzelnen Gemeinden, daher nicht enthalten)
export function holidays(y) {
  if (holidayCache[y]) return holidayCache[y];
  const map = {};
  const add = (dt, name) => { map[isoDate(dt.getFullYear(), dt.getMonth(), dt.getDate())] = name; };
  const e = easter(y);
  const rel = (n) => new Date(e.getFullYear(), e.getMonth(), e.getDate() + n);
  add(new Date(y, 0, 1), 'Neujahr');
  add(rel(-2), 'Karfreitag');
  add(rel(1), 'Ostermontag');
  add(new Date(y, 4, 1), 'Tag der Arbeit');
  add(rel(39), 'Christi Himmelfahrt');
  add(rel(50), 'Pfingstmontag');
  add(new Date(y, 9, 3), 'Tag der Deutschen Einheit');
  add(new Date(y, 9, 31), 'Reformationstag');
  // Buß- und Bettag: Mittwoch vor dem 23. November
  const nov23 = new Date(y, 10, 23);
  const back = ((nov23.getDay() - 3 + 7) % 7) || 7;
  add(new Date(y, 10, 23 - back), 'Buß- und Bettag');
  add(new Date(y, 11, 25), '1. Weihnachtstag');
  add(new Date(y, 11, 26), '2. Weihnachtstag');
  holidayCache[y] = map;
  return map;
}

// Infos zu allen Tagen eines Monats
export function monthDays(key) {
  const { y, m } = parseYm(key);
  const n = daysInMonth(y, m);
  const hol = holidays(y);
  const out = [];
  for (let d = 1; d <= n; d++) {
    const wd = weekdayIdx(y, m, d);
    const iso = isoDate(y, m, d);
    const holiday = hol[iso] || '';
    out.push({ d, wd, iso, holiday, weekend: wd >= 5, freeDay: wd >= 5 || !!holiday });
  }
  return out;
}

export function toMin(t) {
  const [h, mi] = t.split(':').map(Number);
  return h * 60 + mi;
}

// Netto-Stunden einer Schicht
export function shiftHours(sh) {
  let dur = toMin(sh.end) - toMin(sh.start);
  if (dur <= 0) dur += 1440;
  return Math.max(0, (dur - (Number(sh.pause) || 0)) / 60);
}

export const fmtH = (x) => (Math.round(x * 10) / 10).toFixed(1).replace('.', ',');
