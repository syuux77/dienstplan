// Plan-Vorschlag: verteilt Dienste nach Regeln (Heuristik, keine Garantie für Optimum)
import { monthDays, parseYm, shiftYm, ABS_TYPES } from './data.js';
import { shiftMap, activePeople, absenceMap, getCells, prevTail, nextHead, sollHours, planHours, carryOver, employedOn, analyze } from './rules.js';

const PREF = { none: 0, few: 0.5, normal: 1, many: 1.6 };

const TRIES = 16;

// Bleiben Fehler übrig, werden weitere Varianten mit anderer Reihenfolge probiert. Die beste gewinnt.
export function generate(state, key, opts = {}) {
  let best = null;
  const from = Number(opts.from) || 0; // andere Startreihenfolge ergibt eine andere Variante
  for (let seed = from; seed < from + TRIES; seed++) {
    const r = attempt(state, key, opts, seed);
    const better = !best || r.result.errors < best.result.errors
      || (r.result.errors === best.result.errors && r.result.warns < best.result.warns);
    if (better) best = r;
    if (!best.result.errors) break;
  }
  return best;
}

// Wiederholbare Zufallszahlen: gleiche Eingaben ergeben immer denselben Vorschlag
function random(seed) {
  let x = seed * 2654435761 >>> 0;
  return () => {
    x = (x + 0x6D2B79F5) >>> 0;
    let t = Math.imul(x ^ (x >>> 15), 1 | x);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function attempt(state, key, opts, seed) {
  const rnd = random(seed);
  const S = state.settings;
  const R = S.rules;
  const SM = shiftMap(S);
  const days = monthDays(key);
  const D = days.length;
  const people = activePeople(state, key);
  const abs = absenceMap(state, key);
  const C = S.coverage;
  const keep = opts.keep !== false;
  const nightBlock = Number(opts.nightBlock) || 3;
  const g = {}, tail = {}, head = {}, lockFree = {};
  const manual = (state.plans[key] && state.plans[key].manual) || {};
  people.forEach((p) => {
    // Behalten werden nur von Hand gesetzte Felder (auch „frei“), alles andere wird neu verteilt
    const fix = (keep && manual[p.id]) || {};
    g[p.id] = getCells(state, key, p.id).map((c, i) => (fix[i + 1] ? c : ''));
    tail[p.id] = prevTail(state, key, p.id);
    head[p.id] = nextHead(state, key, p.id);
    lockFree[p.id] = new Set(Object.keys(fix).map(Number));
  });
  const at = (pid, d) => (abs[pid] || {})[d];
  const codeAt = (pid, d) => {
    if (d >= 1 && d <= D) return g[pid][d - 1];
    if (d < 1) { const t = tail[pid]; return t[t.length + d - 1] || ''; }
    return head[pid][d - D - 1] || '';
  };
  const work = (c) => !!SM[c];
  const need = (d, code) => ((days[d - 1].freeDay ? C.weekend : C.weekday)[code]) || { total: 0, pfk: 0 };
  const counted = (p) => !(p.qual === 'AZ' && C.azubiNotCounted);
  const staffOn = (d, code) => people.filter((p) => g[p.id][d - 1] === code);
  const maxNfor = (p) => {
    const pm = Number(p.nightMaxConsec) || 0;
    const r = R.maxNightsConsec.on ? R.maxNightsConsec.value : 99;
    return pm ? Math.min(pm, r) : r;
  };
  const offAfter = R.minOffAfterNights.on ? R.minOffAfterNights.value : 0;
  const totalWE = days.filter((x) => x.wd === 5 && x.d < D).length;
  const minFreeWE = R.minFreeWeekends.on ? Math.min(R.minFreeWeekends.value, totalWE) : 0;

  // Ziel je Person in Stunden: Monatssoll minus Gutschriften, Saldo aus den Vormonaten wird ausgeglichen,
  // aber nur so weit, dass der Monat selbst innerhalb der erlaubten Plus-/Minusstunden bleibt
  const carry = carryOver(state, key);
  const HALF = 4; // halber Dienst: so weit kann ein Plan neben dem Ziel landen
  const adjust = {}, nightTarget = {};
  people.forEach((p) => {
    const scale = (Number(p.hoursWeek) || S.fullTime) / S.fullTime;
    const over = Math.max(0, (R.hoursOver.on ? R.hoursOver.value : 15.4) * scale - HALF);
    const under = Math.max(0, (R.hoursUnder.on ? R.hoursUnder.value : 7.7) * scale - HALF);
    adjust[p.id] = Math.max(-under, Math.min(over, -carry[p.id]));
  });
  const hoursOf = (p) => planHours(p, days, SM, g[p.id], abs[p.id]);
  const goalOf = (p) => sollHours(p, days, S, g[p.id], abs[p.id]) + adjust[p.id];

  const restOk = (p, d, c) => {
    const minRest = p.restrictions.includes('jarbschg') ? 12 : S.minRest;
    const cur = SM[c];
    const prev = SM[codeAt(p.id, d - 1)];
    if (prev && (1440 + cur.startMin - prev.endAbs) / 60 < minRest) return false;
    const next = SM[codeAt(p.id, d + 1)];
    if (next && (1440 + next.startMin - cur.endAbs) / 60 < minRest) return false;
    return true;
  };
  const restrOk = (p, c) => {
    const sh = SM[c];
    const endClock = sh.endAbs % 1440;
    if (p.allowed?.[c] === false) return false;
    if (c === 'N' && p.nightPref === 'none') return false;
    if (p.restrictions.includes('no_after_20') && (sh.overnight || endClock > 1200)) return false;
    if (p.restrictions.includes('max8h') && sh.hours > 8) return false;
    if (p.restrictions.includes('jarbschg') && (sh.overnight || endClock > 1200 || sh.startMin < 360 || sh.hours > 8)) return false;
    return true;
  };
  const runLen = (p, d, pred) => {
    let back = 0, fwd = 0;
    for (let k = d - 1; k >= d - 30 && pred(codeAt(p.id, k)); k--) back++;
    for (let k = d + 1; k <= D + head[p.id].length && pred(codeAt(p.id, k)); k++) fwd++;
    return back + 1 + fwd;
  };
  const nightsOf = (p) => g[p.id].filter((c) => c === 'N').length;

  const eligible = (p, d, c, relax) => {
    if (g[p.id][d - 1]) return false;
    const t = at(p.id, d);
    if (t && !(relax >= 1 && t === 'W' && opts.wishes === false)) return false;
    if (lockFree[p.id].has(d) || !employedOn(p, days[d - 1].iso)) return false;
    if (!restrOk(p, c)) return false;
    if ((p.fixedOff || []).includes(days[d - 1].wd)) return false;
    if (!restOk(p, d, c)) return false;
    const maxW = p.restrictions.includes('jarbschg') ? Math.min(5, R.maxWorkConsec.value) : (R.maxWorkConsec.on ? R.maxWorkConsec.value : 99);
    if (runLen(p, d, work) > maxW) return false;
    if (c === 'N' && runLen(p, d, (x) => x === 'N') > maxNfor(p)) return false;
    if (c === 'N' && p.nightMax !== '' && p.nightMax != null && nightsOf(p) >= Number(p.nightMax)) return false;
    // Nach Nachtblock freie Tage einhalten
    if (offAfter) {
      for (let k = 1; k <= offAfter; k++) {
        const x = codeAt(p.id, d - k);
        if (x === 'N' && (c !== 'N' || k > 1)) return false;
        if (work(x)) break;
      }
    }
    if (c === 'N' && offAfter && codeAt(p.id, d + 1) !== 'N') {
      for (let k = 1; k <= offAfter; k++) if (work(codeAt(p.id, d + k))) return false;
    }
    if (goalOf(p) - hoursOf(p) + relax * 4 * HALF < SM[c].hours / 2) return false;
    return true;
  };

  // Nachtziel fair verteilen (nach Stellenanteil, Präferenz, Anwesenheit, Vormonaten)
  const nightPeople = people.filter((p) => counted(p) && restrOk(p, 'N'));
  let totalNights = 0;
  for (let d = 1; d <= D; d++) totalNights += need(d, 'N').total;
  const weight = (p) => {
    const present = days.filter((x) => !at(p.id, x.d)).length / D;
    return ((Number(p.hoursWeek) || S.fullTime) / S.fullTime) * (PREF[p.nightPref || 'normal'] ?? 1) * present;
  };
  const wSum = nightPeople.reduce((s, p) => s + weight(p), 0) || 1;
  nightPeople.forEach((p) => {
    let t = totalNights * weight(p) / wSum;
    if (opts.fairNights !== false) {
      // Ausgleich: wer in den letzten 2 Monaten mehr Nächte hatte als sein Anteil, bekommt weniger
      let delta = 0;
      [1, 2].forEach((back) => {
        const pk = shiftYm(key, -back);
        const pl = state.plans[pk];
        if (!pl || !pl.cells) return;
        let tot = 0;
        nightPeople.forEach((q) => { tot += (pl.cells[q.id] || []).filter((c) => c === 'N').length; });
        const mine = (pl.cells[p.id] || []).filter((c) => c === 'N').length;
        delta += mine - tot * weight(p) / wSum;
      });
      t -= delta * 0.5;
    }
    t = Math.max(t, Number(p.nightMin) || 0);
    if (p.nightMax !== '' && p.nightMax != null) t = Math.min(t, Number(p.nightMax));
    nightTarget[p.id] = Math.max(0.1, t);
  });

  const weWorked = (p, satDay) => work(codeAt(p.id, satDay)) || work(codeAt(p.id, satDay + 1));
  const weekendsWorked = (p) => {
    let n = 0;
    days.forEach((x) => { if (x.wd === 5 && x.d < D && weWorked(p, x.d)) n++; });
    return n;
  };
  // Strafpunkte, wenn ein Block ein weiteres Wochenende kostet, obwohl schon genug Wochenenden belegt sind
  const wePenalty = (p, d, L) => {
    if (opts.weekends === false) return 0;
    let pen = 0;
    const seen = new Set();
    for (let k = 0; k < L; k++) {
      const x = days[d + k - 1];
      if (!x || (x.wd !== 5 && x.wd !== 6)) continue;
      const sat = x.wd === 5 ? x.d : x.d - 1;
      if (sat < 1 || sat >= D || seen.has(sat)) continue;
      seen.add(sat);
      if (!weWorked(p, sat) && weekendsWorked(p) + seen.size > totalWE - minFreeWE) pen += 1;
    }
    return pen;
  };

  // 1) Nachtblöcke
  for (let d = 1; d <= D; d++) {
    let guard = 0;
    while (staffOn(d, 'N').filter(counted).length < need(d, 'N').total && guard++ < 50) {
      const on = staffOn(d, 'N').filter(counted);
      const needPfk = on.filter((p) => p.qual === 'PFK').length < need(d, 'N').pfk;
      const needLead = C.needLead && !on.some((p) => p.lead);
      let best = null;
      for (const [relax, slack] of [[0, 0.5], [0, 1.5], [1, 3]]) {
        for (const L of [Math.min(nightBlock, D - d + 1), 2, 1]) {
          if (L < 1) continue;
          const cands = nightPeople.filter((p) => {
            if (needPfk && p.qual !== 'PFK') return false;
            if (nightsOf(p) + L > Math.ceil(nightTarget[p.id] + slack)) return false;
            // ganzen Block prüfen
            const saved = g[p.id].slice();
            let ok = true;
            for (let k = 0; k < L && ok; k++) {
              const dd = d + k;
              if (dd > D) break;
              if (!eligible(p, dd, 'N', relax) && !(g[p.id][dd - 1] === 'N')) ok = false;
              else g[p.id][dd - 1] = 'N';
            }
            g[p.id] = saved;
            return ok;
          });
          if (cands.length) {
            const ns = (p) => nightsOf(p) / nightTarget[p.id] + (!needPfk && p.qual === 'PFK' ? 0.25 : 0) - (needLead && p.lead ? 0.5 : 0) - (p.nightPref === 'many' ? 0.1 : 0) - (nightsOf(p) < (Number(p.nightMin) || 0) ? 1 : 0) + wePenalty(p, d, L);
            cands.sort((a, b) => ns(a) - ns(b));
            best = { p: cands[0], L };
            break;
          }
        }
        if (best) break;
      }
      if (!best) break;
      for (let k = 0; k < best.L && d + k <= D; k++) g[best.p.id][d + k - 1] = 'N';
      const end = d + best.L - 1;
      for (let k = 1; k <= offAfter; k++) lockFree[best.p.id].add(end + k);
    }
  }

  // 2) Tagdienste
  const dayCodes = S.shifts.map((s) => s.code).filter((c) => c !== 'N');
  const score = (p, d, c) => {
    let s = hoursOf(p) / Math.max(2 * HALF, goalOf(p));
    const y = codeAt(p.id, d - 1);
    if (y === c) s -= 0.15; else if (work(y)) s -= 0.05;
    if (runLen(p, d, work) >= 5) s += 0.2;
    const x = days[d - 1];
    if (opts.weekends !== false && (x.wd === 5 || x.wd === 6)) {
      const sat = x.wd === 5 ? d : d - 1;
      if (sat >= 1 && sat < D) {
        if (weWorked(p, sat)) s -= 0.6;
        else if (weekendsWorked(p) >= totalWE - minFreeWE) s += 2;
        else s += weekendsWorked(p) * 0.15;
      }
    }
    return s;
  };
  // Wochenenden zuerst (Sa + So möglichst mit denselben Personen), dann die Wochentage
  const order = [];
  days.forEach((x) => { if (x.wd === 5 || x.wd === 6) order.push(x.d); });
  const weekdays = days.filter((x) => x.wd < 5).map((x) => x.d);
  if (seed) {
    for (let i = weekdays.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [weekdays[i], weekdays[j]] = [weekdays[j], weekdays[i]];
    }
  }
  order.push(...weekdays);
  const fill = (relax) => {
    for (const d of order) {
      for (const c of dayCodes) {
        let guard = 0;
        while (guard++ < 60) {
          const on = staffOn(d, c).filter(counted);
          const nd = need(d, c);
          const pfkShort = on.filter((p) => p.qual === 'PFK').length < nd.pfk;
          const leadShort = C.needLead && !on.some((p) => p.lead);
          if (on.length >= nd.total && !pfkShort) break;
          let cands = people.filter((p) => counted(p) && eligible(p, d, c, relax));
          if (pfkShort) cands = cands.filter((p) => p.qual === 'PFK');
          if (!cands.length) break;
          cands.sort((a, b) => (score(a, d, c) - (leadShort && a.lead ? 0.4 : 0)) - (score(b, d, c) - (leadShort && b.lead ? 0.4 : 0)));
          g[cands[0].id][d - 1] = c;
        }
      }
    }
  };
  fill(0);
  fill(1);
  // Besetzung ist Muss, Überstunden sind nur ein Hinweis: im Engpass mehr Stunden zulassen
  if (C.hard && !(R.hoursOver.on && R.hoursOver.hard)) fill(2);

  // 3) Restliche Stunden auffüllen (auch Azubis), an Tagen mit der dünnsten Besetzung
  people.forEach((p) => {
    let guard = 0;
    while (guard++ < 40) {
      let best = null;
      for (let d = 1; d <= D; d++) {
        for (const c of dayCodes) {
          if (!eligible(p, d, c, 0)) continue;
          const nd = need(d, c);
          const ratio = staffOn(d, c).filter(counted).length / Math.max(1, nd.total);
          const sc = ratio + score(p, d, c) * 0.5;
          if (!best || sc < best.sc) best = { d, c, sc };
        }
      }
      if (!best) break;
      g[p.id][best.d - 1] = best.c;
    }
  });

  const result = analyze(state, key, g);
  return { cells: g, result };
}
