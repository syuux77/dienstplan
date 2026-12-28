// Dienstplaner – Oberfläche
import * as Data from './data.js';
import { WD, MONTHS, ABS_TYPES, RESTRICTIONS, QUALS, monthDays, parseYm, shiftYm, ymKey, fmtH, shiftHours, isoDate } from './data.js';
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
  side: 'check',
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
  ui.month = u.key;
  persist();
  render();
  toast('Rückgängig: ' + (u.label || 'letzte Änderung'));
}

function shiftStyle(code) {
  const sh = state.settings.shifts.find((s) => s.code === code);
  if (sh) return `background:${sh.bg};color:${sh.fg}`;
  const a = ABS_TYPES[code];
  if (a) return `background:${a.bg};color:${a.fg};${a.dashed ? 'outline:1px dashed #8A93A3;outline-offset:-3px' : ''}`;
  return '';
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

function toggleAbs(type) {
  const { pid, d } = ui.sel;
  const iso = `${ui.month}-${Data.pad(d)}`;
  const cur = (absenceMap(state, ui.month)[pid] || {})[d];
  const next = cur === type ? null : type;
  snapshot('Abwesenheit');
  absToast(next, setAbs(pid, iso, iso, next));
}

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
  return `<div class="stack" style="gap:6px">${keys.map((k) => `<div class="row" style="justify-content:space-between"><span class="small">${new Date(k.slice(Data.AUTO_PREFIX.length)).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' })}</span><button class="btn small" data-act="restoreAuto" data-v="${k}">Wiederherstellen</button></div>`).join('')}</div>`;
}

function viewBroken() {
  return `<div class="welcome card">
    <h1>Gespeicherte Daten sind nicht lesbar</h1>
    <div class="banner red" style="margin:14px 0">Deine Daten in diesem Browser sind beschädigt. Es wurde nichts gelöscht: Die beschädigten Daten liegen als Kopie bereit.</div>
    <h3 style="margin-bottom:8px">Automatischen Zwischenstand laden</h3>
    ${autoList()}
    <div class="row" style="margin-top:18px">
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
    <div class="banner green" style="margin:14px 0">Alle Daten bleiben in diesem Browser auf deinem Gerät. Es gibt keinen Server und keine Anmeldung. Bitte regelmäßig unter „Daten“ eine Sicherungsdatei speichern.</div>
    <div class="row" style="margin-top:18px">
      <button class="btn primary" data-act="demo">Mit Beispieldaten ausprobieren</button>
      <button class="btn" data-act="startOwn">Eigene Station einrichten</button>
      <button class="btn" data-act="import">Sicherungsdatei laden</button>
    </div>
    <p class="small muted" style="margin-top:16px">Die Beispieldaten sind 36 erfundene Kürzel. Du kannst sie später unter „Daten“ wieder löschen.</p>
  </div>`;
}

// ---------------- Monatsplan ----------------
function viewPlan() {
  const key = ui.month;
  const days = monthDays(key);
  const D = days.length;
  const plan = state.plans[key];
  const res = analyze(state, key);
  ui.res = res;
  const abs = absenceMap(state, key);
  let people = activePeople(state, key);
  if (ui.q) people = people.filter((p) => p.label.toLowerCase().includes(ui.q.toLowerCase()));
  if (ui.qual !== 'all') people = people.filter((p) => p.qual === ui.qual);
  const shifts = state.settings.shifts;
  const status = plan?.status === 'released' ? `<span class="chip green">Freigegeben</span>` : `<span class="chip">Entwurf</span>`;
  let wishT = 0, wishOk = 0;
  activePeople(state, key).forEach((p) => {
    const c = getCells(state, key, p.id);
    Object.entries(abs[p.id] || {}).forEach(([d, t]) => { if (t === 'W') { wishT++; if (!c[d - 1]) wishOk++; } });
  });

  const head = days.map((x) => `<th class="${x.holiday ? 'hol' : x.weekend ? 'we' : ''} ${ui.sel && ui.sel.d === x.d ? 'selday' : ''}" title="${esc(x.holiday)}"><span class="dn">${x.d}</span>${WD[x.wd]}</th>`).join('');
  const rows = people.map((p) => {
    const cells = getCells(state, key, p.id);
    const a = abs[p.id] || {};
    const per = res.per[p.id];
    const tds = days.map((x) => {
      const c = cells[x.d - 1];
      const shown = c || a[x.d] || '';
      const m = res.marks[p.id + '|' + x.d];
      const sel = ui.sel && ui.sel.pid === p.id && ui.sel.d === x.d;
      const cls = ['c', x.freeDay ? 'we' : '', m === 'error' ? 'err' : m === 'warn' ? 'warn' : '', sel ? 'sel' : '', c && a[x.d] ? 'abs' : '', isManual(key, p.id, x.d) ? 'man' : '', employedOn(p, x.iso) ? '' : 'out'].join(' ');
      return `<td class="${cls}" data-pid="${p.id}" data-d="${x.d}" ${c && a[x.d] ? `data-abs="${a[x.d]}"` : ''} title="${esc(p.label)}, ${x.d}. ${esc(codeName(shown))}${c && a[x.d] ? ' (' + esc(ABS_TYPES[a[x.d]].name) + ' eingetragen)' : ''}${isManual(key, p.id, x.d) ? ' · von Hand gesetzt' : ''}"><i style="${shown ? shiftStyle(shown) : ''}">${esc(shown)}</i></td>`;
    }).join('');
    const scale = (Number(p.hoursWeek) || state.settings.fullTime) / state.settings.fullTime;
    const R = state.settings.rules;
    const bad = (R.hoursOver.on && per.diff > R.hoursOver.value * scale) || (R.hoursUnder.on && per.diff < -R.hoursUnder.value * scale);
    return `<tr><th class="name" scope="row"><b>${esc(p.label)}</b><span>${esc(qualShort(p))}</span></th>${tds}
      <td class="sum">${fmtH(per.soll)}</td><td class="sum b">${fmtH(per.hours)}</td><td class="sum b ${bad ? 'bad' : ''}">${per.diff > 0 ? '+' : ''}${fmtH(per.diff)}</td><td class="sum">${per.saldo > 0 ? '+' : ''}${fmtH(per.saldo)}</td><td class="sum b">${per.nights}</td><td class="sum">${per.freeWE}</td></tr>`;
  }).join('');
  const foot = shifts.map((sh) => {
    const cells = res.cov[sh.code].map((st, i) => {
      const short = st.short || st.shortPfk;
      const cls = short ? (state.settings.coverage.hard ? 'shortH' : 'short') : '';
      return `<td class="${cls} ${ui.sel && ui.sel.d === i + 1 ? 'selday' : ''}" title="${sh.name}: ${st.n} von ${st.need} · Fachkräfte ${st.pfk}/${st.needPfk}${st.noLead ? ' · keine Schichtleitung' : ''}">${st.n}</td>`;
    }).join('');
    return `<tr><td class="name">Besetzt ${esc(sh.name)}</td>${cells}<td colspan="6"></td></tr>`;
  }).join('');

  const legend = shifts.map((s) => `<span style="${shiftStyle(s.code)}"><b>${s.code}</b> ${esc(s.name)} ${s.start}–${s.end}</span>`).join('')
    + Object.entries(ABS_TYPES).map(([k, a]) => `<span style="${shiftStyle(k)}"><b>${k}</b> ${a.name}</span>`).join('');

  return `
  <div class="toolbar">
    <div class="month-nav">
      <button class="icon-btn" data-act="month" data-v="-1" aria-label="Vorheriger Monat">‹</button>
      <h1>${monthLabel(key)}</h1>
      <button class="icon-btn" data-act="month" data-v="1" aria-label="Nächster Monat">›</button>
    </div>
    ${status}
    <div class="row" style="margin-left:auto;gap:8px">
      <button class="btn" data-act="undo" ${ui.undo.length ? '' : 'disabled'} title="Strg + Z">↶ Rückgängig</button>
      <button class="btn" data-act="absDialog">+ Urlaub / Abwesenheit</button>
      <a class="btn" href="#neu">Vorschlag erstellen</a>
      ${plan?.status === 'released' ? `<button class="btn" data-act="unrelease">Freigabe aufheben</button>` : `<button class="btn" data-act="release">Freigeben</button>`}
      <a class="btn primary" href="#excel">Nach Excel übertragen</a>
    </div>
  </div>
  <div class="kpis">
    <div class="kpi"><div class="l">Fehler (müssen weg)</div><div class="v" style="color:${res.errors ? 'var(--red-t)' : 'var(--green-t)'}">${res.errors}</div></div>
    <div class="kpi"><div class="l">Hinweise (prüfen)</div><div class="v" style="color:var(--amber-t)">${res.warns}</div></div>
    <div class="kpi"><div class="l">Tage voll besetzt</div><div class="v">${res.fullDays} <span class="small muted">von ${D}</span></div></div>
    <div class="kpi"><div class="l">Wunschfrei erfüllt</div><div class="v">${wishOk} <span class="small muted">von ${wishT}</span></div></div>
  </div>
  <div class="plan-wrap">
    <section class="plan-main">
      <div class="plan-head">
        <div class="row" style="gap:8px">
          <input type="text" id="planSearch" placeholder="Kürzel suchen" value="${esc(ui.q)}" aria-label="Kürzel suchen" style="width:150px">
          <div class="seg" role="group" aria-label="Gruppe">
            ${[['all', 'Alle'], ['PFK', 'PFK'], ['PHK', 'PHK'], ['AZ', 'Azubi']].map(([v, l]) => `<button class="${ui.qual === v ? 'on' : ''}" data-act="qual" data-v="${v}">${l}</button>`).join('')}
          </div>
        </div>
        <div class="small muted">Feld anklicken, dann Dienst wählen – oder direkt <b>F</b>, <b>S</b>, <b>N</b>, <b>U</b>, <b>W</b> tippen, <b>Entf</b> = frei, Pfeiltasten bewegen. Punkt = von Hand gesetzt</div>
      </div>
      <div class="grid-scroll" id="gridScroll">
        <table class="plan" id="planTable">
          <thead><tr><th class="name">Kürzel</th>${head}<th class="sumh">Soll h</th><th class="sumh">Plan h</th><th class="sumh">Diff</th><th class="sumh" title="Stundensaldo am Monatsende: Startwert plus alle geplanten Monate">Saldo</th><th class="sumh" title="Nachtdienste">N</th><th class="sumh" title="Freie Wochenenden">WE frei</th></tr></thead>
          <tbody>${rows || `<tr><td colspan="${D + 7}" class="empty">Keine Person passt zum Filter.</td></tr>`}</tbody>
          <tfoot>${foot}</tfoot>
        </table>
      </div>
      <div class="legend no-print" style="padding:10px 14px;border-top:1px solid var(--line)">${legend}</div>
    </section>
    <aside class="side" id="side">${viewSide(res)}</aside>
  </div>`;
}

function viewSide(res) {
  const tabs = `<div class="seg" role="tablist">
    <button class="${ui.side === 'check' ? 'on' : ''}" data-act="side" data-v="check">Prüfung (${res.errors + res.warns})</button>
    <button class="${ui.side === 'cell' ? 'on' : ''}" data-act="side" data-v="cell">Auswahl</button>
    <button class="${ui.side === 'log' ? 'on' : ''}" data-act="side" data-v="log">Protokoll</button></div>`;
  if (ui.side === 'cell') return tabs + viewCellPanel(res);
  if (ui.side === 'log') {
    const plan = state.plans[ui.month];
    const log = (plan?.log || []).slice().reverse();
    return tabs + `<p class="small muted">Änderungen nach der Freigabe werden hier automatisch festgehalten.</p>` +
      (log.length ? `<div class="stack" style="gap:8px">${log.map((l) => `<div class="small"><span class="muted">${new Date(l.t).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })}</span><br>${esc(l.txt)}</div>`).join('')}</div>` : `<div class="empty">Noch keine Einträge.</div>`);
  }
  const list = res.issues.filter((i) => ui.issueFilter === 'all' || i.sev === ui.issueFilter);
  return tabs + `
    <div class="row" style="justify-content:space-between;margin-bottom:8px">
      <div class="seg">
        <button class="${ui.issueFilter === 'all' ? 'on' : ''}" data-act="ifilter" data-v="all">Alle</button>
        <button class="${ui.issueFilter === 'error' ? 'on' : ''}" data-act="ifilter" data-v="error">Fehler ${res.errors}</button>
        <button class="${ui.issueFilter === 'warn' ? 'on' : ''}" data-act="ifilter" data-v="warn">Hinweise ${res.warns}</button>
      </div>
    </div>
    <p class="small muted" style="margin:0 0 10px">Rot = Regel verletzt, muss vor der Freigabe weg. Gelb = bitte prüfen, darf bleiben. Eintrag antippen, um hinzuspringen.</p>
    <div class="stack" style="gap:8px">
    ${list.length ? list.slice(0, 250).map((i) => `<button class="issue ${i.sev}" data-act="goto" data-pid="${i.pid || ''}" data-d="${i.day || ''}">
        <span class="dot"></span><span><span class="t">${i.sev === 'error' ? 'Fehler' : 'Hinweis'}${i.who ? ' · ' + esc(i.who) : ''}${i.dayLabel ? ' · ' + esc(i.dayLabel) : ''}</span>
        <span class="m" style="display:block">${esc(i.msg)}</span><span class="s" style="display:block">Quelle: ${esc(i.src)}</span></span></button>`).join('')
      : `<div class="banner green">Keine Fehler oder Hinweise. Der Plan kann freigegeben werden.</div>`}
    </div>`;
}

