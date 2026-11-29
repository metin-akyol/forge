'use strict';
/* The Forge: single-page UI. Plain JS, no build step, no network calls except to this app's own server. */

// ------------------------------------------------------------------ basics
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = v => v == null ? '' : String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const S = { boot: null, route: 'today', args: [], insDays: 7, fuelTab: 'saved', exSel: null };

async function api(path, method = 'GET', body) {
  const opt = { method, headers: {} };
  if (body !== undefined) { opt.body = JSON.stringify(body); opt.headers['Content-Type'] = 'application/json'; }
  const r = await fetch('/api/' + path, opt);
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && !path.startsWith('auth')) { showGate(false); throw new Error('Please log in again.'); }
  if (!r.ok) throw new Error(data.error || ('Request failed (' + r.status + ')'));
  return data;
}
async function loadBoot() { S.boot = await api('bootstrap'); }
const st = () => S.boot.settings;

// dates
const pad = n => String(n).padStart(2, '0');
const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayISO = () => iso(new Date());
const parseD = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parseD(s); d.setDate(d.getDate() + n); return iso(d); };
const fmtDate = (s, o) => parseD(s).toLocaleDateString(undefined, o || { weekday: 'short', month: 'short', day: 'numeric' });
const nowHM = () => new Date().toTimeString().slice(0, 5);
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
function mealForNow() { const h = new Date().getHours(); return h < 11 ? 'breakfast' : h < 16 ? 'lunch' : h < 22 ? 'dinner' : 'snack'; }

// units (database is kg / km; display follows settings)
const KG_LB = 0.45359237, KM_MI = 1.609344;
const wU = () => st().weight_unit, dU = () => st().distance_unit;
const kgOut = v => v == null ? null : (wU() === 'lb' ? v / KG_LB : v);
const kgIn = v => v === '' || v == null ? null : (wU() === 'lb' ? Number(v) * KG_LB : Number(v));
const kmOut = v => v == null ? null : (dU() === 'mi' ? v / KM_MI : v);
const kmIn = v => v === '' || v == null ? null : (dU() === 'mi' ? Number(v) * KM_MI : Number(v));
const rnd = (v, d = 1) => v == null || isNaN(v) ? null : Math.round(v * 10 ** d) / 10 ** d;
const fmtN = (v, d = 0) => v == null || isNaN(v) ? '—' : Number(v).toLocaleString(undefined, { maximumFractionDigits: d });
const numOrNull = v => v === '' || v == null ? null : Number(v);

// nutrition helpers
const NUT = () => S.boot.nutrients;
const NL = k => S.boot.nutrient_labels[k];
const NU = k => S.boot.nutrient_units[k];
const MEALS = () => S.boot.meals;
const cap = s => s ? s[0].toUpperCase() + s.slice(1) : '';
function srcBadge(src, status) {
  if (status === 'pending') return '<span class="badge src-pending">Pending note</span>';
  return `<span class="badge src-${esc(src)}" title="Where these numbers came from">${esc(S.boot.source_labels[src] || src)}</span>`;
}
function routineById(id) { return S.boot.routines.find(r => r.id === id); }

// ------------------------------------------------------------------ toast, modal, tooltip
let toastT;
function toast(msg, o = {}) {
  const t = $('#toast');
  t.className = 'on' + (o.err ? ' err' : '');
  t.innerHTML = `<span>${esc(msg)}</span>` + (o.undo ? '<button class="btn sm" type="button" id="toast-undo">Undo</button>' : '');
  if (o.undo) $('#toast-undo').onclick = async () => { t.className = ''; try { await o.undo(); toast('Undone'); refresh(); } catch (e) { toast(e.message, { err: true }); } };
  clearTimeout(toastT);
  toastT = setTimeout(() => { t.className = ''; }, o.undo ? 7000 : o.err ? 5000 : 2600);
}
function modal(html, cls = '') {
  $('#modal-root').innerHTML = `<div class="modal-back" data-act="modal-back"><div class="modal ${cls}" role="dialog" aria-modal="true">${html}</div></div>`;
  const f = $('#modal-root [autofocus]') || $('#modal-root input:not([type=hidden]), #modal-root select, #modal-root textarea');
  if (f) f.focus();
}
function closeModal() { $('#modal-root').innerHTML = ''; }
document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('#modal-root').innerHTML) closeModal(); });
document.addEventListener('mousemove', e => {
  const el = e.target.closest && e.target.closest('[data-tip]');
  const tip = $('#tip');
  if (!el) { tip.className = ''; return; }
  tip.innerHTML = el.dataset.tip;
  tip.className = 'on';
  const x = Math.min(e.clientX + 14, window.innerWidth - tip.offsetWidth - 8);
  const y = e.clientY - tip.offsetHeight - 12 < 0 ? e.clientY + 16 : e.clientY - tip.offsetHeight - 12;
  tip.style.left = x + 'px'; tip.style.top = y + 'px';
});
function celebrate() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const c = document.createElement('div');
  c.className = 'celebrate';
  for (let i = 0; i < 60; i++) {
    const s = document.createElement('span');
    s.style.left = (10 + Math.random() * 80) + '%';
    s.style.setProperty('--dx', ((Math.random() - .5) * 200) + 'px');
    s.style.animationDelay = (Math.random() * .5) + 's';
    s.style.background = ['#ff3b0a', '#ff6a1f', '#ff9b35', '#ffc76b'][i % 4];
    c.appendChild(s);
  }
  document.body.appendChild(c);
  setTimeout(() => c.remove(), 2400);
}

// ------------------------------------------------------------------ router
const V = {}; // views: return HTML
const AFTER = {}; // post-render hooks
const A = {}; // click actions (data-act)
const FORMS = {}; // submit handlers (data-form)
const CH = {}; // change handlers (data-change)

async function render(keepScroll) {
  const y = window.scrollY;
  const h = location.hash.replace(/^#\/?/, '') || 'today';
  const [name, ...args] = h.split('/');
  S.route = V[name] ? name : 'today';
  S.args = args;
  $$('[data-nav]').forEach(a => a.classList.toggle('on', a.dataset.nav === (S.route === 'session' ? 'train' : S.route)));
  clearInterval(S.tick);
  try {
    $('#main').innerHTML = await V[S.route](...args);
    if (AFTER[S.route]) AFTER[S.route]();
  } catch (e) {
    console.error(e);
    $('#main').innerHTML = `<div class="card"><h2>Something went wrong</h2><p class="muted">${esc(e.message)}</p><button class="btn" type="button" data-act="reload">Try again</button></div>`;
  }
  if (keepScroll) window.scrollTo(0, y);
}
const refresh = () => render(true);
window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });
A.reload = () => refresh();
A['modal-back'] = (el, e) => { if (e.target === el) closeModal(); };
A['close-modal'] = () => closeModal();

document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]');
  if (!el || !A[el.dataset.act]) return;
  if (el.dataset.act === 'modal-back' && e.target !== el) return;
  if (el.tagName === 'A' && !el.getAttribute('href')) e.preventDefault();
  if (el.tagName === 'BUTTON') e.preventDefault();
  try { await A[el.dataset.act](el, e); } catch (err) { console.error(err); toast(err.message, { err: true }); }
});
document.addEventListener('submit', async e => {
  const f = e.target;
  if (!FORMS[f.dataset.form]) return;
  e.preventDefault();
  try { await FORMS[f.dataset.form](f, new FormData(f)); } catch (err) { console.error(err); toast(err.message, { err: true }); }
});
document.addEventListener('change', async e => {
  const el = e.target.closest('[data-change]');
  if (!el || !CH[el.dataset.change]) return;
  try { await CH[el.dataset.change](el, e); } catch (err) { console.error(err); toast(err.message, { err: true }); }
});
document.addEventListener('input', e => {
  const el = e.target.closest('[data-input]');
  if (el && CH[el.dataset.input]) CH[el.dataset.input](el, e);
});

// ------------------------------------------------------------------ shared fragments
function nutrRows(totals, goals, keys) {
  return keys.map(k => {
    const g = goals && goals[k];
    const v = totals.totals[k];
    const unk = totals.unknown[k];
    let pct = 0, over = false, right = `${fmtN(v, k === 'kcal' || k === 'sodium_mg' ? 0 : 1)} ${NU(k)}`;
    if (g) {
      pct = Math.min(100, 100 * v / g.target);
      over = g.mode === 'max' && v > g.target;
      right += ` <span class="faint">/ ${g.mode === 'max' ? '≤' : '≥'}${fmtN(g.target)}</span>`;
    }
    if (unk) right = '≥ ' + right;
    return `<div class="nutr-row"><span>${esc(NL(k))}</span>
      ${g ? `<div class="bar"><i class="${over ? 'over' : ''}" style="width:${pct}%"></i></div>` : '<span></span>'}
      <span class="v">${right}${over ? ' <span class="small" style="color:var(--warn)">▲ over</span>' : ''}</span></div>`;
  }).join('');
}
function completenessNote(t) {
  const bits = [];
  if (t.pending) bits.push(`${t.pending} pending note${t.pending > 1 ? 's' : ''} without numbers yet`);
  const unk = NUT().filter(k => t.unknown[k]).map(k => `${NL(k).toLowerCase()} unknown for ${t.unknown[k]} item${t.unknown[k] > 1 ? 's' : ''}`);
  if (unk.length) bits.push(unk.slice(0, 3).join(', '));
  if (!bits.length) return '';
  return `<p class="small muted" style="margin-top:10px">Totals are incomplete: ${esc(bits.join('; '))}. “≥” means at least this much.</p>`;
}
function kcalHero(t, g) {
  const k = t.totals.kcal;
  const goal = g && g.kcal;
  let sub = 'kcal logged';
  if (goal) {
    const diff = goal.target - k;
    sub = goal.mode === 'max'
      ? (diff >= 0 ? `${fmtN(diff)} under your ${fmtN(goal.target)} limit` : `${fmtN(-diff)} over your ${fmtN(goal.target)} limit`)
      : (diff > 0 ? `${fmtN(diff)} to your ${fmtN(goal.target)} target` : `target of ${fmtN(goal.target)} reached`);
  }
  return `<div class="kcal-hero"><span class="big">${t.unknown.kcal ? '≥' : ''}${fmtN(k)}</span><span class="muted">${esc(sub)}</span></div>`;
}
function entryRow(e) {
  const pend = e.status === 'pending';
  return `<div class="entry ${pend ? 'pending' : ''}" data-act="edit-entry" data-id="${e.id}" role="button" tabindex="0">
    <span class="n">${esc(e.name)}</span>
    <span class="k">${pend ? '<span class="faint">?</span>' : e.kcal == null ? '<span class="faint" title="Calories unknown">? kcal</span>' : fmtN(e.kcal) + ' <span class="faint small">kcal</span>'}</span>
    <span class="meta">${srcBadge(e.source, e.status)}${e.time ? `<span>${esc(e.time)}</span>` : ''}${e.portion ? `<span>${esc(e.portion)}</span>` : ''}
      ${!pend && e.protein_g != null ? `<span>P ${fmtN(e.protein_g, 1)}g</span>` : ''}${e.confidence ? `<span>confidence: ${esc(e.confidence)}</span>` : ''}</span>
  </div>`;
}
function statusMark(status, small) {
  const map = { full: ['full', '✓', 'Full Forge day'], partial: ['partial', '', 'Some planned sessions done'], missed: ['missed', '', 'Planned, not done'],
    rest: ['rest', '·', 'Rest day (nothing planned)'], today: ['today', '', 'Today, in progress'], future: ['future', '', 'Upcoming'], before: ['rest', '', 'Before you started'] };
  const [c, t, title] = map[status] || map.rest;
  return `<span class="m ${c}" title="${title}" aria-label="${title}">${small ? '' : t}</span>`;
}

// ------------------------------------------------------------------ TODAY
const flameSvg = cls => `<svg class="flame-ico ${cls || ''}" viewBox="0 0 48 58" aria-hidden="true"><use href="#flame"/></svg>`;
function sideStreak(fs) {
  if (!fs) return;
  const h = `<a class="side-streak" href="#/progress" title="Full Forge days in a row">${flameSvg()}<div><b>${fs.current}</b><span>day streak · best ${fs.best}</span></div></a>`;
  $('#side-streak').innerHTML = h; $('#m-streak').innerHTML = h;
}
// Bars start from the last values shown, then grow to the new ones (AFTER.today), so a new log visibly pushes them up.
const grow = (v, now, prev) => `style="--${v}:${prev ?? 0}%" data-v="${v}" data-to="${now}%"`;

