const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dt = v => v ? new Date(v).toLocaleString() : '—';
const num = v => Number(v || 0).toLocaleString();
let adminEmail = '', allUsers = [], events = [];

async function api(url, options = {}) {
  const r = await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}) } });
  if (r.status === 401) { location.replace('/login'); throw Error('Session expired'); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Error(d.message || 'Request failed');
  return d;
}

async function signOut() {
  try { await fetch('/api/auth/sign-out', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: '{}' }); }
  finally { location.replace('/login'); }
}

/* ---------- loading ---------- */
async function overview() {
  try {
    const d = await api('/api/admin/overview');
    adminEmail = d.admin.email.toLowerCase();
    $('adminIdentity').textContent = d.admin.email;
    $('providers').innerHTML = d.providers.map(p => `<article class="provider ${p.status === 'API key configured' ? 'up' : ''}"><h3>${esc(p.name)}</h3><small>${esc(p.status)}</small><a class="btn" href="${esc(p.website)}" target="_blank" rel="noopener noreferrer">Open studio ↗</a></article>`).join('');
  } catch (e) { $('providers').textContent = e.message; }
}

async function health() {
  let text = 'Server unreachable', state = 'down';
  try {
    const d = await api('/api/health');
    text = `Systems online · ${d.modulesLoaded} modules loaded`;
    state = d.modulesLoaded ? 'up' : 'wait';
  } catch {}
  $('health').textContent = text;
  $('health').className = 'pulse ' + state;
}

async function users() {
  try {
    allUsers = (await api('/api/admin/users')).users;
    $('userCount').textContent = num(allUsers.length);
    $('userNote').textContent = `${allUsers.filter(u => u.banned).length} suspended · ${allUsers.filter(u => !u.email_verified).length} unverified`;
    renderUsers();
  } catch (e) { $('userList').textContent = e.message; }
}

async function usage() {
  try {
    const d = await api('/api/admin/usage'), s = d.summary || {};
    events = d.events;
    $('usageMessage').textContent = '';
    countUp('totalEvents', s.total_events);
    countUp('events24h', s.events_24h);
    countUp('active24h', s.active_users_24h);
    $('activeUsers').textContent = num(s.active_users);
    bars('topUsers', d.topUsers.map(u => [u.user_email, u.events]));
    const routes = {};
    events.forEach(e => routes[e.route] = (routes[e.route] || 0) + 1);
    bars('topRoutes', Object.entries(routes).sort((a, b) => b[1] - a[1]).slice(0, 8));
    renderCharts();
    renderStream();
  } catch (e) {
    ['usageMessage', 'chartHint', 'topUsers', 'topRoutes', 'stream'].forEach(id => $(id).textContent = e.message);
  }
}

/* ---------- visuals ---------- */
function countUp(id, value) {
  const target = Number(value || 0), start = performance.now();
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { $(id).textContent = num(target); return; }
  requestAnimationFrame(function step(now) {
    const t = Math.min(1, (now - start) / 700);
    $(id).textContent = num(Math.round(target * t));
    if (t < 1) requestAnimationFrame(step);
  });
}

function bars(id, rows) {
  const max = Math.max(1, ...rows.map(r => Number(r[1])));
  $(id).innerHTML = rows.length ? rows.map(([label, value]) => `<div class="bar"><span>${esc(label)}</span><b>${num(value)}</b><i style="width:${Number(value) / max * 100}%"></i></div>`).join('') : '<p class="hint">No data yet.</p>';
}

// The server returns the latest 100 events, so the chart covers the period those span.
function renderCharts() {
  const failed = events.filter(e => Number(e.status_code) >= 400).length;
  const rate = events.length ? Math.round((1 - failed / events.length) * 100) : null;
  $('gaugeValue').textContent = rate === null ? '—' : rate + '%';
  $('gauge').style.setProperty('--fill', (rate || 0) + '%');
  $('failNote').textContent = `${failed} errors in latest ${events.length}`;
  const times = events.map(e => new Date(e.created_at).getTime()).filter(Number.isFinite);
  if (!times.length) { $('chart').innerHTML = ''; $('chartHint').textContent = 'No activity recorded yet.'; return; }
  const min = Math.min(...times), span = Math.max(Math.max(...times) - min, 60000), slots = Array(24).fill(0);
  times.forEach(t => slots[Math.min(23, Math.floor((t - min) / span * 24))]++);
  const top = Math.max(...slots), points = slots.map((v, i) => `${(i / 23 * 600).toFixed(1)},${(150 - v / top * 135).toFixed(1)}`).join(' ');
  $('chart').innerHTML = `<svg viewBox="0 0 600 160" preserveAspectRatio="none" role="img" aria-label="Requests over time, peak ${top}"><defs><linearGradient id="fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#22e5ff" stop-opacity=".45"/><stop offset="1" stop-color="#22e5ff" stop-opacity="0"/></linearGradient></defs><polygon fill="url(#fade)" points="0,160 ${points} 600,160"/><polyline fill="none" stroke="#22e5ff" stroke-width="2.5" vector-effect="non-scaling-stroke" points="${points}"/></svg>`;
  $('chartHint').textContent = `Latest ${times.length} events · ${dt(min)} to ${dt(Math.max(...times))} · peak ${top}`;
}