function viewCellPanel(res) {
  if (!ui.sel) return `<div class="empty">Tippe im Plan auf ein Feld. Hier siehst du dann Details, Lösungen und wer einspringen kann.</div>`;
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
    html += `<h2>${esc(p.label)} <span class="small muted">· ${esc(qualShort(p))}</span></h2><div class="muted" style="margin:2px 0 12px">${dayTitle}</div>`;
    html += `<div class="small" style="font-weight:600;margin-bottom:6px">Dienst</div><div class="pick">
      ${shifts.map((s) => `<button style="${shiftStyle(s.code)}" class="${cur === s.code ? 'on' : ''}" data-act="set" data-v="${s.code}" title="Taste ${s.code}">${s.code} ${esc(s.name)}</button>`).join('')}
      <button class="${!cur ? 'on' : ''}" data-act="set" data-v="" title="Taste Entf">frei</button></div>
      ${isManual(key, pid, d) ? '<div class="row small muted" style="margin-top:6px;gap:8px">Von Hand gesetzt, bleibt bei einem neuen Vorschlag. <button class="btn small" data-act="unfix">Lösen</button></div>' : ''}`;
    html += `<div class="small" style="font-weight:600;margin:12px 0 6px">Abwesenheit / Wunsch</div><div class="pick">
      ${Object.entries(ABS_TYPES).map(([k, a]) => `<button style="${shiftStyle(k)}" class="${at === k ? 'on' : ''}" data-act="abs" data-v="${k}" title="${a.name}">${k}</button>`).join('')}</div>
      <div class="small muted" style="margin-top:4px">${Object.entries(ABS_TYPES).map(([k, a]) => `${k} = ${a.name}`).join(' · ')}</div>`;
    const mine = res.issues.filter((i) => i.pid === pid && (i.day === d || !i.day));
    if (mine.length) html += `<div class="stack" style="gap:6px;margin-top:14px">${mine.map((i) => `<div class="issue ${i.sev}"><span class="dot"></span><span><span class="m" style="display:block">${esc(i.msg)}</span><span class="s" style="display:block">${i.day ? 'Dieser Tag' : 'Ganzer Monat'} · ${esc(i.src)}</span></span></div>`).join('')}</div>`;
    const cellErr = res.issues.some((i) => i.pid === pid && i.day === d && i.sev === 'error');
    if (cur && cellErr) {
      const cands = candidates(state, key, d, cur, pid).filter((c) => c.status !== 'bad').slice(0, 5);
      html += `<h3 style="margin:16px 0 8px">Lösung: Dienst an jemand anderen geben</h3>` +
        (cands.length ? `<div class="stack" style="gap:6px">${cands.map((c) => candRow(c, d, cur, pid)).join('')}</div>` : `<div class="empty">Niemand kann diesen Dienst ohne neuen Fehler übernehmen. Alternativ: Dienst entfernen (frei).</div>`);
    }
  } else {
    html += `<h2>${dayTitle}</h2>`;
  }
  // Besetzung des Tages
  html += `<h3 style="margin:16px 0 8px">Besetzung am ${d}.</h3><div class="stack" style="gap:6px">` + shifts.map((s) => {
    const st = res.cov[s.code][d - 1];
    const short = st.short || st.shortPfk;
    return `<div class="row" style="gap:8px">${codeChip(s.code)}<span style="flex:1">${st.n} von ${st.need} · Fachkräfte ${st.pfk}/${st.needPfk}${st.noLead ? ' · <b>keine SL</b>' : ''}</span>${short ? '<span class="chip amber">Lücke</span>' : '<span class="chip green">ok</span>'}</div>`;
  }).join('') + `</div>`;
  shifts.forEach((s) => {
    const st = res.cov[s.code][d - 1];
    if (!(st.short || st.shortPfk)) return;
    const cands = candidates(state, key, d, s.code).slice(0, 7);
    html += `<h3 style="margin:16px 0 8px">Wer kann ${esc(s.name)} am ${d}. übernehmen?</h3>` +
      (cands.length ? `<div class="stack" style="gap:6px">${cands.map((c) => candRow(c, d, s.code, null)).join('')}</div>` : `<div class="empty">Niemand ist an diesem Tag frei.</div>`);
  });
  return html;
}