function energyCard(E, g) {
  const goal = g.kcal ? g.kcal.target : null;
  const base = E.baseline, burned = E.burned, eaten = E.eaten;
  const max = Math.max(eaten, burned, goal || 0, 800) * 1.12;
  const pct = v => rnd(100 * v / max, 2);
  const P = S.prevE || {};
  const now = { fuel: pct(eaten), burn: pct(burned), base: burned ? rnd(100 * (base || 0) / burned, 2) : 0, train: burned ? rnd(100 * E.training / burned, 2) : 0, goal: goal ? pct(goal) : 0 };
  S.prevE = now;
  const net = E.net;
  const netCls = net == null ? '' : net <= 0 ? 'deficit' : 'surplus';
  const geq = b => b ? '≥' : '';
  const missing = E.baseline_missing.filter(k => k !== 'bodyweight');
  const warn = base == null
    ? `<div class="ewarn">${missing.length ? `Baseline burn needs your ${missing.map(k => ({ sex: 'sex', height_cm: 'height', age: 'age' }[k])).join(', ')}. <a href="#/settings">Add them in Settings →</a>` : 'Baseline burn needs a bodyweight. Log one below.'} Until then, Burned shows workouts only.</div>` : '';
  return `<div class="card span-5 energy-card">
    <div class="card-head"><h2>Fuel vs burned</h2><span class="small muted">kcal today</span></div>
    <div class="energy">
      <div class="ebars" role="img" aria-label="Fuel ${fmtN(eaten)} kcal, burned ${fmtN(burned)} kcal">
        ${goal ? `<div class="etarget" ${grow('g', pct(goal), P.goal)}><span>Fuel goal ${fmtN(goal)}</span></div>` : ''}
        <div class="ebar fuel"><div class="track"></div><div class="fill" ${grow('h', now.fuel, P.fuel)}></div>
          <span class="cap fuel-text" ${grow('h', now.fuel, P.fuel)}>${geq(E.eaten_partial)}${fmtN(eaten)}</span><span class="lbl">Fuel</span></div>
        <div class="ebar burn"><div class="track"></div><div class="fill" ${grow('h', now.burn, P.burn)}>
            <div class="seg-train" ${grow('t', now.train, P.train)} title="Workouts ~${fmtN(E.training)} kcal"></div>
            <div class="seg-base" style="--b:${now.base}%" title="Baseline ~${fmtN(base)} kcal"></div></div>
          <span class="cap fire-text" ${grow('h', now.burn, P.burn)}>${fmtN(burned)}</span><span class="lbl">Burned</span></div>
      </div>
      <div class="estats">
        <div class="estat"><div class="k"><i style="background:var(--fuel)"></i>Fuel</div><b>${geq(E.eaten_partial)}${fmtN(eaten)}<small>kcal</small></b>
          <div class="d">${goal ? (eaten <= goal ? `${fmtN(goal - eaten)} left of ${fmtN(goal)}` : `${fmtN(eaten - goal)} over ${fmtN(goal)}`) : '<a href="#/settings">Set a goal</a>'}</div></div>
        <div class="estat"><div class="k"><i style="background:var(--fire)"></i>Burned</div><b>~${fmtN(burned)}<small>kcal</small></b>
          <div class="d">${base != null ? `baseline ${fmtN(base)}` : 'baseline unknown'} + workouts ${fmtN(E.training)}${E.training_partial ? ' (some unknown)' : ''}</div></div>
        <div class="estat net ${netCls}"><div class="k">Net</div><b>${net == null ? '—' : (net > 0 ? '+' : '−') + fmtN(Math.abs(net))}<small>kcal</small></b>
          <div class="d">${net == null ? 'needs baseline' : net <= 0 ? 'deficit so far' : 'surplus so far'}</div></div>
      </div>
    </div>
    ${warn}
    <form class="row" data-form="bodyweight" style="margin-top:16px;align-items:flex-end">
      <label style="flex:1">Bodyweight (${wU()})<input type="number" step="0.1" name="value" inputmode="decimal" placeholder="${E.bodyweight_kg ? fmtN(kgOut(E.bodyweight_kg), 1) : 'needed for burn estimates'}"></label>
      <button class="btn">Log</button>
    </form>
    <details><summary>How burned is estimated</summary><p class="hint">Baseline is a full day without exercise (Mifflin-St Jeor${base != null ? ` × ${st().profile.activity}` : ''}), typically within about ±10% for one person. Each logged workout adds MET × bodyweight × time. Net = fuel − burned, so it starts very negative and climbs as you log meals.</p></details>
  </div>`;
}

V.today = async () => {
  const date = todayISO();
  const T = await api('today?date=' + date);
  S.lastToday = T;
  const day = T.day, sum = day.summary;
  const planned = sum.planned.map(id => routineById(id) || { id, name: '(archived)', color: '#666' });
  const done = day.sessions.filter(s => s.status === 'done');
  const live = day.sessions.filter(s => s.status === 'in_progress');
  const doneIds = planned.filter(r => done.some(s => s.routine_id === r.id)).map(r => r.id);
  const extra = done.filter(s => !sum.planned.includes(s.routine_id));
  const fs = T.streaks.forge;
  sideStreak(fs);
  const startD = st().start_date || date;
  const dayN = Math.max(1, Math.round((parseD(date) - parseD(startD)) / 864e5) + 1);
  const full = planned.length && doneIds.length === planned.length;
  const t = day.totals, g = day.goals;

  const streak = (ic, n, label, cls = '') => `<a class="streak ${cls}" href="#/progress"><span class="ic">${ic}</span><div><b>${n}</b><span>${label}</span></div></a>`;
  const head = `<header class="today-head">
    <div><p class="eyebrow">${esc(fmtDate(date, { weekday: 'long', month: 'long', day: 'numeric' }))}</p>
      <h1><span class="day-n">Day ${dayN}</span> ${full ? '· forged' : planned.length ? `· ${doneIds.length}/${planned.length} done` : '· rest day'}</h1>
      ${T.quote ? `<p class="sub">${esc(T.quote)}</p>` : ''}</div>
    <div class="streaks">
      ${streak(flameSvg(), fs.current, `Full Forge streak · best ${fs.best}`, 'main')}
      ${streak('⚡', T.streaks.active.current, 'Training days')}
      ${streak('✎', T.streaks.logging.current, 'Logging days')}
      ${T.streaks.goal ? streak('◎', T.streaks.goal.current, 'Goal days') : ''}
    </div></header>`;

  const woRow = (r, ss, lv) => {
    const c = esc(r.color || '#ff6a1f');
    const isDone = ss.length > 0;
    const burn = ss.reduce((a, s) => a + (s.burn.kcal || 0), 0);
    return `<div class="wo ${isDone ? 'done' : ''}" style="--c:${c}">
      <div class="wo-ico">${isDone ? '✓' : esc((r.name || '?')[0])}</div>
      <div><div class="t">${esc(r.name)}</div><div class="sub">${isDone
        ? ss.map(s => `<b>${fmtN(s.duration_min)} min</b>`).join(' + ') + (burn ? ` · ~${fmtN(burn)} kcal burned` : ' · burn unknown (log a bodyweight)')
        : r.minutes ? `${fmtN(r.minutes)} min planned` : 'Any length'}</div></div>
      <div class="acts">${isDone
        ? `<span class="stamp">Done</span><button class="icon-btn" type="button" title="Undo (delete this session)" aria-label="Undo ${esc(r.name)}" data-act="delete-session" data-id="${ss[ss.length - 1].id}">↺</button>`
        : `${lv ? `<a class="btn sm" href="#/session/${lv.id}">Resume</a>` : `<button class="btn sm ghost" type="button" data-act="start-session" data-id="${r.id}">Live</button>`}
           <button class="check-btn" type="button" data-act="quick-done" data-id="${r.id}" aria-label="Mark ${esc(r.name)} done" title="Mark done">✓</button>`}</div></div>`;
  };
  const others = S.boot.routines.filter(r => !sum.planned.includes(r.id));
  const training = `<div class="card hot span-7">
    <div class="card-head"><h2>Today's training</h2><a href="#/train">Routines →</a></div>
    ${planned.length ? `<div class="train-prog"><div class="bar"><i style="width:${100 * doneIds.length / planned.length}%"></i></div><b>${doneIds.length}/${planned.length}</b></div>
      <div class="train-list">${planned.map(r => woRow(r, done.filter(s => s.routine_id === r.id), live.find(s => s.routine_id === r.id))).join('')}</div>`
      : '<div class="rest-card"><b>Rest day</b><p class="muted">Nothing planned. Rest days don\'t break your streak.</p></div>'}
    ${extra.length ? `<div class="train-list" style="margin-top:12px">${extra.map(s => woRow(routineById(s.routine_id) || { name: s.name, color: '#8a8fa3' }, [s])).join('')}</div>` : ''}
    ${full ? `<div class="forged">${flameSvg()}<div><strong>Day forged</strong><div class="small muted">Every planned session done. Streak: ${fs.current} day${fs.current === 1 ? '' : 's'}.</div></div></div>` : ''}
    ${others.length ? `<div class="chips" style="margin-top:16px">${others.map(r => `<button class="chip" type="button" data-act="quick-done" data-id="${r.id}">+ ${esc(r.name)}</button>`).join('')}</div>` : ''}
  </div>`;

  const favMeals = S.boot.saved_meals.filter(m => m.favorite).slice(0, 6);
  const favFoods = S.boot.foods.filter(f => f.favorite).slice(0, 6);
  const macro = k => { const gg = g[k]; const v = t.totals[k]; return `<div class="macro"><span>${esc(NL(k))}</span><b>${t.unknown[k] ? '≥' : ''}${fmtN(v, 0)}<small class="faint" style="font-size:13px"> ${NU(k)}</small></b>
      ${gg ? `<div class="bar" title="${gg.mode === 'max' ? 'Limit' : 'Target'} ${fmtN(gg.target)}"><i style="width:${Math.min(100, 100 * v / gg.target)}%"></i></div><small class="faint">${gg.mode === 'max' ? '≤' : '≥'} ${fmtN(gg.target)}</small>` : ''}</div>`; };
  const otherGoals = NUT().filter(k => g[k] && !['kcal', 'protein_g', 'carbs_g', 'fat_g', 'fiber_g'].includes(k));
  const fuel = `<div class="card cool span-12">
    <div class="card-head"><h2>Fuel</h2><a href="#/fuel/${date}">Open log →</a></div>
    <div class="grid">
      <div class="span-6">
        <div class="macros">${['protein_g', 'carbs_g', 'fat_g', 'fiber_g'].map(macro).join('')}</div>
        ${otherGoals.length ? `<div class="nutr">${nutrRows(t, g, otherGoals)}</div>` : ''}
        ${completenessNote(t)}
        <h3 style="margin-top:20px">Quick log</h3>
        <div class="chips" style="margin-top:10px">
          ${favMeals.map(m => `<button class="chip" type="button" data-act="log-meal" data-id="${m.id}" data-meal="${esc(m.meal || '')}">${esc(m.name)} <span class="k">${m.unknown.kcal ? '≥' : ''}${fmtN(m.totals.kcal)}</span></button>`).join('')}
          ${favFoods.map(f => `<button class="chip" type="button" data-act="log-food" data-id="${f.id}">${esc(f.name)} <span class="k">${fmtN(f.kcal)}</span></button>`).join('')}
          <button class="chip" type="button" data-act="new-entry" data-date="${date}">+ Add food</button>
          <button class="chip" type="button" data-act="new-note" data-date="${date}">✎ Quick note</button>
        </div>
      </div>
      <div class="span-6"><h3 style="margin-bottom:8px">Logged today</h3>
        ${day.food.length ? day.food.map(entryRow).join('') : '<div class="empty">Nothing logged yet. Tap a quick-log chip, or tell Claude what you ate.</div>'}</div>
    </div></div>`;

  return `${head}<section class="grid">${training}${energyCard(day.energy, g)}${fuel}</section>`;
};

AFTER.today = () => {
  const go = () => $$('[data-to]').forEach(el => el.style.setProperty('--' + el.dataset.v, el.dataset.to));
  requestAnimationFrame(() => requestAnimationFrame(go));
  setTimeout(go, 150); // fallback where animation frames are throttled
  if (!st().onboarded) openOnboarding();
};

A['quick-done'] = async el => {
  const before = S.lastToday && S.lastToday.day.summary.status;
  const r = await api('sessions/quick', 'POST', { routine_id: +el.dataset.id, date: todayISO() });
  const name = (routineById(+el.dataset.id) || {}).name || 'Workout';
  await refresh();
  toast(`${name} logged`, { undo: () => api('sessions/' + r.id, 'DELETE') });
  if (before !== 'full' && S.lastToday && S.lastToday.day.summary.status === 'full') celebrate();
};
A['start-session'] = async el => {
  const r = await api('sessions/start', 'POST', { routine_id: el.dataset.id ? +el.dataset.id : null, date: todayISO() });
  location.hash = '#/session/' + r.id;
};
A['delete-session'] = async el => {
  const id = el.dataset.id;
  await api('sessions/' + id, 'DELETE');
  toast('Session deleted', { undo: () => api(`restore/sessions/${id}`, 'POST', {}) });
  if (S.route === 'session') location.hash = '#/train'; else refresh();
};
A['log-meal'] = async el => {
  const date = el.dataset.date || (S.route === 'fuel' ? (S.args[0] || todayISO()) : todayISO());
  const servings = el.dataset.servingsFrom ? Number($(el.dataset.servingsFrom).value || 1) : 1;
  const mealSel = el.dataset.mealFrom ? $(el.dataset.mealFrom).value : (el.dataset.meal || mealForNow());
  const r = await api('food_entries/from_meal', 'POST', { meal_id: +el.dataset.id, servings, meal: mealSel, date, time: date === todayISO() ? nowHM() : null });
  await refresh();
  toast('Logged', { undo: () => Promise.all(r.ids.map(id => api('food_entries/' + id, 'DELETE'))) });
};
A['log-food'] = async el => {
  const date = el.dataset.date || (S.route === 'fuel' ? (S.args[0] || todayISO()) : todayISO());
  const servings = el.dataset.servingsFrom ? Number($(el.dataset.servingsFrom).value || 1) : 1;
  const meal = el.dataset.mealFrom ? $(el.dataset.mealFrom).value : mealForNow();
  const r = await api('food_entries/from_food', 'POST', { food_id: +el.dataset.id, servings, meal, date, time: date === todayISO() ? nowHM() : null });
  await refresh();
  toast('Logged', { undo: () => api('food_entries/' + r.id, 'DELETE') });
};
FORMS.bodyweight = async (f, fd) => {
  if (!fd.get('value')) return toast('Enter a weight first', { err: true });
  await api('measurements', 'POST', { kind: 'bodyweight', value: Number(fd.get('value')), unit: wU(), date: todayISO() });
  toast('Bodyweight logged');
  refresh();
};

