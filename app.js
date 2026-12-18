// PrintCast app. Plain script, no build step.
{
const APP_VERSION = '18';   // keep in step with ?v= in index.html
const MATS = ['PLA', 'PETG', 'ABS', 'ASA', 'TPU', 'Nylon'];
const sb = window.supabase.createClient(window.PRINTCAST.url, window.PRINTCAST.key);
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const money = c => '$' + (c / 100).toFixed(c % 100 ? 2 : 0);

// ---------- State ----------
let me = null;          // { id, handle }
let isDispatcher = false;
let machines = [];      // my machines
let jobs = [];
let passes = [];        // { job_id, printer_id }
let files = [];         // job_files rows
let handles = {};       // user id -> handle
let view = 'feed';
let signUpMode = false;

// ---------- Small helpers ----------
function toast(text, ms = 3500) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, ms);
}
function localISO(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function daysUntil(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const due = new Date(y, m - 1, d);
  const t = new Date(); t.setHours(0, 0, 0, 0);
  return Math.round((due - t) / 86400000);
}
function dueText(dateStr) {
  const n = daysUntil(dateStr);
  return n < 0 ? `${-n} days late` : n === 0 ? 'due today' : n === 1 ? 'due tomorrow' : `due in ${n} days`;
}
function ago(ts) {
  const m = Math.round((Date.now() - new Date(ts)) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}
const fits = j => machines.some(m => m.materials.includes(j.material) && m.bed_mm >= j.max_part_mm);
const FILE_TYPES = ['stl', '3mf', 'step', 'stp', 'obj', 'gcode', 'bgcode'];
const MAX_FILE = 50 * 1024 * 1024;
const mb = n => n < 1048576 ? Math.max(1, Math.round(n / 1024)) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
const safeName = n => n.replace(/[^A-Za-z0-9._-]+/g, '_').slice(-120);
// ---------- Print time estimates ----------
// Average plastic flow including travel and acceleration, mm³ per second.
const SPEEDS = {
  standard: { label: 'Standard', eg: 'Ender 3, Prusa MK3', flow: 4, layerSec: 3 },
  fast: { label: 'Fast', eg: 'Prusa MK4, Ender 3 V3', flow: 9, layerSec: 2 },
  high: { label: 'High-speed', eg: 'Bambu, Creality K1, Voron', flow: 14, layerSec: 2 }
};
const hasStats = f => f && f.volume_mm3 > 0 && f.area_mm2 > 0 && f.height_mm > 0;
// Walls and top/bottom are roughly 1 mm of solid plastic over the surface;
// the inside is about 15% infill. Plus layer changes, and 5 minutes of warm-up.
const plasticMm3 = f => {
  const shell = Math.min(f.volume_mm3, f.area_mm2 * 1.0);
  return shell + Math.max(0, f.volume_mm3 - shell) * 0.15;
};
function estimateHours(stats, qty, speed) {
  const s = SPEEDS[speed] || SPEEDS.fast;
  let sec = 0;
  for (const f of stats) sec += plasticMm3(f) / s.flow + (f.height_mm / 0.2) * s.layerSec;
  return (sec * Math.max(1, qty) + 300) / 3600;
}

// Filament: grams from the material's density, metres of 1.75 mm filament.
const DENSITY = { PLA: 1.24, PETG: 1.27, ABS: 1.04, ASA: 1.07, TPU: 1.21, Nylon: 1.14 };
function estimateFilament(stats, qty, material) {
  const mm3 = stats.reduce((a, f) => a + plasticMm3(f), 0) * Math.max(1, qty);
  return { grams: mm3 / 1000 * (DENSITY[material] || 1.24), metres: mm3 / (Math.PI * 0.875 ** 2) / 1000 };
}
const fmtGrams = g => g < 10 ? `${Math.max(1, Math.round(g))} g` : g < 1000 ? `${Math.round(g / 5) * 5} g` : `${(g / 1000).toFixed(1)} kg`;
const fmtMetres = m => m < 10 ? `${m.toFixed(1)} m` : `${Math.round(m)} m`;

function filamentLine(j) {
  const stats = files.filter(f => f.job_id === j.id && hasStats(f));
  if (!stats.length) return '';
  const { grams, metres } = estimateFilament(stats, j.qty, j.material);
  return `<p class="est">Filament: about <i>${fmtGrams(grams)}</i> (${fmtMetres(metres)}) of ${esc(j.material)}</p>`;
}
const fmtHours = h => h < 1 ? `${Math.max(5, Math.round(h * 12) * 5)} min` : `${(Math.round(h * 2) / 2).toString()} h`;

function estimateLine(j) {
  const stats = files.filter(f => f.job_id === j.id && hasStats(f));
  if (!stats.length) return '';
  const mine = machines.filter(m => m.materials.includes(j.material) && m.bed_mm >= j.max_part_mm);
  if (!mine.length) return '';
  const rows = mine.map(m => `<li><span>${esc(m.model)}</span> about <i>${fmtHours(estimateHours(stats, j.qty, m.speed))}</i></li>`);
  return `<div class="est">Estimated print time:<ul class="times">${rows.join('')}</ul></div>`;
}

const STATUS = { open: 'Open', taken: 'Taken', printing: 'Printing', shipped: 'Shipped', delivered: 'Delivered', cancelled: 'Cancelled' };

// ---------- Sign in / sign up ----------
function setMode(up) {
  signUpMode = up;
  $('tab-in').setAttribute('aria-pressed', String(!up));
  $('tab-up').setAttribute('aria-pressed', String(up));
  $('handle-l').hidden = !up;
  $('auth-go').textContent = up ? 'Create account' : 'Sign in';
  $('forgot').hidden = up;
  $('password').autocomplete = up ? 'new-password' : 'current-password';
  $('auth-msg').textContent = '';
}
$('tab-in').addEventListener('click', () => setMode(false));
$('tab-up').addEventListener('click', () => setMode(true));

$('authf').addEventListener('submit', async e => {
  e.preventDefault();
  const msg = $('auth-msg');
  msg.className = 'msg'; msg.textContent = '';
  $('auth-go').disabled = true;
  const email = $('email').value.trim(), password = $('password').value;
  try {
    if (signUpMode) {
      const { data, error } = await sb.auth.signUp({
        email, password,
        options: { data: { handle: $('handle').value.trim() }, emailRedirectTo: location.origin + location.pathname }
      });
      if (error) throw error;
      if (!data.session) {
        msg.className = 'msg ok';
        msg.textContent = 'Check your email and tap the link to finish signing up.';
      }
    } else {
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw error;
    }
  } catch (err) {
    msg.textContent = err.message || 'Something went wrong.';
  } finally {
    $('auth-go').disabled = false;
  }
});

// Forgot password: email a link that brings them back here to set a new one.
$('forgot').addEventListener('click', async () => {
  const msg = $('auth-msg');
  const email = $('email').value.trim();
  if (!email) { msg.className = 'msg'; msg.textContent = 'Type your email above first, then tap Forgot password.'; return; }
  $('forgot').disabled = true;
  const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
  $('forgot').disabled = false;
  msg.className = error ? 'msg' : 'msg ok';
  msg.textContent = error ? error.message : 'If that email has an account, a reset link is on its way. Open it on this device.';
});

let recovering = false;
$('resetf').addEventListener('submit', async e => {
  e.preventDefault();
  const { error } = await sb.auth.updateUser({ password: $('newpw').value });
  if (error) { $('reset-msg').textContent = error.message; return; }
  recovering = false;
  $('resetf').hidden = true; $('authf').hidden = false; $('newpw').value = '';
  toast('Password changed.');
  onSession((await sb.auth.getSession()).data.session);
});

// ---------- Loading data ----------
async function loadMe(user) {
  const [{ data: prof }, { data: disp }, { data: mach }] = await Promise.all([
    sb.from('profiles').select('id, handle').eq('id', user.id).maybeSingle(),
    sb.from('dispatchers').select('user_id').eq('user_id', user.id).maybeSingle(),
    sb.from('machines').select('*').eq('owner_id', user.id).order('id')
  ]);
  me = prof || { id: user.id, handle: user.email };
  isDispatcher = !!disp;
  machines = mach || [];
  view = isDispatcher ? 'cast' : machines.length ? 'feed' : 'printers';
}

async function loadJobs() {
  if (!me) return;
  const [{ data: j, error }, { data: p }, { data: h }, { data: f }] = await Promise.all([
    sb.from('jobs').select('*').order('created_at', { ascending: false }),
    sb.from('job_passes').select('job_id, printer_id'),
    sb.from('profiles').select('id, handle'),
    sb.from('job_files').select('*').order('id')
  ]);
  if (error) { toast('Could not load jobs: ' + error.message); return; }
  jobs = j || [];
  passes = p || [];
  files = f || [];
  handles = Object.fromEntries((h || []).map(x => [x.id, x.handle]));
  render();
}

// ---------- Rendering ----------
const TABS = () => [
  ...(isDispatcher ? [['cast', 'Cast jobs']] : []),
  ['feed', 'Job feed'],
  ['work', 'My work'],
  ['printers', 'My printers']
];

const okThumb = t => typeof t === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(t);
function thumbRow(list) {
  const pics = list.filter(f => okThumb(f.thumb));
  return pics.length ? `<div class="thumbs">${pics.map(f => `<button type="button" data-zoom="${f.id}" aria-label="Show preview of ${esc(f.name)}"><img src="${f.thumb}" alt="Preview of ${esc(f.name)}" loading="lazy"></button>`).join('')}</div>` : '';
}

// Preview pictures are drawn by thumb.js, which is only loaded when casting.
let thumbMod = null;
const analysed = new Map();   // File -> { thumb, stats, error }, made when the file is picked
async function analyse(file, colour) {
  const key = file;
  const hit = analysed.get(key);
  if (hit && hit.colour === colour) return hit;
  let res = { thumb: null, stats: null, size: null, error: '', colour };
  if (/\.(stl|3mf|obj)$/i.test(file.name)) {
    try {
      thumbMod = thumbMod || await import('./thumb.js?v=' + APP_VERSION);
      res.thumb = await thumbMod.makeThumb(file, colour);
      res.stats = thumbMod.lastStats;
      res.size = thumbMod.lastSize;
      if (!res.thumb) res.error = thumbMod.lastError || 'could not draw it';
    } catch (e) {
      res.error = 'preview tool did not load (' + (e.message || e) + ')';
    }
  }
  analysed.set(key, res);
  return res;
}

function fileLine(j) {
  const list = files.filter(f => f.job_id === j.id);
  if (!list.length) return '';
  const pics = thumbRow(list);
  // In Job feed and My work everyone sees the printer's view: no download until taken.
  // The dispatcher can always get their own files from Cast jobs.
  if (j.taken_by === me.id || (isDispatcher && view === 'cast'))
    return pics + `<div class="files">${list.map(f => `<button type="button" data-dl="${f.id}" title="${esc(f.name)}">Download ${esc(f.name)}</button>`).join('')}</div>`;
  const total = list.reduce((a, f) => a + Number(f.size_bytes), 0);
  return pics + `<div class="files"><span class="sub">${list.length} print file${list.length > 1 ? 's' : ''} · ${mb(total)} · download after you take the job</span></div>`;
}

function jobCard(j, actions = '', extra = '') {
  const rate = (j.pay_cents / 100 / j.print_hours).toFixed(2);
  return `<article class="job">
    <div><div class="jn">${esc(j.name)}</div><div class="sub">Cast ${esc(ago(j.created_at))}${extra}</div></div>
    <div><div class="pay">${money(j.pay_cents)}</div><div class="rate">$${rate} / print hr</div></div>
    <div class="spec"><span><i>${esc(j.material)}</i></span><span><i>${esc(j.color)}</i></span>
      <span>×<i>${esc(j.qty)}</i></span><span><i>${esc(j.print_hours)}</i> h printing</span>
      <span>up to <i>${esc(j.max_part_mm)}</i> mm</span><span><i>${esc(dueText(j.due_date))}</i></span><span>${esc(j.ship)}</span></div>
    ${view === 'feed' || view === 'work' ? estimateLine(j) : ''}
    ${filamentLine(j)}
    ${j.notes ? `<p class="note">${esc(j.notes)}</p>` : ''}
    ${fileLine(j)}
    ${actions ? `<div class="act">${actions}</div>` : ''}
  </article>`;
}

const speedOptions = cur => Object.entries(SPEEDS).map(([k, s]) => `<option value="${k}"${k === (cur || 'fast') ? ' selected' : ''}>${s.label} (${s.eg})</option>`).join('');

function render() {
  $('me').innerHTML = `${esc(me.handle)}${isDispatcher ? ' · dispatcher' : ''} <button type="button" id="out">Sign out</button>`;
  $('tabs').innerHTML = TABS().map(([k, t]) => `<button type="button" data-view="${k}" aria-pressed="${k === view}">${t}</button>`).join('');
  for (const [k] of [['feed'], ['work'], ['printers'], ['cast']]) $('v-' + k).hidden = k !== view;

  // Feed
  const passed = new Set(passes.filter(p => p.printer_id === me.id).map(p => p.job_id));
  const feed = jobs.filter(j => j.status === 'open' && fits(j) && !passed.has(j.id));
  $('feed-rig').textContent = machines.length
    ? `Showing jobs that fit: ${machines.map(m => m.model).join(', ')}`
    : '';
  $('feed').innerHTML = !machines.length
    ? `<div class="empty">Add your printer first, so we only show jobs it can handle.<br><br><button type="button" class="go" data-view="printers">Add a printer</button></div>`
    : feed.length
      ? feed.map(j => jobCard(j, `<button type="button" data-pass="${j.id}">Pass</button><button type="button" class="go" data-take="${j.id}">Take for ${money(j.pay_cents)}</button>`)).join('')
      : `<div class="empty">No open jobs that fit your printers right now.<br>New ones appear here as soon as they're cast.</div>`;

  // My work
  const work = jobs.filter(j => j.taken_by === me.id);
  $('work').innerHTML = work.length ? work.map(j => {
    let act = '';
    if (j.status === 'taken') act = `<button type="button" class="go" data-adv="printing" data-id="${j.id}">Start printing</button>`;
    if (j.status === 'taken' || j.status === 'printing')
      act += `<input id="trk-${j.id}" placeholder="Tracking number (optional)" aria-label="Tracking number"><button type="button" data-adv="shipped" data-id="${j.id}">Mark shipped</button>`;
    const tag = `<span class="tag ${j.status === 'delivered' ? 'done' : ''}">${STATUS[j.status]}</span>`;
    return jobCard(j, act, ` · ${tag}${j.tracking ? ' · tracking ' + esc(j.tracking) : ''}`);
  }).join('') : `<div class="empty">Jobs you take show up here.</div>`;

  // My printers
  $('machines').innerHTML = machines.length ? machines.map(m => `<div class="mach"><div><b>${esc(m.model)}</b><div class="sub">${esc(m.bed_mm)} mm bed · ${esc(m.materials.join(', ') || 'no materials')}</div>
    <label class="spd">Speed<select data-speed-m="${m.id}">${speedOptions(m.speed)}</select></label></div><button type="button" data-delm="${m.id}" data-confirm="Tap again to remove">Remove</button></div>`).join('') : '';

  // Cast (dispatcher)
  if (isDispatcher) {
    const mine = jobs.filter(j => j.created_by === me.id);
    const done = mine.filter(j => j.status === 'delivered' || j.status === 'cancelled').length;
    $('clear-done').hidden = !done;
    delete $('clear-done').dataset.armed;
    $('clear-done').textContent = `Remove all finished (${done})`;
    $('mine').innerHTML = mine.length ? mine.map(j => {
      const n = passes.filter(p => p.job_id === j.id).length;
      const who = j.taken_by ? ` · ${esc(handles[j.taken_by] || 'a printer')}` : '';
      let act = '';
      const cancel = `<button type="button" data-cancel="${j.id}" data-confirm="Tap again to cancel">Cancel job</button>`;
      if (j.status === 'open') act = cancel;
      if (j.status === 'shipped' || j.status === 'printing' || j.status === 'taken') act = cancel + `<button type="button" class="go" data-delivered="${j.id}">Confirm delivered</button>`;
      if (j.status === 'delivered' || j.status === 'cancelled') act = `<button type="button" data-remove="${j.id}" data-confirm="Tap again to remove">Remove</button>`;
      const tag = `<span class="tag ${j.status === 'open' ? 'open' : j.status === 'delivered' ? 'done' : ''}">${STATUS[j.status]}${who}</span>`;
      return jobCard(j, act, ` · ${tag} · ${n} passed${j.tracking ? ' · tracking ' + esc(j.tracking) : ''}`);
    }).join('') : `<div class="empty">Jobs you cast show up here with who took them.</div>`;
  }
  castHint();
}

function castHint() {
  const pay = +$('c-pay').value, hrs = +$('c-hrs').value;
  $('cast-hint').textContent = pay && hrs ? `$${(pay / hrs).toFixed(2)} per print hour` : '';
}

// ---------- Actions ----------
document.addEventListener('click', async e => {
  const b = e.target.closest('button');
  if (!b) return;
  const d = b.dataset;
  if (b.id === 'out') { await sb.auth.signOut(); return; }
  if (b.id === 'notify-on') { notifyOn(b); return; }
  if (b.id === 'notify-off') { notifyOff(b); return; }

  // Buttons that delete or cancel need a second tap within 4 seconds.
  if (d.confirm && !d.armed) {
    d.armed = '1';
    d.label = b.textContent;
    b.textContent = d.confirm;
    setTimeout(() => { if (b.isConnected) { b.textContent = d.label; delete b.dataset.armed; } }, 4000);
    return;
  }
  if (d.remove || b.id === 'clear-done') {
    b.disabled = true;
    const ids = d.remove ? [+d.remove]
      : jobs.filter(j => j.created_by === me.id && (j.status === 'delivered' || j.status === 'cancelled')).map(j => j.id);
    const n = await removeJobs(ids);
    toast(n === ids.length ? `Removed ${n} job${n === 1 ? '' : 's'}.` : `Removed ${n} of ${ids.length} jobs. Try again for the rest.`);
    await loadJobs();
    return;
  }
  if (d.view) { view = d.view; render(); window.scrollTo(0, 0); return; }

  if (d.zoom) {
    const f = files.find(x => x.id === +d.zoom);
    if (!f || !okThumb(f.thumb)) return;
    $('zoom-img').src = f.thumb;
    $('zoom-img').alt = 'Preview of ' + f.name;
    $('zoom-cap').textContent = f.name;
    $('zoom').hidden = false;
    $('zoom-close').focus();
    return;
  }
  if (b.id === 'zoom-close') { $('zoom').hidden = true; return; }
  if (d.dl) {
    const f = files.find(x => x.id === +d.dl);
    if (!f) return;
    b.disabled = true;
    const { data, error } = await sb.storage.from('job-files').createSignedUrl(f.path, 600, { download: f.name });
    b.disabled = false;
    if (error) { toast('Could not get the file: ' + error.message); return; }
    location.href = data.signedUrl;
    return;
  }
  if (d.take) {
    b.disabled = true;
    const { error } = await sb.rpc('take_job', { p_job: +d.take });
    if (error) toast(error.message.includes('already took') ? 'Too slow — someone else took that one.' : error.message);
    else { toast('Job is yours. It\'s under My work.'); }
    await loadJobs();
  }
  if (d.pass) {
    b.disabled = true;
    const { error } = await sb.from('job_passes').insert({ job_id: +d.pass });
    if (error) toast(error.message);
    await loadJobs();
  }
  if (d.adv) {
    b.disabled = true;
    const trk = $('trk-' + d.id)?.value.trim() || null;
    const { error } = await sb.rpc('advance_job', { p_job: +d.id, p_status: d.adv, p_tracking: d.adv === 'shipped' ? trk : null });
    if (error) toast(error.message); else toast(d.adv === 'shipped' ? 'Marked shipped.' : 'Marked printing.');
    await loadJobs();
  }
  if (d.cancel || d.delivered) {
    b.disabled = true;
    const id = +(d.cancel || d.delivered);
    const { error } = await sb.from('jobs').update({ status: d.cancel ? 'cancelled' : 'delivered' }).eq('id', id);
    if (error) toast(error.message);
    await loadJobs();
  }
  if (d.delm) {
    b.disabled = true;
    const { error } = await sb.from('machines').delete().eq('id', +d.delm);
    if (error) toast(error.message);
    machines = machines.filter(m => m.id !== +d.delm);
    render();
  }
});

// Delete jobs and their print files. Files go first, so none are left orphaned.
async function removeJobs(ids) {
  let n = 0;
  for (const id of ids) {
    const paths = files.filter(f => f.job_id === id).map(f => f.path);
    if (paths.length) {
      const { error } = await sb.storage.from('job-files').remove(paths);
      if (error) continue;
    }
    const { error } = await sb.from('jobs').delete().eq('id', id);
    if (!error) n++;
  }
  return n;
}

// Changing a printer's speed saves straight away.
$('machines').addEventListener('change', async e => {
  const sel = e.target.closest('[data-speed-m]');
  if (!sel) return;
  const id = +sel.dataset.speedM;
  const { error } = await sb.from('machines').update({ speed: sel.value }).eq('id', id);
  if (error) { toast('Could not save: ' + error.message); return; }
  const m = machines.find(x => x.id === id);
  if (m) m.speed = sel.value;
  toast('Speed saved. Time estimates updated.');
  render();
});

$('machf').addEventListener('submit', async e => {
  e.preventDefault();
  const mats = [...document.querySelectorAll('#m-mats input:checked')].map(i => i.value);
  if (!mats.length) { toast('Tick at least one material.'); return; }
  const { data, error } = await sb.from('machines')
    .insert({ model: $('m-model').value.trim(), bed_mm: +$('m-bed').value, materials: mats, speed: $('m-speed').value })
    .select().single();
  if (error) { toast(error.message); return; }
  machines.push(data);
  $('m-model').value = '';
  toast('Printer added. Matching jobs now show in your feed.');
  render();
});

$('castf').addEventListener('submit', async e => {
  e.preventDefault();
  const row = {
    name: $('c-name').value.trim(), material: $('c-mat').value, color: $('c-col').value.trim(),
    qty: +$('c-qty').value, print_hours: +$('c-hrs').value, max_part_mm: +$('c-size').value,
    due_date: $('c-due').value, pay_cents: Math.round(+$('c-pay').value * 100),
    ship: $('c-ship').value, notes: $('c-notes').value.trim()
  };
  const picked = [...pickedFiles];
  const bad = picked.find(f => !FILE_TYPES.includes(f.name.split('.').pop().toLowerCase()));
  if (bad) { toast(`${bad.name} isn't a print file. Use STL, 3MF, STEP, OBJ or G-code.`); return; }
  const big = picked.find(f => f.size > MAX_FILE);
  if (big) { toast(`${big.name} is ${mb(big.size)}. The limit is 50 MB per file.`); return; }

  const go = $('cast-go');
  go.disabled = true;
  try {
    const { data: job, error } = await sb.from('jobs').insert(row).select('id').single();
    if (error) { toast(error.message); return; }
    const failed = [], noPreview = [];
    for (const [i, f] of picked.entries()) {
      go.textContent = `Preparing ${i + 1} of ${picked.length}…`;
      const { thumb, stats, error: thumbError } = await analyse(f, row.color);
      if (!thumb && thumbError) noPreview.push(`${f.name}: ${thumbError}`);
      go.textContent = `Uploading ${i + 1} of ${picked.length}…`;
      const path = `${job.id}/${Date.now()}-${safeName(f.name)}`;
      const up = await sb.storage.from('job-files').upload(path, f, { contentType: 'application/octet-stream' });
      if (up.error) { failed.push(f.name); continue; }
      const rec0 = { job_id: job.id, path, name: f.name, size_bytes: f.size };
      const extra = { ...(thumb ? { thumb } : {}), ...(hasStats(stats) ? stats : {}) };
      let rec = await sb.from('job_files').insert({ ...rec0, ...extra });
      // If the preview can't be saved, still save the file.
      if (rec.error && Object.keys(extra).length) {
        noPreview.push(`${f.name}: preview not saved (${rec.error.message})`);
        rec = await sb.from('job_files').insert(rec0);
      }
      if (rec.error) failed.push(f.name);
    }
    toast(failed.length
      ? `Job cast, but these files didn't upload: ${failed.join(', ')}`
      : noPreview.length
        ? `Job cast, but no preview for ${noPreview.join('; ')}`
        : 'Job cast. Matching printers can see it now.', failed.length || noPreview.length ? 12000 : 3500);
    $('c-name').value = ''; $('c-notes').value = ''; $('c-files').value = ''; pickedFiles = []; analysed.clear(); autoHours = false; autoSize = false; showPicked();
    await loadJobs();
  } finally {
    go.disabled = false;
    go.textContent = 'Cast job';
  }
});
$('castf').addEventListener('input', castHint);
// Files attached to the job being cast. Picking more adds to the list;
// each row has a Remove button. Files are measured as they're added.
let pickedFiles = [];
let autoHours = false;
function renderPicked() {
  $('c-picked').innerHTML = pickedFiles.map((f, i) => {
    const a = analysed.get(f);
    const pic = a && okThumb(a.thumb) ? `<img src="${a.thumb}" alt="">` : '<span class="nopic"></span>';
    return `<div class="pick">${pic}<div><b>${esc(f.name)}</b><div class="sub">${mb(f.size)}</div></div><button type="button" data-unpick="${i}" aria-label="Remove ${esc(f.name)}">Remove</button></div>`;
  }).join('');
}
async function showPicked() {
  renderPicked();
  $('c-est').textContent = '';
  if (!pickedFiles.length) return;
  $('c-est').textContent = 'Measuring the files…';
  for (const f of [...pickedFiles]) { await analyse(f, $('c-col').value.trim()); renderPicked(); }
  fillSize();
  fillHours();
}
// Largest part = the biggest width, depth or height of any attached file, rounded up.
let autoSize = false;
function fillSize() {
  const sizes = pickedFiles.map(f => analysed.get(f)?.size).filter(n => n > 0);
  if (!sizes.length) return;
  $('c-size').value = Math.ceil(Math.max(...sizes));
  autoSize = true;
}
function fillHours() {
  const stats = pickedFiles.map(f => analysed.get(f)?.stats).filter(hasStats);
  if (!stats.length) {
    $('c-est').textContent = pickedFiles.length ? "Couldn't measure these files, so enter the print hours yourself." : '';
    return;
  }
  const h = estimateHours(stats, +$('c-qty').value || 1, 'fast');
  $('c-hrs').value = Math.max(0.5, Math.round(h * 2) / 2);
  autoHours = true;
  const fil = estimateFilament(stats, +$('c-qty').value || 1, $('c-mat').value);
  $('c-est').textContent = `Largest part and print hours filled in from the file${stats.length > 1 ? 's' : ''}. Hours are for a Fast printer (about ${fmtHours(h)}). Filament: about ${fmtGrams(fil.grams)} (${fmtMetres(fil.metres)}). Change either if you know better. Printers see an estimate for their own machines.`;
  castHint();
}
$('c-files').addEventListener('change', () => {
  for (const f of $('c-files').files)
    if (!pickedFiles.some(p => p.name === f.name && p.size === f.size)) pickedFiles.push(f);
  $('c-files').value = '';   // so the same file can be picked again after removing it
  showPicked();
});
$('c-picked').addEventListener('click', e => {
  const b = e.target.closest('[data-unpick]');
  if (!b) return;
  const f = pickedFiles.splice(+b.dataset.unpick, 1)[0];
  analysed.delete(f);
  renderPicked();
  if (autoSize) fillSize();
  if (autoHours || !pickedFiles.length) fillHours();
});

$('c-qty').addEventListener('input', () => { if (autoHours) fillHours(); });
$('c-mat').addEventListener('change', () => { if (autoHours) fillHours(); });
$('c-hrs').addEventListener('input', () => { autoHours = false; });
$('c-size').addEventListener('input', () => { autoSize = false; });

$('zoom').addEventListener('click', e => { if (e.target === $('zoom')) $('zoom').hidden = true; });
document.addEventListener('keydown', e => { if (e.key === 'Escape') $('zoom').hidden = true; });

// ---------- Push notifications ----------
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
let swReg = null;
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').then(r => { swReg = r; renderNotify(); }).catch(() => {});
  navigator.serviceWorker.addEventListener('message', e => { if (e.data === 'refresh') loadJobs(); });
}
function b64ToBytes(s) {
  const pad = '='.repeat((4 - s.length % 4) % 4);
  const raw = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
async function renderNotify() {
  const text = $('notify-text'), acts = $('notify-actions');
  if (!text) return;
  acts.innerHTML = '';
  if (!pushSupported) {
    text.textContent = isIOS && !isStandalone
      ? 'On iPhone, alerts need PrintCast on your Home Screen. In Safari, tap the Share button, then Add to Home Screen. Open PrintCast from the new icon, sign in, and come back here.'
      : "This browser can't show notifications. Try Chrome, Edge, Firefox or Safari.";
    return;
  }
  if (Notification.permission === 'denied') {
    text.textContent = "Notifications are blocked for PrintCast. Allow them in your browser or phone settings, then reload.";
    return;
  }
  const sub = swReg && await swReg.pushManager.getSubscription();
  if (sub) {
    text.textContent = "Alerts are on for this device. You'll get one when a job that fits your printers is cast.";
    acts.innerHTML = '<button type="button" id="notify-off">Turn off on this device</button>';
  } else {
    text.textContent = 'Get a notification on this device when a job that fits your printers is cast.';
    acts.innerHTML = '<button type="button" class="go" id="notify-on">Turn on alerts</button>';
  }
}
async function notifyOn(b) {
  b.disabled = true;
  try {
    if (!swReg) swReg = await navigator.serviceWorker.ready;
    if (await Notification.requestPermission() !== 'granted') { renderNotify(); return; }
    const sub = await swReg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(window.PRINTCAST.vapidPublicKey) });
    const j = sub.toJSON();
    const { error } = await sb.from('push_subscriptions').upsert(
      { user_id: me.id, endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth }, { onConflict: 'endpoint' });
    if (error) { await sub.unsubscribe(); throw error; }
    toast('Alerts are on for this device.');
  } catch (err) {
    toast('Could not turn on alerts: ' + (err.message || err));
  }
  renderNotify();
}
async function notifyOff(b) {
  b.disabled = true;
  const sub = swReg && await swReg.pushManager.getSubscription();
  if (sub) {
    await sb.from('push_subscriptions').delete().eq('endpoint', sub.endpoint);
    await sub.unsubscribe();
  }
  toast('Alerts are off for this device.');
  renderNotify();
}