function candRow(c, d, code, fromPid) {
  const label = { ok: 'Passt', warn: 'Möglich, mit Hinweis', bad: 'Nicht erlaubt' }[c.status];
  return `<div class="cand ${c.status}"><b>${esc(c.person.label)}</b><div style="flex:1;min-width:0"><div class="st ${c.status}">${label}</div><div class="small muted">${esc(c.reason)} · danach ${c.diffAfter > 0 ? '+' : ''}${fmtH(c.diffAfter)} h</div></div>
    ${c.status !== 'bad' ? `<button class="btn small ${c.status === 'ok' ? 'primary' : ''}" data-act="assign" data-pid="${c.person.id}" data-d="${d}" data-v="${code}" data-from="${fromPid || ''}">${fromPid ? 'Tauschen' : 'Einteilen'}</button>` : ''}</div>`;
}

function afterPlanRender(pos) {
  if (pos && pos.month === ui.month) { const g = $('#gridScroll'); g.scrollLeft = pos.left; g.scrollTop = pos.top; }
  ui.shownMonth = ui.month;
  const s = $('#planSearch');
  if (s) s.addEventListener('input', () => { ui.q = s.value; const pos = s.selectionStart; render(); const n = $('#planSearch'); n.focus(); n.setSelectionRange(pos, pos); });
  const sel = document.querySelector('td.c.sel');
  if (sel && ui.scrollToSel) { sel.scrollIntoView({ block: 'nearest', inline: 'nearest' }); ui.scrollToSel = false; }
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
  const step = (n, title, sub, st, href) => `<li class="${st === 'cur' ? 'cur' : ''}"><a href="${href}"><span class="num ${st === 'done' ? 'done' : st === 'todo' ? 'todo' : ''}">${st === 'done' ? '✓' : n}</span><span><b style="display:block;font-size:14px">${title}</b><span class="small muted">${sub}</span></span></a></li>`;
  const counted = people.filter((p) => p.qual !== 'AZ');
  let bars = '';
  if (res) {
    const max = Math.max(1, ...people.map((p) => res.per[p.id].nights));
    bars = `<div class="bars">${people.map((p) => `<div class="${(Number(p.hoursWeek) || 0) < state.settings.fullTime ? 'tz' : ''}" style="height:${Math.max(2, res.per[p.id].nights / max * 116)}px" title="${esc(p.label)}: ${res.per[p.id].nights} Nächte"></div>`).join('')}</div>
      <div class="barl">${people.map((p) => `<span title="${esc(p.label)}">${esc(p.label)}</span>`).join('')}</div>`;
  }
  return `
  <div class="wiz">
    <aside class="wiz-steps card">
      <div class="small muted" style="font-weight:600">NEUER MONAT</div>
      <div class="month-nav" style="margin:6px 0 14px;justify-content:space-between">
        <button class="icon-btn" data-act="month" data-v="-1" aria-label="Vorheriger Monat">‹</button>
        <h1 style="min-width:0;font-size:20px">${monthLabel(key)}</h1>
        <button class="icon-btn" data-act="month" data-v="1" aria-label="Nächster Monat">›</button>
      </div>
      <ol>
        ${step(1, 'Mitarbeitende', `${people.length} aktiv`, people.length ? 'done' : 'todo', '#team')}
        ${step(2, 'Urlaub & Wünsche', `${absInMonth.length} Einträge in diesem Monat`, absInMonth.length ? 'done' : 'todo', '#plan')}
        ${step(3, 'Regeln & Besetzung', state.settings.dvSource ? esc(state.settings.dvSource) : 'Beispielwerte – bitte prüfen', state.settings.dvSource ? 'done' : 'todo', '#regeln')}
        ${step(4, 'Vorschlag erstellen', hasEntries ? 'Plan vorhanden' : 'Du bist hier', 'cur', '#neu')}
        ${step(5, 'Prüfen & anpassen', res ? `${res.errors} Fehler · ${res.warns} Hinweise` : 'Fehler und Hinweise abarbeiten', res && !res.errors ? 'done' : 'todo', '#plan')}
        ${step(6, 'Nach Excel übertragen', 'Kopieren oder .xlsx', 'todo', '#excel')}
      </ol>
    </aside>
    <div class="wiz-main">
      <section class="card" style="flex:1 1 460px;min-width:0">
        <div class="small muted" style="font-weight:600">SCHRITT 4</div>
        <h2 style="font-size:22px;margin:4px 0 8px">Plan-Vorschlag erstellen lassen</h2>
        <p class="muted" style="line-height:1.55;margin:0 0 16px">Die App verteilt alle Dienste nach euren Regeln. Der Vorschlag ist nur ein Entwurf: Du prüfst und änderst ihn danach im Monatsplan. Urlaub und Wünsche vorher eintragen.</p>
        <div class="kpis" style="margin:0 0 16px">
          <div class="kpi"><div class="v">${people.length}</div><div class="l">Mitarbeitende (${counted.length} zählen zur Besetzung)</div></div>
          <div class="kpi"><div class="v">${absInMonth.filter((a) => a.type !== 'W').length}</div><div class="l">Abwesenheiten</div></div>
          <div class="kpi"><div class="v">${absInMonth.filter((a) => a.type === 'W').length}</div><div class="l">Wunschfrei</div></div>
        </div>
        <h3 style="margin-bottom:6px">Worauf soll der Vorschlag achten?</h3>
        <label class="check"><input type="checkbox" data-s="gen.fairNights" ${g.fairNights ? 'checked' : ''}><span><b>Nachtdienste gerecht verteilen</b><br><span class="small muted">nach Stellenanteil, Präferenz und den letzten 2 Monaten</span></span></label>
        <label class="check"><input type="checkbox" data-s="gen.wishes" ${g.wishes ? 'checked' : ''}><span><b>Wunschfrei immer einhalten</b><br><span class="small muted">sonst nur, wenn die Besetzung es zulässt</span></span></label>
        <label class="check"><input type="checkbox" data-s="gen.weekends" ${g.weekends ? 'checked' : ''}><span><b>Freie Wochenenden am Stück (Sa + So)</b><br><span class="small muted">laut Regel mindestens ${state.settings.rules.minFreeWeekends.value} pro Monat</span></span></label>
        <label class="check"><input type="checkbox" data-s="gen.keep" ${g.keep ? 'checked' : ''}><span><b>Von Hand gesetzte Dienste behalten</b><br><span class="small muted">alles andere wird neu verteilt</span></span></label>
        <div style="margin:12px 0 18px"><div style="font-weight:600;margin-bottom:6px">Nachtdienste am Stück</div>
          <div class="seg">${[2, 3].map((n) => `<button class="${Number(g.nightBlock) === n ? 'on' : ''}" data-act="nightBlock" data-v="${n}">${n === 2 ? '2' : '2 bis 3'}</button>`).join('')}</div></div>
        <div class="row"><button class="btn primary" data-act="generate" style="padding:12px 22px">Vorschlag erstellen</button>
          ${hasEntries ? `<button class="btn" data-act="clearPlan">Plan leeren</button>` : ''}</div>
      </section>
      <section class="card" style="flex:1 1 340px;min-width:0">
        ${res ? `
        <div class="row" style="gap:8px"><span style="width:10px;height:10px;border-radius:50%;background:${res.errors ? 'var(--red)' : 'var(--green)'}"></span><h2>Aktueller Stand</h2></div>
        <p class="small muted" style="margin:4px 0 14px">${monthLabel(key)}${plan.genAt ? ' · Vorschlag vom ' + new Date(plan.genAt).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) : ''}</p>
        <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-bottom:18px">
          <div class="kpi" style="background:${res.errors ? 'var(--red-l)' : 'var(--green-l)'};border:0"><div class="v">${res.errors}</div><div class="l">Fehler</div></div>
          <div class="kpi" style="background:var(--amber-l);border:0"><div class="v">${res.warns}</div><div class="l">Hinweise</div></div>
          <div class="kpi" style="background:var(--bg);border:0"><div class="v">${res.fullDays}/${monthDays(key).length}</div><div class="l">Tage voll besetzt</div></div>
        </div>
        <div style="font-weight:600">Nächte pro Person</div>
        <div class="small muted" style="margin:2px 0 10px">dunkel = Vollzeit, hell = Teilzeit</div>
        ${bars}
        <a class="btn primary" href="#plan" style="width:100%;margin-top:18px">Im Monatsplan prüfen</a>`
        : `<h2>Noch kein Plan für ${monthLabel(key)}</h2><p class="muted" style="line-height:1.5">Erstelle einen Vorschlag oder trage die Dienste im Monatsplan selbst ein.</p><a class="btn" href="#plan">Von Hand planen</a>`}
      </section>
    </div>
  </div>`;
}