/* ---------- users ---------- */
function filteredUsers() {
  const q = $('userSearch').value.trim().toLowerCase(), f = $('userFilter').value;
  return allUsers.filter(u => `${u.name} ${u.email}`.toLowerCase().includes(q) && (f === 'all' || (f === 'suspended' && u.banned) || (f === 'active' && !u.banned) || (f === 'unverified' && !u.email_verified)));
}
function renderUsers() {
  const list = filteredUsers();
  $('userList').innerHTML = list.length ? list.map(u => `<div class="user ${u.banned ? 'banned' : ''}"><span class="avatar">${esc((u.name || u.email)[0].toUpperCase())}</span><div class="who"><b>${esc(u.name || '—')}</b><small>${esc(u.email)}</small><small>${u.email_verified ? 'Verified' : 'Unverified'} · ${num(u.total_events)} events · seen ${esc(dt(u.last_active))} · joined ${esc(dt(u.created_at))}</small></div>${u.email.toLowerCase() === adminEmail ? '<span class="tag">Owner</span>' : `<button class="btn ${u.banned ? '' : 'danger'}" data-user="${esc(u.id)}">${u.banned ? 'Reactivate' : 'Suspend'}</button>`}</div>`).join('') : '<p class="hint">No matching accounts.</p>';
}
$('userList').addEventListener('click', async event => {
  const button = event.target.closest('[data-user]');
  if (!button) return;
  const user = allUsers.find(u => u.id === button.dataset.user), banned = !user.banned;
  if (!confirm(`${banned ? 'Suspend' : 'Reactivate'} ${user.email}?`)) return;
  button.disabled = true;
  try {
    await api(`/api/admin/users/${encodeURIComponent(user.id)}/status`, { method: 'PATCH', body: JSON.stringify({ banned, reason: 'Suspended by administrator' }) });
    $('usersMessage').textContent = banned ? 'Account suspended.' : 'Account reactivated.';
    await users();
  } catch (e) { $('usersMessage').textContent = e.message; button.disabled = false; }
});
function exportUsers() {
  // A leading =, +, - or @ would run as a formula in a spreadsheet.
  const cell = v => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
  const rows = [['name', 'email', 'verified', 'suspended', 'events', 'joined'], ...filteredUsers().map(u => [u.name, u.email, u.email_verified, u.banned, u.total_events, u.created_at])];
  const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([rows.map(r => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' })), download: 'butcherai-users.csv' });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

/* ---------- activity ---------- */
function renderStream() {
  const q = $('eventSearch').value.trim().toLowerCase();
  const list = events.filter(e => `${e.user_email} ${e.route}`.toLowerCase().includes(q) && (!$('errorsOnly').checked || Number(e.status_code) >= 400));
  $('stream').innerHTML = list.length ? list.map(e => `<div class="event ${Number(e.status_code) >= 400 ? 'bad' : ''}"><b>${esc(e.status_code ?? '—')}</b><div><span>${esc(e.route)}</span><small>${esc(e.user_email)} · ${esc(e.event_type)} · ${esc(dt(e.created_at))}</small></div></div>`).join('') : '<p class="hint">No matching events.</p>';
}

/* ---------- navigation and commands ---------- */
function show(tab) {
  document.querySelectorAll('[data-panel]').forEach(p => p.hidden = p.dataset.panel !== tab);
  document.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
}
const refreshAll = () => Promise.all([health(), users(), usage()]);
const commands = [
  ['Go to overview', () => show('overview')], ['Go to users', () => show('users')], ['Go to activity', () => show('activity')], ['Go to providers', () => show('providers')],
  ['Refresh everything', refreshAll], ['Export users as CSV', exportUsers],
  ['Show errors only', () => { $('errorsOnly').checked = true; renderStream(); show('activity'); }],
  ['Open workspace', () => location.assign('/')], ['Sign out', signOut]
];
function renderCommands() {
  const q = $('paletteInput').value.toLowerCase();
  $('commands').innerHTML = commands.map((c, i) => c[0].toLowerCase().includes(q) ? `<button type="button" data-cmd="${i}">${c[0]}</button>` : '').join('');
}
function openPalette() { $('paletteInput').value = ''; renderCommands(); $('palette').showModal(); }
function run(index) { $('palette').close(); commands[index][1](); }
$('paletteBtn').onclick = openPalette;
$('paletteInput').oninput = renderCommands;
$('paletteInput').onkeydown = e => { const first = $('commands').querySelector('[data-cmd]'); if (e.key === 'Enter' && first) { e.preventDefault(); run(first.dataset.cmd); } };
$('commands').onclick = e => { if (e.target.dataset.cmd) run(e.target.dataset.cmd); };
$('palette').onclick = e => { if (e.target === $('palette')) $('palette').close(); };
document.addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); if (!$('palette').open) openPalette(); } });
document.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => show(b.dataset.tab));

$('logout').onclick = signOut;
$('refreshUsers').onclick = users;
$('refreshUsage').onclick = usage;
$('exportUsers').onclick = exportUsers;
$('userSearch').oninput = renderUsers;
$('userFilter').onchange = renderUsers;
$('eventSearch').oninput = renderStream;
$('errorsOnly').onchange = renderStream;
let timer;
$('live').onchange = () => { clearInterval(timer); if ($('live').checked) timer = setInterval(() => { if (!document.hidden) refreshAll(); }, 30000); };
setInterval(() => $('clock').textContent = new Date().toLocaleTimeString(), 1000);
$('clock').textContent = new Date().toLocaleTimeString();

(async () => { await overview(); await refreshAll(); })();
