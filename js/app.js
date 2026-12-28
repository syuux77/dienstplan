// Dienstplaner – Oberfläche
import * as Data from './data.js';
import { WD, MONTHS, ABS_TYPES, CODE_COLORS, RESTRICTIONS, QUALS, monthDays, parseYm, shiftYm, ymKey, fmtH, shiftHours, isoDate } from './data.js';
import { analyze, candidates, activePeople, absenceMap, getCells, employedOn } from './rules.js';
import { generate } from './generator.js';
import { demoState } from './demo.js';

const loaded = Data.load();
let state = loaded.state;
const today = new Date();
const ui = {
  view: 'plan',
  month: shiftYm(ymKey(today.getFullYear(), today.getMonth()), 1),
  sel: null,
  end: null, // zweite Ecke der Markierung
  clip: null, // kopierte Felder
  issue: -1, // Position in der Prüfliste
  wish: false, // Erfassung von Wünschen und Urlaub statt Diensten
  changed: null, // Felder, die der letzte Vorschlag geändert hat
  variants: null, // berechnete, noch nicht übernommene Vorschläge
  sendPid: null, // Person in der Übertragungsansicht
  issueFilter: 'all',
  q: '',
  qual: 'all',
  teamSel: null,
  teamQ: '',
  undo: [],
  xlWay: 'copy',
  broken: loaded.broken, // Rohtext unlesbarer Daten, solange nichts wiederhergestellt ist
  stale: false, // neuer Stand aus anderem Tab geladen, Anzeige folgt nach der laufenden Eingabe
};
const $ = (s) => document.querySelector(s);
const main = $('#main');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const monthLabel = (key) => { const { y, m } = parseYm(key); return `${MONTHS[m]} ${y}`; };
const qualShort = (p) => (p.qual === 'AZ' ? 'Azubi' : p.qual) + (p.lead ? ' · SL' : '') + (p.pa ? ' · PA' : '');
const dateDe = (iso) => new Date(iso + 'T12:00:00').toLocaleDateString('de-DE');
const personById = (id) => state.people.find((p) => p.id === id);

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.tm);
  toast.tm = setTimeout(() => t.classList.remove('show'), 3200);
}

function persist() {
  state.changedAt = Date.now();
  try {
    Data.save(state);
  } catch (e) {
    console.error(e);
    toast('Speichern fehlgeschlagen. Bitte sofort eine Sicherung herunterladen.');
  }
  renderBackupChip();
}

// Hat ein anderer Tab gespeichert, dessen Stand übernehmen, bevor hier weitergearbeitet wird
function syncTabs() {
  if (!Data.changedElsewhere()) return;
  const l = Data.load();
  state = l.state;
  ui.broken = l.broken;
  ui.undo = [];
  if ($('#dialog').open || /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) ui.stale = true;
  else render();
  toast('Änderungen aus einem anderen Fenster übernommen.');
}

function ensurePlan(key) {
  if (!state.plans[key]) state.plans[key] = { cells: {}, manual: {}, status: 'draft', log: [], version: 1 };
  return state.plans[key];
}

function snapshot(label) {
  const plans = {};
  Object.entries(state.plans).forEach(([k, p]) => { plans[k] = { cells: p.cells, manual: p.manual }; });
  ui.undo.push({ key: ui.month, label, data: JSON.stringify({ plans, absences: state.absences }) });
  if (ui.undo.length > 30) ui.undo.shift();
}

function undo() {
  const u = ui.undo.pop();
  if (!u) { toast('Nichts zum Rückgängigmachen.'); return; }
  const old = JSON.parse(u.data);
  Object.entries(state.plans).forEach(([k, p]) => {
    const o = old.plans[k] || { cells: {}, manual: {} };
    if (JSON.stringify(p.cells) !== JSON.stringify(o.cells)) logChange(p, 'Rückgängig: ' + u.label);
    p.cells = o.cells;
    p.manual = o.manual;
  });
  state.absences = old.absences;
  if (ui.month !== u.key) { ui.sel = null; ui.end = null; }
  ui.month = u.key;
  ui.changed = null;
  persist();
  render();
  toast('Rückgängig: ' + (u.label || 'letzte Änderung'));
}

function shiftStyle(code) {
  if (!CODE_COLORS[code]) return '';
  const t = (ABS_TYPES[code] ? '--abs-' : '--shift-') + code.toLowerCase();
  return `background:var(${t});color:var(${t}-ink)${ABS_TYPES[code]?.dashed ? ';outline:1px dashed var(--line-control);outline-offset:-3px' : ''}`;
}
const codeName = (c) => (c ? (state.settings.shifts.find((s) => s.code === c)?.name || ABS_TYPES[c]?.name || c) : 'frei');
const codeChip = (c) => `<span class="code" style="${shiftStyle(c)}">${esc(c || '–')}</span>`;

function logChange(plan, txt) {
  if (plan.status === 'released') plan.log.push({ t: Date.now(), txt });
}

const isManual = (key, pid, d) => !!state.plans[key]?.manual?.[pid]?.[d];
function setManual(key, pid, d, on) {
  const m = ensurePlan(key).manual;
  if (on) (m[pid] = m[pid] || {})[d] = 1;
  else if (m[pid]) delete m[pid][d];
}

function writeCell(key, pid, d, code) {
  const plan = ensurePlan(key);
  const row = plan.cells[pid] || (plan.cells[pid] = new Array(monthDays(key).length).fill(''));
  const old = row[d - 1] || '';
  if (old === code) return;
  row[d - 1] = code;
  logChange(plan, `${personById(pid)?.label} · ${d}.: ${codeName(old)} → ${codeName(code)}`);
}

// Dienst von Hand setzen: bleibt bei einem neuen Vorschlag erhalten
function setCell(pid, d, code, skipSnap) {
  const key = ui.month;
  if ((getCells(state, key, pid)[d - 1] || '') === code && isManual(key, pid, d)) return;
  if (!skipSnap) snapshot('Dienst geändert');
  writeCell(key, pid, d, code);
  setManual(key, pid, d, true);
}

// Abwesenheit für einen Zeitraum setzen (type = null entfernt sie). Vorhandene Einträge werden an den
// überlappenden Tagen ersetzt, Dienste an gesperrten Tagen frei gemacht. Liefert die Zahl freier Dienste.
function setAbs(pid, from, to, type) {
  const out = [];
  state.absences.forEach((a) => {
    if (a.personId !== pid || a.from > to || a.to < from) { out.push(a); return; }
    if (a.from < from) out.push({ ...a, id: Data.newId(state, 'a'), to: Data.addDays(from, -1) });
    if (a.to > to) out.push({ ...a, id: Data.newId(state, 'a'), from: Data.addDays(to, 1) });
  });
  if (type) out.push({ id: Data.newId(state, 'a'), personId: pid, type, from, to });
  state.absences = out;
  return type && type !== 'W' ? clearShifts(pid, from, to) : 0;
}

function clearShifts(pid, from, to) {
  let n = 0;
  Object.keys(state.plans).forEach((key) => getCells(state, key, pid).forEach((c, i) => {
    const iso = `${key}-${Data.pad(i + 1)}`;
    if (iso < from || iso > to) return;
    if (c) { writeCell(key, pid, i + 1, ''); n++; }
    setManual(key, pid, i + 1, false);
  }));
  return n;
}
const absToast = (type, n) => {
  if (n) toast(`${ABS_TYPES[type].name} eingetragen. ${n === 1 ? '1 Dienst ist' : n + ' Dienste sind'} jetzt frei, bitte Besetzung prüfen.`);
};

// ---------------- Kopfzeile ----------------
function renderBackupChip() {
  const chip = $('#backupChip');
  const last = Number(localStorage.getItem(Data.BACKUP_KEY)) || 0;
  $('#stationName').textContent = state.settings.station + (state.people.length ? ` · ${activePeople(state).length} Mitarbeitende` : '');
  if (!state.people.length) { chip.className = 'backup-chip'; chip.textContent = 'Daten nur auf diesem Gerät'; return; }
  const days = last ? Math.floor((Date.now() - last) / 86400000) : null;
  const dirty = (state.changedAt || 0) > last;
  if (!last) { chip.className = 'backup-chip warn'; chip.textContent = 'Noch keine Sicherung – jetzt sichern'; }
  else if (dirty && days >= 3) { chip.className = 'backup-chip warn'; chip.textContent = `Letzte Sicherung vor ${days} Tagen – jetzt sichern`; }
  else { chip.className = 'backup-chip'; chip.textContent = days === 0 ? 'Heute gesichert' : `Gesichert vor ${days} Tag${days === 1 ? '' : 'en'}`; }
}

// Nach dem Neuzeichnen soll der Plan dort stehen bleiben, wo er war
function gridPos() {
  const g = $('#gridScroll');
  return g && { month: ui.shownMonth, left: g.scrollLeft, top: g.scrollTop };
}

function render() {
  ui.stale = false;
  const pos = gridPos();
  document.querySelectorAll('#tabs a').forEach((a) => a.classList.toggle('active', a.dataset.view === ui.view));
  renderBackupChip();
  if (ui.broken) { main.innerHTML = viewBroken(); return; }
  if (!state.people.length && ['plan', 'neu', 'excel'].includes(ui.view)) { main.innerHTML = viewWelcome(); return; }
  const v = { plan: viewPlan, neu: viewNeu, team: viewTeam, regeln: viewRegeln, excel: viewExcel, daten: viewDaten }[ui.view] || viewPlan;
  main.innerHTML = v();
  if (ui.view === 'plan') afterPlanRender(pos);
}