// ---------------- Mitarbeitende ----------------
function viewTeam() {
  const all = activePeople(state);
  const archived = state.people.filter((p) => !all.includes(p));
  let list = all;
  if (ui.teamQ) list = list.filter((p) => p.label.toLowerCase().includes(ui.teamQ.toLowerCase()));
  if (!ui.teamSel || !personById(ui.teamSel)) ui.teamSel = all[0]?.id || null;
  const cnt = (q) => all.filter((p) => p.qual === q).length;
  const items = list.map((p) => `<div class="row" style="gap:2px;flex-wrap:nowrap">
      <button class="pitem ${p.id === ui.teamSel ? 'on' : ''}" data-act="teamSel" data-v="${p.id}"><span class="av">${esc(p.label)}</span><span class="tx"><div>${esc(QUALS[p.qual] || p.qual)}${p.lead ? ' · SL' : ''}</div><span>${String(p.hoursWeek).replace('.', ',')} h · Nacht ${({ none: 'keine', few: 'wenig', normal: 'normal', many: 'gern' })[p.nightPref || 'normal']}</span></span></button>
      <span class="mv"><button data-act="move" data-v="${p.id}" data-dir="-1" aria-label="${esc(p.label)} nach oben">▲</button><button data-act="move" data-v="${p.id}" data-dir="1" aria-label="${esc(p.label)} nach unten">▼</button></span></div>`).join('');
  return `<div class="team-wrap">
    <aside class="team-list card">
      <label class="field">Kürzel suchen<input type="text" id="teamSearch" value="${esc(ui.teamQ)}" placeholder="z. B. P12 oder Herr Hu"></label>
      <div class="small muted" style="margin-top:8px">${all.length} aktiv · PFK ${cnt('PFK')} · PHK ${cnt('PHK')} · Azubi ${cnt('AZ')}</div>
      <div class="plist">${items || '<div class="empty">Noch niemand angelegt.</div>'}</div>
      <button class="btn primary" data-act="addPerson" style="width:100%">+ Person anlegen</button>
      <p class="small muted" style="margin:10px 0 0">Mit ▲▼ die Reihenfolge so sortieren wie in eurer Excel-Liste.</p>
      ${archived.length ? `<details style="margin-top:10px"><summary class="small">Ausgeschieden (${archived.length})</summary>${archived.map((p) => `<div class="row small" style="margin-top:6px">${esc(p.label)} · bis ${dateDe(p.until)} <button class="btn small" data-act="unarchive" data-v="${p.id}">Wiederherstellen</button></div>`).join('')}</details>` : ''}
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
  const absRows = myAbs.map((a) => {
    const f = new Date(a.from + 'T12:00:00').toLocaleDateString('de-DE'), t = new Date(a.to + 'T12:00:00').toLocaleDateString('de-DE');
    return `<div class="abs-row">${codeChip(a.type)}<span style="flex:1">${a.from === a.to ? f : f + ' – ' + t} · ${ABS_TYPES[a.type].name}</span><button class="btn small danger" data-act="delAbs" data-v="${a.id}" aria-label="Eintrag löschen">Löschen</button></div>`;
  }).join('');
  return `
  <div class="row" style="margin-bottom:14px">
    <span class="logo" style="width:auto;min-width:54px;height:54px;padding:0 10px;border-radius:14px;font-size:17px">${esc(p.label || '?')}</span>
    <div><h1>${esc(p.label || 'Ohne Kürzel')}</h1><div class="muted">${esc(QUALS[p.qual])}${p.lead ? ' · Schichtleitung' : ''}${p.pa ? ' · Praxisanleitung' : ''} · ${String(p.hoursWeek).replace('.', ',')} h/Woche</div></div>
    <div class="row" style="margin-left:auto;gap:8px"><button class="btn" data-act="archive" data-v="${p.id}">Austritt eintragen</button><button class="btn danger" data-act="delPerson" data-v="${p.id}">Löschen</button></div>
  </div>
  <div class="banner green" style="margin-bottom:14px">Kein voller Name in der App: nur ein Kürzel. Wer dahintersteht, weißt nur du. Gründe für Abwesenheiten oder Einschränkungen werden nie gespeichert.</div>
  <div class="grid2">
    <section class="card stack">
      <h2>Kürzel & Vertrag</h2>
      <label class="field">Kürzel im Plan und in Excel (max. 8 Zeichen)<input type="text" maxlength="8" data-p="label" value="${esc(p.label)}"></label>
      ${dup ? '<div class="banner amber">Dieses Kürzel gibt es schon. Bitte eindeutig wählen.</div>' : ''}
      <div class="row" style="align-items:flex-end">
        <label class="field" style="flex:1">Qualifikation<select data-p="qual">${Object.entries(QUALS).map(([k, v]) => `<option value="${k}" ${p.qual === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
        <label class="field" style="width:120px">Stunden/Woche<input type="number" step="0.1" min="0" max="48" data-p="hoursWeek" value="${p.hoursWeek}"></label>
      </div>
      <label class="check"><input type="checkbox" data-p="lead" ${p.lead ? 'checked' : ''}>Kann Schichtleitung übernehmen</label>
      <label class="check"><input type="checkbox" data-p="pa" ${p.pa ? 'checked' : ''}>Praxisanleitung</label>
      <div class="row" style="align-items:flex-end">
        <label class="field" style="flex:1">Auf der Station ab<input type="date" data-p="from" value="${p.from}"></label>
        <label class="field" style="flex:1">bis einschließlich<input type="date" data-p="until" value="${p.until}"></label>
      </div>
      <p class="small muted" style="margin:0">Leer = ohne Begrenzung. Frühere Pläne bleiben nach dem Austritt unverändert.</p>
      <div class="row" style="align-items:flex-end">
        <label class="field" style="flex:1">Stundensaldo<input type="number" step="0.1" data-p="saldoStart" value="${p.saldoStart ?? ''}" placeholder="0"></label>
        <label class="field" style="flex:1">zu Beginn von (JJJJ-MM)<input type="month" pattern="\\d{4}-\\d{2}" data-p="saldoFrom" value="${p.saldoFrom || ''}"></label>
      </div>
      <p class="small muted" style="margin:0">Startwert, z. B. aus dem Firmensystem. Danach rechnet die App über alle fertig geplanten Monate weiter. Fehlende Monate zählen nicht mit.</p>
      <div class="row small muted" style="gap:16px;border-top:1px solid var(--line);padding-top:10px">
        <span>${monthLabel(key)}: <b style="color:var(--ink)">${per.nights}</b> Nächte</span><span><b style="color:var(--ink)">${per.freeWE}</b> freie Wochenenden</span><span><b style="color:var(--ink)">${per.diff > 0 ? '+' : ''}${fmtH(per.diff)} h</b> zum Soll</span><span>Saldo <b style="color:var(--ink)">${per.saldo > 0 ? '+' : ''}${fmtH(per.saldo)} h</b></span></div>
    </section>
    <section class="card stack">
      <h2>Nachtdienste</h2>
      <div><div class="small" style="font-weight:600;margin-bottom:6px">Wie oft?</div>
        <div class="seg">${[['none', 'Keine'], ['few', 'Wenig'], ['normal', 'Normal'], ['many', 'Gern']].map(([v, l]) => `<button class="${pref === v ? 'on' : ''}" data-act="pset" data-f="nightPref" data-v="${v}">${l}</button>`).join('')}</div></div>
      <div class="row">
        <label class="field" style="flex:1">Pro Monat mind.<input type="number" min="0" max="15" data-p="nightMin" value="${p.nightMin ?? ''}" placeholder="–"></label>
        <label class="field" style="flex:1">Pro Monat max.<input type="number" min="0" max="15" data-p="nightMax" value="${p.nightMax ?? ''}" placeholder="–"></label>
        <label class="field" style="flex:1">Am Stück max.<input type="number" min="1" max="7" data-p="nightMaxConsec" value="${p.nightMaxConsec ?? ''}" placeholder="${state.settings.rules.maxNightsConsec.value}"></label>
      </div>
      <p class="small muted" style="margin:0">Leer = es gelten die allgemeinen Regeln. Eine strengere persönliche Grenze gilt vor der Dienstvereinbarung.</p>
    </section>
    <section class="card stack">
      <h2>Dienste & feste freie Tage</h2>
      <div><div class="small" style="font-weight:600;margin-bottom:6px">Darf eingeteilt werden für</div>
        <div class="row" style="gap:8px">${shifts.map((s) => `<button class="togg ${p.allowed?.[s.code] === false ? 'off' : ''}" style="${shiftStyle(s.code)}" data-act="allowed" data-v="${s.code}" aria-pressed="${p.allowed?.[s.code] !== false}">${p.allowed?.[s.code] === false ? '' : '✓ '}${esc(s.name)}</button>`).join('')}</div></div>
      <div><div class="small" style="font-weight:600;margin-bottom:6px">Immer frei an</div>
        <div class="wdpick">${WD.map((w, i) => `<button class="${(p.fixedOff || []).includes(i) ? 'on' : ''}" data-act="fixedOff" data-v="${i}" aria-pressed="${(p.fixedOff || []).includes(i)}">${w}</button>`).join('')}</div></div>
      <h3 style="margin-top:6px">Einschränkungen</h3>
      <div class="row" style="gap:6px">${Object.entries(RESTRICTIONS).map(([k, v]) => `<button class="rchip ${p.restrictions.includes(k) ? 'on' : ''}" data-act="restr" data-v="${k}" aria-pressed="${p.restrictions.includes(k)}">${v}</button>`).join('')}</div>
      <p class="small muted" style="margin:0">Nur die Wirkung wird gespeichert, nie der Grund.</p>
    </section>
    <section class="card stack">
      <div class="row" style="justify-content:space-between"><h2>Urlaub & Abwesenheit</h2></div>
      <div class="row" style="align-items:flex-end">
        <label class="field" style="width:130px">Urlaubstage ${year}<input type="number" min="0" max="60" data-p="vacationDays" value="${vac}"></label>
        <div class="small muted" style="flex:1">${uDays} verplant · <b style="color:var(--ink)">${vac - uDays} offen</b><div style="height:8px;border-radius:99px;background:var(--we);margin-top:6px;overflow:hidden"><div style="height:100%;width:${vac ? Math.min(100, uDays / vac * 100) : 0}%;background:#3FA36B"></div></div></div>
      </div>
      <div class="row" style="align-items:flex-end;gap:8px">
        <label class="field">Art<select id="absType">${Object.entries(ABS_TYPES).map(([k, a]) => `<option value="${k}">${a.name}</option>`).join('')}</select></label>
        <label class="field">von<input type="date" id="absFrom" value="${key}-01"></label>
        <label class="field">bis<input type="date" id="absTo" value="${key}-01"></label>
        <button class="btn" data-act="addAbs" data-v="${p.id}">+ Eintragen</button>
      </div>
      <div class="stack" style="gap:6px">${absRows || '<div class="empty">Keine Einträge.</div>'}</div>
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
    return `<tr><td>${codeChip(s.code)}</td><td><input type="text" data-shift="${i}.name" value="${esc(s.name)}"></td><td><input type="time" data-shift="${i}.start" value="${s.start}"></td><td><input type="time" data-shift="${i}.end" value="${s.end}"></td><td><input type="number" min="0" max="120" data-shift="${i}.pause" value="${s.pause}"></td><td><b>${fmtH(h)} h</b>${warn ? `<div class="small" style="color:var(--red-t)">${warn}</div>` : ''}</td></tr>`;
  }).join('');
  return `<h1>Regeln & Besetzung</h1>
  <p class="muted" style="margin:4px 0 16px">Danach prüft die App jeden Plan, und danach richtet sich der Vorschlag. Gesetz und Tarif sind fest eingebaut, eure Dienstvereinbarung stellst du hier ein.</p>
  <div class="grid2" style="align-items:start">
    <section class="card">
      <h2>Eure Dienstvereinbarung</h2>
      <p class="small muted" style="margin:6px 0 10px"><b style="color:var(--red-t)">Muss</b> = roter Fehler, blockiert die Freigabe. <b style="color:var(--amber-t)">Soll</b> = gelber Hinweis.</p>
      <label class="field" style="margin-bottom:6px">Quelle / Stand (z. B. „DV Dienstplanung vom 01.01.2027“)<input type="text" data-s="dvSource" value="${esc(S.dvSource)}" placeholder="noch Beispielwerte"></label>
      ${rules}
      <label class="check" style="margin-top:10px"><input type="checkbox" data-s="tariffHolidays" ${S.tariffHolidays ? 'checked' : ''}><span><b>Soll bei Samstagsfeiertagen und am 24./31.12. senken</b><br><span class="small muted">TVöD-K § 6.1 Abs. 2 und § 6 Abs. 3. Am 24. und 31.12. nur, wer dort frei hat. Bitte mit eurer Personalabteilung abgleichen.</span></span></label>
    </section>
    <div class="stack" style="gap:16px">
      <section class="card">
        <h2>Mindestbesetzung pro Dienst</h2>
        <p class="small muted" style="margin:4px 0 10px">Anzahl Personen gesamt und davon Fachkräfte (PFK). „Wochenende“ gilt auch für Feiertage.</p>
        <div style="overflow-x:auto"><table class="simple"><thead><tr><th></th>${S.shifts.map((s) => `<th colspan="2">${codeChip(s.code)} ${esc(s.name)}<div class="small muted" style="font-weight:400">gesamt · davon PFK</div></th>`).join('')}</tr></thead>
        <tbody>${covRow('weekday', 'Mo–Fr')}${covRow('weekend', 'Sa, So, Feiertag')}</tbody></table></div>
        <div class="row" style="margin-top:10px;gap:6px 16px">
          <span class="small" style="font-weight:600">Unterbesetzung ist</span>
          <div class="seg must"><button class="m ${C.hard ? 'on' : ''}" data-act="covHard" data-v="1">Muss</button><button class="s ${!C.hard ? 'on' : ''}" data-act="covHard" data-v="0">Soll</button></div>
        </div>
        <label class="check"><input type="checkbox" data-s="coverage.needLead" ${C.needLead ? 'checked' : ''}>Jeder Dienst braucht eine Schichtleitung (Hinweis)</label>
        <label class="check"><input type="checkbox" data-s="coverage.azubiNotCounted" ${C.azubiNotCounted ? 'checked' : ''}>Azubis zählen nicht zur Besetzung</label>
      </section>
      <section class="card">
        <h2>Dienste & Zeiten</h2>
        <div style="overflow-x:auto"><table class="simple"><thead><tr><th></th><th>Name</th><th>Beginn</th><th>Ende</th><th>Pause (min)</th><th>Arbeitszeit</th></tr></thead><tbody>${shiftRows}</tbody></table></div>
      </section>
      <section class="card">
        <div class="row" style="gap:8px;margin-bottom:10px"><h2>Gesetz & Tarif</h2><span class="chip">fest eingebaut, immer Muss</span></div>
        <div class="grid2" style="grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:8px">
          <div class="lock"><b>Mind. ${S.minRest} h Ruhe zwischen zwei Diensten</b><span class="small muted">Arbeitszeitgesetz § 5 · Jugendliche 12 h</span></div>
          <div class="lock"><b>Kein Früh nach Spät oder Nacht</b><span class="small muted">folgt aus der Ruhezeit</span></div>
          <div class="lock"><b>Höchstens 10 h Arbeit pro Dienst</b><span class="small muted">Arbeitszeitgesetz § 3 · bei „Dienste & Zeiten“ geprüft</span></div>
          <div class="lock"><b>Mind. 15 freie Sonntage im Jahr</b><span class="small muted">Arbeitszeitgesetz § 11 · Hochrechnung</span></div>
          <div class="lock"><b>Einschränkungen je Person</b><span class="small muted">z. B. keine Dienste nach 20 Uhr, Jugendschutz</span></div>
        </div>
        <p class="small muted" style="margin:10px 0 0">Keine Rechtsberatung. Grenzfälle (z. B. Zusatzurlaub, Zuschläge) bitte mit der Personalabteilung klären.</p>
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
  const prev = rows.slice(0, 8).map((r, i) => `<tr><th>${i + 2}</th><td class="nm">${o.label ? esc(r.p.label) : 'Name ' + (i + 1)}</td>${r.mapped.slice(0, 10).map((v, k) => `<td style="${o.colors ? shiftStyle(r.codes[k]) : ''};outline:none">${esc(v)}</td>`).join('')}<td style="color:#888">…</td></tr>`).join('');
  const mapCodes = [...S.shifts.map((s) => s.code), ...Object.keys(ABS_TYPES), ''];
  const way = ui.xlWay;
  return `<div class="row" style="margin-bottom:16px">
    <div class="month-nav"><button class="icon-btn" data-act="month" data-v="-1" aria-label="Vorheriger Monat">‹</button><h1>Nach Excel: ${monthLabel(key)}</h1><button class="icon-btn" data-act="month" data-v="1" aria-label="Nächster Monat">›</button></div>
    ${res.errors ? `<span class="chip red">${res.errors} Fehler offen</span>` : `<span class="chip green">geprüft · 0 Fehler</span>`}
  </div>
  <div class="grid2" style="grid-template-columns:minmax(300px,440px) minmax(0,1fr);align-items:start">
    <section class="card stack">
      <h2>Wie willst du übertragen?</h2>
      ${[['copy', 'Kopieren und in eure Excel einfügen', 'Eure Datei und ihre Formatierung bleiben, wie sie sind. Empfohlen.'], ['xlsx', 'Neue Excel-Datei herunterladen', '.xlsx mit Farben, Stunden und Besetzung'], ['print', 'Drucken / PDF', 'zum Abgleichen oder Aushängen']].map(([v, t, d]) => `<label class="option ${way === v ? 'on' : ''}"><input type="radio" name="xlway" value="${v}" data-act="xlWay" ${way === v ? 'checked' : ''}><span><b style="display:block">${t}</b><span class="small muted">${d}</span></span></label>`).join('')}
      <h3 style="margin-top:6px">Was soll mit?</h3>
      <label class="check"><input type="checkbox" data-s="excelOpts.label" ${o.label ? 'checked' : ''}>Spalte mit Kürzeln (P01, Herr Hu …)</label>
      <label class="check"><input type="checkbox" data-s="excelOpts.hours" ${o.hours ? 'checked' : ''}>Stunden (Soll, Plan, Differenz)</label>
      <label class="check"><input type="checkbox" data-s="excelOpts.colors" ${o.colors ? 'checked' : ''}>Farben (nur .xlsx)</label>
      <p class="small muted" style="margin:0">Ohne Kürzel-Spalte bleiben die Namen in eurer Excel stehen. Dafür muss die Reihenfolge gleich sein. Sortieren kannst du unter <a href="#team">Mitarbeitende</a> mit ▲▼.</p>
      <h3 style="margin-top:6px">Eure Kürzel in Excel</h3>
      <div class="map">${mapCodes.map((c) => `<label>${c ? codeChip(c) : '<span class="code" style="background:var(--we)">frei</span>'} →<input type="text" maxlength="6" data-xmap="${c}" value="${esc(S.excelMap[c] ?? c)}" aria-label="Excel-Kürzel für ${esc(codeName(c))}"></label>`).join('')}</div>
      <p class="small muted" style="margin:0">Wird für jeden Monat gemerkt.</p>
    </section>
    <section class="card stack">
      <div class="row" style="justify-content:space-between"><h2>So landet es in Excel</h2><span class="small muted">Vorschau · 8 von ${rows.length} Zeilen · 10 von ${days.length} Tagen</span></div>
      <div class="xl"><table><thead><tr><th></th>${letters.slice(0, 12).map((l) => `<th>${l}</th>`).join('')}</tr></thead>
        <tbody><tr><th>1</th><td class="nm" style="font-style:normal;font-weight:700;color:#000">Name</td>${prevDays.map((x) => `<td style="font-weight:700">${x.d}</td>`).join('')}<td style="color:#888">…</td></tr>${prev}</tbody></table></div>
      ${o.label ? '' : '<p class="small muted" style="margin:0">Grau kursiv = steht schon in eurer Excel und wird nicht überschrieben.</p>'}
      ${way === 'copy' ? `<div class="steps">
        <div class="step"><span class="num">1</span><span>Hier auf <b>Dienste kopieren</b> tippen</span></div>
        <div class="step"><span class="num">2</span><span>In eurer Excel die Zelle ${o.label ? 'links neben der ersten Person' : 'der ersten Person am 1.'} anklicken</span></div>
        <div class="step"><span class="num">3</span><span><b>Strg + V</b> drücken, fertig</span></div></div>
        <div class="row"><button class="btn primary" data-act="copyTsv" style="padding:12px 22px">Dienste kopieren (${rows.length} × ${days.length})</button></div>`
      : way === 'xlsx' ? `<div class="row"><button class="btn primary" data-act="xlsx" style="padding:12px 22px">Als .xlsx herunterladen</button></div>`
      : `<div class="row"><button class="btn primary" data-act="print" style="padding:12px 22px">Druckansicht öffnen</button></div><p class="small muted" style="margin:0">Im Druckfenster kannst du auch „Als PDF speichern“ wählen. Querformat A3 passt am besten.</p>`}
    </section>
  </div>`;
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
      if (r <= 2) { st.font.bold = true; if (c >= 1 && c <= D && days[c - 1].freeDay) st.fill = { fgColor: { rgb: 'EEF1F5' } }; }
      const pr = r - 3;
      if (pr >= 0 && pr < rows.length && c >= 1 && c <= D && o.colors) {
        const code = rows[pr].codes[c - 1];
        const sh = S.shifts.find((s) => s.code === code);
        const ab = ABS_TYPES[code];
        if (sh) { st.fill = { fgColor: { rgb: hex(sh.bg) } }; st.font.color = { rgb: hex(sh.fg) }; st.font.bold = true; }
        else if (ab && !ab.dashed) { st.fill = { fgColor: { rgb: hex(ab.bg) } }; st.font.color = { rgb: hex(ab.fg) }; }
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
  <div class="grid2" style="margin-top:16px;align-items:start">
    <section class="card stack">
      <h2>Datensicherung</h2>
      <div class="banner blue">Alle Daten liegen nur in diesem Browser auf diesem Gerät. Wenn du die Browserdaten löschst, sind sie weg. Speichere deshalb regelmäßig eine Sicherungsdatei, am besten nach jeder Planung.</div>
      <div class="small muted">Letzte Sicherung: <b style="color:var(--ink)">${last ? new Date(last).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }) : 'noch nie'}</b></div>
      <div class="row"><button class="btn primary" data-act="backup">Sicherung herunterladen</button><button class="btn" data-act="import">Sicherung laden</button></div>
      <p class="small muted" style="margin:0">Mit der Sicherungsdatei kannst du die Daten auch auf ein anderes Gerät übertragen. Die Datei enthält nur Kürzel, keine Namen. Bewahre sie trotzdem sorgfältig auf.</p>
    </section>
    <section class="card stack">
      <h2>Automatische Zwischenstände</h2>
      <p class="small muted" style="margin:0">Vor der ersten Änderung eines Tages hebt die App den alten Stand auf, die letzten 7 bleiben. Sie liegen im selben Browser und ersetzen keine Sicherungsdatei.</p>
      ${autoList()}
    </section>
    <section class="card stack">
      <h2>Einstellungen</h2>
      <label class="field">Name der Station (erscheint im Ausdruck und in Excel)<input type="text" data-s="station" value="${esc(S.station)}"></label>
      <div><div class="small" style="font-weight:600;margin-bottom:6px">Kürzel für neue Personen</div>
        <div class="seg"><button class="${S.autoLabel !== false ? 'on' : ''}" data-act="autoLabel" data-v="1">Automatisch P01, P02 …</button><button class="${S.autoLabel === false ? 'on' : ''}" data-act="autoLabel" data-v="0">Selbst eingeben</button></div></div>
      <label class="field">Vollzeit-Wochenstunden<input type="number" step="0.1" data-s="fullTime" value="${S.fullTime}" style="width:120px"></label>
    </section>
    <section class="card stack">
      <h2>Ausprobieren & Zurücksetzen</h2>
      <div class="row"><button class="btn" data-act="demo">Beispieldaten laden</button><button class="btn danger" data-act="reset">Alle Daten löschen</button></div>
      <p class="small muted" style="margin:0">Beide Aktionen ersetzen die aktuellen Daten. Vorher eine Sicherung speichern.</p>
    </section>
    <section class="card stack">
      <h2>Datenschutz</h2>
      <p class="small" style="margin:0;line-height:1.6">Die App speichert nur Kürzel, Dienste und neutrale Abwesenheiten. Keine Diagnosen, keine Gründe, keine Klarnamen. Es werden keine Daten ins Internet übertragen. Auch Kürzel gelten rechtlich als personenbezogen, wenn sie einer Person zugeordnet werden können. Den Einsatz für echte Dienstpläne bitte mit Datenschutzbeauftragtem und Personalrat bzw. Betriebsrat abstimmen.</p>
      <p class="small muted" style="margin:0">Dienstplaner · Version 1.1 · Feiertage: Sachsen</p>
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
    if (btn && btn.value === 'ok') {
      const r = onSubmit(new FormData(f));
      if (r === false) { e.preventDefault(); return; }
    }
  });
}
function confirmDialog(title, text, okLabel, fn, danger) {
  openDialog(`<h2 style="margin-bottom:8px">${title}</h2><p class="muted" style="line-height:1.5">${text}</p>
    <div class="row" style="justify-content:flex-end;margin-top:18px"><button class="btn" value="cancel">Abbrechen</button><button class="btn ${danger ? 'danger' : 'primary'}" value="ok">${okLabel}</button></div>`, () => { fn(); });
}