// ------------------------------------------------------------------ food entry modals
function entryForm(e, date) {
  const isNew = !e.id;
  const pend = e.status === 'pending';
  return `<form data-form="entry">
    <div class="modal-head"><h2>${isNew ? 'Add food or drink' : pend ? 'Pending note' : 'Edit entry'}</h2><button class="icon-btn" type="button" data-act="close-modal" aria-label="Close">✕</button></div>
    <input type="hidden" name="id" value="${e.id || ''}"><input type="hidden" name="status" value="${esc(e.status || 'logged')}">
    ${pend ? `<p class="claude-hint" style="margin-top:0">This is a note without numbers. In Claude Desktop, say <b>“resolve my pending meals”</b> and Claude will estimate and replace it. Or fill in numbers below yourself.</p>` : ''}
    <div class="fields">
      <label class="wide">What<input type="text" name="name" required value="${esc(e.name)}" placeholder="e.g. Greek yogurt with honey" autofocus></label>
      <label>Meal<select name="meal">${MEALS().map(m => `<option value="${m}" ${m === (e.meal || mealForNow()) ? 'selected' : ''}>${cap(m)}</option>`).join('')}</select></label>
      <label>Date<input type="date" name="date" value="${esc(e.date || date)}"></label>
      <label>Time<input type="time" name="time" value="${esc(e.time || (isNew && (date === todayISO()) ? nowHM() : ''))}"></label>
      <label>Portion<input type="text" name="portion" value="${esc(e.portion)}" placeholder="e.g. 1 cup, 2 plates"></label>
    </div>
    <h3 style="margin:18px 0 6px">Nutrition for this entry as eaten</h3>
    <p class="hint" style="margin-bottom:10px">Leave a field blank if you don't know it. Blank means unknown, not zero.</p>
    <div class="fields">${NUT().map(k => `<label>${esc(NL(k))} (${NU(k)})<input type="number" step="any" min="0" name="${k}" value="${e[k] == null ? '' : rnd(e[k], 2)}"></label>`).join('')}</div>
    <div class="fields" style="margin-top:12px">
      <label>Source<select name="source">${['manual', 'label', 'estimate', 'claude'].map(s => `<option value="${s}" ${s === (e.source || 'manual') ? 'selected' : ''}>${esc(S.boot.source_labels[s])}</option>`).join('')}</select></label>
      <label>Confidence<select name="confidence"><option value="">—</option>${['low', 'medium', 'high'].map(c => `<option ${c === e.confidence ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
      <label class="wide">Assumptions / how it was estimated<textarea name="assumptions" rows="2" style="min-height:60px">${esc(e.assumptions)}</textarea></label>
      <label class="wide">Notes<input type="text" name="notes" value="${esc(e.notes)}"></label>
    </div>
    <div class="modal-foot">
      ${isNew ? '' : `<div class="left"><button class="btn danger" type="button" data-act="delete-entry" data-id="${e.id}">Delete</button>${pend ? '' : `<button class="btn ghost" type="button" data-act="entry-to-food" data-id="${e.id}" title="Reuse this with one tap later">☆ Save as reusable food</button>`}</div>`}
      <button class="btn ghost" type="button" data-act="close-modal">Cancel</button><button class="btn primary">Save</button>
    </div></form>`;
}
A['new-entry'] = el => modal(entryForm({}, el.dataset.date || todayISO()));
A['edit-entry'] = async el => {
  const D = S.lastDay && S.lastDay.food.find(x => x.id === +el.dataset.id) || (S.lastToday && S.lastToday.day.food.find(x => x.id === +el.dataset.id));
  let e = D;
  if (!e) { const day = await api('day?date=' + (el.dataset.date || todayISO())); e = day.food.find(x => x.id === +el.dataset.id); }
  if (e) modal(entryForm(e, e.date));
};
document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches && e.target.matches('.entry[data-act]')) e.target.click(); });
FORMS.entry = async (f, fd) => {
  const body = {};
  for (const k of ['name', 'meal', 'date', 'time', 'portion', 'source', 'confidence', 'assumptions', 'notes']) body[k] = fd.get(k) || null;
  for (const k of NUT()) body[k] = fd.get(k) === '' ? null : Number(fd.get(k));
  const id = fd.get('id');
  if (fd.get('status') === 'pending' && NUT().some(k => body[k] != null)) body.status = 'logged';
  if (id) await api('food_entries/' + id, 'POST', body);
  else await api('food_entries', 'POST', body);
  closeModal();
  toast(id ? 'Saved' : 'Logged');
  refresh();
};
A['delete-entry'] = async el => {
  const id = el.dataset.id;
  await api('food_entries/' + id, 'DELETE');
  closeModal();
  toast('Entry deleted', { undo: () => api(`restore/food_entries/${id}`, 'POST', {}) });
  refresh();
};
A['entry-to-food'] = async el => {
  await api(`food_entries/${el.dataset.id}/save_as_food`, 'POST', {});
  await loadBoot();
  closeModal();
  toast('Saved to your foods. It now appears in Quick log.');
  refresh();
};
A['new-note'] = el => modal(`<form data-form="note">
  <div class="modal-head"><h2>Quick note</h2><button class="icon-btn" type="button" data-act="close-modal" aria-label="Close">✕</button></div>
  <p class="muted small">Jot what you ate now and skip the numbers. It's saved as <b>pending</b>. Later, tell Claude Desktop <b>“resolve my pending meals”</b> and it fills in estimates.</p>
  <div class="fields"><label class="wide">What did you have?<input type="text" name="name" required placeholder="e.g. 3 plates: lentil soup, rice, roasted veg" autofocus></label>
  <label>Meal<select name="meal">${MEALS().map(m => `<option value="${m}" ${m === mealForNow() ? 'selected' : ''}>${cap(m)}</option>`).join('')}</select></label>
  <label>Date<input type="date" name="date" value="${esc(el.dataset.date || todayISO())}"></label></div>
  <div class="modal-foot"><button class="btn ghost" type="button" data-act="close-modal">Cancel</button><button class="btn primary">Save note</button></div></form>`);
FORMS.note = async (f, fd) => {
  const date = fd.get('date');
  await api('food_entries', 'POST', { name: fd.get('name'), meal: fd.get('meal'), date, time: date === todayISO() ? nowHM() : null, status: 'pending', source: 'manual' });
  closeModal(); toast('Note saved as pending'); refresh();
};

// ------------------------------------------------------------------ FUEL
V.fuel = async (date) => {
  date = date || todayISO();
  const D = await api('day?date=' + date);
  S.lastDay = D;
  const t = D.totals, g = D.goals;
  const byMeal = MEALS().map(m => [m, D.food.filter(e => e.meal === m)]);
  const goalKeys = NUT().filter(k => g[k]);
  const keys = [...new Set(['protein_g', 'carbs_g', 'fat_g', 'fiber_g', 'sugar_g', 'sodium_mg', ...goalKeys])].filter(k => k !== 'kcal');
  const q = (S.fuelQ || '').toLowerCase();
  const meals = S.boot.saved_meals.filter(m => !q || m.name.toLowerCase().includes(q));
  const foods = S.boot.foods.filter(f => !q || f.name.toLowerCase().includes(q));
  const mealOpts = sel => MEALS().map(m => `<option value="${m}" ${m === sel ? 'selected' : ''}>${cap(m)}</option>`).join('');
  return `
  <header class="page-head"><div><p class="eyebrow">Fuel</p><h1>${esc(fmtDate(date, { weekday: 'long', month: 'short', day: 'numeric' }))}</h1></div>
    <div class="datebar"><a class="btn sm" href="#/fuel/${addDays(date, -1)}" aria-label="Previous day">←</a>
      <input type="date" value="${date}" data-change="fuel-date" aria-label="Pick a date">
      <a class="btn sm" href="#/fuel/${addDays(date, 1)}" aria-label="Next day">→</a>${date !== todayISO() ? `<a class="btn sm ghost" href="#/fuel">Today</a>` : ''}</div></header>
  <section class="grid">
    <div class="span-7 stack">
      <div class="card">
        <div class="card-head"><h2>Log</h2><div class="row"><button class="btn sm" type="button" data-act="new-entry" data-date="${date}">+ Add</button><button class="btn sm" type="button" data-act="new-note" data-date="${date}">✎ Note</button></div></div>
        ${byMeal.map(([m, es]) => `<div class="meal-group">
          <div class="mg-head"><h3>${cap(m)}${es.length ? ` <span class="faint small" style="text-transform:none;letter-spacing:0">· ${fmtN(es.reduce((a, e) => a + (e.kcal || 0), 0))} kcal</span>` : ''}</h3>
            <div class="row">${es.length ? `<button class="btn sm ghost" type="button" data-act="save-meal-group" data-meal="${m}" title="Save these items as one reusable meal">☆ Save as meal</button>` : `<button class="btn sm ghost" type="button" data-act="copy-yesterday" data-meal="${m}" data-date="${date}">Copy previous day</button>`}</div></div>
          ${es.map(entryRow).join('') || '<p class="small faint" style="padding:4px 8px">Nothing logged.</p>'}</div>`).join('')}
      </div>
      <div class="claude-hint"><b>Logging with Claude Desktop.</b> Say what you ate in plain words (“lunch: leftover curry, about 2 cups, and a naan”). Claude splits it into items, estimates them (marked <span class="badge src-claude">Claude estimate</span>), and writes them here. To fix one, say “make the rice 1 cup” or edit it here.</div>
    </div>
    <div class="span-5 stack">
      <div class="card">
        <div class="card-head"><h2>Totals</h2><a class="small" href="#/settings" title="Set or turn off goals">Goals</a></div>
        ${kcalHero(t, g)}
        <div class="nutr">${nutrRows(t, g, keys)}</div>
        ${completenessNote(t)}
        ${!goalKeys.length ? '<p class="hint">No goals set. Totals are shown without targets. You can add goals in Settings.</p>' : ''}
        ${Object.keys(t.kcal_by_source).length ? `<p class="small muted" style="margin-top:10px">Calories by source: ${Object.entries(t.kcal_by_source).map(([s, v]) => `${esc(S.boot.source_labels[s] || s)} ${fmtN(v)}`).join(' · ')}</p>` : ''}
      </div>
      <div class="card">
        <div class="card-head"><h2>Saved</h2><button class="btn sm ghost" type="button" data-act="new-food">+ New food</button></div>
        <input type="search" placeholder="Search saved foods & meals" value="${esc(S.fuelQ || '')}" data-input="fuel-q" aria-label="Search saved foods">
        <div class="row" style="margin-top:10px"><label style="flex:1">Log to<select id="fuel-meal">${mealOpts(date === todayISO() ? mealForNow() : 'lunch')}</select></label>
          <label style="width:100px">Servings<input id="fuel-serv" type="number" min="0.25" step="0.25" value="1"></label></div>
        <h3 style="margin-top:16px">Meals</h3>
        <ul class="list">${meals.map(m => `<li><div style="flex:1;min-width:140px"><b>${esc(m.name)}</b><div class="small muted">${m.items.map(i => `${fmtN(i.servings, 2)}× ${esc(i.food_name)}`).join(', ')}</div></div>
          <span class="num muted small">${m.unknown.kcal ? '≥' : ''}${fmtN(m.totals.kcal)} kcal</span>
          <button class="btn sm primary" type="button" data-act="log-meal" data-id="${m.id}" data-date="${date}" data-meal-from="#fuel-meal" data-servings-from="#fuel-serv">Log</button>
          <button class="icon-btn" type="button" data-act="edit-saved-meal" data-id="${m.id}" aria-label="Edit ${esc(m.name)}">✎</button></li>`).join('') || '<li class="muted small">No saved meals match.</li>'}</ul>
        <h3 style="margin-top:16px">Foods</h3>
        <ul class="list">${foods.map(f => `<li><div style="flex:1;min-width:140px"><b>${esc(f.name)}</b> ${f.favorite ? '<span class="faint" title="Shows in Quick log">★</span>' : ''}<div class="small muted">${esc(f.serving || '1 serving')} · ${srcBadge(f.source)}</div></div>
          <span class="num muted small">${fmtN(f.kcal)} kcal</span>
          <button class="btn sm primary" type="button" data-act="log-food" data-id="${f.id}" data-date="${date}" data-meal-from="#fuel-meal" data-servings-from="#fuel-serv">Log</button>
          <button class="icon-btn" type="button" data-act="edit-food" data-id="${f.id}" aria-label="Edit ${esc(f.name)}">✎</button></li>`).join('') || '<li class="muted small">No saved foods match.</li>'}</ul>
        <button class="btn sm ghost" type="button" data-act="new-saved-meal" style="margin-top:10px">+ Build a saved meal</button>
      </div>
    </div>
  </section>`;
};
CH['fuel-date'] = el => { if (el.value) location.hash = '#/fuel/' + el.value; };
CH['fuel-q'] = el => {
  S.fuelQ = el.value;
  clearTimeout(S.fq);
  S.fq = setTimeout(async () => { await refresh(); const i = $('[data-input="fuel-q"]'); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }, 200);
};
A['copy-yesterday'] = async el => {
  const r = await api('food_entries/copy_day', 'POST', { from_date: addDays(el.dataset.date, -1), to_date: el.dataset.date, meal: el.dataset.meal });
  if (!r.ids.length) return toast('Nothing logged for that meal on the previous day');
  await refresh();
  toast(`Copied ${r.ids.length} item${r.ids.length > 1 ? 's' : ''}`, { undo: () => Promise.all(r.ids.map(id => api('food_entries/' + id, 'DELETE'))) });
};
A['save-meal-group'] = el => {
  const es = S.lastDay.food.filter(e => e.meal === el.dataset.meal && e.status === 'logged');
  if (!es.length) return toast('Only pending notes here; resolve them first', { err: true });
  modal(`<form data-form="save-meal-group"><div class="modal-head"><h2>Save as reusable meal</h2><button class="icon-btn" type="button" data-act="close-modal" aria-label="Close">✕</button></div>
    <p class="muted small">${es.map(e => esc(e.name)).join(', ')}</p>
    <input type="hidden" name="ids" value="${es.map(e => e.id).join(',')}"><input type="hidden" name="meal" value="${esc(el.dataset.meal)}">
    <label>Name<input type="text" name="name" required autofocus placeholder="e.g. Usual lunch"></label>
    <div class="modal-foot"><button class="btn ghost" type="button" data-act="close-modal">Cancel</button><button class="btn primary">Save meal</button></div></form>`);
};
FORMS['save-meal-group'] = async (f, fd) => {
  await api('saved_meals/from_entries', 'POST', { name: fd.get('name'), entry_ids: fd.get('ids').split(',').map(Number), meal: fd.get('meal') });
  await loadBoot(); closeModal(); toast('Saved meal created'); refresh();
};

function foodForm(f) {
  return `<form data-form="food"><div class="modal-head"><h2>${f.id ? 'Edit saved food' : 'New saved food'}</h2><button class="icon-btn" type="button" data-act="close-modal" aria-label="Close">✕</button></div>
    <input type="hidden" name="id" value="${f.id || ''}">
    <div class="fields"><label class="wide">Name<input type="text" name="name" required value="${esc(f.name)}" autofocus></label>
      <label class="wide">One serving is<input type="text" name="serving" value="${esc(f.serving)}" placeholder="e.g. 1 scoop (31 g)"></label></div>
    <h3 style="margin:16px 0 6px">Per serving</h3><p class="hint" style="margin-bottom:8px">Blank = unknown.</p>
    <div class="fields">${NUT().map(k => `<label>${esc(NL(k))} (${NU(k)})<input type="number" step="any" min="0" name="${k}" value="${f[k] == null ? '' : rnd(f[k], 2)}"></label>`).join('')}</div>
    <div class="fields" style="margin-top:12px"><label>Source<select name="source">${['label', 'manual', 'estimate', 'claude'].map(s => `<option value="${s}" ${s === (f.source || 'label') ? 'selected' : ''}>${esc(S.boot.source_labels[s])}</option>`).join('')}</select></label>
      <label class="check" style="align-self:end"><input type="checkbox" name="favorite" ${f.favorite || !f.id ? 'checked' : ''}> Show in Quick log</label>
      <label class="wide">Source note<textarea name="source_note" rows="2" style="min-height:60px">${esc(f.source_note)}</textarea></label></div>
    <div class="modal-foot">${f.id ? `<div class="left"><button class="btn danger" type="button" data-act="archive-food" data-id="${f.id}">Remove</button></div>` : ''}
      <button class="btn ghost" type="button" data-act="close-modal">Cancel</button><button class="btn primary">Save</button></div></form>`;
}
A['new-food'] = () => modal(foodForm({}));
A['edit-food'] = el => modal(foodForm(S.boot.foods.find(f => f.id === +el.dataset.id)));
FORMS.food = async (f, fd) => {
  const body = { name: fd.get('name'), serving: fd.get('serving'), source: fd.get('source'), source_note: fd.get('source_note'), favorite: fd.get('favorite') ? 1 : 0 };
  for (const k of NUT()) body[k] = fd.get(k) === '' ? null : Number(fd.get(k));
  if (fd.get('id')) body.id = +fd.get('id');
  await api('foods', 'POST', body);
  await loadBoot(); closeModal(); toast('Food saved'); refresh();
};
A['archive-food'] = async el => {
  if (!confirm('Remove this saved food? Past log entries keep their numbers.')) return;
  await api('foods/' + el.dataset.id, 'DELETE'); await loadBoot(); closeModal(); refresh();
};

function savedMealForm(m) {
  const items = m.items || [{ food_id: (S.boot.foods[0] || {}).id, servings: 1 }];
  return `<form data-form="saved-meal"><div class="modal-head"><h2>${m.id ? 'Edit saved meal' : 'New saved meal'}</h2><button class="icon-btn" type="button" data-act="close-modal" aria-label="Close">✕</button></div>
    <input type="hidden" name="id" value="${m.id || ''}">
    <div class="fields"><label class="wide">Name<input type="text" name="name" required value="${esc(m.name)}" autofocus></label>
      <label>Usual meal<select name="meal">${MEALS().map(x => `<option value="${x}" ${x === m.meal ? 'selected' : ''}>${cap(x)}</option>`).join('')}</select></label></div>
    <h3 style="margin:16px 0 6px">Items</h3>
    <div id="sm-items">${items.map(smRow).join('')}</div>
    <button class="btn sm ghost" type="button" data-act="sm-add" style="margin-top:8px">+ Item</button>
    <p class="hint">Items come from your saved foods. Add a new food first if it's missing.</p>
    <div class="modal-foot">${m.id ? `<div class="left"><button class="btn danger" type="button" data-act="archive-saved-meal" data-id="${m.id}">Remove</button></div>` : ''}
      <button class="btn ghost" type="button" data-act="close-modal">Cancel</button><button class="btn primary">Save</button></div></form>`;
}
function smRow(it) {
  return `<div class="row sm-row" style="margin-top:6px"><select name="food_id" style="flex:1" aria-label="Food">${S.boot.foods.map(f => `<option value="${f.id}" ${f.id === it.food_id ? 'selected' : ''}>${esc(f.name)} (${esc(f.serving || '1 serving')})</option>`).join('')}</select>
    <input type="number" name="servings" step="0.25" min="0.25" value="${it.servings}" style="width:90px" aria-label="Servings"><button class="icon-btn" type="button" data-act="sm-remove" aria-label="Remove item">✕</button></div>`;
}
A['new-saved-meal'] = () => modal(savedMealForm({}));
A['edit-saved-meal'] = el => modal(savedMealForm(S.boot.saved_meals.find(m => m.id === +el.dataset.id)));
A['sm-add'] = () => $('#sm-items').insertAdjacentHTML('beforeend', smRow({ food_id: (S.boot.foods[0] || {}).id, servings: 1 }));
A['sm-remove'] = el => el.closest('.sm-row').remove();
FORMS['saved-meal'] = async (f, fd) => {
  const items = $$('.sm-row', f).map(r => ({ food_id: +$('[name=food_id]', r).value, servings: Number($('[name=servings]', r).value || 1) }));
  const body = { name: fd.get('name'), meal: fd.get('meal'), favorite: 1, items };
  if (fd.get('id')) body.id = +fd.get('id');
  await api('saved_meals', 'POST', body);
  await loadBoot(); closeModal(); toast('Saved meal updated'); refresh();
};
A['archive-saved-meal'] = async el => {
  if (!confirm('Remove this saved meal? Past log entries are kept.')) return;
  await api('saved_meals/' + el.dataset.id, 'DELETE'); await loadBoot(); closeModal(); refresh();
};

// ------------------------------------------------------------------ TRAIN
V.train = async () => {
  const end = todayISO(), start = addDays(end, -20);
  const recent = (await api(`sessions?start=${start}&end=${end}`)).reverse();
  const rs = S.boot.routines;
  return `<header class="page-head"><div><p class="eyebrow">Train</p><h1>Routines</h1></div>
    <div class="row"><button class="btn" type="button" data-act="start-session">Start a blank workout</button><button class="btn primary" type="button" data-act="new-routine">+ New routine</button></div></header>
  <section class="grid">
    ${rs.map(r => `<div class="card span-6"><div class="card-head"><h2 style="display:flex;gap:10px;align-items:center"><span style="width:10px;height:22px;border-radius:3px;background:${esc(r.color || '#ff6b2c')}"></span>${esc(r.name)}</h2>
        <span class="pill">${r.minutes ? fmtN(r.minutes) + ' min' : 'no default time'}</span></div>
      <div class="days" aria-label="Scheduled days">${DAYS.map((d, i) => `<span class="pill ${r.days.includes(i) ? 'hot' : ''}" style="min-width:42px;justify-content:center">${d}</span>`).join('')}</div>
      <p class="small muted" style="margin-top:12px">${r.items.map(i => esc(i.exercise_name) + (i.sets ? ` ${i.sets}×${i.reps || '?'}` : i.duration_min ? ` ${fmtN(i.duration_min)} min` : '')).join(' · ') || 'No exercises yet.'}</p>
      <div class="row" style="margin-top:14px"><button class="btn primary sm" type="button" data-act="quick-done" data-id="${r.id}">✓ Done today</button>
        <button class="btn sm" type="button" data-act="start-session" data-id="${r.id}">Start live</button><span class="spacer"></span>
        <button class="btn sm ghost" type="button" data-act="edit-routine" data-id="${r.id}">Edit</button>
        <button class="btn sm ghost" type="button" data-act="dup-routine" data-id="${r.id}">Duplicate</button></div></div>`).join('') || '<div class="card span-12 empty">No routines yet. Create one to get started.</div>'}
    <div class="card span-7"><div class="card-head"><h2>Recent sessions</h2><span class="small muted">last 3 weeks</span></div>
      <ul class="list">${recent.map(s => `<li><span class="num muted small" style="width:96px">${esc(fmtDate(s.date))}</span><b>${esc(s.name)}</b>${s.status === 'in_progress' ? '<span class="pill hot">in progress</span>' : ''}
        <span class="muted small">${s.duration_min ? fmtN(s.duration_min) + ' min' : ''}${s.burn.kcal ? ` · ~${fmtN(s.burn.kcal)} kcal ${s.burn.basis === 'entered' ? '(yours)' : '(est.)'}` : ''}${s.source === 'claude' ? ' · via Claude' : ''}</span>
        <span class="spacer"></span><a class="btn sm ghost" href="#/session/${s.id}">${s.status === 'in_progress' ? 'Resume' : 'Edit'}</a></li>`).join('') || '<li class="muted">No sessions in the last three weeks.</li>'}</ul></div>
    <div class="card span-5"><div class="card-head"><h2>Exercises</h2><button class="btn sm ghost" type="button" data-act="new-exercise">+ New</button></div>
      <ul class="list">${S.boot.exercises.map(e => `<li><b>${esc(e.name)}</b><span class="pill">${esc(e.kind)}</span><span class="small muted">${e.track.join(', ')}</span><span class="spacer"></span><button class="icon-btn" type="button" data-act="edit-exercise" data-id="${e.id}" aria-label="Edit ${esc(e.name)}">✎</button></li>`).join('')}</ul>
      <p class="hint">“Tracks” decides which fields a set shows (reps, weight, duration, distance). Not every exercise needs every field.</p></div>
  </section>`;
};
A['dup-routine'] = async el => { await api(`routines/${el.dataset.id}/duplicate`, 'POST', {}); await loadBoot(); toast('Duplicated (no scheduled days yet)'); refresh(); };

function routineForm(r) {
  const items = r.items || [];
  return `<form data-form="routine"><div class="modal-head"><h2>${r.id ? 'Edit routine' : 'New routine'}</h2><button class="icon-btn" type="button" data-act="close-modal" aria-label="Close">✕</button></div>
    <input type="hidden" name="id" value="${r.id || ''}">
    <div class="fields"><label class="wide">Name<input type="text" name="name" required value="${esc(r.name)}" autofocus></label>
      <label>Default minutes<input type="number" name="minutes" min="0" step="1" value="${r.minutes ?? ''}"></label>
      <label>Intensity (MET)<input type="number" name="met" min="0" step="0.1" value="${r.met ?? ''}"><span class="hint">Used only for the burn estimate. ~3.5 light weights, ~8 vigorous circuits (approximate).</span></label>
      <label>Color<input type="text" name="color" value="${esc(r.color || '#ff6b2c')}" pattern="#[0-9a-fA-F]{6}"></label></div>
    <p style="margin:14px 0 6px" class="small muted">Scheduled days (these make up your Full Forge day)</p>
    <div class="days">${DAYS.map((d, i) => `<label><input type="checkbox" name="day" value="${i}" ${(r.days || []).includes(i) ? 'checked' : ''}><span>${d}</span></label>`).join('')}</div>
    <h3 style="margin:18px 0 6px">Exercises</h3>
    <div id="ri-items">${items.map(riRow).join('')}</div>
    <div class="row" style="margin-top:8px"><button class="btn sm ghost" type="button" data-act="ri-add">+ Exercise</button></div>
    <p class="hint">Targets pre-fill a live session. After your first session, the last session's numbers are used instead.</p>
    <div class="modal-foot">${r.id ? `<div class="left"><button class="btn danger" type="button" data-act="archive-routine" data-id="${r.id}">Archive</button></div>` : ''}
      <button class="btn ghost" type="button" data-act="close-modal">Cancel</button><button class="btn primary">Save</button></div></form>`;
}
function riRow(it) {
  const ex = S.boot.exercises;
  return `<div class="ri-row ex-block" style="padding:10px"><div class="row"><select name="exercise_id" style="flex:1" aria-label="Exercise">${ex.map(e => `<option value="${e.id}" ${e.id === it.exercise_id ? 'selected' : ''}>${esc(e.name)}</option>`).join('')}</select>
    <button class="icon-btn" type="button" data-act="ri-remove" aria-label="Remove exercise">✕</button></div>
    <div class="fields" style="grid-template-columns:repeat(auto-fill,minmax(90px,1fr));margin-top:8px">
      <label>Sets<input type="number" name="sets" min="0" value="${it.sets ?? ''}"></label><label>Reps<input type="number" name="reps" min="0" value="${it.reps ?? ''}"></label>
      <label>Weight (${wU()})<input type="number" step="any" name="weight" value="${it.weight_kg != null ? rnd(kgOut(it.weight_kg), 1) : ''}"></label>
      <label>Minutes<input type="number" step="any" name="duration_min" value="${it.duration_min ?? ''}"></label>
      <label>Distance (${dU()})<input type="number" step="any" name="distance" value="${it.distance_km != null ? rnd(kmOut(it.distance_km), 2) : ''}"></label></div></div>`;
}
A['new-routine'] = () => modal(routineForm({ days: [] }), 'wide');
A['edit-routine'] = el => modal(routineForm(routineById(+el.dataset.id)), 'wide');
A['ri-add'] = () => {
  if (!S.boot.exercises.length) return toast('Create an exercise first (Train → Exercises → New)', { err: true });
  $('#ri-items').insertAdjacentHTML('beforeend', riRow({ exercise_id: S.boot.exercises[0].id }));
};
A['ri-remove'] = el => el.closest('.ri-row').remove();
FORMS.routine = async (f, fd) => {
  const items = $$('.ri-row', f).map(r => {
    const v = n => $(`[name=${n}]`, r).value;
    return { exercise_id: +v('exercise_id'), sets: numOrNull(v('sets')), reps: numOrNull(v('reps')), weight_kg: kgIn(v('weight')), duration_min: numOrNull(v('duration_min')), distance_km: kmIn(v('distance')) };
  });
  const body = { name: fd.get('name'), minutes: numOrNull(fd.get('minutes')), met: numOrNull(fd.get('met')), color: fd.get('color'), days: fd.getAll('day').map(Number), items };
  if (fd.get('id')) body.id = +fd.get('id');
  await api('routines', 'POST', body);
  await loadBoot(); closeModal(); toast('Routine saved'); refresh();
};
A['archive-routine'] = async el => {
  if (!confirm('Archive this routine? It leaves your schedule from today on; past sessions and past days stay as they were.')) return;
  await api(`routines/${el.dataset.id}/archive`, 'POST', {}); await loadBoot(); closeModal(); refresh();
};
function exerciseForm(e) {
  return `<form data-form="exercise"><div class="modal-head"><h2>${e.id ? 'Edit exercise' : 'New exercise'}</h2><button class="icon-btn" type="button" data-act="close-modal" aria-label="Close">✕</button></div>
    <input type="hidden" name="id" value="${e.id || ''}">
    <div class="fields"><label class="wide">Name<input type="text" name="name" required value="${esc(e.name)}" autofocus></label>
      <label>Type<select name="kind">${['strength', 'cardio', 'mobility', 'core', 'custom'].map(k => `<option ${k === e.kind ? 'selected' : ''}>${k}</option>`).join('')}</select></label></div>
    <p class="small muted" style="margin:14px 0 6px">Tracks</p>
    <div class="row">${['reps', 'weight', 'duration', 'distance'].map(t => `<label class="check"><input type="checkbox" name="track" value="${t}" ${(e.track || ['reps', 'weight']).includes(t) ? 'checked' : ''}> ${t}</label>`).join('')}</div>
    <label style="margin-top:12px">Notes<input type="text" name="notes" value="${esc(e.notes)}"></label>
    <div class="modal-foot"><button class="btn ghost" type="button" data-act="close-modal">Cancel</button><button class="btn primary">Save</button></div></form>`;
}
A['new-exercise'] = () => modal(exerciseForm({}));
A['edit-exercise'] = el => modal(exerciseForm(S.boot.exercises.find(e => e.id === +el.dataset.id)));
FORMS.exercise = async (f, fd) => {
  const track = fd.getAll('track');
  if (!track.length) return toast('Pick at least one thing to track', { err: true });
  const body = { name: fd.get('name'), kind: fd.get('kind'), track, notes: fd.get('notes') };
  if (fd.get('id')) body.id = +fd.get('id');
  await api('exercises', 'POST', body);
  await loadBoot(); closeModal(); toast('Exercise saved'); refresh();
};

// ------------------------------------------------------------------ SESSION (live or edit)
const TRACK_COLS = { reps: 'Reps', weight: () => wU(), duration: 'Min', distance: () => dU() };
V.session = async (id) => {
  const s = await api('session/' + id);
  S.sess = s;
  const live = s.status === 'in_progress';
  const groups = [];
  s.sets.forEach((x, i) => {
    let g = groups.find(g => g.exercise_id === x.exercise_id);
    if (!g) { g = { exercise_id: x.exercise_id, name: x.exercise_name, track: x.track, idx: [] }; groups.push(g); }
    g.idx.push(i);
  });
  return `<header class="page-head"><div><p class="eyebrow">${live ? 'Live session' : 'Session'} · ${esc(fmtDate(s.date))}</p><h1>${esc(s.name)}</h1></div>
    ${live ? `<div class="timer" id="elapsed" aria-live="off">0:00</div>` : ''}</header>
  <section class="grid">
    <div class="span-8">
      ${groups.map(g => `<div class="ex-block"><div class="row between"><h2>${esc(g.name)}</h2><button class="btn sm ghost" type="button" data-act="set-add" data-ex="${g.exercise_id}">+ Set</button></div>
        <div class="set-row set-head" style="--cols:${g.track.length}"><span>#</span>${g.track.map(t => `<span>${typeof TRACK_COLS[t] === 'function' ? TRACK_COLS[t]() : TRACK_COLS[t]}</span>`).join('')}<span>Done</span><span></span></div>
        ${g.idx.map((i, n) => { const x = s.sets[i]; return `<div class="set-row ${x.done ? 'done' : ''}" style="--cols:${g.track.length}"><span class="no">${n + 1}</span>
          ${g.track.map(t => { const v = t === 'reps' ? x.reps : t === 'weight' ? rnd(kgOut(x.weight_kg), 1) : t === 'duration' ? x.duration_min : rnd(kmOut(x.distance_km), 2);
            return `<input type="number" step="any" min="0" inputmode="decimal" value="${v ?? ''}" data-input="set-field" data-i="${i}" data-k="${t}" aria-label="Set ${n + 1} ${t}">`; }).join('')}
          <span class="done-box"><input type="checkbox" ${x.done ? 'checked' : ''} data-change="set-done" data-i="${i}" aria-label="Set ${n + 1} done"></span>
          <button class="icon-btn" type="button" data-act="set-remove" data-i="${i}" aria-label="Remove set ${n + 1}">✕</button></div>`; }).join('')}
      </div>`).join('') || '<div class="empty">No exercises in this session yet. Add one below, or just record the time.</div>'}
      <div class="row" style="margin-top:14px"><select id="add-ex" style="max-width:280px" aria-label="Add exercise">${S.boot.exercises.map(e => `<option value="${e.id}">${esc(e.name)}</option>`).join('')}</select><button class="btn sm" type="button" data-act="ex-add">+ Add exercise</button></div>
    </div>
    <div class="span-4"><div class="card"><form data-form="session">
      <div class="fields two"><label>Date<input type="date" name="date" value="${s.date}"></label>
        <label>Minutes<input type="number" step="any" min="0" name="duration_min" value="${s.duration_min ?? ''}" placeholder="${live ? 'from timer' : ''}"></label></div>
      <label style="margin-top:12px">Calories burned (optional)<input type="number" step="1" min="0" name="kcal_override" value="${s.kcal_override ?? ''}" placeholder="e.g. from a heart-rate monitor"><span class="hint">Blank: an estimate from MET × your bodyweight × time is shown (rough).</span></label>
      <label style="margin-top:12px">Notes<textarea name="notes" placeholder="e.g. which video, how it felt">${esc(s.notes)}</textarea></label>
      <div class="row" style="margin-top:14px">${live ? '<button class="btn primary lg" style="flex:1">Finish</button>' : '<button class="btn primary" style="flex:1">Save</button>'}</div>
      <div class="row" style="margin-top:10px"><button class="btn danger sm" type="button" data-act="delete-session" data-id="${s.id}">${live ? 'Discard' : 'Delete'}</button><span class="spacer"></span><a class="btn sm ghost" href="#/today">Back</a></div>
    </form><p class="hint" style="margin-top:12px">Set changes save automatically.</p></div></div>
  </section>`;
};
AFTER.session = () => {
  const s = S.sess;
  if (s.status === 'in_progress' && s.started_at) {
    const t0 = new Date(s.started_at).getTime();
    const tick = () => { const el = $('#elapsed'); if (!el) return; const sec = Math.max(0, Math.floor((Date.now() - t0) / 1000)); el.textContent = `${Math.floor(sec / 60)}:${pad(sec % 60)}`; };
    tick(); S.tick = setInterval(tick, 1000);
  }
};
function setsPayload() {
  return S.sess.sets.map(x => ({ exercise_id: x.exercise_id, reps: x.reps, weight_kg: x.weight_kg, duration_min: x.duration_min, distance_km: x.distance_km, done: x.done ? 1 : 0, rest_sec: x.rest_sec, notes: x.notes }));
}
async function saveSets(rerender) {
  await api('sessions/' + S.sess.id, 'POST', { sets: setsPayload() });
  if (rerender) refresh();
}
CH['set-field'] = el => {
  const x = S.sess.sets[+el.dataset.i], v = el.value, k = el.dataset.k;
  if (k === 'reps') x.reps = numOrNull(v); else if (k === 'weight') x.weight_kg = kgIn(v); else if (k === 'duration') x.duration_min = numOrNull(v); else x.distance_km = kmIn(v);
  clearTimeout(S.saveT); S.saveT = setTimeout(() => saveSets(false).catch(e => toast(e.message, { err: true })), 500);
};
CH['set-done'] = async el => {
  S.sess.sets[+el.dataset.i].done = el.checked;
  el.closest('.set-row').classList.toggle('done', el.checked);
  clearTimeout(S.saveT);
  await saveSets(false);
  if (el.checked && S.sess.status === 'in_progress') startRest(st().rest_timer_sec || 60);
};
A['set-add'] = async el => {
  const ex = +el.dataset.ex;
  const idx = S.sess.sets.map((x, i) => x.exercise_id === ex ? i : -1).filter(i => i >= 0);
  const last = S.sess.sets[idx[idx.length - 1]];
  S.sess.sets.splice(idx[idx.length - 1] + 1, 0, { ...last, done: 0, id: undefined });
  await saveSets(true);
};
A['set-remove'] = async el => { S.sess.sets.splice(+el.dataset.i, 1); await saveSets(true); };
A['ex-add'] = async () => {
  const id = +$('#add-ex').value;
  const ex = S.boot.exercises.find(e => e.id === id);
  S.sess.sets.push({ exercise_id: id, exercise_name: ex.name, track: ex.track, reps: null, weight_kg: null, duration_min: null, distance_km: null, done: 0 });
  await saveSets(true);
};
FORMS.session = async (f, fd) => {
  clearTimeout(S.saveT);
  const body = { date: fd.get('date'), notes: fd.get('notes'), kcal_override: fd.get('kcal_override') === '' ? null : Number(fd.get('kcal_override')), sets: setsPayload() };
  const dur = fd.get('duration_min');
  if (S.sess.status === 'in_progress') {
    await api('sessions/' + S.sess.id, 'POST', body);
    await api(`sessions/${S.sess.id}/finish`, 'POST', { duration_min: dur === '' ? null : Number(dur) });
    stopRest();
    const T = await api('today?date=' + todayISO());
    if (T.day.summary.status === 'full') celebrate();
    toast('Session finished. Nice work.');
    location.hash = '#/today';
  } else {
    body.duration_min = dur === '' ? null : Number(dur);
    await api('sessions/' + S.sess.id, 'POST', body);
    toast('Session saved'); refresh();
  }
};
function startRest(sec) {
  stopRest();
  const end = Date.now() + sec * 1000;
  const bar = document.createElement('div');
  bar.className = 'restbar'; bar.id = 'restbar';
  bar.innerHTML = '<span class="small muted">Rest</span><b id="rest-left"></b><button class="btn sm" type="button" data-act="rest-add">+30s</button><button class="btn sm ghost" type="button" data-act="rest-stop">Skip</button>';
  document.body.appendChild(bar);
  S.restEnd = end;
  const tick = () => {
    const left = Math.round((S.restEnd - Date.now()) / 1000);
    const el = $('#rest-left'); if (!el) return;
    if (left <= 0) { el.textContent = 'Go'; clearInterval(S.restT); setTimeout(stopRest, 2500); return; }
    el.textContent = `${Math.floor(left / 60)}:${pad(left % 60)}`;
  };
  tick(); S.restT = setInterval(tick, 250);
}
function stopRest() { clearInterval(S.restT); const b = $('#restbar'); if (b) b.remove(); }
A['rest-add'] = () => { S.restEnd += 30000; };
A['rest-stop'] = () => stopRest();

// ------------------------------------------------------------------ HISTORY
V.history = async (ym, sel) => {
  const t = todayISO();
  ym = ym || t.slice(0, 7);
  const [y, m] = ym.split('-').map(Number);
  const first = new Date(y, m - 1, 1), last = new Date(y, m, 0);
  const gs = new Date(first); gs.setDate(1 - ((first.getDay() + 6) % 7));
  const ge = new Date(last); ge.setDate(last.getDate() + (6 - ((last.getDay() + 6) % 7)));
  const days = await api(`range?start=${iso(gs)}&end=${iso(ge)}`);
  sel = sel || (t.slice(0, 7) === ym ? t : iso(first));
  const D = await api('day?date=' + sel);
  S.lastDay = D;
  const prev = iso(new Date(y, m - 2, 1)).slice(0, 7), next = iso(new Date(y, m, 1)).slice(0, 7);
  const weeks = [];
  for (let i = 0; i < days.length; i += 7) weeks.push(days.slice(i, i + 7));
  const wkRow = w => {
    const planned = w.reduce((a, d) => a + (['before', 'future'].includes(d.status) ? 0 : d.planned.length), 0);
    const done = w.reduce((a, d) => a + d.done.filter(r => d.planned.includes(r)).length, 0);
    const full = w.filter(d => d.status === 'full').length;
    const mins = w.reduce((a, d) => a + d.minutes, 0);
    const logged = w.filter(d => d.food.entries > 0);
    const complete = logged.filter(d => !d.food.pending);
    const avg = complete.length ? complete.reduce((a, d) => a + d.food.totals.kcal, 0) / complete.length : null;
    return `<tr><td>${esc(fmtDate(w[0].date, { month: 'short', day: 'numeric' }))} – ${esc(fmtDate(w[6].date, { month: 'short', day: 'numeric' }))}</td><td class="n">${done}/${planned}</td><td class="n">${full}</td><td class="n">${fmtN(mins)}</td><td class="n">${logged.length}/7</td><td class="n">${avg == null ? '—' : fmtN(avg)}</td></tr>`;
  };
  return `<header class="page-head"><div><p class="eyebrow">History</p><h1>${esc(first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }))}</h1></div>
    <div class="datebar"><a class="btn sm" href="#/history/${prev}" aria-label="Previous month">←</a><a class="btn sm ghost" href="#/history">This month</a><a class="btn sm" href="#/history/${next}" aria-label="Next month">→</a></div></header>
  <section class="grid">
    <div class="card span-7">
      <div class="cal">${DAYS.map(d => `<div class="h">${d}</div>`).join('')}
        ${days.map(d => `<button class="day ${d.date.slice(0, 7) !== ym ? 'out' : ''} ${d.date === sel ? 'sel' : ''}" type="button" data-act="cal-pick" data-date="${d.date}" aria-label="${esc(fmtDate(d.date))}: ${d.status}${d.food.entries ? ', food logged' : ''}">
          <span class="dn">${+d.date.slice(8)}</span><span class="marks">${d.planned.length || d.sessions ? statusMark(d.status, true) : ''}${d.food.entries ? '<span class="fdot" title="Food logged"></span>' : d.food.pending ? '<span class="fdot pend" title="Pending notes only"></span>' : ''}</span></button>`).join('')}</div>
      <div class="legend"><span><i class="m full"></i>Full Forge</span><span><i class="m partial"></i>Some done</span><span><i class="m missed"></i>Planned, not done</span><span><i class="m today"></i>Today / upcoming</span><span><i class="fdot" style="display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--ember-2)"></i>Food logged</span><span>No mark: rest day</span></div>
    </div>
    <div class="card span-5"><div class="card-head"><h2>${esc(fmtDate(sel, { weekday: 'long', month: 'short', day: 'numeric' }))}</h2><a class="small" href="#/fuel/${sel}">Open food log</a></div>
      <p class="small muted">${D.summary.planned_names.length ? 'Planned: ' + esc(D.summary.planned_names.join(', ')) : 'Rest day (nothing planned).'}</p>
      <h3 style="margin-top:12px">Workouts</h3>
      <ul class="list">${D.sessions.map(s => `<li><b>${esc(s.name)}</b><span class="muted small">${fmtN(s.duration_min)} min${s.status === 'in_progress' ? ' · in progress' : ''}</span><span class="spacer"></span><a class="btn sm ghost" href="#/session/${s.id}">Edit</a></li>`).join('') || '<li class="muted small">None logged.</li>'}</ul>
      <div class="row" style="margin-top:6px">${S.boot.routines.map(r => `<button class="btn sm ghost" type="button" data-act="hist-done" data-id="${r.id}" data-date="${sel}">+ ${esc(r.name)}</button>`).join('')}</div>
      <h3 style="margin-top:16px">Food · ${D.totals.unknown.kcal ? '≥' : ''}${fmtN(D.totals.totals.kcal)} kcal</h3>
      ${D.food.map(entryRow).join('') || '<p class="muted small">Nothing logged.</p>'}
      ${completenessNote(D.totals)}
      ${D.measurements.length ? `<h3 style="margin-top:16px">Measurements</h3><ul class="list">${D.measurements.map(mm => `<li>${esc(cap(mm.kind))}: ${mm.kind === 'bodyweight' ? fmtN(kgOut(mm.value), 1) + ' ' + wU() : fmtN(mm.value, 1) + ' ' + esc(mm.unit)}</li>`).join('')}</ul>` : ''}
    </div>
    <div class="card span-12"><div class="card-head"><h2>Weeks</h2></div><div class="table-wrap"><table>
      <thead><tr><th>Week</th><th class="n">Planned done</th><th class="n">Full Forge days</th><th class="n">Minutes</th><th class="n">Days with food logged</th><th class="n">Avg kcal (fully logged days)</th></tr></thead>
      <tbody>${weeks.map(wkRow).join('')}</tbody></table></div>
      <p class="hint">Averages use only days with food logged and no pending notes. Unlogged days are left out, not counted as zero.</p></div>
  </section>`;
};
A['cal-pick'] = el => { location.hash = `#/history/${el.dataset.date.slice(0, 7)}/${el.dataset.date}`; };
A['hist-done'] = async el => {
  const r = await api('sessions/quick', 'POST', { routine_id: +el.dataset.id, date: el.dataset.date });
  await refresh();
  toast('Logged for ' + fmtDate(el.dataset.date), { undo: () => api('sessions/' + r.id, 'DELETE') });
};