// ---------------- Unlesbare Daten ----------------
function autoList() {
  const keys = Data.autoKeys();
  if (!keys.length) return '<div class="empty">Noch keine Zwischenstände.</div>';
  return `<div class="gap-3 stack">${keys.map((k) => `<div class="between row"><span class="small">${new Date(k.slice(Data.AUTO_PREFIX.length)).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' })}</span><button class="btn small" data-act="restoreAuto" data-v="${k}">Wiederherstellen</button></div>`).join('')}</div>`;
}

function viewBroken() {
  return `<div class="welcome card">
    <h1>Gespeicherte Daten sind nicht lesbar</h1>
    <div class="m-0 mt-4 mb-4 banner red">Deine Daten in diesem Browser sind beschädigt. Es wurde nichts gelöscht: Die beschädigten Daten liegen als Kopie bereit.</div>
    <h3 class="mb-3">Automatischen Zwischenstand laden</h3>
    ${autoList()}
    <div class="mt-5 row">
      <button class="btn primary" data-act="import">Sicherungsdatei laden</button>
      <button class="btn" data-act="saveBroken">Beschädigte Daten herunterladen</button>
      <button class="btn danger" data-act="dropBroken">Leer neu beginnen</button>
    </div>
  </div>`;
}

// ---------------- Willkommen ----------------
function viewWelcome() {
  return `<div class="welcome card">
    <h1>Willkommen im Dienstplaner</h1>
    <p>Hier planst du den Dienstplan deiner Station: Mitarbeitende mit Kürzel anlegen, Urlaub und Wünsche eintragen, einen Vorschlag erstellen lassen, prüfen und dann nach Excel übertragen.</p>
    <div class="m-0 mt-4 mb-4 banner green">Alle Daten bleiben in diesem Browser auf deinem Gerät. Es gibt keinen Server und keine Anmeldung. Bitte regelmäßig unter „Daten“ eine Sicherungsdatei speichern.</div>
    <div class="mt-5 row">
      <button class="btn primary" data-act="demo">Mit Beispieldaten ausprobieren</button>
      <button class="btn" data-act="startOwn">Eigene Station einrichten</button>
      <button class="btn" data-act="import">Sicherungsdatei laden</button>
    </div>
    <p class="mt-5 small muted">Die Beispieldaten sind 36 erfundene Kürzel. Du kannst sie später unter „Daten“ wieder löschen.</p>
  </div>`;
}

// ---------------- Monatsplan ----------------
const visible = () => activePeople(state, ui.month).filter((p) => (!ui.q || p.label.toLowerCase().includes(ui.q.toLowerCase())) && (ui.qual === 'all' || p.qual === ui.qual));

function wishStats(key, cellsOf) {
  const abs = absenceMap(state, key);
  let total = 0, ok = 0;
  activePeople(state, key).forEach((p) => {
    const c = cellsOf(p.id);
    Object.entries(abs[p.id] || {}).forEach(([d, t]) => { if (t === 'W') { total++; if (!c[d - 1]) ok++; } });
  });
  return { total, ok };
}

// Einträge einer Person im Monat: Urlaub zählt wie im Urlaubskonto nur Mo bis Fr ohne Feiertage
function wishCount(a, days) {
  const of = (t) => days.filter((x) => (a || {})[x.d] === t);
  const max = state.settings.rules.maxWishes;
  const w = of('W').length;
  return { w, u: of('U').filter((x) => !x.freeDay).length, over: max.on && w > max.value };
}

const codeLegend = () => state.settings.shifts.map((s) => `<span style="${shiftStyle(s.code)}"><b>${s.code}</b> ${esc(s.name)} ${s.start}–${s.end}</span>`).join('')
  + Object.entries(ABS_TYPES).map(([k, a]) => `<span style="${shiftStyle(k)}"><b>${k}</b> ${a.name}</span>`).join('');

function viewPlan() {
  const key = ui.month;
  const days = monthDays(key);
  const D = days.length;
  const plan = state.plans[key];
  const res = analyze(state, key);
  ui.res = res;
  const abs = absenceMap(state, key);
  const all = activePeople(state, key);
  const people = visible();
  if (ui.sel && (ui.sel.d > D || (ui.sel.pid && !people.some((p) => p.id === ui.sel.pid)))) { ui.sel = null; ui.end = null; }
  if (ui.changed && ui.changed.key !== key) ui.changed = null;
  const shifts = state.settings.shifts;

  const head = days.map((x) => `<th class="${x.holiday ? 'hol' : x.weekend ? 'we' : ''}" title="${esc(x.holiday)}"><span class="dn">${x.d}</span>${WD[x.wd]}</th>`).join('');
  const rows = people.map((p) => {
    const cells = getCells(state, key, p.id);
    const a = abs[p.id] || {};
    const per = res.per[p.id];
    const tds = days.map((x) => {
      const c = cells[x.d - 1];
      const shown = (ui.wish ? a[x.d] || c : c || a[x.d]) || '';
      const m = ui.wish ? '' : res.marks[p.id + '|' + x.d];
      const clash = !ui.wish && c && a[x.d];
      const man = !ui.wish && isManual(key, p.id, x.d);
      const cls = ['c', x.freeDay ? 'we' : '', m === 'error' ? 'err' : m === 'warn' ? 'warn' : '', clash ? 'abs' : '', man ? 'man' : '', ui.wish && shown && !a[x.d] ? 'dim' : '', !ui.wish && ui.changed?.show && ui.changed.cells.has(p.id + '|' + x.d) ? 'new' : '', employedOn(p, x.iso) ? '' : 'out'].filter(Boolean).join(' ');
      return `<td class="${cls}" data-pid="${p.id}" data-d="${x.d}" ${clash ? `data-abs="${a[x.d]}"` : ''} title="${esc(p.label)}, ${x.d}. ${esc(codeName(shown))}${clash ? ' (' + esc(ABS_TYPES[a[x.d]].name) + ' eingetragen)' : ''}${man ? ' · von Hand gesetzt' : ''}"><i style="${shown ? shiftStyle(shown) : ''}">${esc(shown)}</i></td>`;
    }).join('');
    const name = `<th class="name" scope="row" title="${esc(p.label)} · ${esc(qualShort(p))}"><b>${esc(p.label)}</b><span>${esc(qualShort(p))}</span></th>`;
    if (ui.wish) {
      const n = wishCount(a, days);
      return `<tr data-row="${p.id}">${name}${tds}<td class="sum b ${n.over ? 'bad' : ''}">${n.w || '–'}</td><td class="sum b">${n.u || '–'}</td></tr>`;
    }
    const scale = (Number(p.hoursWeek) || state.settings.fullTime) / state.settings.fullTime;
    const R = state.settings.rules;
    const bad = (R.hoursOver.on && per.diff > R.hoursOver.value * scale) || (R.hoursUnder.on && per.diff < -R.hoursUnder.value * scale);
    return `<tr data-row="${p.id}">${name}${tds}
      <td class="sum wide">${fmtH(per.soll)}</td><td class="sum b wide">${fmtH(per.hours)}</td><td class="sum b ${bad ? 'bad' : ''}" title="Soll ${fmtH(per.soll)} h, Plan ${fmtH(per.hours)} h">${per.diff > 0 ? '+' : ''}${fmtH(per.diff)}</td><td class="sum">${per.saldo > 0 ? '+' : ''}${fmtH(per.saldo)}</td><td class="sum b">${per.nights}</td><td class="sum">${per.freeWE}</td></tr>`;
  }).join('');
  const foot = ui.wish
    ? [['Wunschfrei', (t) => t === 'W'], ['Abwesend', (t) => t && t !== 'W']].map(([label, hit]) => `<tr><td class="name">${label}</td>${days.map((x) => `<td>${all.filter((p) => hit((abs[p.id] || {})[x.d])).length || ''}</td>`).join('')}<td colspan="2"></td></tr>`).join('')
    : shifts.map((sh) => {
      const cells = res.cov[sh.code].map((st) => {
        const cls = st.short || st.shortPfk ? (state.settings.coverage.hard ? 'shortH' : 'short') : '';
        return `<td class="${cls}" title="${sh.name}: ${st.n} von ${st.need} · Fachkräfte ${st.pfk}/${st.needPfk}${st.noLead ? ' · keine Schichtleitung' : ''}">${st.n}</td>`;
      }).join('');
      return `<tr><td class="name">${esc(sh.name)} besetzt</td>${cells}<td class="wide"></td><td class="wide"></td><td colspan="4"></td></tr>`;
    }).join('');
  const sums = ui.wish
    ? '<th class="sumh" title="Wunschfrei-Tage in diesem Monat">Wünsche</th><th class="sumh" title="Urlaubstage Mo bis Fr ohne Feiertage">Urlaub</th>'
    : '<th class="sumh wide">Soll h</th><th class="sumh wide">Plan h</th><th class="sumh" title="Stunden über oder unter Soll">± h</th><th class="sumh" title="Stundensaldo am Monatsende: Startwert plus alle geplanten Monate">Saldo</th><th class="sumh" title="Nachtdienste">N</th><th class="sumh" title="Freie Wochenenden">WE</th>';

  return `
  <div class="toolbar">
    <div class="month-nav">
      <button class="icon-btn" data-act="month" data-v="-1" aria-label="Vorheriger Monat">‹</button>
      <h1>${monthLabel(key)}</h1>
      <button class="icon-btn" data-act="month" data-v="1" aria-label="Nächster Monat">›</button>
    </div>
    ${ui.wish ? wishBar(all, abs, days) : planBar(res, plan, D)}
  </div>
  <div class="plan-wrap">
    <section class="plan-main ${ui.wish ? 'wish' : ''}">
      <div class="grid-scroll" id="gridScroll">
        <table class="plan" id="planTable">
          <thead><tr><th class="name">Kürzel</th>${head}${sums}</tr></thead>
          <tbody>${rows || `<tr><td colspan="${D + 7}" class="empty">Keine Person passt zum Filter.</td></tr>`}</tbody>
          <tfoot>${foot}</tfoot>
        </table>
      </div>
      <div class="pad legend print-only">${codeLegend()}</div>
    </section>
    <aside class="side" id="side">${viewSide(res)}</aside>
  </div>`;
}

const planFilter = () => `<input type="text" id="planSearch" placeholder="Suchen" value="${esc(ui.q)}" aria-label="Kürzel suchen">
    <select id="qualSel" aria-label="Gruppe">${[['all', 'Alle'], ['PFK', 'PFK'], ['PHK', 'PHK'], ['AZ', 'Azubi']].map(([v, l]) => `<option value="${v}" ${ui.qual === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
const undoBtn = () => `<button class="icon-btn" data-act="undo" ${ui.undo.length ? '' : 'disabled'} title="Rückgängig (Strg + Z)" aria-label="Rückgängig">↶</button>`;

const isEmpty = (plan) => !plan || !Object.values(plan.cells).some((r) => r.some(Boolean));

function planBar(res, plan, D) {
  const w = wishStats(ui.month, (id) => getCells(state, ui.month, id));
  const released = plan?.status === 'released';
  const next = isEmpty(plan) ? '<a class="btn primary" href="#neu">Vorschlag erstellen</a>'
    : res.errors ? `<button class="btn primary" data-act="fixErrors">${res.errors} Fehler beheben</button>`
      : '<a class="btn primary" href="#excel">Übertragen</a>';
  return `<span class="chip ${released ? 'green' : ''}">${released ? 'Freigegeben' : 'Entwurf'}</span>
    <div class="stats">
      <button data-act="ifilter" data-v="error" class="${res.errors ? 'e' : 'g'}"><b>${res.errors}</b> Fehler</button>
      <button data-act="ifilter" data-v="warn" class="${res.warns ? 'w' : 'g'}"><b>${res.warns}</b> Hinweise</button>
      <span title="Tage voll besetzt"><b>${res.fullDays}/${D}</b> Tage</span>
      <span title="Wunschfrei erfüllt"><b>${w.ok}/${w.total}</b> Wünsche</span>
      ${ui.changed ? `<button class="n" data-act="showChanged" aria-pressed="${ui.changed.show}" title="Vom letzten Vorschlag geänderte Felder ${ui.changed.show ? 'nicht mehr markieren' : 'markieren'}"><b>${ui.changed.cells.size}</b> geändert</button>` : ''}
    </div>
    ${planFilter()}
    <div class="push gap-3 row">
      ${undoBtn()}
      <details class="menu"><summary class="icon-btn" aria-label="Weitere Aktionen" title="Weitere Aktionen">⋯</summary><div>
        ${isEmpty(plan) ? '' : '<button data-act="goNeu">Neuen Vorschlag erstellen</button>'}
        <button data-act="absDialog">Zeitraum eintragen</button>
        ${released ? '<button data-act="unrelease">Freigabe aufheben</button>' : '<button data-act="release">Plan freigeben</button>'}
        <button data-act="log">Protokoll</button>
        <button data-act="keys">Kürzel und Tasten</button></div></details>
      <a class="btn" href="#wuensche">Wünsche & Urlaub</a>
      ${next}
    </div>`;
}

function wishBar(all, abs, days) {
  const n = all.map((p) => wishCount(abs[p.id], days));
  const with_ = all.filter((p) => abs[p.id]).length;
  const over = n.filter((x) => x.over).length;
  return `<span class="chip blue">Wünsche & Urlaub</span>
    <div class="stats"><span><b>${n.reduce((s, x) => s + x.w, 0)}</b> Wünsche</span><span><b>${n.reduce((s, x) => s + x.u, 0)}</b> Urlaubstage</span><span><b>${with_}/${all.length}</b> mit Eintrag</span>${over ? `<span class="w"><b>${over}</b> über dem Limit</span>` : ''}</div>
    ${planFilter()}
    <div class="push gap-3 row">${undoBtn()}<a class="btn" href="#plan">Zum Dienstplan</a><button class="btn primary" data-act="absDialog">Zeitraum eintragen</button></div>`;
}

const issueList = (res) => res.issues.filter((i) => ui.issueFilter === 'all' || i.sev === ui.issueFilter);

function viewSide(res) {
  if (ui.wish) return viewWishPanel();
  const list = issueList(res);
  const cur = list[ui.issue];
  const row = (i, n) => `<button class="issue ${i.sev} ${n === ui.issue ? 'cur' : ''}" data-act="goto" data-n="${n}" title="Quelle: ${esc(i.src)}">
      <span class="sym">${i.sev === 'error' ? '!' : 'i'}</span><span><b>${esc([i.who, i.dayLabel].filter(Boolean).join(', ') || 'Ganzer Monat')}</b> ${esc(i.msg)}${n === ui.issue ? `<span class="block s">Quelle: ${esc(i.src)}</span>` : ''}</span></button>`;
  const head = `<h2>Prüfung</h2>
    <div class="mt-3 seg">${[['all', 'Alle'], ['error', `Fehler ${res.errors}`], ['warn', `Hinweise ${res.warns}`]].map(([v, l]) => `<button class="${ui.issueFilter === v ? 'on' : ''}" data-act="ifilter" data-v="${v}">${l}</button>`).join('')}</div>
    ${list.length ? `<div class="between nowrap row"><button class="btn small" data-act="step" data-v="-1">‹ Zurück</button><span class="small">${cur ? ui.issue + 1 : '–'} von ${list.length}</span><button class="btn small" data-act="step" data-v="1">Weiter ›</button></div>` : ''}`;
  const all = list.length ? `<div class="mt-3 gap-2 stack">${list.slice(0, 250).map(row).join('')}</div>`
    : `<div class="banner green">${ui.issueFilter === 'all' ? 'Keine Fehler oder Hinweise. Der Plan kann freigegeben werden.' : 'Hier ist nichts offen.'}</div>`;
  const cell = ui.sel ? `<div class="side-block">${viewCellPanel(res)}</div>` : '';
  // Beim Durchgehen der Liste steht der aktuelle Punkt oben, die Knöpfe bleiben so an ihrem Platz
  return cur ? `${head}<div class="mt-3 mb-4">${row(cur, ui.issue)}</div>${cell}<h3>Alle Punkte</h3>${all}` : cell + head + all;
}

const shiftPicks = (cur) => `<div class="pick">${state.settings.shifts.map((s) => `<button style="${shiftStyle(s.code)}" class="${cur === s.code ? 'on' : ''}" data-act="set" data-v="${s.code}" title="Taste ${s.code}">${esc(s.name)}</button>`).join('')}<button class="${cur === '' ? 'on' : ''}" data-act="set" data-v="" title="Taste Entf">frei</button></div>`;
const absPicks = (at) => `<div class="mt-3 pick two">${Object.entries(ABS_TYPES).map(([k, a]) => `<button style="${shiftStyle(k)}" class="${at === k ? 'on' : ''}" data-act="abs" data-v="${k}">${a.name}</button>`).join('')}</div>`;

function rangeTitle(b) {
  return `<h2>${b.n} Felder markiert</h2><div class="mt-1 mb-3 muted">${b.pids.length === 1 ? esc(personById(b.pids[0]).label) : b.pids.length + ' Personen'}, ${b.d1}. bis ${b.d2}.</div>`;
}

function viewWishPanel() {
  const how = '<p class="small muted">Tag anklicken oder mehrere Tage mit der Maus ziehen. Dann <b>W</b> für Wunschfrei, <b>U</b> für Urlaub oder <b>Entf</b> zum Löschen tippen. Dienste sind hier nur blass zu sehen.</p>';
  const max = state.settings.rules.maxWishes;
  if (!ui.sel?.pid) return `<h2>Wünsche & Urlaub erfassen</h2>${how}`;
  const b = box();
  if (b.n > 1) return `${rangeTitle(b)}${absPicks(null)}<button class="btn full mt-3" data-act="abs" data-v="">Einträge löschen</button>${how}`;
  const key = ui.month;
  const p = personById(ui.sel.pid);
  const days = monthDays(key);
  const x = days[ui.sel.d - 1];
  const map = absenceMap(state, key)[p.id];
  const n = wishCount(map, days);
  const mine = state.absences.filter((a) => a.personId === p.id && a.from <= days.at(-1).iso && a.to >= days[0].iso).sort((a, c) => a.from.localeCompare(c.from));
  return `<h2>${esc(p.label)} <span class="small muted">· ${esc(qualShort(p))}</span></h2><div class="mt-1 mb-3 muted">${WD[x.wd]} ${x.d}. ${MONTHS[parseYm(key).m]}${x.holiday ? ' · ' + x.holiday : ''}</div>
    ${absPicks((map || {})[x.d])}
    <h3 class="mt-5 mb-3">In diesem Monat</h3>
    <div class="mb-3 row"><span class="chip ${n.over ? 'amber' : ''}">${n.w}${max.on ? ' von ' + max.value : ''} Wünsche</span><span class="chip">${n.u} Urlaubstage</span></div>
    <div class="gap-3 stack">${mine.map(absRow).join('') || '<div class="empty">Noch keine Einträge.</div>'}</div>${how}`;
}

function absRow(a) {
  return `<div class="abs-row">${codeChip(a.type)}<span class="grow">${a.from === a.to ? dateDe(a.from) : dateDe(a.from) + ' – ' + dateDe(a.to)} · ${ABS_TYPES[a.type].name}</span><button class="btn small danger" data-act="delAbs" data-v="${a.id}" aria-label="Eintrag löschen">Löschen</button></div>`;
}

// ---- Markierung ----
function box() {
  const ids = visible().map((p) => p.id);
  const e = ui.end || ui.sel;
  const [a, b] = [ids.indexOf(ui.sel.pid), ids.indexOf(e.pid)].sort((x, y) => x - y);
  const [d1, d2] = [ui.sel.d, e.d].sort((x, y) => x - y);
  const pids = ids.slice(Math.max(0, a), b + 1);
  return { pids, d1, d2, n: pids.length * (d2 - d1 + 1) };
}

// Setzt nur Klassen um, ohne neu zu zeichnen: hält Pfeiltasten und Ziehen flüssig
function paint(scroll) {
  const t = $('#planTable');
  if (!t) return;
  t.querySelectorAll('.sel,.rng,.selday,.selrow').forEach((n) => n.classList.remove('sel', 'rng', 'selday', 'selrow'));
  if (!ui.sel) return;
  const end = ui.end || ui.sel;
  t.querySelectorAll('thead tr, tfoot tr').forEach((tr) => tr.children[end.d]?.classList.add('selday'));
  if (!ui.sel.pid) { if (scroll) t.querySelector('thead tr').children[end.d]?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); return; }
  const cell = (pid, d) => t.querySelector(`tr[data-row="${pid}"]`)?.children[d];
  const b = box();
  b.pids.forEach((id) => {
    t.querySelector(`tr[data-row="${id}"]`).classList.add('selrow');
    if (b.n > 1) for (let d = b.d1; d <= b.d2; d++) cell(id, d).classList.add('rng');
  });
  cell(ui.sel.pid, ui.sel.d)?.classList.add('sel');
  if (scroll) cell(end.pid, end.d)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function select(sel, end, scroll) {
  ui.sel = sel;
  ui.end = end || null;
  ui.issue = -1;
  paint(scroll);
  clearTimeout(select.tm);
  select.tm = setTimeout(() => { const s = $('#side'); if (s) s.innerHTML = viewSide(ui.res); }, 40);
}

const isoOf = (d) => `${ui.month}-${Data.pad(d)}`;

// Dienst in alle markierten Felder schreiben
function fillShift(code) {
  const b = box();
  snapshot(b.n > 1 ? `${b.n} Felder` : 'Dienst geändert');
  b.pids.forEach((id) => { for (let d = b.d1; d <= b.d2; d++) setCell(id, d, code, true); });
  persist();
  if (b.n > 1) toast(`${b.n} Felder geändert. Strg + Z macht es rückgängig.`);
}

// Abwesenheit in alle markierten Felder schreiben. Steht sie schon überall, wird sie entfernt; type '' entfernt immer.
function fillAbs(type) {
  const b = box();
  const abs = absenceMap(state, ui.month);
  const everywhere = b.pids.every((id) => { for (let d = b.d1; d <= b.d2; d++) if ((abs[id] || {})[d] !== type) return false; return true; });
  const next = !type || everywhere ? null : type;
  snapshot('Abwesenheit');
  const n = b.pids.reduce((s, id) => s + setAbs(id, isoOf(b.d1), isoOf(b.d2), next), 0);
  persist();
  if (next) absToast(next, n);
}

function copyRange() {
  const b = box();
  const abs = absenceMap(state, ui.month);
  ui.clip = { wish: ui.wish, rows: b.pids.map((id) => (ui.wish ? monthDays(ui.month).map((x) => (abs[id] || {})[x.d] || '') : getCells(state, ui.month, id)).slice(b.d1 - 1, b.d2)) };
  toast(`${b.n} ${b.n === 1 ? 'Feld' : 'Felder'} kopiert. Mit Strg + V einfügen.`);
}

function pasteRange() {
  if (!ui.clip) return;
  if (ui.clip.wish !== ui.wish) { toast('Dienste und Wünsche lassen sich nicht ineinander einfügen.'); return; }
  const b = box();
  const ids = visible().map((p) => p.id);
  const i0 = ids.indexOf(b.pids[0]);
  const D = monthDays(ui.month).length;
  snapshot('Einfügen');
  ui.clip.rows.forEach((row, i) => row.forEach((c, k) => {
    const id = ids[i0 + i], d = b.d1 + k;
    if (!id || d > D) return;
    if (ui.wish) setAbs(id, isoOf(d), isoOf(d), c || null); else setCell(id, d, c, true);
  }));
  persist();
  render();
}

// Zum nächsten oder vorigen Punkt der Prüfliste springen
function step(dir) {
  const list = issueList(ui.res);
  if (!list.length) return;
  ui.issue = ui.issue < 0 && dir < 0 ? list.length - 1 : (ui.issue + dir + list.length) % list.length;
  const i = list[ui.issue];
  ui.end = null;
  ui.sel = i.pid || i.day ? { pid: i.pid || null, d: i.day || 1 } : null;
  if (i.pid) { ui.q = ''; ui.qual = 'all'; }
  ui.scrollToSel = true;
  render();
}

function viewCellPanel(res) {
  if (ui.sel.pid) {
    const b = box();
    if (b.n > 1) return rangeTitle(b) + shiftPicks(null) + absPicks(null);
  }
  const key = ui.month;
  const { pid, d } = ui.sel;
  const days = monthDays(key);
  const x = days[d - 1];
  if (!x) return '';
  const dayTitle = `${WD[x.wd]} ${d}. ${MONTHS[parseYm(key).m]}${x.holiday ? ' · ' + x.holiday : ''}`;
  let html = '';
  const shifts = state.settings.shifts;
  if (pid) {
    const p = personById(pid);
    if (!p) return '';
    const cur = getCells(state, key, pid)[d - 1];
    const at = (absenceMap(state, key)[pid] || {})[d];
    html += `<h2>${esc(p.label)} <span class="small muted">· ${esc(qualShort(p))}</span></h2><div class="m-0 mt-1 mb-4 muted">${dayTitle}</div>`;
    html += `${shiftPicks(cur)}
      ${isManual(key, pid, d) ? '<div class="mt-3 gap-3 row small muted">Von Hand gesetzt, bleibt bei einem neuen Vorschlag. <button class="btn small" data-act="unfix">Lösen</button></div>' : ''}
      ${absPicks(at)}`;
    const mine = res.issues.filter((i) => i.pid === pid && (i.day === d || !i.day));
    if (mine.length) html += `<div class="gap-3 mt-4 stack">${mine.map((i) => `<div class="issue ${i.sev}"><span class="sym">${i.sev === 'error' ? '!' : 'i'}</span><span>${esc(i.msg)}<span class="block s">${i.day ? 'Dieser Tag' : 'Ganzer Monat'} · ${esc(i.src)}</span></span></div>`).join('')}</div>`;
    const cellErr = res.issues.some((i) => i.pid === pid && i.day === d && i.sev === 'error');
    if (cur && cellErr) {
      const cands = candidates(state, key, d, cur, pid).filter((c) => c.status !== 'bad').slice(0, 5);
      html += `<h3 class="m-0 mt-5 mb-3">Lösung: Dienst an jemand anderen geben</h3>` +
        (cands.length ? `<div class="gap-3 stack">${cands.map((c) => candRow(c, d, cur, pid)).join('')}</div>` : `<div class="empty">Niemand kann diesen Dienst ohne neuen Fehler übernehmen. Alternativ: Dienst entfernen (frei).</div>`);
    }
  } else {
    html += `<h2>${dayTitle}</h2>`;
  }
  // Besetzung des Tages
  html += `<h3 class="m-0 mt-5 mb-3">Besetzung am ${d}.</h3><div class="gap-3 stack">` + shifts.map((s) => {
    const st = res.cov[s.code][d - 1];
    const short = st.short || st.shortPfk;
    return `<div class="gap-3 row">${codeChip(s.code)}<span class="grow">${st.n} von ${st.need} · Fachkräfte ${st.pfk}/${st.needPfk}${st.noLead ? ' · <b>keine SL</b>' : ''}</span>${short ? '<span class="chip amber">Lücke</span>' : '<span class="chip green">ok</span>'}</div>`;
  }).join('') + `</div>`;
  shifts.forEach((s) => {
    const st = res.cov[s.code][d - 1];
    if (!(st.short || st.shortPfk)) return;
    const cands = candidates(state, key, d, s.code).slice(0, 7);
    html += `<h3 class="m-0 mt-5 mb-3">Wer kann ${esc(s.name)} am ${d}. übernehmen?</h3>` +
      (cands.length ? `<div class="gap-3 stack">${cands.map((c) => candRow(c, d, s.code, null)).join('')}</div>` : `<div class="empty">Niemand ist an diesem Tag frei.</div>`);
  });
  return html;
}

function candRow(c, d, code, fromPid) {
  const label = { ok: 'Passt', warn: 'Möglich, mit Hinweis', bad: 'Nicht erlaubt' }[c.status];
  return `<div class="cand ${c.status}"><b>${esc(c.person.label)}</b><div class="grow min0"><div class="st ${c.status}">${label}</div><div class="small muted">${esc(c.reason)} · danach ${c.diffAfter > 0 ? '+' : ''}${fmtH(c.diffAfter)} h</div></div>
    ${c.status !== 'bad' ? `<button class="btn small ${c.status === 'ok' ? 'primary' : ''}" data-act="assign" data-pid="${c.person.id}" data-d="${d}" data-v="${code}" data-from="${fromPid || ''}">${fromPid ? 'Tauschen' : 'Einteilen'}</button>` : ''}</div>`;
}

function afterPlanRender(pos) {
  if (pos && pos.month === ui.month) { const g = $('#gridScroll'); g.scrollLeft = pos.left; g.scrollTop = pos.top; }
  ui.shownMonth = ui.month;
  const s = $('#planSearch');
  if (s) s.addEventListener('input', () => { ui.q = s.value; ui.end = null; const pos = s.selectionStart; render(); const n = $('#planSearch'); n.focus(); n.setSelectionRange(pos, pos); });
  paint(ui.scrollToSel);
  ui.scrollToSel = false;
  $('#printTitle').textContent = `Dienstplan ${monthLabel(ui.month)} – ${state.settings.station}`;
}

// ---------------- Neuer Monat ----------------
function viewNeu() {
  const key = ui.month;
  const g = state.settings.gen;
  const people = activePeople(state, key);
  const { y, m } = parseYm(key);
  const absInMonth = state.absences.filter((a) => a.to >= `${key}-01` && a.from <= `${key}-31`);
  const plan = state.plans[key];
  const hasEntries = plan && Object.values(plan.cells).some((r) => r.some((c) => c));
  const res = hasEntries ? analyze(state, key) : null;
  const step = (n, title, sub, st, href) => `<li class="${st === 'cur' ? 'cur' : ''}"><a href="${href}"><span class="num ${st === 'done' ? 'done' : st === 'todo' ? 'todo' : ''}">${st === 'done' ? '✓' : n}</span><span><b class="block t-base">${title}</b><span class="small muted">${sub}</span></span></a></li>`;
  const counted = people.filter((p) => p.qual !== 'AZ');
  const vars = ui.variants?.key === key && ui.variants.at === state.changedAt ? ui.variants : null;
  let bars = '';
  if (res) {
    const max = Math.max(1, ...people.map((p) => res.per[p.id].nights));
    bars = `<div class="bars">${people.map((p) => `<div class="${(Number(p.hoursWeek) || 0) < state.settings.fullTime ? 'tz' : ''}" style="height:${Math.max(2, res.per[p.id].nights / max * 116)}px" title="${esc(p.label)}: ${res.per[p.id].nights} Nächte"></div>`).join('')}</div>
      <div class="barl">${people.map((p) => `<span title="${esc(p.label)}">${esc(p.label)}</span>`).join('')}</div>`;
  }
  return `
  <div class="wiz">
    <aside class="wiz-steps card">
      <div class="fw6 small muted">NEUER MONAT</div>
      <div class="m-0 mt-3 mb-4 between month-nav">
        <button class="icon-btn" data-act="month" data-v="-1" aria-label="Vorheriger Monat">‹</button>
        <h1 class="min0 t-xl">${monthLabel(key)}</h1>
        <button class="icon-btn" data-act="month" data-v="1" aria-label="Nächster Monat">›</button>
      </div>
      <ol>
        ${step(1, 'Mitarbeitende', `${people.length} aktiv`, people.length ? 'done' : 'todo', '#team')}
        ${step(2, 'Urlaub & Wünsche', `${absInMonth.length} Einträge in diesem Monat`, absInMonth.length ? 'done' : 'todo', '#wuensche')}
        ${step(3, 'Regeln & Besetzung', state.settings.dvSource ? esc(state.settings.dvSource) : 'Beispielwerte – bitte prüfen', state.settings.dvSource ? 'done' : 'todo', '#regeln')}
        ${step(4, 'Vorschlag erstellen', hasEntries ? 'Plan vorhanden' : 'Du bist hier', 'cur', '#neu')}
        ${step(5, 'Prüfen & anpassen', res ? `${res.errors} Fehler · ${res.warns} Hinweise` : 'Fehler und Hinweise abarbeiten', res && !res.errors ? 'done' : 'todo', '#plan')}
        ${step(6, 'Übertragen', 'Kopieren, .xlsx oder abtippen', 'todo', '#excel')}
      </ol>
    </aside>
    <div class="wiz-main">
      <section class="col-main card">
        <div class="fw6 small muted">SCHRITT 4</div>
        <h2 class="t-xl m-0 mt-2 mb-3">Plan-Vorschlag erstellen lassen</h2>
        <p class="prose m-0 mt-0 mb-5 muted">Die App verteilt alle Dienste nach euren Regeln. Der Vorschlag ist nur ein Entwurf: Du vergleichst bis zu drei Varianten, wählst eine und änderst sie danach im Monatsplan. Wünsche und Urlaub vorher eintragen.</p>
        <div class="m-0 mt-0 mb-5 kpis">
          <div class="kpi"><div class="v">${people.length}</div><div class="l">Mitarbeitende (${counted.length} zählen zur Besetzung)</div></div>
          <div class="kpi"><div class="v">${absInMonth.filter((a) => a.type !== 'W').length}</div><div class="l">Abwesenheiten</div></div>
          <div class="kpi"><div class="v">${absInMonth.filter((a) => a.type === 'W').length}</div><div class="l">Wunschfrei</div></div>
        </div>
        <h3 class="mb-3">Worauf soll der Vorschlag achten?</h3>
        <label class="check"><input type="checkbox" data-s="gen.fairNights" ${g.fairNights ? 'checked' : ''}><span><b>Nachtdienste gerecht verteilen</b><br><span class="small muted">nach Stellenanteil, Präferenz und den letzten 2 Monaten</span></span></label>
        <label class="check"><input type="checkbox" data-s="gen.wishes" ${g.wishes ? 'checked' : ''}><span><b>Wunschfrei immer einhalten</b><br><span class="small muted">sonst nur, wenn die Besetzung es zulässt</span></span></label>
        <label class="check"><input type="checkbox" data-s="gen.weekends" ${g.weekends ? 'checked' : ''}><span><b>Freie Wochenenden am Stück (Sa + So)</b><br><span class="small muted">laut Regel mindestens ${state.settings.rules.minFreeWeekends.value} pro Monat</span></span></label>
        <label class="check"><input type="checkbox" data-s="gen.keep" ${g.keep ? 'checked' : ''}><span><b>Von Hand gesetzte Dienste behalten</b><br><span class="small muted">alles andere wird neu verteilt</span></span></label>
        <div class="m-0 mt-4 mb-5"><div class="fw6 mb-3">Nachtdienste am Stück</div>
          <div class="seg">${[2, 3].map((n) => `<button class="${Number(g.nightBlock) === n ? 'on' : ''}" data-act="nightBlock" data-v="${n}">${n === 2 ? '2' : '2 bis 3'}</button>`).join('')}</div></div>
        <div class="row"><button class="lg btn ${vars ? '' : 'primary'}" data-act="generate" ${vars ? 'disabled' : ''}>${vars ? 'Varianten berechnet' : 'Varianten berechnen'}</button>
          ${hasEntries ? `<button class="btn" data-act="clearPlan">Plan leeren</button>` : ''}</div>
      </section>
      ${vars ? viewVariants(vars, hasEntries) : ''}
      <section class="col-side card">
        ${res ? `
        <div class="gap-3 row"><span style="width:10px;height:10px;border-radius:50%;background:${res.errors ? 'var(--error)' : 'var(--ok)'}"></span><h2>Aktueller Stand</h2></div>
        <p class="m-0 mt-2 mb-4 small muted">${monthLabel(key)}${plan.genAt ? ' · Vorschlag vom ' + new Date(plan.genAt).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) : ''}</p>
        <div class="kpis-3">
          <div class="kpi" style="background:${res.errors ? 'var(--error-soft)' : 'var(--ok-soft)'};border:0"><div class="v">${res.errors}</div><div class="l">Fehler</div></div>
          <div class="bg-warn plain kpi"><div class="v">${res.warns}</div><div class="l">Hinweise</div></div>
          <div class="bg-base plain kpi"><div class="v">${res.fullDays}/${monthDays(key).length}</div><div class="l">Tage voll besetzt</div></div>
        </div>
        <div class="fw6">Nächte pro Person</div>
        <div class="m-0 mt-1 mb-3 small muted">dunkel = Vollzeit, hell = Teilzeit</div>
        ${bars}
        <a class="full mt-5 btn ${vars && vars.chosen == null ? '' : 'primary'}" href="#plan">Im Monatsplan prüfen</a>`
        : `<h2>Noch kein Plan für ${monthLabel(key)}</h2><p class="prose muted">Erstelle einen Vorschlag oder trage die Dienste im Monatsplan selbst ein.</p><a class="btn" href="#plan">Von Hand planen</a>`}
      </section>
    </div>
  </div>`;
}

// Nach „Übernehmen“ bleiben die Varianten stehen, bis sich an den Daten etwas ändert
function viewVariants(vars, hasEntries) {
  const L = vars.list;
  const line = (label, f) => `<tr><th>${label}</th>${L.map((v) => `<td>${f(v)}</td>`).join('')}</tr>`;
  return `<section class="col-side card">
    <h2>${L.length === 1 ? 'Ein Vorschlag' : L.length + ' Varianten im Vergleich'}</h2>
    <p class="m-0 mt-2 mb-3 small muted">${vars.chosen != null ? 'Du kannst noch auf eine andere wechseln, solange du nichts änderst.' : hasEntries ? 'Deine Wahl ersetzt den aktuellen Plan. Rückgängig geht im Monatsplan.' : 'Noch ist nichts eingetragen. Wähle die Variante, die am besten passt.'}</p>
    <div class="scroll-x"><table class="simple variants"><thead><tr><th></th>${L.map((v, i) => `<th><b class="block t-base">${'ABC'[i]}</b><span class="fw4 small muted">${v.name}</span></th>`).join('')}</tr></thead><tbody>
      ${line('Fehler', (v) => `<b class="${v.errors ? 'c-error' : ''}">${v.errors}</b>`)}
      ${line('Hinweise', (v) => v.warns)}
      ${line('Tage voll besetzt', (v) => v.fullDays)}
      ${line('Wünsche erfüllt', (v) => `${v.wish.ok} von ${v.wish.total}`)}
      ${line('Nächte je Vollzeitkraft', (v) => v.nights)}
      ${line('Größte Stundenabweichung', (v) => fmtH(v.maxDiff) + ' h')}
      <tr><th></th>${L.map((v, i) => `<td>${vars.chosen === i ? '<span class="chip green">gewählt</span>' : `<button class="btn small ${vars.chosen == null && i === vars.best ? 'primary' : ''}" data-act="takeVariant" data-v="${i}">Wählen</button>`}</td>`).join('')}</tr>
    </tbody></table></div>
    ${L.length > 1 ? `<p class="m-0 mt-3 small muted">Variante ${'ABC'[vars.best]} hat die wenigsten offenen Punkte${L.some((v, i) => i !== vars.best && v.errors === L[vars.best].errors && v.warns === L[vars.best].warns) ? ' (gleichauf mit einer anderen)' : ''}.</p>` : ''}
  </section>`;
}

async function computeVariants(btn) {
  const key = ui.month;
  const at = state.changedAt;
  const g = state.settings.gen;
  const other = Number(g.nightBlock) === 2 ? 3 : 2;
  const plans = [['Deine Vorgaben', {}], [other === 2 ? 'Höchstens 2 Nächte am Stück' : 'Bis 3 Nächte am Stück', { nightBlock: other }], ['Andere Reihenfolge', { from: 1 }]];
  const people = activePeople(state, key);
  const full = people.filter((p) => p.qual !== 'AZ' && Number(p.hoursWeek) >= state.settings.fullTime && (p.nightPref || 'normal') === 'normal' && p.allowed.N !== false && !p.restrictions.length);
  btn.disabled = true;
  const list = [];
  for (const [i, [name, opts]] of plans.entries()) {
    btn.textContent = `Rechnet Variante ${i + 1} von ${plans.length} …`;
    await new Promise((ok) => setTimeout(ok, 20)); // Anzeige aktualisieren lassen
    if (state.changedAt !== at || ui.month !== key) { render(); return; }
    const { cells, result } = generate(state, key, { ...g, ...opts });
    if (list.some((v) => JSON.stringify(v.cells) === JSON.stringify(cells))) continue;
    const nights = full.map((p) => result.per[p.id].nights);
    list.push({
      name, cells, errors: result.errors, warns: result.warns, fullDays: result.fullDays, wish: wishStats(key, (id) => cells[id]),
      nights: nights.length ? `${[...new Set([Math.min(...nights), Math.max(...nights)])].join(' bis ')}` : '–',
      maxDiff: Math.max(0, ...people.map((p) => Math.abs(result.per[p.id].diff))),
    });
  }
  const best = list.reduce((b, v, i) => (v.errors < list[b].errors || (v.errors === list[b].errors && v.warns < list[b].warns) ? i : b), 0);
  ui.variants = { key, at, list, best, chosen: null };
  render();
}

function takeVariant(i) {
  const { key, list } = ui.variants;
  const before = isEmpty(state.plans[key]) ? null : Object.fromEntries(activePeople(state, key).map((p) => [p.id, getCells(state, key, p.id)]));
  snapshot('Vorschlag');
  const plan = ensurePlan(key);
  if (!state.settings.gen.keep) plan.manual = {};
  plan.cells = structuredClone(list[i].cells);
  plan.genAt = Date.now();
  logChange(plan, 'Neuer Vorschlag übernommen');
  const cells = new Set();
  if (before) Object.entries(before).forEach(([id, row]) => row.forEach((c, k) => { if (c !== (plan.cells[id][k] || '')) cells.add(`${id}|${k + 1}`); }));
  // Wurde fast alles neu verteilt, hilft die Markierung nicht: dann erst auf Klick
  ui.changed = cells.size ? { key, cells, show: cells.size <= 200 } : null;
  persist();
  ui.variants.at = state.changedAt;
  ui.variants.chosen = i;
  render();
  toast(`Variante ${'ABC'[i]} übernommen.${cells.size ? ` ${cells.size} Felder haben sich geändert.` : ''}`);
}

// ---------------- Mitarbeitende ----------------
function viewTeam() {
  const all = activePeople(state);
  const archived = state.people.filter((p) => !all.includes(p));
  let list = all;
  if (ui.teamQ) list = list.filter((p) => p.label.toLowerCase().includes(ui.teamQ.toLowerCase()));
  if (!ui.teamSel || !personById(ui.teamSel)) ui.teamSel = all[0]?.id || null;
  const cnt = (q) => all.filter((p) => p.qual === q).length;
  const items = list.map((p) => `<div class="prow gap-1 nowrap row" data-pid="${p.id}">
      ${ui.teamQ ? '' : `<span class="grip" draggable="true" title="Ziehen zum Umsortieren" aria-hidden="true">⠿</span>`}      <button class="pitem ${p.id === ui.teamSel ? 'on' : ''}" data-act="teamSel" data-v="${p.id}"><span class="av">${esc(p.label)}</span><span class="tx"><div>${esc(QUALS[p.qual] || p.qual)}${p.lead ? ' · SL' : ''}</div><span>${String(p.hoursWeek).replace('.', ',')} h · Nacht ${({ none: 'keine', few: 'wenig', normal: 'normal', many: 'gern' })[p.nightPref || 'normal']}</span></span></button>
      <span class="mv"><button data-act="move" data-v="${p.id}" data-dir="-1" aria-label="${esc(p.label)} nach oben">▲</button><button data-act="move" data-v="${p.id}" data-dir="1" aria-label="${esc(p.label)} nach unten">▼</button></span></div>`).join('');
  return `<div class="team-wrap">
    <aside class="team-list card">
      <label class="field">Kürzel suchen<input type="text" id="teamSearch" value="${esc(ui.teamQ)}" placeholder="z. B. P12 oder Herr Hu"></label>
      <div class="mt-3 small muted">${all.length} aktiv · PFK ${cnt('PFK')} · PHK ${cnt('PHK')} · Azubi ${cnt('AZ')}</div>
      <div class="plist">${items || '<div class="empty">Noch niemand angelegt.</div>'}</div>
      <button class="full btn primary" data-act="addPerson">+ Person anlegen</button>
      <p class="m-0 mt-3 mb-0 small muted">Am Griff ⠿ ziehen oder ▲▼ nutzen, bis die Reihenfolge eurer Excel-Liste entspricht.</p>
      ${archived.length ? `<details class="mt-3"><summary class="small">Ausgeschieden (${archived.length})</summary>${archived.map((p) => `<div class="mt-3 row small">${esc(p.label)} · bis ${dateDe(p.until)} <button class="btn small" data-act="unarchive" data-v="${p.id}">Wiederherstellen</button></div>`).join('')}</details>` : ''}
    </aside>
    <div class="team-form">${ui.teamSel ? personForm(personById(ui.teamSel)) : '<div class="card empty">Lege links die erste Person an.</div>'}</div>
  </div>`;
}

function personForm(p) {
  const key = ui.month;
  const res = analyze(state, key);
  const per = res.per[p.id] || { nights: 0, freeWE: 0, diff: 0, saldo: 0 };
  const shifts = state.settings.shifts;
  const dup = state.people.some((q) => q.id !== p.id && q.label.trim().toLowerCase() === p.label.trim().toLowerCase());
  const myAbs = state.absences.filter((a) => a.personId === p.id).sort((a, b) => a.from.localeCompare(b.from));
  const year = parseYm(key).y;
  const hol = Data.holidays(year);
  const uSet = new Set();
  myAbs.filter((a) => a.type === 'U').forEach((a) => {
    for (let dt = new Date(a.from + 'T12:00:00'); dt <= new Date(a.to + 'T12:00:00'); dt.setDate(dt.getDate() + 1)) {
      const iso = dt.toISOString().slice(0, 10);
      const wd = (dt.getDay() + 6) % 7;
      if (dt.getFullYear() === year && wd < 5 && !hol[iso]) uSet.add(iso);
    }
  });
  const uDays = uSet.size;
  const vac = Number(p.vacationDays) || 0;
  const pref = p.nightPref || 'normal';
  const absRows = myAbs.map(absRow).join('');
  return `
  <div class="mb-4 row">
    <span class="logo-lg logo">${esc(p.label || '?')}</span>
    <div><h1>${esc(p.label || 'Ohne Kürzel')}</h1><div class="muted">${esc(QUALS[p.qual])}${p.lead ? ' · Schichtleitung' : ''}${p.pa ? ' · Praxisanleitung' : ''} · ${String(p.hoursWeek).replace('.', ',')} h/Woche</div></div>
    <div class="push gap-3 row"><button class="btn" data-act="archive" data-v="${p.id}">Austritt eintragen</button><button class="btn danger" data-act="delPerson" data-v="${p.id}">Löschen</button></div>
  </div>
  <div class="mb-4 banner green">Kein voller Name in der App: nur ein Kürzel. Wer dahintersteht, weißt nur du. Gründe für Abwesenheiten oder Einschränkungen werden nie gespeichert.</div>
  <div class="grid2">
    <section class="card stack">
      <h2>Kürzel & Vertrag</h2>
      <label class="field">Kürzel im Plan und in Excel (max. 8 Zeichen)<input type="text" maxlength="8" data-p="label" value="${esc(p.label)}"></label>
      ${dup ? '<div class="banner amber">Dieses Kürzel gibt es schon. Bitte eindeutig wählen.</div>' : ''}
      <div class="a-end row">
        <label class="grow field">Qualifikation<select data-p="qual">${Object.entries(QUALS).map(([k, v]) => `<option value="${k}" ${p.qual === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
        <label class="w-120 field">Stunden/Woche<input type="number" step="0.1" min="0" max="48" data-p="hoursWeek" value="${p.hoursWeek}"></label>
      </div>
      <label class="check"><input type="checkbox" data-p="lead" ${p.lead ? 'checked' : ''}>Kann Schichtleitung übernehmen</label>
      <label class="check"><input type="checkbox" data-p="pa" ${p.pa ? 'checked' : ''}>Praxisanleitung</label>
      <div class="a-end row">
        <label class="grow field">Auf der Station ab<input type="date" data-p="from" value="${p.from}"></label>
        <label class="grow field">bis einschließlich<input type="date" data-p="until" value="${p.until}"></label>
      </div>
      <p class="m-0 small muted">Leer = ohne Begrenzung. Frühere Pläne bleiben nach dem Austritt unverändert.</p>
      <div class="a-end row">
        <label class="grow field">Stundensaldo<input type="number" step="0.1" data-p="saldoStart" value="${p.saldoStart ?? ''}" placeholder="0"></label>
        <label class="grow field">zu Beginn von (JJJJ-MM)<input type="month" pattern="\\d{4}-\\d{2}" data-p="saldoFrom" value="${p.saldoFrom || ''}"></label>
      </div>
      <p class="m-0 small muted">Startwert, z. B. aus dem Firmensystem. Danach rechnet die App über alle fertig geplanten Monate weiter. Fehlende Monate zählen nicht mit.</p>
      <div class="gap-5 rule-top pt-3 row small muted">
        <span>${monthLabel(key)}: <b class="c-ink">${per.nights}</b> Nächte</span><span><b class="c-ink">${per.freeWE}</b> freie Wochenenden</span><span><b class="c-ink">${per.diff > 0 ? '+' : ''}${fmtH(per.diff)} h</b> zum Soll</span><span>Saldo <b class="c-ink">${per.saldo > 0 ? '+' : ''}${fmtH(per.saldo)} h</b></span></div>
    </section>
    <section class="card stack">
      <h2>Nachtdienste</h2>
      <div><div class="fw6 mb-3 small">Wie oft?</div>
        <div class="seg">${[['none', 'Keine'], ['few', 'Wenig'], ['normal', 'Normal'], ['many', 'Gern']].map(([v, l]) => `<button class="${pref === v ? 'on' : ''}" data-act="pset" data-f="nightPref" data-v="${v}">${l}</button>`).join('')}</div></div>
      <div class="a-end row">
        <label class="grow field">Pro Monat mind.<input type="number" min="0" max="15" data-p="nightMin" value="${p.nightMin ?? ''}" placeholder="–"></label>
        <label class="grow field">Pro Monat max.<input type="number" min="0" max="15" data-p="nightMax" value="${p.nightMax ?? ''}" placeholder="–"></label>
        <label class="grow field">Am Stück max.<input type="number" min="1" max="7" data-p="nightMaxConsec" value="${p.nightMaxConsec ?? ''}" placeholder="${state.settings.rules.maxNightsConsec.value}"></label>
      </div>
      <p class="m-0 small muted">Leer = es gelten die allgemeinen Regeln. Eine strengere persönliche Grenze gilt vor der Dienstvereinbarung.</p>
    </section>
    <section class="card stack">
      <h2>Dienste & feste freie Tage</h2>
      <div><div class="fw6 mb-3 small">Darf eingeteilt werden für</div>
        <div class="gap-3 row">${shifts.map((s) => `<button class="togg ${p.allowed?.[s.code] === false ? 'off' : ''}" style="${shiftStyle(s.code)}" data-act="allowed" data-v="${s.code}" aria-pressed="${p.allowed?.[s.code] !== false}">${p.allowed?.[s.code] === false ? '' : '✓ '}${esc(s.name)}</button>`).join('')}</div></div>
      <div><div class="fw6 mb-3 small">Immer frei an</div>
        <div class="wdpick">${WD.map((w, i) => `<button class="${(p.fixedOff || []).includes(i) ? 'on' : ''}" data-act="fixedOff" data-v="${i}" aria-pressed="${(p.fixedOff || []).includes(i)}">${w}</button>`).join('')}</div></div>
      <h3 class="mt-3">Einschränkungen</h3>
      <div class="gap-3 row">${Object.entries(RESTRICTIONS).map(([k, v]) => `<button class="rchip ${p.restrictions.includes(k) ? 'on' : ''}" data-act="restr" data-v="${k}" aria-pressed="${p.restrictions.includes(k)}">${v}</button>`).join('')}</div>
      <p class="m-0 small muted">Nur die Wirkung wird gespeichert, nie der Grund.</p>
    </section>
    <section class="card stack">
      <div class="between row"><h2>Urlaub & Abwesenheit</h2></div>
      <div class="a-end row">
        <label class="w-130 field">Urlaubstage ${year}<input type="number" min="0" max="60" data-p="vacationDays" value="${vac}"></label>
        <div class="grow small muted">${uDays} verplant · <b class="c-ink">${vac - uDays} offen</b><div class="meter"><div style="height:100%;width:${vac ? Math.min(100, uDays / vac * 100) : 0}%;background:var(--ok)"></div></div></div>
      </div>
      <div class="a-end gap-3 row">
        <label class="field">Art<select id="absType">${Object.entries(ABS_TYPES).map(([k, a]) => `<option value="${k}">${a.name}</option>`).join('')}</select></label>
        <label class="field">von<input type="date" id="absFrom" value="${key}-01" data-prev="${key}-01"></label>
        <label class="field">bis<input type="date" id="absTo" value="${key}-01"></label>
        <button class="btn" data-act="addAbs" data-v="${p.id}">+ Eintragen</button>
      </div>
      <div class="gap-3 stack">${absRows || '<div class="empty">Keine Einträge.</div>'}</div>
    </section>
  </div>`;
}

// ---------------- Regeln ----------------
const RULE_TEXT = {
  maxNightsConsec: ['Höchstens', 'Nachtdienste am Stück'],
  minOffAfterNights: ['Nach Nachtdiensten mindestens', 'freie Tage'],
  maxWorkConsec: ['Höchstens', 'Arbeitstage am Stück'],
  minFreeWeekends: ['Mindestens', 'freie Wochenenden (Sa + So) pro Monat'],
  hoursOver: ['Stunden pro Monat höchstens', 'h über Soll (Vollzeit; Teilzeit anteilig)'],
  hoursUnder: ['Stunden pro Monat höchstens', 'h unter Soll (Vollzeit; Teilzeit anteilig)'],
  maxWishes: ['Wunschfrei: pro Person bis zu', 'Tage im Monat'],
};

function viewRegeln() {
  const S = state.settings;
  const C = S.coverage;
  const rules = Object.entries(RULE_TEXT).map(([id, [a, b]]) => {
    const r = S.rules[id];
    return `<div class="rule ${r.on ? '' : 'off'}">
      <div class="txt">${a} <input type="number" step="${id.startsWith('hours') ? '0.1' : '1'}" min="0" data-rule="${id}" data-rf="value" value="${r.value}" aria-label="${a} ${b}"> ${b}</div>
      <div class="seg must"><button class="m ${r.hard ? 'on' : ''}" data-act="ruleHard" data-v="${id}" data-h="1">Muss</button><button class="s ${!r.hard ? 'on' : ''}" data-act="ruleHard" data-v="${id}" data-h="0">Soll</button></div>
      <label class="check" title="Regel aktiv"><input type="checkbox" data-rule="${id}" data-rf="on" ${r.on ? 'checked' : ''}>aktiv</label>
    </div>`;
  }).join('');
  const covRow = (dt, label) => `<tr><th>${label}</th>${S.shifts.map((s) => `<td><input type="number" min="0" max="40" data-cov="${dt}.${s.code}.total" value="${C[dt][s.code]?.total ?? 0}" aria-label="${label} ${s.name} gesamt"></td><td><input type="number" min="0" max="40" data-cov="${dt}.${s.code}.pfk" value="${C[dt][s.code]?.pfk ?? 0}" aria-label="${label} ${s.name} Fachkräfte"></td>`).join('')}</tr>`;
  const shiftRows = S.shifts.map((s, i) => {
    const h = shiftHours(s);
    let dur = Data.toMin(s.end) - Data.toMin(s.start); if (dur <= 0) dur += 1440;
    const gross = dur / 60;
    const pauseNeed = gross > 9 ? 45 : gross > 6 ? 30 : 0;
    const warn = h > 10 ? 'Mehr als 10 h Arbeit (ArbZG § 3)' : Number(s.pause) < pauseNeed ? `Pause zu kurz, mind. ${pauseNeed} min (ArbZG § 4)` : '';
    return `<tr><td>${codeChip(s.code)}</td><td><input type="text" data-shift="${i}.name" value="${esc(s.name)}"></td><td><input type="time" data-shift="${i}.start" value="${s.start}"></td><td><input type="time" data-shift="${i}.end" value="${s.end}"></td><td><input type="number" min="0" max="120" data-shift="${i}.pause" value="${s.pause}"></td><td><b>${fmtH(h)} h</b>${warn ? `<div class="c-error small">${warn}</div>` : ''}</td></tr>`;
  }).join('');
  return `<h1>Regeln & Besetzung</h1>
  <p class="m-0 mt-2 mb-5 muted">Danach prüft die App jeden Plan, und danach richtet sich der Vorschlag. Gesetz und Tarif sind fest eingebaut, eure Dienstvereinbarung stellst du hier ein.</p>
  <div class="a-start grid2">
    <section class="card">
      <h2>Eure Dienstvereinbarung</h2>
      <p class="m-0 mt-3 mb-3 small muted"><b class="c-error">Muss</b> = roter Fehler, blockiert die Freigabe. <b class="c-warn">Soll</b> = gelber Hinweis.</p>
      <label class="mb-3 field">Quelle / Stand (z. B. „DV Dienstplanung vom 01.01.2027“)<input type="text" data-s="dvSource" value="${esc(S.dvSource)}" placeholder="noch Beispielwerte"></label>
      ${rules}
      <label class="mt-3 check"><input type="checkbox" data-s="tariffHolidays" ${S.tariffHolidays ? 'checked' : ''}><span><b>Soll bei Samstagsfeiertagen und am 24./31.12. senken</b><br><span class="small muted">TVöD-K § 6.1 Abs. 2 und § 6 Abs. 3. Am 24. und 31.12. nur, wer dort frei hat. Bitte mit eurer Personalabteilung abgleichen.</span></span></label>
    </section>
    <div class="gap-5 stack">
      <section class="card">
        <h2>Mindestbesetzung pro Dienst</h2>
        <p class="m-0 mt-2 mb-3 small muted">Anzahl Personen gesamt und davon Fachkräfte (PFK). „Wochenende“ gilt auch für Feiertage.</p>
        <div class="scroll-x"><table class="simple"><thead><tr><th></th>${S.shifts.map((s) => `<th colspan="2">${codeChip(s.code)} ${esc(s.name)}<div class="fw4 small muted">gesamt · davon PFK</div></th>`).join('')}</tr></thead>
        <tbody>${covRow('weekday', 'Mo–Fr')}${covRow('weekend', 'Sa, So, Feiertag')}</tbody></table></div>
        <div class="mt-3 gap-5 row">
          <span class="fw6 small">Unterbesetzung ist</span>
          <div class="seg must"><button class="m ${C.hard ? 'on' : ''}" data-act="covHard" data-v="1">Muss</button><button class="s ${!C.hard ? 'on' : ''}" data-act="covHard" data-v="0">Soll</button></div>
        </div>
        <label class="check"><input type="checkbox" data-s="coverage.needLead" ${C.needLead ? 'checked' : ''}>Jeder Dienst braucht eine Schichtleitung (Hinweis)</label>
        <label class="check"><input type="checkbox" data-s="coverage.azubiNotCounted" ${C.azubiNotCounted ? 'checked' : ''}>Azubis zählen nicht zur Besetzung</label>
      </section>
      <section class="card">
        <h2>Dienste & Zeiten</h2>
        <div class="scroll-x"><table class="simple"><thead><tr><th></th><th>Name</th><th>Beginn</th><th>Ende</th><th>Pause (min)</th><th>Arbeitszeit</th></tr></thead><tbody>${shiftRows}</tbody></table></div>
      </section>
      <section class="card">
        <div class="gap-3 mb-3 row"><h2>Gesetz & Tarif</h2><span class="chip">fest eingebaut, immer Muss</span></div>
        <div class="grid-tight grid2">
          <div class="lock"><b>Mind. ${S.minRest} h Ruhe zwischen zwei Diensten</b><span class="small muted">Arbeitszeitgesetz § 5 · Jugendliche 12 h</span></div>
          <div class="lock"><b>Kein Früh nach Spät oder Nacht</b><span class="small muted">folgt aus der Ruhezeit</span></div>
          <div class="lock"><b>Höchstens 10 h Arbeit pro Dienst</b><span class="small muted">Arbeitszeitgesetz § 3 · bei „Dienste & Zeiten“ geprüft</span></div>
          <div class="lock"><b>Mind. 15 freie Sonntage im Jahr</b><span class="small muted">Arbeitszeitgesetz § 11 · Hochrechnung</span></div>
          <div class="lock"><b>Einschränkungen je Person</b><span class="small muted">z. B. keine Dienste nach 20 Uhr, Jugendschutz</span></div>
        </div>
        <p class="m-0 mt-3 mb-0 small muted">Keine Rechtsberatung. Grenzfälle (z. B. Zusatzurlaub, Zuschläge) bitte mit der Personalabteilung klären.</p>
      </section>
    </div>
  </div>`;
}

// ---------------- Excel ----------------
function excelRows(key) {
  const S = state.settings;
  const days = monthDays(key);
  const abs = absenceMap(state, key);
  const res = analyze(state, key);
  return activePeople(state, key).map((p) => {
    const cells = getCells(state, key, p.id);
    const a = abs[p.id] || {};
    const codes = days.map((x) => {
      const c = cells[x.d - 1] || a[x.d] || '';
      return c;
    });
    return { p, codes, mapped: codes.map((c) => S.excelMap[c] ?? c), per: res.per[p.id] };
  });
}

function viewExcel() {
  const key = ui.month;
  const S = state.settings;
  const o = S.excelOpts;
  const rows = excelRows(key);
  const res = analyze(state, key);
  const days = monthDays(key);
  const prevDays = days.slice(0, 10);
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
  const prev = rows.slice(0, 8).map((r, i) => `<tr><th>${i + 2}</th><td class="nm">${o.label ? esc(r.p.label) : 'Name ' + (i + 1)}</td>${r.mapped.slice(0, 10).map((v, k) => `<td style="${o.colors ? shiftStyle(r.codes[k]) : ''};outline:none">${esc(v)}</td>`).join('')}<td class="c-muted">…</td></tr>`).join('');
  const mapCodes = [...S.shifts.map((s) => s.code), ...Object.keys(ABS_TYPES), ''];
  const way = ui.xlWay;
  const sent = state.plans[key]?.sent || {};
  return `<div class="mb-5 row">
    <div class="month-nav"><button class="icon-btn" data-act="month" data-v="-1" aria-label="Vorheriger Monat">‹</button><h1>Übertragen: ${monthLabel(key)}</h1><button class="icon-btn" data-act="month" data-v="1" aria-label="Nächster Monat">›</button></div>
    ${res.errors ? `<span class="chip red">${res.errors} Fehler offen</span>` : `<span class="chip green">geprüft · 0 Fehler</span>`}
  </div>
  <div class="split grid2">
    <section class="card stack">
      <h2>Wie willst du übertragen?</h2>
      ${[['copy', 'Kopieren und in eure Excel einfügen', 'Eure Datei und ihre Formatierung bleiben, wie sie sind. Empfohlen.'], ['xlsx', 'Neue Excel-Datei herunterladen', '.xlsx mit Farben, Stunden und Besetzung'], ['type', 'Abtippen, Person für Person', 'eine Person groß im Bild, mit Haken für erledigt'], ['print', 'Drucken / PDF', 'zum Abgleichen oder Aushängen']].map(([v, t, d]) => `<label class="option ${way === v ? 'on' : ''}"><input type="radio" name="xlway" value="${v}" data-act="xlWay" ${way === v ? 'checked' : ''}><span><b class="block">${t}</b><span class="small muted">${d}</span></span></label>`).join('')}
      ${way === 'type' ? sendList(rows, sent) : `<h3 class="mt-3">Was soll mit?</h3>
      <label class="check"><input type="checkbox" data-s="excelOpts.label" ${o.label ? 'checked' : ''}>Spalte mit Kürzeln (P01, Herr Hu …)</label>
      <label class="check"><input type="checkbox" data-s="excelOpts.hours" ${o.hours ? 'checked' : ''}>Stunden (Soll, Plan, Differenz)</label>
      <label class="check"><input type="checkbox" data-s="excelOpts.colors" ${o.colors ? 'checked' : ''}>Farben (nur .xlsx)</label>
      <p class="m-0 small muted">Ohne Kürzel-Spalte bleiben die Namen in eurer Excel stehen. Dafür muss die Reihenfolge gleich sein. Sortieren kannst du unter <a href="#team">Mitarbeitende</a>.</p>`}
      <h3 class="mt-3">Eure Kürzel in Excel</h3>
      <div class="map">${mapCodes.map((c) => `<label>${c ? codeChip(c) : '<span class="bg-subtle code">frei</span>'} →<input type="text" maxlength="6" data-xmap="${c}" value="${esc(S.excelMap[c] ?? c)}" aria-label="Excel-Kürzel für ${esc(codeName(c))}"></label>`).join('')}</div>
      <p class="m-0 small muted">Wird für jeden Monat gemerkt.</p>
    </section>
    ${way === 'type' ? viewSend(rows, days, sent) : `<section class="card stack">
      <div class="between row"><h2>So landet es in Excel</h2><span class="small muted">Vorschau · 8 von ${rows.length} Zeilen · 10 von ${days.length} Tagen</span></div>
      <div class="xl"><table><thead><tr><th></th>${letters.slice(0, 12).map((l) => `<th>${l}</th>`).join('')}</tr></thead>
        <tbody><tr><th>1</th><td class="upright fw7 c-ink nm">Name</td>${prevDays.map((x) => `<td class="fw7">${x.d}</td>`).join('')}<td class="c-muted">…</td></tr>${prev}</tbody></table></div>
      ${o.label ? '' : '<p class="m-0 small muted">Grau kursiv = steht schon in eurer Excel und wird nicht überschrieben.</p>'}
      ${way === 'copy' ? `<div class="steps">
        <div class="step"><span class="num">1</span><span>Hier auf <b>Dienste kopieren</b> tippen</span></div>
        <div class="step"><span class="num">2</span><span>In eurer Excel die Zelle ${o.label ? 'links neben der ersten Person' : 'der ersten Person am 1.'} anklicken</span></div>
        <div class="step"><span class="num">3</span><span><b>Strg + V</b> drücken, fertig</span></div></div>
        <div class="row"><button class="lg btn primary" data-act="copyTsv">Dienste kopieren (${rows.length} × ${days.length})</button></div>`
      : way === 'xlsx' ? `<div class="row"><button class="lg btn primary" data-act="xlsx">Als .xlsx herunterladen</button></div>`
      : `<div class="row"><button class="lg btn primary" data-act="print">Druckansicht öffnen</button></div><p class="m-0 small muted">Im Druckfenster kannst du auch „Als PDF speichern“ wählen. Querformat A3 passt am besten.</p>`}
    </section>`}
  </div>`;
}

// ---- Abtippen: Person für Person ----
// plan.sent merkt je Person die übertragenen Kürzel. So fällt auf, wenn sich danach etwas ändert.
const sentKey = (r) => r.codes.join('|');
const sentState = (r, sent) => (sent[r.p.id] === undefined ? '' : sent[r.p.id] === sentKey(r) ? 'done' : 'changed');
const sendRow = (rows) => rows.find((r) => r.p.id === ui.sendPid) || rows[0];

function sendList(rows, sent) {
  const cur = sendRow(rows);
  return `<h3 class="mt-3">Personen</h3><div class="m-0 send-list">${rows.map((r) => {
    const st = sentState(r, sent);
    return `<button class="${r === cur ? 'on' : ''} ${st}" data-act="sendPick" data-v="${r.p.id}" title="${st === 'done' ? 'erledigt' : st === 'changed' ? 'nach dem Übertragen geändert' : 'offen'}">${st === 'done' ? '✓ ' : st === 'changed' ? '! ' : ''}${esc(r.p.label)}</button>`;
  }).join('')}</div>`;
}

function viewSend(rows, days, sent) {
  const r = sendRow(rows);
  if (!r) return '<section class="card empty">Niemand ist in diesem Monat auf der Station.</section>';
  const st = sentState(r, sent);
  const old = st === 'changed' ? sent[r.p.id].split('|') : null;
  const done = rows.filter((x) => sentState(x, sent) === 'done').length;
  const changed = rows.filter((x) => sentState(x, sent) === 'changed').length;
  const cells = days.map((x, i) => {
    const diff = old && (old[i] || '') !== r.codes[i];
    return `<div class="${x.freeDay ? 'we' : ''} ${diff ? 'diff' : ''}" ${diff ? `title="vorher: ${esc(codeName(old[i]))}"` : ''}><span>${x.d}.</span><b style="${shiftStyle(r.codes[i])}">${esc(r.mapped[i] || (r.codes[i] ? '?' : ''))}</b></div>`;
  }).join('');
  const unmapped = r.codes.some((c, i) => c && !r.mapped[i]);
  return `<section class="card stack">
    <div class="between row"><div class="row"><span class="t-2xl fw7">${esc(r.p.label)}</span><span class="muted">${esc(qualShort(r.p))}</span>${st === 'done' ? '<span class="chip green">erledigt</span>' : st === 'changed' ? '<span class="chip amber">danach geändert</span>' : ''}</div>
      <span class="muted">${done} von ${rows.length} erledigt</span></div>
    <div class="m-0 meter"><div style="height:100%;width:${done / rows.length * 100}%;background:var(--ok)"></div></div>
    ${st === 'changed' ? '<div class="banner amber">Umrandete Tage haben sich seit dem Übertragen geändert.</div>' : ''}
    <div class="send-grid">${WD.map((w) => `<div class="wd">${w}</div>`).join('')}${'<div></div>'.repeat(days[0].wd)}${cells}</div>
    ${unmapped ? '<p class="m-0 small muted">„?“ = Für dieses Kürzel ist links bei „Eure Kürzel“ nichts eingetragen.</p>' : ''}
    <div class="between row"><button class="btn" data-act="sendMove" data-v="-1">‹ Vorherige</button>
      <div class="row"><button class="btn" data-act="sendMove" data-v="1">Überspringen</button><button class="lg btn primary" data-act="sendDone">${st === 'done' ? 'Haken entfernen' : 'Erledigt und weiter'}</button></div></div>
    <p class="m-0 small muted">Tasten: Enter = erledigt und weiter, Pfeil links und rechts = blättern.${changed ? ` ${changed} ${changed === 1 ? 'Person wurde' : 'Personen wurden'} nach dem Übertragen geändert.` : ''}</p>
  </section>`;
}

function sendMove(dir) {
  const rows = excelRows(ui.month);
  const i = rows.indexOf(sendRow(rows));
  ui.sendPid = rows[Math.max(0, Math.min(rows.length - 1, i + dir))]?.p.id;
  render();
}

function sendDone() {
  const rows = excelRows(ui.month);
  const r = sendRow(rows);
  const plan = ensurePlan(ui.month);
  plan.sent = plan.sent || {};
  if (sentState(r, plan.sent) === 'done') { delete plan.sent[r.p.id]; persist(); render(); return; }
  plan.sent[r.p.id] = sentKey(r);
  persist();
  const i = rows.indexOf(r);
  const next = [...rows.slice(i + 1), ...rows.slice(0, i)].find((x) => sentState(x, plan.sent) !== 'done');
  if (next) ui.sendPid = next.p.id; else toast('Alle Personen sind übertragen.');
  render();
}

function copyTsv() {
  const key = ui.month;
  const o = state.settings.excelOpts;
  const lines = excelRows(key).map((r) => {
    const parts = [];
    if (o.label) parts.push(r.p.label);
    parts.push(...r.mapped);
    if (o.hours) parts.push(fmtH(r.per.soll), fmtH(r.per.hours), fmtH(r.per.diff));
    return parts.join('\t');
  });
  const text = lines.join('\r\n');
  const done = () => toast(`Kopiert: ${lines.length} Zeilen. Jetzt in Excel einfügen (Strg + V).`);
  if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text, done));
  else fallbackCopy(text, done);
}
function fallbackCopy(text, done) {
  const ta = document.createElement('textarea');
  ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  try { document.execCommand('copy'); done(); } catch (e) { toast('Kopieren nicht möglich.'); }
  ta.remove();
}

function loadXlsx() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  return new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = 'vendor/xlsx.bundle.js';
    s.onload = () => ok(window.XLSX);
    s.onerror = fail;
    document.head.appendChild(s);
  });
}

async function downloadXlsx() {
  const XLSX = await loadXlsx();
  const key = ui.month;
  const S = state.settings;
  const o = S.excelOpts;
  const days = monthDays(key);
  const rows = excelRows(key);
  const res = analyze(state, key);
  const hex = (c) => (c || '').replace('#', '').toUpperCase();
  const border = { top: { style: 'thin', color: { rgb: 'D4D4D4' } }, bottom: { style: 'thin', color: { rgb: 'D4D4D4' } }, left: { style: 'thin', color: { rgb: 'D4D4D4' } }, right: { style: 'thin', color: { rgb: 'D4D4D4' } } };
  const aoa = [];
  aoa.push([`Dienstplan ${monthLabel(key)} – ${S.station}`]);
  aoa.push(['Kürzel', ...days.map((x) => WD[x.wd]), ...(o.hours ? ['Soll', 'Plan', 'Diff'] : [])]);
  aoa.push(['', ...days.map((x) => x.d), ...(o.hours ? ['', '', ''] : [])]);
  rows.forEach((r) => aoa.push([r.p.label, ...r.mapped, ...(o.hours ? [Math.round(r.per.soll * 10) / 10, Math.round(r.per.hours * 10) / 10, Math.round(r.per.diff * 10) / 10] : [])]));
  aoa.push([]);
  S.shifts.forEach((sh) => aoa.push([`Besetzt ${sh.name}`, ...res.cov[sh.code].map((c) => c.n)]));
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const D = days.length;
  for (let r = 1; r < aoa.length; r++) {
    for (let c = 0; c < (aoa[r] || []).length; c++) {
      const ref = XLSX.utils.encode_cell({ r, c });
      if (!ws[ref]) continue;
      const st = { border, alignment: { horizontal: c === 0 ? 'left' : 'center', vertical: 'center' }, font: { name: 'Calibri', sz: 11 } };
      if (r <= 2) { st.font.bold = true; if (c >= 1 && c <= D && days[c - 1].freeDay) st.fill = { fgColor: { rgb: 'E9EDF3' } }; }
      const pr = r - 3;
      if (pr >= 0 && pr < rows.length && c >= 1 && c <= D && o.colors) {
        const code = rows[pr].codes[c - 1];
        const sh = S.shifts.find((s) => s.code === code);
        const ab = ABS_TYPES[code];
        if (sh) { st.fill = { fgColor: { rgb: hex(CODE_COLORS[sh.code][0]) } }; st.font.color = { rgb: hex(CODE_COLORS[sh.code][1]) }; st.font.bold = true; }
        else if (ab && !ab.dashed) { st.fill = { fgColor: { rgb: hex(CODE_COLORS[code][0]) } }; st.font.color = { rgb: hex(CODE_COLORS[code][1]) }; }
      }
      ws[ref].s = st;
    }
  }
  ws['A1'].s = { font: { bold: true, sz: 14, name: 'Calibri' } };
  ws['!cols'] = [{ wch: 12 }, ...days.map(() => ({ wch: 4.5 })), ...(o.hours ? [{ wch: 7 }, { wch: 7 }, { wch: 7 }] : [])];
  ws['!freeze'] = { xSplit: 1, ySplit: 3 };
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, `${MONTHS[parseYm(key).m]} ${parseYm(key).y}`);
  XLSX.writeFile(wb, `Dienstplan_${key}.xlsx`);
  toast('Excel-Datei wird heruntergeladen.');
}

// ---------------- Daten ----------------
function viewDaten() {
  const last = Number(localStorage.getItem(Data.BACKUP_KEY)) || 0;
  const S = state.settings;
  return `<h1>Daten & Einstellungen</h1>
  <div class="mt-5 a-start grid2">
    <section class="card stack">
      <h2>Datensicherung</h2>
      <div class="banner blue">Alle Daten liegen nur in diesem Browser auf diesem Gerät. Wenn du die Browserdaten löschst, sind sie weg. Speichere deshalb regelmäßig eine Sicherungsdatei, am besten nach jeder Planung.</div>
      <div class="small muted">Letzte Sicherung: <b class="c-ink">${last ? new Date(last).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }) : 'noch nie'}</b></div>
      <div class="row"><button class="btn primary" data-act="backup">Sicherung herunterladen</button><button class="btn" data-act="import">Sicherung laden</button></div>
      <p class="m-0 small muted">Mit der Sicherungsdatei kannst du die Daten auch auf ein anderes Gerät übertragen. Die Datei enthält nur Kürzel, keine Namen. Bewahre sie trotzdem sorgfältig auf.</p>
    </section>
    <section class="card stack">
      <h2>Automatische Zwischenstände</h2>
      <p class="m-0 small muted">Vor der ersten Änderung eines Tages hebt die App den alten Stand auf, die letzten 7 bleiben. Sie liegen im selben Browser und ersetzen keine Sicherungsdatei.</p>
      ${autoList()}
    </section>
    <section class="card stack">
      <h2>Einstellungen</h2>
      <label class="field">Name der Station (erscheint im Ausdruck und in Excel)<input type="text" data-s="station" value="${esc(S.station)}"></label>
      <div><div class="fw6 mb-3 small">Kürzel für neue Personen</div>
        <div class="seg"><button class="${S.autoLabel !== false ? 'on' : ''}" data-act="autoLabel" data-v="1">Automatisch P01, P02 …</button><button class="${S.autoLabel === false ? 'on' : ''}" data-act="autoLabel" data-v="0">Selbst eingeben</button></div></div>
      <label class="field">Vollzeit-Wochenstunden<input type="number" step="0.1" data-s="fullTime" value="${S.fullTime}" class="w-120"></label>
    </section>
    <section class="card stack">
      <h2>Ausprobieren & Zurücksetzen</h2>
      <div class="row"><button class="btn" data-act="demo">Beispieldaten laden</button><button class="btn danger" data-act="reset">Alle Daten löschen</button></div>
      <p class="m-0 small muted">Beide Aktionen ersetzen die aktuellen Daten. Vorher eine Sicherung speichern.</p>
    </section>
    <section class="card stack">
      <h2>Datenschutz</h2>
      <p class="m-0 prose small">Die App speichert nur Kürzel, Dienste und neutrale Abwesenheiten. Keine Diagnosen, keine Gründe, keine Klarnamen. Es werden keine Daten ins Internet übertragen. Auch Kürzel gelten rechtlich als personenbezogen, wenn sie einer Person zugeordnet werden können. Den Einsatz für echte Dienstpläne bitte mit Datenschutzbeauftragtem und Personalrat bzw. Betriebsrat abstimmen.</p>
      <p class="m-0 small muted">Dienstplaner · Version 1.3 · Feiertage: Sachsen</p>
    </section>
  </div>`;
}

function saveFile(text, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

function downloadBackup() {
  if (ui.broken) { toast('Die Daten sind beschädigt. Bitte erst einen Stand wiederherstellen.'); return; }
  saveFile(JSON.stringify({ app: 'dienstplan', v: 1, exportedAt: new Date().toISOString(), state }, null, 1), `dienstplan-sicherung-${Data.todayIso()}.json`);
  localStorage.setItem(Data.BACKUP_KEY, String(Date.now()));
  renderBackupChip();
  if (ui.view === 'daten') render();
  toast('Sicherung gespeichert. Die Datei liegt in deinem Download-Ordner.');
}

// ---------------- Dialoge ----------------
function openDialog(html, onSubmit) {
  const dlg = $('#dialog');
  dlg.innerHTML = `<form method="dialog" id="dlgForm">${html}</form>`;
  dlg.showModal();
  const f = $('#dlgForm');
  f.addEventListener('submit', (e) => {
    const btn = e.submitter;
    if (btn && btn.value !== 'cancel') {
      const r = onSubmit(new FormData(f), btn.value);
      if (r === false) { e.preventDefault(); return; }
    }
  });
}
function confirmDialog(title, text, okLabel, fn, danger) {
  openDialog(`<h2 class="mb-3">${title}</h2><p class="prose muted">${text}</p>
    <div class="end mt-5 row"><button type="button" class="btn" data-act="closeDialog">Abbrechen</button><button class="btn ${danger ? 'danger' : 'primary'}" value="ok">${okLabel}</button></div>`, () => { fn(); });
}

function absDialog() {
  const key = ui.month;
  const people = activePeople(state, key);
  const pre = ui.sel?.pid || people[0]?.id;
  const d0 = ui.sel?.d ? `${key}-${String(ui.sel.d).padStart(2, '0')}` : `${key}-01`;
  openDialog(`<h2 class="mb-4">Zeitraum eintragen</h2>
    <div class="stack">
      <label class="field">Person<select name="pid">${people.map((p) => `<option value="${p.id}" ${p.id === pre ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}</select></label>
      <label class="field">Art<select name="type">${Object.entries(ABS_TYPES).map(([k, a]) => `<option value="${k}" ${ui.wish && k === 'W' ? 'selected' : ''}>${a.name}</option>`).join('')}</select></label>
      <div class="row"><label class="grow field">von<input type="date" name="from" value="${d0}" data-prev="${d0}" required></label><label class="grow field">bis<input type="date" name="to" value="${d0}" required></label></div>
      <p class="m-0 small muted">Keine Gründe eintragen. „Abwesend“ steht neutral für Krankheit, Kind krank usw.</p>
      <div id="absNote" role="status"></div>
    </div>
    <div class="end mt-5 row"><button type="button" class="btn" data-act="closeDialog">Schließen</button><button class="btn primary" value="next">Eintragen und nächste Person</button><button class="btn" value="ok">Nur eintragen</button></div>`, (fd, how) => {
    const from = fd.get('from'), to = fd.get('to'), type = fd.get('type'), pid = fd.get('pid');
    const note = (kind, txt) => { $('#absNote').innerHTML = `<div class="banner ${kind}">${txt}</div>`; };
    if (!from || !to || to < from) { note('red', '„bis“ darf nicht vor „von“ liegen.'); return false; }
    snapshot('Abwesenheit');
    const n = setAbs(pid, from, to, type);
    persist(); render();
    if (how === 'ok') { toast('Eingetragen.'); absToast(type, n); return true; }
    const sel = $('#dlgForm').elements.pid;
    const last = sel.selectedIndex === sel.options.length - 1;
    if (!last) sel.selectedIndex++;
    note('green', `${esc(personById(pid).label)}: ${ABS_TYPES[type].name}, ${from === to ? dateDe(from) : `${dateDe(from)} bis ${dateDe(to)}`} eingetragen.${n ? ` ${n} ${n === 1 ? 'Dienst ist' : 'Dienste sind'} jetzt frei.` : ''}${last ? ' Das war die letzte Person.' : ''}`);
    sel.focus();
    return false;
  });
}

function releaseDialog() {
  const res = analyze(state, ui.month);
  const plan = ensurePlan(ui.month);
  if (!res.errors) {
    confirmDialog('Plan freigeben?', `Der Plan für ${monthLabel(ui.month)} hat keine Fehler. Nach der Freigabe werden alle Änderungen im Protokoll festgehalten.`, 'Freigeben', () => {
      plan.status = 'released'; plan.releasedAt = Date.now(); plan.log.push({ t: Date.now(), txt: 'Plan freigegeben' }); persist(); render(); toast('Plan freigegeben.');
    });
    return;
  }
  openDialog(`<h2 class="mb-3">Trotz ${res.errors} Fehler${res.errors === 1 ? '' : 'n'} freigeben?</h2>
    <p class="prose muted">Muss-Regeln sind verletzt. Freigeben geht nur mit Begründung. Sie wird im Protokoll gespeichert.</p>
    <label class="field">Begründung<textarea name="why" rows="3" required placeholder="z. B. Personalausfall, mit Team abgesprochen"></textarea></label>
    <div class="end mt-5 row"><button type="button" class="btn" data-act="closeDialog">Abbrechen</button><button class="btn primary" value="ok">Mit Begründung freigeben</button></div>`, (fd) => {
    const why = String(fd.get('why') || '').trim();
    if (!why) { toast('Bitte eine Begründung eingeben.'); return false; }
    plan.status = 'released'; plan.releasedAt = Date.now(); plan.log.push({ t: Date.now(), txt: `Freigegeben trotz ${res.errors} Fehler – Begründung: ${why}` }); persist(); render(); toast('Plan freigegeben.');
  });
}

// ---------------- Aktionen ----------------
function setPath(obj, path, val) {
  const parts = path.split('.');
  let o = obj;
  for (let i = 0; i < parts.length - 1; i++) o = o[parts[i]] = o[parts[i]] || {};
  o[parts[parts.length - 1]] = val;
}

function nextLabel() {
  let max = 0;
  state.people.forEach((p) => { const m = /^P(\d+)$/.exec(p.label); if (m) max = Math.max(max, Number(m[1])); });
  return 'P' + String(max + 1).padStart(2, '0');
}

function addPerson() {
  const id = Data.newId(state, 'p');
  state.people.push({
    id, label: state.settings.autoLabel === false ? '' : nextLabel(), qual: 'PFK', hoursWeek: state.settings.fullTime, daysWeek: 5,
    lead: false, pa: false, nightPref: 'normal', nightMin: '', nightMax: '', nightMaxConsec: '',
    allowed: { F: true, S: true, N: true }, fixedOff: [], restrictions: [], vacationDays: 31, from: '', until: '',
    order: Math.max(-1, ...state.people.map((p) => p.order ?? 0)) + 1,
  });
  ui.teamSel = id;
  persist();
  location.hash = '#team';
  render();
  setTimeout(() => { const i = document.querySelector('[data-p="label"]'); if (i) { i.focus(); i.select(); } }, 30);
}

// Austritt setzen und spätere Dienste frei machen
function setUntil(p, until) {
  p.until = until;
  const n = until ? clearShifts(p.id, Data.addDays(until, 1), '9999-12-31') : 0;
  toast(until ? `Austritt am ${dateDe(until)} eingetragen.${n ? ` ${n} spätere Dienste sind jetzt frei.` : ''}` : 'Austritt entfernt.');
}

// Ersetzt alle Daten. Der bisherige Stand bleibt als Zwischenstand erhalten.
function replaceState(next) {
  Data.keepAuto(true);
  state = next;
  ui.broken = null; ui.undo = []; ui.sel = null; ui.teamSel = null;
  persist();
}

const actions = {
  month: (el) => { ui.month = shiftYm(ui.month, Number(el.dataset.v)); ui.sel = null; ui.end = null; ui.issue = -1; render(); },
  ifilter: (el) => { ui.issueFilter = el.dataset.v; ui.issue = -1; render(); },
  step: (el) => step(Number(el.dataset.v)),
  fixErrors: () => { ui.issueFilter = 'error'; ui.issue = -1; step(1); },
  showChanged: () => { ui.changed.show = !ui.changed.show; render(); },
  goNeu: () => { location.hash = '#neu'; },
  closeDialog: () => $('#dialog').close(),
  sendPick: (el) => { ui.sendPid = el.dataset.v; render(); },
  sendMove: (el) => sendMove(Number(el.dataset.v)),
  sendDone: () => sendDone(),
  keys: () => openDialog(`<h2 class="mb-4">Kürzel und Tasten</h2><div class="legend mb-4">${codeLegend()}</div>
    <dl class="keys">${[['F S N', 'Dienst setzen, springt einen Tag weiter'], ['U W', 'Urlaub oder Wunschfrei'], ['Entf', 'frei machen'], ['Umschalt + Pfeil', 'mehrere Felder markieren, auch mit der Maus ziehen'], ['Strg + C / V', 'Felder kopieren und einfügen'], ['Strg + Z', 'rückgängig'], ['Esc', 'Auswahl aufheben']].map(([k, t]) => `<dt>${k}</dt><dd>${t}</dd>`).join('')}</dl>
    <p class="small muted">Im Plan: Ausrufezeichen = Fehler, gepunktete Linie = Hinweis, Punkt = von Hand gesetzt, blaue Kante = vom letzten Vorschlag geändert.</p>
    <div class="end mt-5 row"><button class="btn primary" value="cancel">Schließen</button></div>`, () => {}),
  log: () => {
    const log = (state.plans[ui.month]?.log || []).slice().reverse();
    openDialog(`<h2 class="mb-3">Protokoll ${monthLabel(ui.month)}</h2><p class="small muted">Änderungen nach der Freigabe werden hier automatisch festgehalten.</p>
      ${log.length ? `<div class="gap-3 stack">${log.map((l) => `<div class="small"><span class="muted">${new Date(l.t).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })}</span><br>${esc(l.txt)}</div>`).join('')}</div>` : '<div class="empty">Noch keine Einträge.</div>'}
      <div class="end mt-5 row"><button class="btn primary" value="cancel">Schließen</button></div>`, () => {});
  },
  undo: () => undo(),
  set: (el) => { if (!ui.sel?.pid) return; fillShift(el.dataset.v); render(); },
  abs: (el) => { if (!ui.sel?.pid) return; fillAbs(el.dataset.v); render(); },
  assign: (el) => {
    const d = Number(el.dataset.d);
    snapshot(el.dataset.from ? 'Tausch' : 'Einteilung');
    setCell(el.dataset.pid, d, el.dataset.v, true);
    if (el.dataset.from) setCell(el.dataset.from, d, '', true);
    persist();
    ui.sel = { pid: el.dataset.pid, d };
    ui.end = null;
    render();
    toast(`${personById(el.dataset.pid).label} eingeteilt.`);
  },
  unfix: () => { snapshot('Feld gelöst'); setManual(ui.month, ui.sel.pid, ui.sel.d, false); persist(); render(); },
  goto: (el) => { ui.issue = Number(el.dataset.n) - 1; step(1); },
  absDialog: () => absDialog(),
  release: () => releaseDialog(),
  unrelease: () => { const plan = ensurePlan(ui.month); plan.status = 'draft'; plan.log.push({ t: Date.now(), txt: 'Freigabe aufgehoben' }); persist(); render(); },
  nightBlock: (el) => { state.settings.gen.nightBlock = Number(el.dataset.v); persist(); render(); },
  generate: (el) => computeVariants(el),
  takeVariant: (el) => takeVariant(Number(el.dataset.v)),
  clearPlan: () => confirmDialog('Plan leeren?', `Alle Dienste in ${monthLabel(ui.month)} werden entfernt. Urlaub und Wünsche bleiben.`, 'Leeren', () => { snapshot('Plan geleert'); Object.assign(ensurePlan(ui.month), { cells: {}, manual: {} }); persist(); render(); }, true),
  teamSel: (el) => { ui.teamSel = el.dataset.v; render(); },
  addPerson: () => addPerson(),
  startOwn: () => { location.hash = '#team'; addPerson(); },
  move: (el) => {
    const list = activePeople(state);
    const i = list.findIndex((p) => p.id === el.dataset.v);
    const j = i + Number(el.dataset.dir);
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    list.forEach((p, k) => { p.order = k; });
    persist(); render();
  },
  pset: (el) => { const p = personById(ui.teamSel); p[el.dataset.f] = el.dataset.v; if (el.dataset.f === 'nightPref') p.allowed.N = el.dataset.v !== 'none'; persist(); render(); },
  allowed: (el) => { const p = personById(ui.teamSel); p.allowed[el.dataset.v] = p.allowed[el.dataset.v] === false; if (el.dataset.v === 'N' && p.allowed.N && p.nightPref === 'none') p.nightPref = 'normal'; persist(); render(); },
  fixedOff: (el) => { const p = personById(ui.teamSel); const v = Number(el.dataset.v); p.fixedOff = p.fixedOff.includes(v) ? p.fixedOff.filter((x) => x !== v) : [...p.fixedOff, v]; persist(); render(); },
  restr: (el) => { const p = personById(ui.teamSel); const v = el.dataset.v; p.restrictions = p.restrictions.includes(v) ? p.restrictions.filter((x) => x !== v) : [...p.restrictions, v]; persist(); render(); },
  addAbs: (el) => {
    const from = $('#absFrom').value, to = $('#absTo').value;
    if (!from || !to || to < from) { toast('Bitte ein gültiges Datum wählen (bis ≥ von).'); return; }
    const type = $('#absType').value;
    snapshot('Abwesenheit');
    toast('Eingetragen.');
    absToast(type, setAbs(el.dataset.v, from, to, type));
    persist(); render();
  },
  delAbs: (el) => { snapshot('Abwesenheit gelöscht'); state.absences = state.absences.filter((a) => a.id !== el.dataset.v); persist(); render(); },
  archive: (el) => {
    const p = personById(el.dataset.v);
    openDialog(`<h2 class="mb-3">Austritt von ${esc(p.label)}</h2>
      <p class="prose muted">Frühere Pläne bleiben unverändert. Dienste nach diesem Tag werden frei.</p>
      <label class="field">Letzter Tag auf der Station<input type="date" name="until" value="${p.until || Data.todayIso()}" required></label>
      <div class="end mt-5 row"><button type="button" class="btn" data-act="closeDialog">Abbrechen</button><button class="btn primary" value="ok">Eintragen</button></div>`, (fd) => {
      snapshot('Austritt');
      setUntil(p, fd.get('until'));
      persist(); render();
    });
  },
  unarchive: (el) => { personById(el.dataset.v).until = ''; persist(); render(); },
  delPerson: (el) => {
    const p = personById(el.dataset.v);
    confirmDialog(`${esc(p.label)} löschen?`, 'Die Person, ihre Abwesenheiten und alle ihre Dienste in allen Monaten werden gelöscht. Wenn sie nur nicht mehr da ist, besser „Austritt eintragen“.', 'Endgültig löschen', () => {
      state.people = state.people.filter((q) => q.id !== p.id);
      state.absences = state.absences.filter((a) => a.personId !== p.id);
      Object.values(state.plans).forEach((pl) => { delete pl.cells[p.id]; delete pl.manual[p.id]; if (pl.sent) delete pl.sent[p.id]; });
      ui.undo = []; ui.teamSel = null; persist(); render();
    }, true);
  },
  ruleHard: (el) => { state.settings.rules[el.dataset.v].hard = el.dataset.h === '1'; persist(); render(); },
  covHard: (el) => { state.settings.coverage.hard = el.dataset.v === '1'; persist(); render(); },
  autoLabel: (el) => { state.settings.autoLabel = el.dataset.v === '1'; persist(); render(); },
  xlWay: (el) => { ui.xlWay = el.value; render(); },
  copyTsv: () => copyTsv(),
  xlsx: () => downloadXlsx().catch((e) => { console.error(e); toast('Excel-Datei konnte nicht erstellt werden.'); }),
  print: () => { location.hash = '#plan'; ui.sel = null; setTimeout(() => window.print(), 300); },
  backup: () => downloadBackup(),
  import: () => $('#importFile').click(),
  demo: () => {
    const go = () => { replaceState(demoState(ui.month)); location.hash = '#neu'; render(); toast('Beispieldaten geladen. Jetzt „Varianten berechnen“ antippen.'); };
    if (state.people.length) confirmDialog('Beispieldaten laden?', 'Deine aktuellen Daten werden ersetzt. Vorher eine Sicherung speichern.', 'Ersetzen', go, true); else go();
  },
  reset: () => confirmDialog('Alle Daten löschen?', 'Alle Mitarbeitenden, Abwesenheiten, Pläne, Einstellungen und automatischen Zwischenstände werden gelöscht.', 'Alles löschen', () => { state = Data.emptyState(); persist(); Data.clearCopies(); ui.undo = []; ui.sel = null; render(); }, true),
  restoreAuto: (el) => {
    const go = () => {
      try { replaceState(Data.parseState(localStorage.getItem(el.dataset.v))); } catch (e) { console.error(e); toast('Dieser Zwischenstand ist nicht lesbar.'); return; }
      render(); toast('Zwischenstand wiederhergestellt.');
    };
    if (state.people.length) confirmDialog('Zwischenstand laden?', 'Er ersetzt die aktuellen Daten. Der jetzige Stand bleibt als weiterer Zwischenstand erhalten.', 'Wiederherstellen', go); else go();
  },
  saveBroken: () => saveFile(ui.broken, `dienstplan-beschaedigt-${Data.todayIso()}.json`),
  dropBroken: () => confirmDialog('Leer neu beginnen?', 'Die beschädigte Kopie bleibt im Browser liegen, die App startet ohne Daten.', 'Leer beginnen', () => { replaceState(Data.emptyState()); render(); }, true),
};

// Felder im Plan: klicken, ziehen oder mit Umschalt erweitern
const cellAt = (e) => { const c = e.target.closest?.('td.c'); return c && { pid: c.dataset.pid, d: Number(c.dataset.d) }; };
let dragging = false;
document.addEventListener('mousedown', (e) => {
  const c = cellAt(e);
  if (!c || e.button) return;
  e.preventDefault();
  document.activeElement.blur();
  if (e.shiftKey && ui.sel?.pid) select(ui.sel, c); else { dragging = true; select(c); }
});
document.addEventListener('mouseover', (e) => { const c = dragging && cellAt(e); if (c) select(ui.sel, c); });
document.addEventListener('mouseup', () => { dragging = false; });

// Personen am Griff umsortieren
let dragPid = null;
const dropRow = (e) => (dragPid ? e.target.closest?.('.prow') : null);
const dropAfter = (row, e) => { const r = row.getBoundingClientRect(); return e.clientY > r.top + r.height / 2; };
const clearDrop = () => document.querySelectorAll('.drop-before,.drop-after').forEach((n) => n.classList.remove('drop-before', 'drop-after'));
document.addEventListener('dragstart', (e) => {
  const row = e.target.closest?.('.grip')?.closest('.prow');
  if (!row) return;
  dragPid = row.dataset.pid;
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', '');
  e.dataTransfer.setDragImage(row, 10, 20);
});
document.addEventListener('dragover', (e) => {
  const row = dropRow(e);
  if (!row) return;
  e.preventDefault();
  clearDrop();
  row.classList.add(dropAfter(row, e) ? 'drop-after' : 'drop-before');
});
document.addEventListener('drop', (e) => {
  const row = dropRow(e);
  if (!row) return;
  e.preventDefault();
  if (row.dataset.pid === dragPid) return;
  const moved = personById(dragPid);
  const list = activePeople(state).filter((p) => p !== moved);
  list.splice(list.findIndex((p) => p.id === row.dataset.pid) + (dropAfter(row, e) ? 1 : 0), 0, moved);
  list.forEach((p, k) => { p.order = k; });
  persist();
  const top = $('.plist').scrollTop;
  render();
  $('.plist').scrollTop = top;
});
document.addEventListener('dragend', () => { dragPid = null; clearDrop(); });

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  document.querySelectorAll('.menu[open]').forEach((m) => { if (el || !m.contains(e.target)) m.open = false; });
  if (!el) return;
  if (el.tagName === 'INPUT' && el.type === 'radio') { actions[el.dataset.act]?.(el, e); return; }
  e.preventDefault();
  actions[el.dataset.act]?.(el, e);
});

