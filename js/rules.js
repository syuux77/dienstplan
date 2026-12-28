// Prüf-Engine: prüft einen Monatsplan gegen Gesetz, Tarif, Dienstvereinbarung und Profile
import { monthDays, parseYm, shiftYm, toMin, shiftHours, fmtH, ABS_TYPES, weekdayIdx, daysInMonth, todayIso } from './data.js';

export const isWork = (c) => !!c && !ABS_TYPES[c];

export function shiftMap(settings) {
  const m = {};
  settings.shifts.forEach((s) => {
    const start = toMin(s.start);
    let dur = toMin(s.end) - start;
    if (dur <= 0) dur += 1440;
    m[s.code] = { ...s, startMin: start, endAbs: start + dur, hours: shiftHours(s), overnight: toMin(s.end) <= start };
  });
  return m;
}

export const employedOn = (p, iso) => (!p.from || iso >= p.from) && (!p.until || iso <= p.until);

// Mit key: alle, die in diesem Monat (mindestens teilweise) beschäftigt sind. Ohne key: alle, die noch da sind.
export function activePeople(state, key) {
  const here = (p) => (key ? (!p.from || p.from <= `${key}-31`) && (!p.until || p.until >= `${key}-01`) : !p.until || p.until >= todayIso());
  return state.people.filter(here).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

// Abwesenheiten eines Monats: {pid: {day: type}}
export function absenceMap(state, key) {
  const { y, m } = parseYm(key);
  const n = daysInMonth(y, m);
  const first = `${key}-01`, last = `${key}-${String(n).padStart(2, '0')}`;
  const map = {};
  state.absences.forEach((a) => {
    if (a.to < first || a.from > last) return;
    const from = a.from < first ? 1 : Number(a.from.slice(8, 10));
    const to = a.to > last ? n : Number(a.to.slice(8, 10));
    for (let d = from; d <= to; d++) {
      (map[a.personId] = map[a.personId] || {})[d] = a.type;
    }
  });
  return map;
}

export function getCells(state, key, pid) {
  const n = monthDays(key).length;
  const plan = state.plans[key];
  const row = plan && plan.cells && plan.cells[pid];
  const out = [];
  for (let i = 0; i < n; i++) out.push((row && row[i]) || '');
  return out;
}

// Letzte Tage des Vormonats (für Ruhezeit und Folgen über den Monatswechsel)
export function prevTail(state, key, pid, len = 8) {
  const pk = shiftYm(key, -1);
  const plan = state.plans[pk];
  if (!plan || !plan.cells || !plan.cells[pid]) return [];
  const { y, m } = parseYm(pk);
  const n = daysInMonth(y, m);
  const row = plan.cells[pid];
  const out = [];
  for (let i = Math.max(0, n - len); i < n; i++) out.push(row[i] || '');
  return out;
}

// Erste Tage des Folgemonats, falls dort schon geplant ist
export function nextHead(state, key, pid, len = 8) {
  const plan = state.plans[shiftYm(key, 1)];
  const row = plan && plan.cells && plan.cells[pid];
  return row ? row.slice(0, len).map((c) => c || '') : [];
}

const fifth = (p) => (Number(p.hoursWeek) || 0) / 5;
const isChristmasEve = (x) => /-12-(24|31)$/.test(x.iso) && x.wd !== 6;
// Abwesenheit, für die an diesem Tag Stunden gutgeschrieben werden
const credited = (x, type) => !!type && ABS_TYPES[type].credit && !x.freeDay;
export const blocksShift = (type) => !!type && type !== 'W' && type !== 'FA';

// Monatssoll nach Mo–Fr ohne Feiertage. Mit tariffHolidays zusätzlich TVöD-K § 6.1 Abs. 2 (Feiertag am Samstag)
// und § 6 Abs. 3 (24./31.12. von Mo–Sa, wenn die Person dort dienstplanmäßig frei hat).
export function sollHours(person, days, S, cells = [], abs = {}) {
  let units = 0;
  days.forEach((x) => {
    if (!employedOn(person, x.iso)) return;
    if (!x.freeDay) units++;
    if (!S.tariffHolidays) return;
    if (x.holiday && x.wd === 5) units--;
    if (isChristmasEve(x) && !isWork(cells[x.d - 1]) && !credited(x, abs[x.d])) units--;
  });
  return fifth(person) * units;
}

// Geplante Stunden inklusive Gutschrift für Urlaub, Fortbildung usw.
export function planHours(person, days, SM, cells, abs = {}) {
  let h = 0;
  days.forEach((x) => {
    const sh = SM[cells[x.d - 1]];
    if (sh) h += sh.hours;
    else if (credited(x, abs[x.d]) && employedOn(person, x.iso)) h += fifth(person);
  });
  return h;
}

// Zählt ein Monat für den Saldo? Nur, wenn er im Wesentlichen fertig geplant ist (sonst entstehen Schein-Minusstunden)
function isPlanned(plan, key) {
  const rows = Object.values((plan && plan.cells) || {}).filter((r) => r.some(Boolean));
  if (!rows.length) return false;
  const filled = rows.reduce((n, r) => n + r.filter(Boolean).length, 0);
  return filled >= 0.4 * rows.length * monthDays(key).filter((x) => !x.freeDay).length;
}

// Stundensaldo je Person zu Monatsbeginn: Startwert plus alle geplanten Monate seitdem
export function carryOver(state, key) {
  const SM = shiftMap(state.settings);
  const out = {};
  state.people.forEach((p) => { out[p.id] = p.saldoFrom && p.saldoFrom > key ? 0 : Number(p.saldoStart) || 0; });
  Object.keys(state.plans).filter((k) => k < key && isPlanned(state.plans[k], k)).forEach((k) => {
    const days = monthDays(k);
    const abs = absenceMap(state, k);
    activePeople(state, k).forEach((p) => {
      if (p.saldoFrom && k < p.saldoFrom) return;
      const cells = getCells(state, k, p.id);
      if (!cells.some(Boolean)) return;
      const a = abs[p.id] || {};
      out[p.id] += planHours(p, days, SM, cells, a) - sollHours(p, days, state.settings, cells, a);
    });
  });
  return out;
}

function lbl(p) { return p.label || '?'; }

export function analyze(state, key, override) {
  const S = state.settings;
  const SM = shiftMap(S);
  const days = monthDays(key);
  const D = days.length;
  const people = activePeople(state, key);
  const abs = absenceMap(state, key);
  const carry = carryOver(state, key);
  const R = S.rules;
  const issues = [];
  const marks = {};
  const per = {};
  const sev = (hard) => (hard ? 'error' : 'warn');
  const dl = (d) => `${['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'][days[d - 1].wd]} ${d}.`;
  const mark = (pid, d, s) => {
    const k = pid + '|' + d;
    if (marks[k] !== 'error') marks[k] = s;
  };
  const add = (s, p, d, msg, src, rule) => {
    issues.push({ sev: s, pid: p ? p.id : null, who: p ? lbl(p) : null, day: d || null, dayLabel: d ? dl(d) : null, msg, src, rule });
    if (p && d) mark(p.id, d, s);
  };
  const cellsOf = (pid) => (override && override[pid]) || getCells(state, key, pid);
  const { y } = parseYm(key);

  people.forEach((p) => {
    const cells = cellsOf(p.id);
    const tail = prevTail(state, key, p.id);
    const T = tail.length;
    const seq = tail.concat(cells, nextHead(state, key, p.id)); // index T+d-1 = Tag d, danach Folgemonat
    // Verstöße, die erst im Folgemonat sichtbar werden, am letzten Tag dieses Monats melden
    const at = (d) => Math.min(d, D);
    const nx = (d) => (d > D ? ` (am ${d - D}. des Folgemonats)` : '');
    const a = abs[p.id] || {};
    const jug = p.restrictions.includes('jarbschg');
    const minRest = jug ? 12 : S.minRest;

    // Einzelne Tage: Profil, Abwesenheit, Einschränkungen
    for (let d = 1; d <= D; d++) {
      const c = cells[d - 1];
      if (!c) continue;
      const sh = SM[c];
      if (!sh) continue;
      const ab = a[d];
      if (!employedOn(p, days[d - 1].iso)) add('error', p, d, 'Zu diesem Zeitpunkt nicht auf der Station (Eintritt/Austritt).', 'Profil', 'employed');
      if (ab === 'W') add('warn', p, d, 'Wunschfrei wird nicht erfüllt.', 'Wunsch', 'wish');
      else if (ab === 'FA') add('warn', p, d, 'Freizeitausgleich eingetragen, trotzdem Dienst.', 'Abwesenheit', 'abs');
      else if (ab) add('error', p, d, `${ABS_TYPES[ab].name} eingetragen, trotzdem Dienst.`, 'Abwesenheit', 'abs');
      if (p.allowed && p.allowed[c] === false) add('error', p, d, `${sh.name}dienst ist für diese Person nicht vorgesehen.`, 'Profil', 'allowed');
      else if (c === 'N' && p.nightPref === 'none') add('error', p, d, 'Laut Profil keine Nachtdienste.', 'Profil', 'allowed');
      const endClock = sh.endAbs % 1440;
      if (p.restrictions.includes('no_after_20') && (sh.overnight || endClock > 1200)) add('error', p, d, 'Einschränkung: keine Dienste nach 20 Uhr.', 'Einschränkung', 'restr');
      if (p.restrictions.includes('max8h') && sh.hours > 8) add('error', p, d, 'Einschränkung: höchstens 8 Stunden pro Dienst.', 'Einschränkung', 'restr');
      if (jug && (sh.overnight || endClock > 1200 || sh.startMin < 360 || sh.hours > 8)) add('error', p, d, 'Jugendschutz: nur Dienste zwischen 6 und 20 Uhr, höchstens 8 h.', 'Jugendarbeitsschutzgesetz', 'restr');
      if ((p.fixedOff || []).includes(days[d - 1].wd)) add('warn', p, d, 'Fester freier Wochentag laut Profil.', 'Profil', 'fixedOff');
    }

    // Ruhezeit zwischen zwei Diensten (inkl. Vormonat)
    for (let i = Math.max(1, T); i < Math.min(seq.length, T + D + 1); i++) {
      const prev = SM[seq[i - 1]], cur = SM[seq[i]];
      if (!prev || !cur) continue;
      const rest = (1440 + cur.startMin - prev.endAbs) / 60;
      if (rest < minRest) {
        const d = i - T + 1;
        add('error', p, at(d), `${prev.name} → ${cur.name}${nx(d)}: nur ${fmtH(Math.max(0, rest))} h Ruhezeit (mind. ${minRest} h).`, jug ? 'Jugendarbeitsschutzgesetz § 13' : 'Arbeitszeitgesetz § 5', 'rest');
      }
    }

    // Nachtdienste in Folge
    const personMaxN = Number(p.nightMaxConsec) || 0;
    const maxN = R.maxNightsConsec.on ? (personMaxN ? Math.min(personMaxN, R.maxNightsConsec.value) : R.maxNightsConsec.value) : personMaxN;
    if (maxN) {
      let run = 0;
      for (let i = 0; i < seq.length; i++) {
        run = seq[i] === 'N' ? run + 1 : 0;
        const d = i - T + 1;
        if (d > D && run <= d - D) break; // Folge beginnt erst im Folgemonat
        if (run > maxN && d >= 1) {
          if (run === maxN + 1 || d === 1) add(sev(R.maxNightsConsec.hard || !!personMaxN), p, at(d), `${run}. Nachtdienst in Folge${nx(d)} – erlaubt sind höchstens ${maxN}.`, personMaxN && personMaxN < R.maxNightsConsec.value ? 'Profil' : 'Dienstvereinbarung', 'nightsConsec');
          else mark(p.id, at(d), sev(R.maxNightsConsec.hard));
        }
      }
    }

    // Freie Tage nach Nachtdiensten
    if (R.minOffAfterNights.on) {
      const need = R.minOffAfterNights.value;
      for (let i = 1; i < Math.min(seq.length, T + D + 1); i++) {
        if (seq[i - 1] === 'N' && seq[i] !== 'N') {
          let free = 0;
          let j = i;
          while (j < seq.length && !SM[seq[j]] && free < need) { free++; j++; }
          if (free < need && j < seq.length && SM[seq[j]]) {
            const d = j - T + 1;
            if (d >= 1 && free > 0) add(sev(R.minOffAfterNights.hard), p, at(d), `Nach Nachtdiensten nur ${free} freie${free === 1 ? 'r' : ''} Tag${free === 1 ? '' : 'e'}${nx(d)} – vorgesehen sind ${need}.`, 'Dienstvereinbarung', 'offAfterN');
          }
        }
      }
    }

    // Arbeitstage am Stück
    if (R.maxWorkConsec.on || jug) {
      const lim = jug ? Math.min(5, R.maxWorkConsec.value) : R.maxWorkConsec.value;
      let run = 0;
      for (let i = 0; i < seq.length; i++) {
        run = SM[seq[i]] ? run + 1 : 0;
        const d = i - T + 1;
        if (d > D && run <= d - D) break;
        if (run === lim + 1 && d >= 1) add(sev(R.maxWorkConsec.hard || jug), p, at(d), `${run}. Arbeitstag am Stück${nx(d)} – höchstens ${lim} vorgesehen.`, jug ? 'Jugendarbeitsschutzgesetz' : 'Dienstvereinbarung', 'workConsec');
      }
    }

    // Kennzahlen
    const nights = cells.filter((c) => c === 'N').length;
    const shifts = cells.filter((c) => SM[c]).length;
    const hours = planHours(p, days, SM, cells, a);
    const soll = sollHours(p, days, S, cells, a);
    const diff = hours - soll;
    let freeWE = 0, totalWE = 0;
    for (let d = 1; d < D; d++) {
      if (days[d - 1].wd === 5) {
        totalWE++;
        if (!SM[cells[d - 1]] && !SM[cells[d]]) freeWE++;
      }
    }
    const wishes = Object.values(a).filter((t) => t === 'W').length;
    per[p.id] = { hours, soll, diff, carry: carry[p.id], saldo: carry[p.id] + diff, nights, shifts, freeWE, totalWE, wishes };

    const scale = (Number(p.hoursWeek) || S.fullTime) / S.fullTime;
    if (R.hoursOver.on && diff > R.hoursOver.value * scale) add(sev(R.hoursOver.hard), p, null, `${fmtH(diff)} h über Soll – Grenze +${fmtH(R.hoursOver.value * scale)} h.`, 'Dienstvereinbarung', 'hours');
    if (R.hoursUnder.on && diff < -R.hoursUnder.value * scale) add(sev(R.hoursUnder.hard), p, null, `${fmtH(-diff)} h unter Soll – Grenze −${fmtH(R.hoursUnder.value * scale)} h.`, 'Dienstvereinbarung', 'hours');
    if (R.minFreeWeekends.on && totalWE && freeWE < Math.min(R.minFreeWeekends.value, totalWE)) add(sev(R.minFreeWeekends.hard), p, null, `Nur ${freeWE} freie${freeWE === 1 ? 's' : ''} Wochenende${freeWE === 1 ? '' : 'n'} – vorgesehen sind ${R.minFreeWeekends.value}.`, 'Dienstvereinbarung', 'weekends');
    if (R.maxWishes.on && wishes > R.maxWishes.value) add(sev(R.maxWishes.hard), p, null, `${wishes} Wunschfrei-Tage – vorgesehen sind höchstens ${R.maxWishes.value}.`, 'Dienstvereinbarung', 'wishes');
    if (p.nightMax !== '' && p.nightMax != null && nights > Number(p.nightMax)) add('warn', p, null, `${nights} Nachtdienste – laut Profil höchstens ${p.nightMax}.`, 'Profil', 'nightMax');
    if (p.nightMin && nights < Number(p.nightMin) && p.nightPref !== 'none') add('warn', p, null, `Nur ${nights} Nachtdienste – laut Profil mindestens ${p.nightMin}.`, 'Profil', 'nightMin');

    // 15 freie Sonntage im Jahr (Hochrechnung: nicht geplante Monate gelten als frei)
    let sundaysWorked = 0, sundays = 0;
    for (let mm = 0; mm < 12; mm++) {
      const k = `${y}-${String(mm + 1).padStart(2, '0')}`;
      const n = daysInMonth(y, mm);
      const row = k === key ? cells : (state.plans[k] && state.plans[k].cells && state.plans[k].cells[p.id]) || [];
      for (let d = 1; d <= n; d++) if (weekdayIdx(y, mm, d) === 6) { sundays++; if (SM[row[d - 1]]) sundaysWorked++; }
    }
    if (sundays - sundaysWorked < 15) add('error', p, null, `Nur noch ${sundays - sundaysWorked} freie Sonntage in ${y} möglich – mindestens 15 nötig.`, 'Arbeitszeitgesetz § 11', 'sundays');
  });

  // Besetzung je Tag und Dienst
  const C = S.coverage;
  const cov = {};
  let fullDays = 0;
  S.shifts.forEach((sh) => { cov[sh.code] = []; });
  for (let d = 1; d <= D; d++) {
    const need = days[d - 1].freeDay ? C.weekend : C.weekday;
    let ok = true;
    S.shifts.forEach((sh) => {
      let n = 0, pfk = 0, lead = 0, az = 0;
      people.forEach((p) => {
        if (cellsOf(p.id)[d - 1] !== sh.code || blocksShift((abs[p.id] || {})[d])) return;
        if (p.qual === 'AZ') { az++; if (C.azubiNotCounted) return; }
        n++;
        if (p.qual === 'PFK') pfk++;
        if (p.lead) lead++;
      });
      const nd = need[sh.code] || { total: 0, pfk: 0 };
      const st = { n, pfk, lead, az, need: nd.total, needPfk: nd.pfk, short: n < nd.total, shortPfk: pfk < nd.pfk, noLead: C.needLead && n > 0 && lead === 0 };
      cov[sh.code].push(st);
      if (st.short) { ok = false; add(sev(C.hard), null, d, `${sh.name}: nur ${n} von ${nd.total} besetzt.`, 'Mindestbesetzung', 'coverage'); }
      if (st.shortPfk) { ok = false; add(sev(C.hard), null, d, `${sh.name}: nur ${pfk} Fachkräfte (mind. ${nd.pfk}).`, 'Mindestbesetzung', 'coveragePfk'); }
      if (st.noLead) add(sev(C.leadHard), null, d, `${sh.name}: keine Schichtleitung eingeteilt.`, 'Mindestbesetzung', 'lead');
    });
    if (ok) fullDays++;
  }

  issues.sort((a, b) => (a.sev === b.sev ? (a.day || 0) - (b.day || 0) : a.sev === 'error' ? -1 : 1));
  return {
    issues, marks, per, cov, fullDays, days,
    errors: issues.filter((i) => i.sev === 'error').length,
    warns: issues.filter((i) => i.sev === 'warn').length,
  };
}

// Wer kann an Tag d den Dienst code übernehmen? Bewertet jede freie Person.
export function candidates(state, key, d, code, excludePid) {
  const iso = monthDays(key)[d - 1].iso;
  const people = activePeople(state, key).filter((p) => employedOn(p, iso));
  const abs = absenceMap(state, key);
  const base = analyze(state, key);
  const out = [];
  people.forEach((p) => {
    if (p.id === excludePid) return;
    const cells = getCells(state, key, p.id);
    if (cells[d - 1]) return;
    const at = (abs[p.id] || {})[d];
    if (blocksShift(at)) return;
    const override = { [p.id]: cells.slice() };
    override[p.id][d - 1] = code;
    if (excludePid) {
      const ex = getCells(state, key, excludePid).slice();
      ex[d - 1] = '';
      override[excludePid] = ex;
    }
    const res = analyze(state, key, override);
    const mine = (r) => r.issues.filter((i) => i.pid === p.id);
    const before = mine(base), after = mine(res);
    const newErr = after.filter((i) => i.sev === 'error').length - before.filter((i) => i.sev === 'error').length;
    const newWarn = after.filter((i) => i.sev === 'warn').length - before.filter((i) => i.sev === 'warn').length;
    const added = after.filter((i) => !before.some((b) => b.msg === i.msg && b.day === i.day));
    out.push({
      person: p,
      status: newErr > 0 ? 'bad' : newWarn > 0 ? 'warn' : 'ok',
      reason: added.length ? added[0].msg : 'Alle Regeln erfüllt',
      diffAfter: res.per[p.id].diff,
      totalErr: res.errors,
    });
  });
  const rank = { ok: 0, warn: 1, bad: 2 };
  out.sort((a, b) => rank[a.status] - rank[b.status] || a.diffAfter - b.diffAfter);
  return out;
}
