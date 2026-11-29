// Beispieldaten zum Ausprobieren (erfundene Kürzel, keine echten Personen)
import { emptyState, monthDays, parseYm, isoDate } from './data.js';

export function demoState(key) {
  const st = emptyState();
  st.settings.station = 'Station 3 (Beispiel)';
  const { y, m } = parseYm(key);
  const prefs = ['normal', 'normal', 'many', 'normal', 'few', 'normal', 'normal', 'many', 'normal', 'few'];
  const add = (label, qual, hours, extra = {}) => {
    const id = 'p' + st.nextId++;
    st.people.push(Object.assign({
      id, label, qual, hoursWeek: hours, daysWeek: hours >= 38 ? 5 : 4,
      lead: false, pa: false, nightPref: qual === 'AZ' ? 'none' : prefs[st.people.length % prefs.length],
      nightMin: '', nightMax: '', nightMaxConsec: '',
      allowed: { F: true, S: true, N: qual !== 'AZ' }, fixedOff: [], restrictions: [],
      vacationDays: 31, order: st.people.length,
    }, extra));
    return id;
  };
  const ids = [];
  for (let i = 1; i <= 36; i++) {
    const label = i === 7 ? 'Frau B' : i === 8 ? 'Herr A' : i === 9 ? 'Herr Hu' : 'P' + String(i).padStart(2, '0');
    let qual = 'PFK', hours = 38.5;
    if (i > 24 && i <= 32) qual = 'PHK';
    if (i > 32) { qual = 'AZ'; hours = 38.5; }
    if ([5, 11, 15, 19, 22, 23, 24, 27, 30, 31].includes(i)) hours = 28.9;
    const extra = {};
    if ([1, 4, 6, 10, 13, 16, 18, 21, 23, 26].includes(i)) extra.lead = true;
    if ([3, 10, 16].includes(i)) extra.pa = true;
    if (i === 12) { extra.nightPref = 'none'; extra.allowed = { F: true, S: true, N: false }; }
    if (i === 14) extra.fixedOff = [2];
    if (i === 20) extra.restrictions = ['no_after_20'];
    if (i === 30) extra.nightMax = 2;
    ids.push(add(label, qual, hours, extra));
  }
  const days = monthDays(key);
  const D = days.length;
  const absent = (idx, type, from, to) => {
    st.absences.push({ id: 'a' + st.nextId++, personId: ids[idx], type, from: isoDate(y, m, from), to: isoDate(y, m, Math.min(to, D)) });
  };
  absent(4, 'U', 11, 17); absent(9, 'U', 25, 31); absent(16, 'U', 1, 7); absent(21, 'U', 18, 24);
  absent(27, 'U', 4, 10); absent(33, 'BS', 11, 22); absent(34, 'BS', 4, 15); absent(2, 'FB', 20, 20);
  [[2, 9], [7, 20], [10, 4], [10, 5], [13, 23], [18, 31], [25, 16], [29, 2], [0, 24], [5, 12]].forEach(([i, d]) => absent(i, 'W', d, d));
  return st;
}