// „bis“ wandert mit „von“ mit, die Länge des Zeitraums bleibt
function followFrom(from) {
  const to = from.id === 'absFrom' ? $('#absTo') : from.form.elements.to;
  if (!to || from.value < '2000') return; // Jahr wird noch getippt
  const len = to.value >= from.dataset.prev ? Math.round((new Date(to.value) - new Date(from.dataset.prev)) / 86400000) : 0;
  to.value = Data.addDays(from.value, len);
  from.dataset.prev = from.value;
}

document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.id === 'qualSel') { ui.qual = el.value; ui.end = null; render(); return; }
  if (el.name === 'from' || el.id === 'absFrom') { followFrom(el); return; }
  const val = el.type === 'checkbox' ? el.checked : el.type === 'number' ? (el.value === '' ? '' : Number(el.value)) : el.value;
  if (el.dataset.s) { setPath(state.settings, el.dataset.s, val); persist(); render(); return; }
  if (el.dataset.p) {
    const p = personById(ui.teamSel);
    if (!p) return;
    if (el.dataset.p === 'until') { snapshot('Austritt'); setUntil(p, val); }
    else if (el.dataset.p === 'saldoFrom' && val && !/^\d{4}-(0[1-9]|1[0-2])$/.test(val)) toast('Bitte als JJJJ-MM eingeben, z. B. 2027-01.');
    else if (el.dataset.p === 'label') p.label = String(val).trim().slice(0, 8);
    else p[el.dataset.p] = val;
    if (el.dataset.p === 'saldoStart' && !p.saldoFrom) p.saldoFrom = ui.month;
    if (el.dataset.p === 'qual' && val === 'AZ') { p.allowed.N = false; p.nightPref = 'none'; }
    persist(); render(); return;
  }
  if (el.dataset.rule) {
    const r = state.settings.rules[el.dataset.rule];
    r[el.dataset.rf] = el.dataset.rf === 'on' ? el.checked : Number(el.value) || 0;
    persist(); render(); return;
  }
  if (el.dataset.cov) { setPath(state.settings.coverage, el.dataset.cov, Number(el.value) || 0); persist(); render(); return; }
  if (el.dataset.shift) {
    const [i, f] = el.dataset.shift.split('.');
    state.settings.shifts[Number(i)][f] = f === 'pause' ? Number(el.value) || 0 : el.value;
    persist(); render(); return;
  }
  if (el.dataset.xmap !== undefined) { state.settings.excelMap[el.dataset.xmap] = el.value.trim(); persist(); render(); return; }
  if (el.id === 'teamSearch') { ui.teamQ = el.value; render(); }
});