// ------------------------------------------------------------------ charts (single-series, hover tooltips, table fallback)
function niceMax(v) { if (v <= 0) return 1; const p = 10 ** Math.floor(Math.log10(v)); const n = v / p; return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p; }
function barChart(pts, o = {}) {
  const W = 640, H = o.h || 190, pl = 44, pr = 8, pt = 14, pb = 26;
  const max = niceMax(Math.max(o.goal || 0, ...pts.map(p => p.v || 0)) * 1.05);
  const iw = W - pl - pr, ih = H - pt - pb, bw = iw / pts.length;
  const y = v => pt + ih - (v / max) * ih;
  const step = Math.ceil(pts.length / 7);
  let s = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(o.label || 'chart')}">`;
  [0, .5, 1].forEach(f => { const v = max * f; s += `<line class="grid" x1="${pl}" x2="${W - pr}" y1="${y(v)}" y2="${y(v)}"/><text class="axis" x="${pl - 6}" y="${y(v) + 4}" text-anchor="end">${fmtN(v)}</text>`; });
  pts.forEach((p, i) => {
    const x = pl + i * bw + 1, w = Math.max(1, bw - 2);
    s += `<g class="col"><rect class="hit" x="${pl + i * bw}" y="${pt}" width="${bw}" height="${ih}" data-tip="${esc(`<span class="muted">${esc(p.label)}</span><b>${esc(p.tip)}</b>`)}"/>`;
    if (p.v != null && p.v > 0) {
      const top = y(p.v), hgt = pt + ih - top, r = Math.min(4, w / 2, hgt);
      s += `<path class="bar" pointer-events="none" d="M${x},${pt + ih} V${top + r} Q${x},${top} ${x + r},${top} H${x + w - r} Q${x + w},${top} ${x + w},${top + r} V${pt + ih} Z"/>`;
    }
    s += '</g>';
    if (i % step === 0) s += `<text class="axis" x="${x + w / 2}" y="${H - 8}" text-anchor="middle">${esc(p.short)}</text>`;
  });
  if (o.goal) s += `<line class="goal" x1="${pl}" x2="${W - pr}" y1="${y(o.goal)}" y2="${y(o.goal)}"/><text class="goal-l" x="${W - pr}" y="${y(o.goal) - 5}" text-anchor="end">${esc(o.goalLabel || 'Goal')} ${fmtN(o.goal)}</text>`;
  return s + '</svg>';
}
function lineChart(pts, o = {}) {
  const W = 640, H = o.h || 190, pl = 44, pr = 12, pt = 14, pb = 26;
  const vals = pts.filter(p => p.v != null).map(p => p.v);
  if (vals.length < 1) return '<div class="empty">No data yet.</div>';
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (hi - lo < 1) { lo -= 1; hi += 1; }
  const pad_ = (hi - lo) * .15; lo -= pad_; hi += pad_;
  const iw = W - pl - pr, ih = H - pt - pb, n = pts.length;
  const x = i => pl + (n === 1 ? iw / 2 : i * iw / (n - 1));
  const y = v => pt + ih - (v - lo) / (hi - lo) * ih;
  let s = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(o.label || 'chart')}">`;
  [lo, (lo + hi) / 2, hi].forEach(v => { s += `<line class="grid" x1="${pl}" x2="${W - pr}" y1="${y(v)}" y2="${y(v)}"/><text class="axis" x="${pl - 6}" y="${y(v) + 4}" text-anchor="end">${fmtN(v, 1)}</text>`; });
  let d = '', pen = false;
  pts.forEach((p, i) => { if (p.v == null) { pen = false; return; } d += (pen ? 'L' : 'M') + x(i) + ',' + y(p.v); pen = true; });
  s += `<path class="line" d="${d}"/>`;
  const step = Math.ceil(n / 6), cw = n > 1 ? iw / (n - 1) : iw;
  pts.forEach((p, i) => {
    if (p.v != null) s += `<circle class="dot" cx="${x(i)}" cy="${y(p.v)}" r="4"/>`;
    s += `<g class="col"><line class="xhair" x1="${x(i)}" x2="${x(i)}" y1="${pt}" y2="${pt + ih}"/><rect class="hit" x="${x(i) - cw / 2}" y="${pt}" width="${cw}" height="${ih}" data-tip="${esc(`<span class="muted">${esc(p.label)}</span><b>${esc(p.tip)}</b>`)}"/></g>`;
    if (i % step === 0) s += `<text class="axis" x="${x(i)}" y="${H - 8}" text-anchor="middle">${esc(p.short)}</text>`;
  });
  return s + '</svg>';
}
function dataTable(rows, cols) {
  return `<details><summary>Show as table</summary><div class="table-wrap"><table><thead><tr>${cols.map(c => `<th class="${c.n ? 'n' : ''}">${esc(c.h)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(r => `<tr>${cols.map(c => `<td class="${c.n ? 'n' : ''}">${esc(c.f(r))}</td>`).join('')}</tr>`).join('')}</tbody></table></div></details>`;
}

// ------------------------------------------------------------------ PROGRESS
V.progress = async () => {
  const end = todayISO(), start = addDays(end, -27);
  const [stk, ins, days, bw, TD] = await Promise.all([api('streaks'), api(`insights?days=${S.insDays}&end=${end}`), api(`range?start=${start}&end=${end}`), api('measurements?kind=bodyweight'), api('today?date=' + end)]);
  const goals = st().goals;
  const wk = TD.week;
  const short = d => fmtDate(d, { month: 'numeric', day: 'numeric' });
  const kcalPts = days.map(d => ({ label: fmtDate(d.date), short: short(d.date), v: d.food.entries ? d.food.totals.kcal : null,
    tip: d.food.entries ? `${d.food.unknown.kcal ? '≥' : ''}${fmtN(d.food.totals.kcal)} kcal${d.food.pending ? ' (+ pending notes)' : ''}` : 'No food logged' }));
  const protPts = days.map(d => ({ label: fmtDate(d.date), short: short(d.date), v: d.food.entries ? d.food.totals.protein_g : null,
    tip: d.food.entries ? `${d.food.unknown.protein_g ? '≥' : ''}${fmtN(d.food.totals.protein_g, 1)} g protein` : 'No food logged' }));
  const minPts = days.map(d => ({ label: fmtDate(d.date), short: short(d.date), v: d.minutes,
    tip: d.sessions ? `${fmtN(d.minutes)} min · ${d.status === 'full' ? 'Full Forge' : d.status}` : (d.status === 'rest' ? 'Rest day' : 'No training') }));
  const bwPts = bw.slice(-40).map(m => ({ label: fmtDate(m.date), short: short(m.date), v: rnd(kgOut(m.value), 1), tip: `${fmtN(kgOut(m.value), 1)} ${wU()}` }));
  const g = k => goals[k] && goals[k].mode !== 'off' && goals[k].target ? goals[k].target : null;
  const exs = S.boot.exercises;
  const exSel = S.exSel || (exs.find(e => e.track.includes('weight')) || exs[0] || {}).id;
  const hist = exSel ? await api('exercise_history/' + exSel) : [];
  const ex = exs.find(e => e.id === exSel);
  const metric = ex && ex.track.includes('weight') ? 'max_weight_kg' : ex && ex.track.includes('distance') ? 'distance_km' : ex && ex.track.includes('duration') ? 'duration_min' : 'total_reps';
  const mval = h => metric === 'max_weight_kg' ? rnd(kgOut(h.max_weight_kg), 1) : metric === 'distance_km' ? rnd(kmOut(h.distance_km), 2) : h[metric];
  const munit = metric === 'max_weight_kg' ? wU() : metric === 'distance_km' ? dU() : metric === 'duration_min' ? 'min' : 'reps';
  const streakCard = (k, v) => `<div class="stat"><b>${v.current}</b><span>${esc(v.title)}, current · best ${v.best} · total ${v.total}</span><p class="hint" style="margin-top:6px">${esc(v.rule)}</p></div>`;
  const ms = stk.milestones;
  return `<header class="page-head"><div><p class="eyebrow">Progress</p><h1>How it's going</h1></div></header>
  <section class="grid">
    <div class="card span-12"><div class="card-head"><h2>This week</h2><span class="small muted">Mon–Sun</span></div>
      <div class="week">${wk.days.map((d, i) => `<div class="wd ${d.date === end ? 'today' : ''}" title="${esc(fmtDate(d.date))}: ${esc(d.planned_names.join(', ') || 'rest')}"><div class="l">${DAYS[i]}</div>${statusMark(d.status)}</div>`).join('')}</div>
      <div class="rings">${wk.rings.filter(r => r.target).map(r => `<div class="ring-row"><span>${esc(r.name)}</span><div class="bar"><i style="width:${Math.min(100, 100 * r.done / r.target)}%;background:${esc(r.color || '#ff6a1f')};color:${esc(r.color || '#ff6a1f')}"></i></div><span class="num muted">${r.done}/${r.target}</span></div>`).join('')}</div></div>
    <div class="card span-12"><div class="card-head"><h2>Streaks</h2><a class="small" href="#/settings">Streak rules</a></div>
      <p class="small muted">Each streak measures one thing. They're never combined into a score.</p>
      <div class="stat-row" style="grid-template-columns:repeat(auto-fit,minmax(220px,1fr))">${['forge', 'active', 'logging', 'goal'].filter(k => stk[k]).map(k => streakCard(k, stk[k])).join('')}</div>
      <h3 style="margin-top:16px">Badges</h3>
      <div class="chips" style="margin-top:8px">${ms.streak_earned.map(m => `<span class="pill hot">🔥 ${m}-day streak</span>`).join('')}${ms.total_earned.map(m => `<span class="pill good">◆ ${m} Full Forge day${m > 1 ? 's' : ''}</span>`).join('')}
        ${!ms.streak_earned.length && !ms.total_earned.length ? '<span class="muted small">Your first badge comes with your first Full Forge day.</span>' : ''}</div>
      <p class="hint">Next: ${ms.streak_next ? `${ms.streak_next}-day streak` : 'all streak badges earned'} · ${ms.total_next ? `${ms.total_next} Full Forge days total` : 'all total badges earned'}.</p></div>

    <div class="card span-12"><div class="card-head"><h2>What the log shows</h2>
      <div class="seg" role="group" aria-label="Period"><button type="button" class="${S.insDays === 7 ? 'on' : ''}" data-act="ins-days" data-d="7">7 days</button><button type="button" class="${S.insDays === 28 ? 'on' : ''}" data-act="ins-days" data-d="28">28 days</button></div></div>
      <div class="grid"><div class="span-6"><h3>Recorded</h3><ul class="list">${ins.facts.map(f => `<li>${esc(f)}</li>`).join('') || '<li class="muted">Not enough data yet.</li>'}</ul></div>
      <div class="span-6"><h3>Patterns</h3><ul class="list">${ins.notes.map(f => `<li>${esc(f)}</li>`).join('') || '<li class="muted">Patterns appear once you have a few fully logged days (and goals, if you want goal comparisons).</li>'}</ul></div></div>
      <p class="hint" style="margin-top:10px">${esc(ins.caveat || '')}</p></div>

    <div class="card span-6"><div class="card-head"><h2>Calories per day</h2><span class="small muted">28 days</span></div>${barChart(kcalPts, { goal: g('kcal'), label: 'Calories per day' })}
      ${dataTable(days, [{ h: 'Date', f: d => d.date }, { h: 'kcal', n: 1, f: d => d.food.entries ? fmtN(d.food.totals.kcal) : '—' }, { h: 'Entries', n: 1, f: d => d.food.entries }, { h: 'Pending', n: 1, f: d => d.food.pending }])}</div>
    <div class="card span-6"><div class="card-head"><h2>Protein per day</h2><span class="small muted">grams</span></div>${barChart(protPts, { goal: g('protein_g'), label: 'Protein per day' })}
      ${dataTable(days, [{ h: 'Date', f: d => d.date }, { h: 'Protein g', n: 1, f: d => d.food.entries ? fmtN(d.food.totals.protein_g, 1) : '—' }])}</div>
    <div class="card span-6"><div class="card-head"><h2>Training minutes</h2><span class="small muted">28 days</span></div>${barChart(minPts, { label: 'Training minutes per day' })}
      ${dataTable(days, [{ h: 'Date', f: d => d.date }, { h: 'Status', f: d => d.status }, { h: 'Minutes', n: 1, f: d => fmtN(d.minutes) }, { h: 'Est. burn', n: 1, f: d => d.burn_kcal ? '~' + fmtN(d.burn_kcal) : '—' }])}</div>
    <div class="card span-6"><div class="card-head"><h2>Bodyweight</h2><span class="small muted">${wU()}</span></div>${lineChart(bwPts, { label: 'Bodyweight' })}
      <form class="row" data-form="measure" style="margin-top:12px"><select name="kind" style="width:auto" aria-label="Measurement"><option value="bodyweight">Bodyweight (${wU()})</option><option value="waist">Waist (${dU() === 'mi' ? 'in' : 'cm'})</option></select>
        <input type="number" step="0.1" name="value" placeholder="Value" style="width:110px" aria-label="Value" required><input type="date" name="date" value="${end}" style="width:auto" aria-label="Date"><button class="btn sm">Log</button></form>
      ${dataTable(bw.slice().reverse(), [{ h: 'Date', f: m => m.date }, { h: wU(), n: 1, f: m => fmtN(kgOut(m.value), 1) }])}
      <p class="hint">Day-to-day bodyweight moves with water, salt and meal timing. The trend over weeks says more than any single weigh-in.</p></div>

    <div class="card span-12"><div class="card-head"><h2>Exercise progress</h2>
      <select data-change="ex-sel" style="width:auto" aria-label="Exercise">${exs.map(e => `<option value="${e.id}" ${e.id === exSel ? 'selected' : ''}>${esc(e.name)}</option>`).join('')}</select></div>
      ${hist.length ? `<p class="small muted">${metric === 'max_weight_kg' ? 'Heaviest set' : metric === 'distance_km' ? 'Distance' : metric === 'duration_min' ? 'Time' : 'Total reps'} per session. Only sessions tracked set by set (<b>Start live</b>) appear here. One-tap “Done” sessions count toward streaks and minutes.</p>
        ${lineChart(hist.map(h => ({ label: fmtDate(h.date), short: fmtDate(h.date, { month: 'numeric', day: 'numeric' }), v: mval(h), tip: `${fmtN(mval(h), 1)} ${munit}` })), { label: 'Exercise progress' })}
        <div class="table-wrap"><table><thead><tr><th>Date</th><th class="n">Sets</th><th class="n">Reps</th><th class="n">Top weight (${wU()})</th><th class="n">Volume (${wU()})</th><th class="n">Minutes</th><th class="n">Distance (${dU()})</th></tr></thead>
        <tbody>${hist.slice().reverse().map(h => `<tr><td>${h.date}</td><td class="n">${h.sets}</td><td class="n">${fmtN(h.total_reps)}</td><td class="n">${fmtN(kgOut(h.max_weight_kg), 1)}</td><td class="n">${fmtN(kgOut(h.volume_kg))}</td><td class="n">${fmtN(h.duration_min, 1)}</td><td class="n">${fmtN(kmOut(h.distance_km), 2)}</td></tr>`).join('')}</tbody></table></div>`
        : '<div class="empty">No set-by-set history for this exercise yet. Use <b>Start live</b> on a routine to record sets, reps and weight.</div>'}</div>
  </section>`;
};
A['ins-days'] = el => { S.insDays = +el.dataset.d; refresh(); };
CH['ex-sel'] = el => { S.exSel = +el.value; refresh(); };
FORMS.measure = async (f, fd) => {
  const kind = fd.get('kind');
  const unit = kind === 'bodyweight' ? wU() : (dU() === 'mi' ? 'in' : 'cm');
  await api('measurements', 'POST', { kind, value: Number(fd.get('value')), unit, date: fd.get('date') });
  toast('Logged'); refresh();
};

// ------------------------------------------------------------------ SETTINGS
V.settings = async () => {
  const s = st(), P = S.boot.paths || {};
  const [backups, deleted, audit] = await Promise.all([api('backups'), api('deleted'), api('audit?limit=80')]);
  const goalRow = k => { const g = s.goals[k] || { mode: 'off' }; return `<div class="nutr-row" style="grid-template-columns:90px 140px 1fr"><span>${esc(NL(k))}</span>
    <select name="mode_${k}" aria-label="${esc(NL(k))} goal type"><option value="off" ${g.mode === 'off' ? 'selected' : ''}>No goal</option><option value="min" ${g.mode === 'min' ? 'selected' : ''}>At least</option><option value="max" ${g.mode === 'max' ? 'selected' : ''}>At most</option></select>
    <input type="number" step="any" min="0" name="target_${k}" value="${g.target ?? ''}" placeholder="${NU(k)}" aria-label="${esc(NL(k))} target"></div>`; };
  const cfg = JSON.stringify(S.boot.mcp_config || {}, null, 2);
  const auditLine = a => {
    const nm = (a.after && (a.after.name || a.after.kind)) || (a.before && (a.before.name || a.before.kind)) || '';
    let diff = '';
    if (a.action === 'update' && a.before && a.after && a.tbl !== 'settings' && a.tbl !== 'session_sets') {
      diff = Object.keys(a.after).filter(k => k !== 'updated_at' && JSON.stringify(a.before[k]) !== JSON.stringify(a.after[k])).map(k => `${k}: ${a.before[k] ?? '—'} → ${a.after[k] ?? '—'}`).join('; ');
    } else if (a.tbl === 'settings') diff = Object.keys(a.after || {}).join(', ');
    return `<tr><td class="small">${esc(a.ts.replace('T', ' '))}</td><td>${esc(a.actor)}</td><td>${esc(a.action)}</td><td>${esc(a.tbl.replace('_', ' '))}${a.row_id ? ' #' + a.row_id : ''} ${esc(nm)}</td><td class="small muted">${esc(diff)}</td></tr>`;
  };
  return `<header class="page-head"><div><p class="eyebrow">Settings</p><h1>Your forge</h1></div>${S.boot.mode === 'hosted' ? '<button class="btn ghost" type="button" data-act="logout">Log out</button>' : ''}</header>
  <section class="grid">
    <form class="card span-6" data-form="settings-basic">
      <div class="card-head"><h2>Units</h2></div>
      <div class="fields two"><label>Weight<select name="weight_unit"><option value="lb" ${s.weight_unit === 'lb' ? 'selected' : ''}>Pounds (lb)</option><option value="kg" ${s.weight_unit === 'kg' ? 'selected' : ''}>Kilograms (kg)</option></select></label>
        <label>Distance<select name="distance_unit"><option value="mi" ${s.distance_unit === 'mi' ? 'selected' : ''}>Miles (mi)</option><option value="km" ${s.distance_unit === 'km' ? 'selected' : ''}>Kilometres (km)</option></select></label></div>
      <p class="hint">Stored internally in kg/km, so switching never changes your data.</p>
      <div class="card-head" style="margin-top:20px"><h2>Day 1</h2></div>
      <div class="row" style="align-items:flex-end"><label style="flex:1">Start date (Day 1 of the forge)<input type="date" name="start_date" value="${esc(s.start_date || '')}"></label>
        <button class="btn" type="button" data-act="start-today">Make today Day 1</button></div>
      <p class="hint">Streaks, the day counter and insights count from this date. Anything logged earlier stays in History but doesn't count.</p>
      <div class="card-head" style="margin-top:20px"><h2>Streak rules</h2></div>
      <label class="check"><input type="checkbox" name="rest_days_count" ${s.rest_days_count ? 'checked' : ''}> Rest days extend the Full Forge streak</label>
      <p class="hint">Off (default): rest days are skipped, so they neither add to nor break the streak.</p>
      <label style="margin-top:10px">A day counts as “logged” with at least<input type="number" min="1" name="logging_min_entries" value="${s.logging_min_entries}" style="width:90px"> food entries</label>
      <label style="margin-top:10px">Goal-day streak uses<select name="goal_streak"><option value="">(off)</option>${NUT().map(k => `<option value="${k}" ${s.goal_streak === k ? 'selected' : ''}>${esc(NL(k))} goal</option>`).join('')}</select></label>
      <label style="margin-top:10px">Rest timer between sets (seconds)<input type="number" min="0" name="rest_timer_sec" value="${s.rest_timer_sec}" style="width:110px"></label>
      <div class="card-head" style="margin-top:20px"><h2>Motivation</h2></div>
      <label class="check"><input type="checkbox" name="quotes_enabled" ${s.quotes_enabled ? 'checked' : ''}> Show a short line under the Today header</label>
      <label style="margin-top:10px">Lines (one per line; one is shown per day)<textarea name="quotes" rows="6">${esc((s.quotes || []).join('\n'))}</textarea></label>
      <div class="row" style="margin-top:14px"><button class="btn primary">Save</button><button class="btn ghost" type="button" data-act="open-onboarding">Run setup again</button></div>
    </form>

    <form class="card span-6" data-form="settings-profile">
      <div class="card-head"><h2>Body profile</h2><span class="small muted">for the baseline burn</span></div>
      <p class="small muted">Used only to estimate what you burn on a day without exercise (Mifflin-St Jeor equation). Bodyweight comes from your latest weigh-in. Leave blank to turn the baseline off.</p>
      <div class="fields">
        <label>Sex (for the equation)<select name="sex"><option value="">Not set</option><option value="male" ${s.profile.sex === 'male' ? 'selected' : ''}>Male</option><option value="female" ${s.profile.sex === 'female' ? 'selected' : ''}>Female</option></select></label>
        <label>Height (cm)<input type="number" step="0.5" min="100" max="250" name="height_cm" value="${s.profile.height_cm ?? ''}"></label>
        <label>Age<input type="number" step="1" min="10" max="110" name="age" value="${s.profile.age ?? ''}"></label>
        <label class="wide">Daily life, not counting workouts<select name="activity">${[[1.2, 'Mostly sitting (desk job)'], [1.3, 'Some walking or standing'], [1.4, 'On my feet most of the day']].map(([v, l]) => `<option value="${v}" ${+s.profile.activity === v ? 'selected' : ''}>${l} (× ${v})</option>`).join('')}</select></label>
      </div>
      <p class="hint">Workouts are added on top from what you log, so pick the level for a day with no training. Age doesn't update itself; change it on your birthday.</p>
      <div class="row" style="margin-top:14px"><button class="btn primary">Save profile</button></div>
    </form>

    <form class="card span-6" data-form="settings-goals">
      <div class="card-head"><h2>Nutrition goals</h2></div>
      <p class="small muted">All optional. Nothing about your body or diet is assumed. Set only the ones you want compared.</p>
      <div class="nutr">${NUT().map(goalRow).join('')}</div>
      <div class="row" style="margin-top:14px"><button class="btn primary">Save goals</button></div>
      <div class="card-head" style="margin-top:22px"><h2>Claude logging</h2></div>
      <label>Plate calibration (Claude reads this when estimating)<textarea name="plate_note" rows="3" placeholder="e.g. My dinner plates are 10 inch. A typical full plate is about 1.5 cups of rice or grains plus 1 cup of curry or stew and some salad.">${esc(s.plate_note)}</textarea></label>
      <p class="hint">Plate count matters more than anything else in a dinner estimate. Measuring one typical plate once makes every later estimate better.</p>
      <div class="row" style="margin-top:10px"><button class="btn">Save note</button></div>
    </form>

    ${S.boot.mode === 'hosted' ? hostedConnectorCard() : localConnectorCard(P, cfg)}
    ${S.boot.mode === 'hosted' ? hostedDataCard(backups) : localDataCard(P, backups)}

    <div class="card span-6"><div class="card-head"><h2>Recently deleted</h2></div>
      <ul class="list">${deleted.slice(0, 30).map(d => `<li><span class="pill">${esc(d.tbl.replace('_', ' '))}</span><span>${esc(d.label)}</span><span class="small muted">${esc(d.date)}</span><span class="spacer"></span><button class="btn sm" type="button" data-act="restore" data-tbl="${d.tbl}" data-id="${d.id}">Restore</button></li>`).join('') || '<li class="muted small">Nothing deleted.</li>'}</ul></div>

    <div class="card span-12"><div class="card-head"><h2>Change log</h2><span class="small muted">latest ${audit.length}</span></div>
      <p class="small muted">Every create, edit and delete, by you (“app”) or Claude (“claude”), with before and after values.</p>
      <div class="table-wrap"><table><thead><tr><th>When</th><th>By</th><th>Action</th><th>What</th><th>Changed</th></tr></thead><tbody>${audit.map(auditLine).join('')}</tbody></table></div></div>
  </section>`;
};
A['start-today'] = async () => {
  if (!confirm('Make today Day 1? Streaks and the day counter restart from today. Nothing is deleted.')) return;
  S.boot.settings = await api('settings', 'POST', { start_date: todayISO() });
  toast('Today is Day 1. Light it up.');
  location.hash = '#/today';
};
FORMS['settings-basic'] = async (f, fd) => {
  const body = { weight_unit: fd.get('weight_unit'), distance_unit: fd.get('distance_unit'), rest_days_count: !!fd.get('rest_days_count'),
    start_date: fd.get('start_date') || st().start_date || todayISO(),
    logging_min_entries: Math.max(1, +fd.get('logging_min_entries') || 1), goal_streak: fd.get('goal_streak') || null,
    quotes_enabled: !!fd.get('quotes_enabled'), quotes: fd.get('quotes').split('\n').map(x => x.trim()).filter(Boolean), rest_timer_sec: +fd.get('rest_timer_sec') || 0 };
  S.boot.settings = await api('settings', 'POST', body);
  toast('Settings saved'); refresh();
};
FORMS['settings-profile'] = async (f, fd) => {
  const profile = { sex: fd.get('sex') || null, height_cm: numOrNull(fd.get('height_cm')), age: numOrNull(fd.get('age')), activity: Number(fd.get('activity')) || 1.2 };
  S.boot.settings = await api('settings', 'POST', { profile });
  toast('Profile saved'); refresh();
};
FORMS['settings-goals'] = async (f, fd) => {
  const goals = {};
  for (const k of NUT()) {
    const mode = fd.get('mode_' + k), target = numOrNull(fd.get('target_' + k));
    goals[k] = { mode: mode !== 'off' && target ? mode : 'off', target };
  }
  S.boot.settings = await api('settings', 'POST', { goals, plate_note: fd.get('plate_note') });
  toast('Saved'); refresh();
};
function localConnectorCard(P, cfg) {
  return `<div class="card span-12"><div class="card-head"><h2>Connect Claude Desktop</h2></div>
      <div class="grid"><div class="span-6">
        <p class="small">Once connected, Claude Desktop can log food and workouts and answer questions about your data. It reads and writes the same local database.</p>
        <ol class="small"><li>In Terminal, from the app folder, run: <pre>python3 forge.py setup-claude --write</pre>Or add the JSON on the right by hand to <code>${esc(P.claude_config)}</code>.</li>
          <li>Quit and reopen Claude Desktop.</li><li>Try: <i>“Dinner was 3 plates of chicken biryani with raita.”</i></li></ol></div>
        <div class="span-6"><pre id="mcp-cfg">${esc(cfg)}</pre><button class="btn sm" type="button" data-act="copy-cfg">Copy config</button></div></div></div>`;
}
function hostedConnectorCard() {
  return `<div class="card hot span-12"><div class="card-head"><h2>Connect Claude</h2><span class="pill hot">Works on desktop &amp; phone</span></div>
      <div class="grid"><div class="span-6">
        <p class="small">Add The Forge as a custom connector in Claude. Then, in any chat, Claude can log food and workouts and answer questions about your data.</p>
        <ol class="small"><li>Copy your private connector URL (on the right).</li>
          <li>In Claude: <b>Settings → Connectors → Add custom connector</b>. Name it “The Forge” and paste the URL. No OAuth fields are needed.</li>
          <li>In a chat, turn the connector on and try: <i>“Breakfast: my protein shake.”</i> or <i>“Dinner was 3 plates of chicken biryani with raita.”</i></li></ol>
        <p class="hint">The URL contains a secret key. Anyone with it can read and write your log, so treat it like a password. If it ever leaks, click “New URL” and the old one stops working immediately. Then update the connector in Claude.</p></div>
        <div class="span-6"><pre id="mcp-url">${esc(S.boot.mcp_url)}</pre>
          <div class="row"><button class="btn sm primary" type="button" data-act="copy-url">Copy URL</button><button class="btn sm danger" type="button" data-act="rotate-url">New URL (revoke old)</button></div></div></div></div>`;
}
function localDataCard(P, backups) {
  return `<div class="card span-6"><div class="card-head"><h2>Your data</h2></div>
      <p class="small">Everything lives in one file on this Mac:</p><pre>${esc(P.db)}</pre>
      <p class="small">Automatic backups (daily when the app runs; also before any import, restore or upgrade):</p><pre>${esc(P.backups)}</pre>
      <div class="row" style="margin-top:12px"><a class="btn primary" href="/api/export" download>Export (JSON)</a>
        <label class="btn" style="margin:0">Import / restore JSON<input type="file" accept="application/json,.json" data-change="import" hidden></label>
        <button class="btn ghost" type="button" data-act="backup-now">Back up now</button></div>
      <p class="hint">Importing replaces all current data with the file's contents. A backup is made first.</p>
      <details style="margin-top:10px"><summary>${backups.length} backup file${backups.length === 1 ? '' : 's'}</summary><ul class="list small">${backups.slice(0, 40).map(b => `<li><code>${esc(b.file)}</code><span class="muted">${fmtN(b.bytes / 1024)} KB</span></li>`).join('')}</ul></details></div>`;
}
function hostedDataCard(snaps) {
  return `<div class="card span-6"><div class="card-head"><h2>Your data</h2></div>
      <p class="small">Stored in your Neon Postgres database. A full snapshot is saved inside the database once a day (last 30 kept), and before every import or restore.</p>
      <div class="row" style="margin-top:12px"><a class="btn primary" href="/api/export" download>Export (JSON)</a>
        <label class="btn" style="margin:0">Import JSON<input type="file" accept="application/json,.json" data-change="import" hidden></label>
        <button class="btn ghost" type="button" data-act="backup-now">Snapshot now</button></div>
      <p class="hint">Download an export now and then and keep it somewhere you control. It's the copy that doesn't depend on any hosting provider.</p>
      <details style="margin-top:10px"><summary>${snaps.length} snapshot${snaps.length === 1 ? '' : 's'}</summary><ul class="list small">${snaps.map(b => `<li><span>${esc(b.ts.replace('T', ' '))}</span><span class="pill">${esc(b.reason)}</span><span class="muted">${fmtN(b.bytes / 1024)} KB</span><span class="spacer"></span><button class="btn sm" type="button" data-act="restore-snap" data-id="${b.id}">Restore</button></li>`).join('') || '<li class="muted">None yet. The first one is made today.</li>'}</ul></details>
      <hr><form data-form="change-password" class="fields two"><label>Current password<input type="password" name="current" autocomplete="current-password" required></label>
        <label>New password<input type="password" name="password" autocomplete="new-password" minlength="8" required></label>
        <div class="wide row"><button class="btn sm">Change password</button><span class="hint">Signs out all other devices.</span></div></form></div>`;
}
A['copy-url'] = async () => { try { await navigator.clipboard.writeText(S.boot.mcp_url); toast('Connector URL copied'); } catch (e) { toast('Copy failed; select the text manually', { err: true }); } };
A['rotate-url'] = async () => {
  if (!confirm('Make a new connector URL? The current one stops working right away. You will need to update the connector in Claude.')) return;
  await api('auth/rotate_connector', 'POST', {}); await loadBoot(); toast('New URL created. Update it in Claude.'); refresh();
};
A['restore-snap'] = async el => {
  if (!confirm('Restore this snapshot? Current data is replaced. A snapshot of the current state is taken first.')) return;
  await api(`snapshots/${el.dataset.id}/restore`, 'POST', {}); await loadBoot(); toast('Snapshot restored'); refresh();
};
FORMS['change-password'] = async (f, fd) => {
  await api('auth/password', 'POST', { current: fd.get('current'), password: fd.get('password') });
  f.reset(); toast('Password changed');
};
A['copy-cfg'] = async () => { try { await navigator.clipboard.writeText($('#mcp-cfg').textContent); toast('Copied'); } catch (e) { toast('Copy failed; select the text manually', { err: true }); } };
A['backup-now'] = async () => { const r = await api('backup', 'POST', {}); toast(S.boot.mode === 'hosted' ? 'Snapshot saved' : 'Backup written'); refresh(); return r; };
A.restore = async el => { await api(`restore/${el.dataset.tbl}/${el.dataset.id}`, 'POST', {}); toast('Restored'); refresh(); };
CH.import = async el => {
  const file = el.files[0];
  if (!file) return;
  let data;
  try { data = JSON.parse(await file.text()); } catch (e) { return toast('That file is not valid JSON', { err: true }); }
  if (data.format !== 'the-forge-export') return toast('That is not a Forge export file', { err: true });
  const n = Object.values(data.tables || {}).reduce((a, r) => a + r.length, 0);
  if (!confirm(`Replace ALL current data with this export (${n} rows, exported ${data.exported_at})?\nYour current data is backed up first.`)) { el.value = ''; return; }
  const r = await api('import', 'POST', data);
  await loadBoot();
  toast('Imported. Previous data backed up.');
  console.info('Backup before import:', r.backup);
  refresh();
};

// ------------------------------------------------------------------ onboarding
function openOnboarding(step = 0) {
  const s = st();
  const steps = [
    `<h2>Welcome to the Forge</h2><p class="muted" style="margin-top:10px">Your training and fuel log. ${S.boot.mode === 'hosted' ? 'It lives in your own Neon database, behind your password.' : 'It runs on this Mac and your data stays in a local file.'} No ads, no tracking.</p>
     <p class="muted">Setup takes a minute. Every step can be skipped or changed later in Settings.</p>`,
    `<h2>Units</h2><div class="fields two" style="margin-top:14px"><label>Weight<select name="weight_unit"><option value="lb" ${s.weight_unit === 'lb' ? 'selected' : ''}>lb</option><option value="kg" ${s.weight_unit === 'kg' ? 'selected' : ''}>kg</option></select></label>
     <label>Distance<select name="distance_unit"><option value="mi" ${s.distance_unit === 'mi' ? 'selected' : ''}>mi</option><option value="km" ${s.distance_unit === 'km' ? 'selected' : ''}>km</option></select></label></div>`,
    `<h2>Bodyweight <span class="faint small" style="text-transform:none">(optional)</span></h2><p class="muted small" style="margin-top:8px">Used only to estimate calories burned during workouts. Skip it if you'd rather not.</p>
     <label>Current bodyweight (${s.weight_unit})<input type="number" step="0.1" name="bw" placeholder="skip"></label>`,
    `<h2>Goals <span class="faint small" style="text-transform:none">(optional)</span></h2><p class="muted small" style="margin-top:8px">Leave blank for no goal. Totals still show, just without a target.</p>
     <div class="fields two"><label>Calories, at most<input type="number" name="g_kcal" value="${s.goals.kcal.mode === 'max' ? s.goals.kcal.target : ''}" placeholder="none"></label>
     <label>Protein, at least (g)<input type="number" name="g_protein" value="${s.goals.protein_g.mode === 'min' ? s.goals.protein_g.target : ''}" placeholder="none"></label>
     <label>Fiber, at least (g)<input type="number" name="g_fiber" value="${s.goals.fiber_g.mode === 'min' ? s.goals.fiber_g.target : ''}" placeholder="none"></label></div>
     <p class="hint">Not sure what's right for you? A doctor or registered dietitian can help. The Forge doesn't recommend targets.</p>`,
    `<h2>Your week</h2><p class="muted small" style="margin-top:8px">Pre-loaded from what you described. Change days and times in Train → Edit.</p>
     <table style="margin-top:10px"><tbody>${S.boot.routines.map(r => `<tr><td><b>${esc(r.name)}</b></td><td>${r.days.map(d => DAYS[d]).join(' ')}</td><td class="n">${fmtN(r.minutes)} min</td></tr>`).join('')}</tbody></table>
     <p class="small muted" style="margin-top:12px">A <b>Full Forge day</b> means every session planned for that day is done. Sunday is a rest day and doesn't break the streak.</p>
     <p class="small muted">Saved for one-tap logging: <b>Avocado & tomato breakfast</b> (~${fmtN((S.boot.saved_meals[0] || { totals: {} }).totals.kcal)} kcal) and <b>Protein shake</b> (~${fmtN((S.boot.saved_meals[1] || { totals: {} }).totals.kcal)} kcal). Both are generic estimates. Copy in your protein powder and milk labels to make them accurate.</p>`,
  ];
  const last = step === steps.length - 1;
  modal(`<form data-form="onboarding" data-step="${step}"><div class="onb-steps">${steps.map((_, i) => `<i class="${i <= step ? 'on' : ''}"></i>`).join('')}</div>${steps[step]}
    <div class="modal-foot"><div class="left">${step ? '<button class="btn ghost" type="button" data-act="onb-back">Back</button>' : ''}</div>
    ${!last ? '<button class="btn ghost" type="button" data-act="onb-skip">Skip setup</button>' : ''}<button class="btn primary">${last ? 'Enter the Forge' : 'Next'}</button></div></form>`);
}
FORMS.onboarding = async (f, fd) => {
  const step = +f.dataset.step;
  if (fd.has('weight_unit')) S.boot.settings = await api('settings', 'POST', { weight_unit: fd.get('weight_unit'), distance_unit: fd.get('distance_unit') });
  if (fd.get('bw')) await api('measurements', 'POST', { kind: 'bodyweight', value: Number(fd.get('bw')), unit: st().weight_unit });
  if (fd.has('g_kcal')) {
    const goals = JSON.parse(JSON.stringify(st().goals));
    const setG = (k, mode, v) => { goals[k] = v ? { mode, target: Number(v) } : { mode: 'off', target: null }; };
    setG('kcal', 'max', fd.get('g_kcal')); setG('protein_g', 'min', fd.get('g_protein')); setG('fiber_g', 'min', fd.get('g_fiber'));
    S.boot.settings = await api('settings', 'POST', { goals });
  }
  if (step >= 4) return finishOnboarding();
  openOnboarding(step + 1);
};
async function finishOnboarding() {
  const body = { onboarded: true };
  if (!st().start_date) body.start_date = todayISO();
  S.boot.settings = await api('settings', 'POST', body);
  closeModal(); refresh();
}
A['onb-back'] = el => openOnboarding(Math.max(0, +el.closest('form').dataset.step - 1));
A['onb-skip'] = () => finishOnboarding();
A['open-onboarding'] = () => openOnboarding(0);

// ------------------------------------------------------------------ gate (login) & boot
function embers(n = 26) {
  return `<div class="embers" aria-hidden="true">${Array.from({ length: n }, () => `<span style="left:${(Math.random() * 100).toFixed(1)}%;--dx:${((Math.random() - .5) * 160).toFixed(0)}px;animation-duration:${(6 + Math.random() * 8).toFixed(1)}s;animation-delay:${(-Math.random() * 12).toFixed(1)}s;transform:scale(${(.5 + Math.random()).toFixed(2)})"></span>`).join('')}</div>`;
}
function showGate(setup) {
  $('#app').hidden = true;
  $('#gate-root').innerHTML = `<section class="gate">${embers()}
    <div class="gate-inner">
      <h1 class="wordmark"><span class="the">The</span><span class="forge">Forge</span></h1>
      <p class="tag">${setup ? 'Light the fire. Choose your password.' : 'Show up. The fire does the rest.'}</p>
      <form data-form="${setup ? 'gate-setup' : 'gate-login'}">
        <label>${setup ? 'New password (8+ characters)' : 'Password'}<input type="password" name="password" autocomplete="${setup ? 'new-password' : 'current-password'}" required minlength="${setup ? 8 : 1}" autofocus></label>
        ${setup ? '<label>Repeat it<input type="password" name="password2" autocomplete="new-password" required></label>' : ''}
        <p class="err" id="gate-err"></p>
        <button class="btn primary xl">${setup ? 'Light the forge' : 'Enter'}</button>
        ${setup ? '<p class="hint">This site is public, so set the password now. It protects everything here.</p>' : ''}
      </form>
    </div></section>`;
  const f = $('#gate-root input'); if (f) f.focus();
}
async function gateSubmit(path, body) {
  const r = await fetch('/api/auth/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) { $('#gate-err').textContent = d.error || 'Something went wrong'; return; }
  $('#gate-root').innerHTML = '';
  await enter();
}
FORMS['gate-login'] = (f, fd) => gateSubmit('login', { password: fd.get('password') });
FORMS['gate-setup'] = (f, fd) => {
  if (fd.get('password') !== fd.get('password2')) { $('#gate-err').textContent = "The two passwords don't match."; return; }
  return gateSubmit('setup', { password: fd.get('password') });
};
async function enter() {
  await loadBoot();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (tz && st().timezone !== tz) { try { S.boot.settings = await api('settings', 'POST', { timezone: tz }); } catch (e) { /* non-fatal */ } }
  $('#app').hidden = false;
  $('#top-date').textContent = new Date().toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  render();
}
A.logout = async () => { await fetch('/api/auth/logout', { method: 'POST' }); location.hash = '#/today'; showGate(false); };

(async () => {
  try {
    const a = await (await fetch('/api/auth')).json();
    if (a.required && !a.authed) return showGate(a.setup_needed);
    await enter();
  } catch (e) {
    $('#app').hidden = false;
    $('#main').innerHTML = `<div class="card"><h2>Can't reach the Forge server</h2><p class="muted">${esc(e.message)}</p></div>`;
  }
})();