// ---------- Live updates ----------
let channel = null, poll = null, pending = null;
const soon = () => { clearTimeout(pending); pending = setTimeout(loadJobs, 300); };
function startLive() {
  channel = sb.channel('jobs-feed')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'jobs' }, soon)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'job_passes' }, soon)
    .subscribe();
  // A job taken by someone else stops being visible, so no live event reaches
  // other printers; a light refresh covers that.
  poll = setInterval(loadJobs, 20000);
}
function stopLive() {
  if (channel) sb.removeChannel(channel);
  clearInterval(poll);
  channel = poll = null;
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && me) loadJobs(); });

// ---------- Start ----------
$('c-mat').innerHTML = MATS.map(m => `<option>${m}</option>`).join('');
$('m-mats').innerHTML = MATS.map(m => `<label><input type="checkbox" value="${m}" ${m === 'PLA' || m === 'PETG' ? 'checked' : ''}>${m}</label>`).join('');
const due = new Date(); due.setDate(due.getDate() + 3);
$('c-due').value = localISO(due);

async function onSession(session) {
  if (!session) {
    stopLive(); me = null;
    $('app').hidden = true; $('auth').hidden = false; $('me').innerHTML = '';
    return;
  }
  if (me && me.id === session.user.id) return;
  await loadMe(session.user);
  $('auth').hidden = true; $('app').hidden = false;
  document.querySelector('.seg').hidden = false;
  await loadJobs();
  renderNotify();
  stopLive(); startLive();
}
sb.auth.onAuthStateChange((evt, session) => {
  if (evt === 'PASSWORD_RECOVERY') {
    recovering = true;
    $('app').hidden = true; $('auth').hidden = false;
    $('authf').hidden = true; $('resetf').hidden = false;
    document.querySelector('.seg').hidden = true;
    return;
  }
  if (recovering) return;
  setTimeout(() => onSession(session), 0);
});
}