document.addEventListener('input', (e) => {
  if (e.target.id === 'teamSearch') {
    ui.teamQ = e.target.value;
    const pos = e.target.selectionStart;
    render();
    const n = $('#teamSearch'); n.focus(); n.setSelectionRange(pos, pos);
  }
});

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { e.preventDefault(); undo(); return; }
  if ($('#dialog').open || /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
  if (e.key === 'Escape') { document.querySelectorAll('.menu[open]').forEach((m) => { m.open = false; }); if (ui.view === 'plan') select(null); return; }
  if (ui.view === 'excel' && ui.xlWay === 'type') {
    if (e.key === 'Enter' && !/BUTTON|A|SUMMARY/.test(document.activeElement.tagName)) { e.preventDefault(); sendDone(); }
    else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); sendMove(e.key === 'ArrowRight' ? 1 : -1); }
    return;
  }
  if (ui.view !== 'plan' || !ui.sel?.pid) return;
  const k = e.key.toUpperCase();
  if (e.ctrlKey || e.metaKey) {
    if (k === 'C') { e.preventDefault(); copyRange(); } else if (k === 'V') { e.preventDefault(); pasteRange(); }
    return;
  }
  if (e.altKey) return;
  const D = monthDays(ui.month).length;
  // Einzelnes Feld: nach dem Setzen einen Tag weiter
  const put = (fill, code) => {
    e.preventDefault();
    const one = box().n === 1;
    fill(code);
    if (one && code) ui.sel = { ...ui.sel, d: Math.min(D, ui.sel.d + 1) };
    ui.scrollToSel = true;
    render();
  };
  if (k === 'U' || k === 'W') { put(fillAbs, k); return; }
  if (k === 'DELETE' || k === 'BACKSPACE' || k === '-' || k === '0') { put(ui.wish ? fillAbs : fillShift, ''); return; }
  if (!ui.wish && state.settings.shifts.some((s) => s.code === k)) { put(fillShift, k); return; }
  const arrow = { ArrowRight: [0, 1], ArrowLeft: [0, -1], ArrowDown: [1, 0], ArrowUp: [-1, 0] }[e.key];
  if (!arrow) return;
  e.preventDefault();
  const people = visible();
  const c = (e.shiftKey && ui.end) || ui.sel;
  const i = people.findIndex((p) => p.id === c.pid) + arrow[0];
  const to = { pid: people[Math.max(0, Math.min(people.length - 1, i))].id, d: Math.max(1, Math.min(D, c.d + arrow[1])) };
  if (e.shiftKey) select(ui.sel, to, true); else select(to, null, true);
});