function absDialog() {
  const key = ui.month;
  const people = activePeople(state, key);
  const pre = ui.sel?.pid || people[0]?.id;
  const d0 = ui.sel?.d ? `${key}-${String(ui.sel.d).padStart(2, '0')}` : `${key}-01`;
  openDialog(`<h2 style="margin-bottom:12px">Urlaub / Abwesenheit eintragen</h2>
    <div class="stack">
      <label class="field">Person<select name="pid">${people.map((p) => `<option value="${p.id}" ${p.id === pre ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}</select></label>
      <label class="field">Art<select name="type">${Object.entries(ABS_TYPES).map(([k, a]) => `<option value="${k}">${a.name}</option>`).join('')}</select></label>
      <div class="row"><label class="field" style="flex:1">von<input type="date" name="from" value="${d0}" required></label><label class="field" style="flex:1">bis<input type="date" name="to" value="${d0}" required></label></div>
      <p class="small muted" style="margin:0">Keine Gründe eintragen. „Abwesend“ steht neutral für Krankheit, Kind krank usw.</p>
    </div>
    <div class="row" style="justify-content:flex-end;margin-top:18px"><button class="btn" value="cancel">Abbrechen</button><button class="btn primary" value="ok">Eintragen</button></div>`, (fd) => {
    const from = fd.get('from'), to = fd.get('to');
    if (!from || !to || to < from) { toast('Bitte ein gültiges Datum wählen (bis ≥ von).'); return false; }
    snapshot('Abwesenheit');
    toast('Eingetragen.');
    absToast(fd.get('type'), setAbs(fd.get('pid'), from, to, fd.get('type')));
    persist(); render();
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
  openDialog(`<h2 style="margin-bottom:8px">Trotz ${res.errors} Fehler${res.errors === 1 ? '' : 'n'} freigeben?</h2>
    <p class="muted" style="line-height:1.5">Muss-Regeln sind verletzt. Freigeben geht nur mit Begründung. Sie wird im Protokoll gespeichert.</p>
    <label class="field">Begründung<textarea name="why" rows="3" required placeholder="z. B. Personalausfall, mit Team abgesprochen"></textarea></label>
    <div class="row" style="justify-content:flex-end;margin-top:18px"><button class="btn" value="cancel">Abbrechen</button><button class="btn primary" value="ok">Mit Begründung freigeben</button></div>`, (fd) => {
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
  month: (el) => { ui.month = shiftYm(ui.month, Number(el.dataset.v)); ui.sel = null; render(); },
  qual: (el) => { ui.qual = el.dataset.v; render(); },
  side: (el) => { ui.side = el.dataset.v; render(); },
  ifilter: (el) => { ui.issueFilter = el.dataset.v; render(); },
  undo: () => undo(),
  set: (el) => { if (!ui.sel?.pid) return; setCell(ui.sel.pid, ui.sel.d, el.dataset.v); persist(); render(); },
  abs: (el) => {
    if (!ui.sel?.pid) return;
    toggleAbs(el.dataset.v);
    persist(); render();
  },
  assign: (el) => {
    const d = Number(el.dataset.d);
    snapshot(el.dataset.from ? 'Tausch' : 'Einteilung');
    setCell(el.dataset.pid, d, el.dataset.v, true);
    if (el.dataset.from) setCell(el.dataset.from, d, '', true);
    persist();
    ui.sel = { pid: el.dataset.pid, d };
    render();
    toast(`${personById(el.dataset.pid).label} eingeteilt.`);
  },
  unfix: () => { snapshot('Feld gelöst'); setManual(ui.month, ui.sel.pid, ui.sel.d, false); persist(); render(); },
  goto: (el) => {
    const d = Number(el.dataset.d) || null;
    if (!d && !el.dataset.pid) return;
    ui.sel = { pid: el.dataset.pid || null, d: d || 1 };
    ui.side = 'cell';
    ui.scrollToSel = true;
    if (el.dataset.pid) { ui.q = ''; ui.qual = 'all'; }
    render();
  },
  absDialog: () => absDialog(),
  release: () => releaseDialog(),
  unrelease: () => { const plan = ensurePlan(ui.month); plan.status = 'draft'; plan.log.push({ t: Date.now(), txt: 'Freigabe aufgehoben' }); persist(); render(); },
  nightBlock: (el) => { state.settings.gen.nightBlock = Number(el.dataset.v); persist(); render(); },
  generate: () => {
    const key = ui.month;
    const plan = state.plans[key];
    const has = plan && Object.values(plan.cells).some((r) => r.some((c) => c));
    const run = () => {
      snapshot('Vorschlag');
      const g = state.settings.gen;
      const out = generate(state, key, { keep: g.keep, nightBlock: g.nightBlock, fairNights: g.fairNights, weekends: g.weekends, wishes: g.wishes });
      const p = ensurePlan(key);
      if (!g.keep) p.manual = {};
      p.cells = out.cells; p.genAt = Date.now();
      logChange(p, 'Neuer Vorschlag erstellt');
      persist(); render();
      toast(`Vorschlag fertig: ${out.result.errors} Fehler, ${out.result.warns} Hinweise.`);
    };
    const fixed = state.settings.gen.keep && plan ? Object.values(plan.manual).reduce((n, r) => n + Object.keys(r).length, 0) : 0;
    if (has) confirmDialog('Plan neu verteilen?', `Es gibt schon Dienste in diesem Monat. ${fixed ? `${fixed} von Hand gesetzte Felder bleiben, der Rest wird neu verteilt.` : 'Der Vorschlag ersetzt sie alle.'} Mit „Rückgängig“ im Monatsplan kannst du das zurücknehmen.`, 'Neu verteilen', run);
    else run();
  },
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
    openDialog(`<h2 style="margin-bottom:8px">Austritt von ${esc(p.label)}</h2>
      <p class="muted" style="line-height:1.5">Frühere Pläne bleiben unverändert. Dienste nach diesem Tag werden frei.</p>
      <label class="field">Letzter Tag auf der Station<input type="date" name="until" value="${p.until || Data.todayIso()}" required></label>
      <div class="row" style="justify-content:flex-end;margin-top:18px"><button class="btn" value="cancel" formnovalidate>Abbrechen</button><button class="btn primary" value="ok">Eintragen</button></div>`, (fd) => {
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
      Object.values(state.plans).forEach((pl) => { delete pl.cells[p.id]; delete pl.manual[p.id]; });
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
    const go = () => { replaceState(demoState(ui.month)); location.hash = '#neu'; render(); toast('Beispieldaten geladen. Jetzt „Vorschlag erstellen“ antippen.'); };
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

document.addEventListener('click', (e) => {
  const cell = e.target.closest('td.c');
  if (cell) {
    ui.sel = { pid: cell.dataset.pid, d: Number(cell.dataset.d) };
    ui.side = 'cell';
    render();
    return;
  }
  const el = e.target.closest('[data-act]');
  if (!el) return;
  if (el.tagName === 'INPUT' && el.type === 'radio') { actions[el.dataset.act]?.(el, e); return; }
  e.preventDefault();
  actions[el.dataset.act]?.(el, e);
});

document.addEventListener('change', (e) => {
  const el = e.target;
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
  if (ui.view !== 'plan' || !ui.sel?.pid || $('#dialog').open) return;
  if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
  const k = e.key.toUpperCase();
  const people = activePeople(state, ui.month).filter((p) => (!ui.q || p.label.toLowerCase().includes(ui.q.toLowerCase())) && (ui.qual === 'all' || p.qual === ui.qual));
  const D = monthDays(ui.month).length;
  const move = (dp, dd) => {
    const i = people.findIndex((p) => p.id === ui.sel.pid);
    const ni = Math.max(0, Math.min(people.length - 1, i + dp));
    ui.sel = { pid: people[ni].id, d: Math.max(1, Math.min(D, ui.sel.d + dd)) };
    ui.scrollToSel = true; render();
  };
  const shiftCodes = state.settings.shifts.map((s) => s.code);
  if (shiftCodes.includes(k)) { e.preventDefault(); setCell(ui.sel.pid, ui.sel.d, k); persist(); move(0, 1); return; }
  if (k === 'DELETE' || k === 'BACKSPACE' || k === '-' || k === '0') { e.preventDefault(); setCell(ui.sel.pid, ui.sel.d, ''); persist(); render(); return; }
  if (k === 'U' || k === 'W') {
    e.preventDefault();
    toggleAbs(k);
    persist(); move(0, 1); return;
  }
  if (e.key === 'ArrowRight') { e.preventDefault(); move(0, 1); }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); move(0, -1); }
  else if (e.key === 'ArrowDown') { e.preventDefault(); move(1, 0); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1, 0); }
  else if (e.key === 'Escape') { ui.sel = null; ui.side = 'check'; render(); }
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
  ui.view = ['plan', 'neu', 'team', 'regeln', 'excel', 'daten'].includes(v) ? v : 'plan';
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
