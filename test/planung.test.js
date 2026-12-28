// Aufruf: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { demoState } from '../js/demo.js';
import { generate } from '../js/generator.js';
import { analyze, activePeople, carryOver, sollHours, candidates } from '../js/rules.js';
import { migrate, monthDays, shiftYm } from '../js/data.js';

const OPT = { keep: false, nightBlock: 3, fairNights: true, weekends: true, wishes: true };
const JAN = '2027-01', FEB = '2027-02';
const plan = (cells) => ({ cells, manual: {}, status: 'draft', log: [] });
const free = (n) => new Array(n).fill('');
const rules = (res, pid, rule) => res.issues.filter((i) => i.pid === pid && i.rule === rule);

test('ein ganzes Jahr: keine Fehler, voll besetzt, Saldo bleibt klein', () => {
  const st = demoState(JAN);
  let key = JAN;
  for (let i = 0; i < 12; i++, key = shiftYm(key, 1)) {
    const r = generate(st, key, OPT);
    assert.equal(r.result.errors, 0, key);
    assert.equal(r.result.fullDays, monthDays(key).length, key);
    st.plans[key] = plan(r.cells);
  }
  const saldo = carryOver(st, '2028-01');
  st.people.forEach((p) => assert.ok(Math.abs(saldo[p.id]) < 8, `${p.label}: ${saldo[p.id]}`));
});

test('Folgemonat wird beim Prüfen und Erzeugen beachtet', () => {
  const st = demoState(JAN);
  const pid = st.people[0].id;
  st.plans[JAN] = plan({ [pid]: [...free(30), 'N'] });
  st.plans[FEB] = plan({ [pid]: ['F', ...free(27)] });
  const [issue] = rules(analyze(st, JAN), pid, 'rest');
  assert.equal(issue.day, 31);
  st.plans = { [FEB]: plan(generate(demoState(JAN), FEB, OPT).cells) };
  st.plans[JAN] = plan(generate(st, JAN, OPT).cells);
  assert.equal(analyze(st, JAN).errors, 0);
  assert.equal(analyze(st, FEB).errors, 0);
});

test('Folgen, die erst im Folgemonat beginnen, zählen nicht für diesen Monat', () => {
  const st = demoState(JAN);
  const pid = st.people[0].id;
  st.plans[FEB] = plan({ [pid]: ['N', 'N', 'N', 'N', 'N', ...free(23)] });
  assert.equal(rules(analyze(st, JAN), pid, 'nightsConsec').length, 0);
  st.plans[JAN] = plan({ [pid]: [...free(30), 'N'] });
  assert.equal(rules(analyze(st, JAN), pid, 'nightsConsec').length, 1);
});

test('Soll: Samstagsfeiertag, 24. und 31. Dezember', () => {
  const st = demoState(JAN), p = st.people[0], S = st.settings;
  const h = (key, cells) => Math.round(sollHours(p, monthDays(key), S, cells) * 10) / 10;
  assert.equal(h('2027-05', []), 138.6); // 19 Werktage minus 1. Mai (Samstag)
  const dec = free(31);
  assert.equal(h('2027-12', dec), 154); // 23 Tage minus 25. (Samstag), 24. und 31. frei
  dec[23] = 'F';
  assert.equal(h('2027-12', dec), 161.7);
  S.tariffHolidays = false;
  assert.equal(h('2027-12', dec), 177.1);
});

test('Austritt verändert alte Monate nicht und kürzt das Soll', () => {
  const st = demoState(JAN);
  st.plans[JAN] = plan(generate(st, JAN, OPT).cells);
  st.people.slice(0, 3).forEach((p) => { p.until = '2027-01-31'; });
  assert.equal(analyze(st, JAN).errors, 0);
  assert.equal(activePeople(st, FEB).length, 33);
  const p = st.people[4];
  p.until = '2027-02-12';
  const r = generate(st, FEB, OPT);
  assert.ok(r.cells[p.id].slice(12).every((c) => !c));
  assert.ok(candidates(st, FEB, 20, 'F').every((c) => c.person.id !== p.id));
});

test('Mindest- und Höchstzahl Nächte werden eingehalten', () => {
  const st = demoState(JAN);
  st.people[0].nightMin = 6;
  st.people.slice(1, 12).forEach((p) => { p.nightMax = 2; });
  const { per } = generate(st, JAN, OPT).result;
  assert.ok(per[st.people[0].id].nights >= 6);
  st.people.slice(1, 12).forEach((p) => assert.ok(per[p.id].nights <= 2, p.label));
});

test('Neuverteilen behält nur von Hand gesetzte Felder, auch freie', () => {
  const st = demoState(JAN);
  const r = generate(st, JAN, OPT);
  st.plans[JAN] = plan(r.cells);
  const pid = st.people[1].id;
  const d = r.cells[pid].indexOf('F') + 1;
  r.cells[pid][d - 1] = '';
  st.plans[JAN].manual[pid] = { [d]: 1 };
  assert.equal(generate(st, JAN, { ...OPT, keep: true }).cells[pid][d - 1], '');
  st.absences.push({ id: 'x', personId: st.people[3].id, type: 'U', from: '2027-01-04', to: '2027-01-24' });
  const again = generate(st, JAN, { ...OPT, keep: true });
  assert.equal(again.result.errors, 0);
  assert.ok(again.cells[st.people[3].id].slice(3, 24).every((c) => !c));
});

test('abwesende Personen zählen nicht zur Besetzung', () => {
  const st = demoState(JAN), pid = st.people[0].id;
  st.plans[JAN] = plan({ [pid]: ['F', ...free(30)] });
  assert.equal(analyze(st, JAN).cov.F[0].n, 1);
  st.absences.push({ id: 'x', personId: pid, type: 'AB', from: '2027-01-01', to: '2027-01-01' });
  assert.equal(analyze(st, JAN).cov.F[0].n, 0);
});

test('fast leere Monate erzeugen keine Minusstunden im Saldo', () => {
  const st = demoState(JAN), p = st.people[0];
  st.plans[JAN] = plan({ [p.id]: ['F', ...free(30)] });
  assert.equal(carryOver(st, FEB)[p.id], 0);
  p.saldoStart = 12; p.saldoFrom = FEB;
  assert.equal(carryOver(st, FEB)[p.id], 12);
});

test('Daten aus Version 1.0 werden übernommen', () => {
  const st = migrate({
    people: [{ id: 'p1', label: 'P01', archived: true }, { id: 'p2', label: 'P02' }],
    plans: { '2026-11': { cells: { p1: ['F', '', 'S'], p2: ['', 'N'] }, status: 'released', log: [] } },
  });
  assert.equal(st.people[0].until, '2026-11-03');
  assert.equal(st.people[1].until, '');
  assert.deepEqual(st.plans['2026-11'].manual, { p1: { 1: 1, 3: 1 }, p2: { 2: 1 } });
});

test('andere Startreihenfolge ergibt eine andere Variante mit denselben festen Feldern', () => {
  const key = '2027-01';
  const st = demoState(key);
  const pid = st.people[0].id;
  st.plans[key] = { cells: { [pid]: ['', '', '', 'S'] }, manual: { [pid]: { 4: 1 } }, status: 'draft', log: [], version: 1 };
  const [a, b] = [generate(st, key, st.settings.gen), generate(st, key, { ...st.settings.gen, from: 1 })];
  assert.notDeepEqual(a.cells, b.cells);
  assert.equal(a.cells[pid][3], 'S');
  assert.equal(b.cells[pid][3], 'S');
});