$('#importFile').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const obj = JSON.parse(await file.text());
    if (obj.app !== 'dienstplan' || !obj.state) throw new Error('falsches Format');
    const next = Data.migrate(obj.state);
    const go = () => { replaceState(next); localStorage.setItem(Data.BACKUP_KEY, String(Date.now())); render(); toast('Sicherung geladen.'); };
    if (state.people.length) confirmDialog('Sicherung laden?', `Die Daten aus „${esc(file.name)}“ ersetzen die aktuellen Daten.`, 'Laden', go, true); else go();
  } catch (err) {
    toast('Diese Datei ist keine Dienstplaner-Sicherung.');
  }
});

function route() {
  const v = (location.hash || '#plan').slice(1);
  ui.wish = v === 'wuensche';
  ui.end = null;
  ui.view = ui.wish ? 'plan' : ['plan', 'neu', 'team', 'regeln', 'excel', 'daten'].includes(v) ? v : 'plan';
  render();
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);
window.addEventListener('storage', (e) => { if (e.key === Data.STORAGE_KEY || e.key === null) syncTabs(); });
window.addEventListener('focus', syncTabs);
window.addEventListener('pageshow', syncTabs);
document.addEventListener('visibilitychange', () => { if (!document.hidden) syncTabs(); });
document.addEventListener('focusout', () => setTimeout(() => { if (ui.stale && !$('#dialog').open && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) render(); }));
window.addEventListener('beforeprint', () => { $('#printTitle').textContent = `Dienstplan ${monthLabel(ui.month)} – ${state.settings.station}`; });
route();

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
