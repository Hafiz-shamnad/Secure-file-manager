'use strict';
const $ = selector => document.querySelector(selector), $$ = selector => [...document.querySelectorAll(selector)];
const KINDS = {
  document: ['Documents', '#1f55e8', 'M7 3h7l4 4v14H7zM14 3v4h4M10 12h5M10 16h5', 'pdf doc docx odt txt md rtf xls xlsx csv ods ppt pptx odp'],
  image: ['Images', '#0e8a94', 'M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15.5 9.500v.01', 'png jpg jpeg gif webp bmp svg heic tif tiff avif'],
  media: ['Audio and video', '#6b45d8', 'M5 5h14v14H5zM10 9l5 3-5 3z', 'mp4 mov mkv avi webm mp3 wav m4a flac ogg'],
  archive: ['Archives', '#d9730d', 'M5 4h14v16H5zM12 4v2M12 8v2M12 12v3', 'zip 7z rar tar gz xz bz2 iso'],
  key: ['Keys', '#c02a7e', 'M8 16a4 4 0 1 1 3.7-5.500H21v3h-2v2.500h-3v-2.500h-4.300A4 4 0 0 1 8 16z', 'pem key pub crt cer p12 pfx kdbx asc gpg env ovpn'],
  other: ['Other', '#4d5a75', 'M7 3h7l4 4v14H7zM14 3v4h4', ''],
};
const EVENTS = {
  created: ['Vault created', '#15319b', 'M12 3l8 4.500v9L12 21l-8-4.500v-9z', 'access'], unlocked: ['Unlocked', '#11834b', 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 6.8-1.2', 'access'], recovered: ['Unlocked with the recovery key', '#a85d00', KINDS.key[2], 'access'],
  failed: ['Wrong password', '#d6293e', 'M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM9 9l6 6M15 9l-6 6', 'access'], password: ['Password changed', '#15319b', KINDS.key[2], 'access'],
  added: ['Added', '#1f55e8', 'M12 19V6M6 12l6-6 6 6', 'files'], downloaded: ['Downloaded', '#0e8a94', 'M12 5v13M6 12l6 6 6-6', 'files'], renamed: ['Renamed', '#6b45d8', 'M5 19h3.500L19 8.5 15.5 5 5 15.500z', 'files'], deleted: ['Deleted', '#4d5a75', 'M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13', 'files'],
  checked: ['Checked', '#11834b', 'M5 12.500l4.5 4.500L19 7.5', 'checks'], damaged: ['Damaged', '#d6293e', 'M12 4l9 16H3zM12 10v4M12 17v.01', 'checks'],
};
const PAGES = { overview: 'Overview', files: 'Files', activity: 'Activity', security: 'Security' }, DAY = 86400000;
const SVG = new Set(['svg', 'path', 'rect', 'circle', 'g', 'line', 'text', 'title', 'defs', 'pattern', 'clipPath']);
let data = { files: [], events: [] }, recovering = false, exists = true, minimum = 10, kind = 'all', eventKind = 'all', sort = ['added', -1], lastUse = Date.now(), lastCall = Date.now(), waiting = null, checking = false, uploads = 0;

// Names are always added as text, so a file name can never run as code
function make(tag, attributes = {}, ...children) {
  const element = SVG.has(tag) ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) if (name === 'on') element.addEventListener('click', value); else if (name === 'dot') element.style.setProperty('--dot', value); else if (value !== false && value !== null) element.setAttribute(name, value === true ? '' : value);
  element.append(...children.flat().filter(child => child !== null && child !== undefined));
  return element;
}
const icon = path => make('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, make('path', { d: path }));
const tile = (color, path) => make('span', { class: 'tile', dot: color }, icon(path));
const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
const kindOf = name => { const ending = name.includes('.') ? name.split('.').pop().toLowerCase() : ''; return Object.keys(KINDS).find(k => ending && KINDS[k][3].split(' ').includes(ending)) || 'other'; };
const fileTile = name => { const k = KINDS[kindOf(name)]; return tile(k[1], k[2]); };
function size(bytes) { let unit = 0; while (bytes >= 999.5 && unit < 4) { bytes /= 1024; unit++; } return `${unit && bytes < 10 ? bytes.toFixed(1) : Math.round(bytes)} ${['bytes', 'KB', 'MB', 'GB', 'TB'][unit]}`; }
function ago(time) {
  const seconds = (Date.now() - time * 1000) / 1000, words = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  if (seconds < 60) return 'Just now';
  const text = seconds < 3600 ? words.format(-Math.floor(seconds / 60), 'minute') : seconds < 86400 ? words.format(-Math.floor(seconds / 3600), 'hour') : seconds < 86400 * 30 ? words.format(-dayAge(time), 'day') : new Date(time * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  return text[0].toUpperCase() + text.slice(1);
}
const midnight = (date = new Date()) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
const dayAge = time => Math.round((midnight() - midnight(new Date(time * 1000))) / DAY);
const daysBack = n => { const d = midnight(); d.setDate(d.getDate() - n); return d; };
const full = time => new Date(time * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

// Server -----------------------------------------------------------------------
async function call(path, options = {}) {
  let response;
  try { response = await fetch(path, { ...options, headers: { 'X-Fortix': '1', ...(options.json ? { 'Content-Type': 'application/json' } : {}) }, body: options.json ? JSON.stringify(options.json) : undefined }); }
  catch { throw new Error('Couldn’t reach FORTIX. Make sure it is still running.'); }
  lastCall = Date.now();
  if (options.raw && response.ok) return response;
  const answer = await response.json().catch(() => ({}));
  if (response.ok) return answer;
  if (response.status === 401 && !$('#app').hidden) showGate('The vault was locked.');
  throw Object.assign(new Error(answer.error || 'Something went wrong. Try again.'), answer);
}
const post = (path, json) => call(path, { method: 'POST', json });
async function load() { const answer = await call('/api/vault'); data = answer; draw(); }
function note(text, bad) {
  const item = make('li', bad ? { class: 'bad' } : {}, text); $('#notes').append(item);
  if (bad !== undefined) setTimeout(() => item.remove(), bad ? 8000 : 4000);
  return item;
}
const attempt = work => async (...inputs) => { try { return await work(...inputs); } catch (error) { if (!$('#app').hidden) note(error.message, true); } };

// Gate ---------------------------------------------------------------------------
function showGate(message) {
  data = { files: [], events: [] }; recovering = false;
  if ($('#dialog').open) $('#dialog').close();
  // Leave no names behind in the page
  $('#dialog').replaceChildren(); $('#notes').replaceChildren(); $('#find').value = ''; $('#change').reset(); draw(); drawDisk();
  $('#app').hidden = true; $('#gate').hidden = false; document.title = 'FORTIX';
  setGate(); if (message) gateError(message); drawGate(0); $('#password').focus();
}
function setGate() {
  const fresh = !exists;
  $('#gate-title').textContent = fresh ? 'Create your vault' : recovering ? 'Set a new password' : 'Welcome back';
  $('#gate-text').textContent = fresh ? 'Choose a password that only you know. It encrypts everything you add.' : recovering ? 'Your recovery key opens the vault without the old password.' : 'Enter your password to open the vault.';
  $('#password-label').textContent = fresh ? `Password (at least ${minimum} characters)` : recovering ? `New password (at least ${minimum} characters)` : 'Password';
  $('#password').autocomplete = fresh || recovering ? 'new-password' : 'current-password';
  $('#recovery-row').hidden = !recovering; $('#again-row').hidden = !(fresh || recovering);
  $('#gate-button').textContent = fresh ? 'Create vault' : recovering ? 'Set password and unlock' : 'Unlock';
  $('#gate-switch').hidden = fresh; $('#gate-switch').textContent = recovering ? 'Use my password' : 'I forgot my password';
  $('#gate-error').hidden = true; for (const id of ['password', 'again', 'recovery']) $('#' + id).value = '';
}
function gateError(text) { $('#gate-error').textContent = text; $('#gate-error').hidden = false; }
function hold(seconds) {
  clearInterval(waiting); const end = Date.now() + seconds * 1000, button = $('#gate-button'); button.disabled = true;
  const tick = () => { const left = Math.ceil((end - Date.now()) / 1000); if (left > 0) gateError(`Too many wrong tries. Try again in ${left > 90 ? plural(Math.ceil(left / 60), 'minute') : plural(left, 'second')}.`); else { clearInterval(waiting); waiting = null; button.disabled = false; $('#gate-error').hidden = true; } };
  tick(); waiting = setInterval(tick, 500);
}
async function enter(event) {
  event.preventDefault(); if (waiting) return;
  const password = $('#password').value, button = $('#gate-button'), choosing = !exists || recovering;
  if (!password) return gateError('Enter your password.');
  if (choosing && password.length < minimum) return gateError(`Use at least ${minimum} characters.`);
  if (choosing && password !== $('#again').value) return gateError('The two passwords are different.');
  const label = button.textContent; button.disabled = true; button.textContent = exists ? 'Unlocking…' : 'Creating…';
  try {
    const answer = !exists ? await post('/api/create', { password }) : await post('/api/unlock', recovering ? { secret: $('#recovery').value, recovery: true, password } : { secret: password });
    exists = true; drawGate(1); await open();
    if (answer.recovery) showRecovery(answer.recovery);
  } catch (error) { gateError(error.message); if (error.wait) hold(error.wait); else $('#password').select(); }
  finally { button.textContent = label; if (!waiting) button.disabled = false; }
}
async function open() {
  await load(); setGate(); lastUse = Date.now();
  $('#gate').hidden = true; $('#app').hidden = false; $('#app').classList.add('fresh'); setTimeout(() => $('#app').classList.remove('fresh'), 1200); route();
}
function showRecovery(key) {
  const done = make('button', { class: 'primary', disabled: true, on: () => $('#dialog').close() }, 'Done'), tick = make('input', { type: 'checkbox' });
  tick.addEventListener('change', () => { done.disabled = !tick.checked; });
  dialog('Save your recovery key', make('div', { class: 'stack' }, make('p', {}, 'If you forget your password, this key is the only other way in. It is shown only once, so keep it somewhere safe and away from this computer.'), make('p', { class: 'secret' }, key), make('label', { class: 'tick' }, tick, ' I have saved it'), make('div', { class: 'row' }, done)), true);
}

// Honeycomb ------------------------------------------------------------------------
function cells(rings) {
  const list = [];
  for (let q = -rings; q <= rings; q++) for (let r = Math.max(-rings, -q - rings); r <= Math.min(rings, -q + rings); r++) list.push([Math.sqrt(3) * (q + r / 2), 1.5 * r]);
  return list.sort((a, b) => Math.hypot(...a) - Math.hypot(...b) || Math.atan2(...a) - Math.atan2(...b));
}
const hexagon = (x, y, s = .9) => 'M' + [0, 1, 2, 3, 4, 5].map(i => { const a = Math.PI / 3 * i + Math.PI / 6; return `${(x + Math.cos(a) * s).toFixed(2)} ${(y + Math.sin(a) * s).toFixed(2)}`; }).join('L') + 'z';
function drawGate(filled) {
  const svg = $('#gate-comb'), list = cells(8), colors = ['#15319b', '#1f55e8', '#3f7df3', '#5b9bf8', '#57c7ee', '#8ec5fb', '#b4d6fd', '#cfe4fe'];
  if (!svg.childElementCount) { svg.setAttribute('viewBox', '-15 -13.5 30 27'); svg.append(...list.map(([x, y]) => make('path', { d: hexagon(x, y) }))); }
  const limit = 2.5 + filled * 12;
  [...svg.children].forEach((path, i) => { const [x, y] = list[i], far = Math.hypot(x, y), wave = far + Math.sin(Math.atan2(y, x) * 3 + 1) * 1.6; path.setAttribute('fill', colors[Math.max(0, Math.min(7, Math.floor((wave - limit + 2.5) / 1.55)))]); });
}
function drawComb() {
  const rings = data.files.length > 61 ? 5 : 4, list = cells(rings), order = { intact: 0, old: 1, damaged: 2 }, health = f => f.health === 'damaged' ? 'damaged' : dayAge(f.checked) > 30 ? 'old' : 'intact';
  const files = [...data.files].sort((a, b) => order[health(a)] - order[health(b)] || b.size - a.size), count = name => files.filter(f => health(f) === name).length, step = Math.max(1, files.length / list.length), colors = { intact: '#1f45c4', old: '#62a2fa', damaged: '#d6293e' };
  const svg = $('#comb'), w = Math.sqrt(3) * (rings + .6) * 2, h = 3 * rings + 2.2; svg.setAttribute('viewBox', `${-w / 2} ${-h / 2} ${w} ${h}`);
  svg.replaceChildren(...list.map(([x, y], i) => {
    const group = files.slice(Math.floor(i * step), Math.max(Math.floor(i * step) + 1, Math.floor((i + 1) * step))), file = group.sort((a, b) => order[health(b)] - order[health(a)])[0];
    const path = make('path', { d: hexagon(x, y), fill: file ? colors[health(file)] : '#dbe8fb', 'data-id': file ? file.id : null }, file ? make('title', {}, group.length > 1 ? `${file.name} and ${group.length - 1} more` : file.name) : null);
    if (file) path.addEventListener('click', () => details(file.id)); return path;
  }));
  svg.setAttribute('aria-label', `${count('intact')} intact, ${count('old')} not checked in the last 30 days, ${count('damaged')} damaged`);
  $('#health-legend').replaceChildren(...[['intact', 'Intact'], ['old', 'Not checked for 30 days'], ['damaged', 'Damaged']].map(([key, text]) => make('li', {}, make('i', { dot: colors[key] }), text, make('b', {}, String(count(key))))));
}

// Overview ---------------------------------------------------------------------------
function draw() { drawStats(); drawFlow(); drawComb(); drawKinds(); drawSignins(); drawLatest(); drawFiles(); drawEvents(); drawDiskList(); }
function drawStats() {
  const files = data.files, recent = files.filter(f => dayAge(f.added) < 7).length, damaged = files.filter(f => f.health === 'damaged').length, oldest = files.length ? Math.min(...files.map(f => f.checked)) : 0, failed = data.events.filter(e => e.kind === 'failed' && dayAge(e.time) < 7).length;
  const stat = (title, value, badge, tone) => make('div', {}, make('p', {}, title), make('b', {}, value), make('span', { class: 'badge ' + (tone || '') }, badge));
  $('#stats').replaceChildren(stat('Files', files.length.toLocaleString(), `${recent} new this week`), stat('Stored', size(files.reduce((sum, f) => sum + f.size, 0)), `${size(data.free || 0)} free`),
    stat('All files checked', files.length ? ago(oldest) : 'No files', damaged ? `${damaged} damaged` : files.length ? 'All intact' : 'Nothing to check', damaged ? 'bad' : files.length ? 'good' : ''), stat('Wrong passwords', String(failed), 'Last 7 days', failed ? 'wait' : 'good'));
}
let days = [];
function drawFlow() {
  const svg = $('#flow'), box = svg.getBoundingClientRect(), n = +$('#span').value; $('#tip').hidden = true;
  days = Array.from({ length: n }, (_, i) => ({ date: daysBack(n - 1 - i), added: 0, downloaded: 0 }));
  data.events.forEach(e => { const age = dayAge(e.time); if (age >= 0 && age < n && (e.kind === 'added' || e.kind === 'downloaded')) days[n - 1 - age][e.kind]++; });
  const total = key => days.reduce((sum, d) => sum + d[key], 0);
  $('#flow-totals').replaceChildren(...[['Added', 'added'], ['Downloaded', 'downloaded']].map(([text, key]) => make('p', {}, make('span', {}, text), make('b', {}, total(key).toLocaleString()))));
  svg.setAttribute('aria-label', `${plural(total('added'), 'file')} added and ${plural(total('downloaded'), 'file')} downloaded in ${n} days. Use the arrow keys to read each day.`);
  if (!box.width) return;
  const W = box.width, H = box.height, mid = (H - 28) / 2 + 4, most = Math.max(3, ...days.flatMap(d => [d.added, d.downloaded])), reach = mid - 16, X = i => 14 + i * (W - 28) / (n - 1);
  days.forEach((d, i) => { d.x = X(i); d.top = mid - 8 - d.added / most * (reach - 8); d.bottom = mid + 8 + d.downloaded / most * (reach - 8); });
  const smooth = key => days.slice(1).map((d, i) => { const p = days[i], half = (p.x + d.x) / 2; return `C${half} ${p[key]} ${half} ${d[key]} ${d.x} ${d[key]}`; }).join('');
  const back = [...days].reverse().slice(1).map((d, i) => { const p = days[n - 1 - i], half = (p.x + d.x) / 2; return `C${half} ${p.bottom} ${half} ${d.bottom} ${d.x} ${d.bottom}`; }).join('');
  const every = Math.ceil(n / Math.max(2, Math.floor(W / 88)));
  svg.replaceChildren(make('defs', {}, make('pattern', { id: 'up', width: 8, height: 8, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(-24)' }, make('line', { x1: 1, x2: 1, y1: 0, y2: 8, stroke: '#1f55e8', 'stroke-width': 1.6 })), make('pattern', { id: 'down', width: 8, height: 8, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(-24)' }, make('line', { x1: 1, x2: 1, y1: 0, y2: 8, stroke: '#0e9aa5', 'stroke-width': 1.6 })),
    make('clipPath', { id: 'over' }, make('rect', { x: 0, y: 0, width: W, height: mid })), make('clipPath', { id: 'under' }, make('rect', { x: 0, y: mid, width: W, height: H }))),
    ...['over', 'under'].map(half => make('path', { d: `M${days[0].x} ${days[0].top}${smooth('top')}L${days[n - 1].x} ${days[n - 1].bottom}${back}z`, fill: `url(#${half === 'over' ? 'up' : 'down'})`, stroke: 'none', 'clip-path': `url(#${half})` })),
    make('path', { d: `M${days[0].x} ${days[0].top}${smooth('top')}`, stroke: '#1f55e8', 'stroke-width': 1.3 }), make('path', { d: `M${days[0].x} ${days[0].bottom}${smooth('bottom')}`, stroke: '#0e9aa5', 'stroke-width': 1.3 }),
    ...days.flatMap((d, i) => [make('rect', { x: d.x - 2.5, y: d.top - 2.5, width: 5, height: 5, fill: '#15319b', stroke: 'none' }), make('rect', { x: d.x - 2.5, y: d.bottom - 2.5, width: 5, height: 5, fill: '#0a6a72', stroke: 'none' }), (n - 1 - i) % every ? null : make('text', { x: Math.max(24, Math.min(W - 24, d.x)), y: H - 5 }, d.date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }))]).filter(Boolean),
    make('line', { id: 'marker', stroke: '#1b2130', 'stroke-dasharray': '3 4', visibility: 'hidden' }));
}
let shownDay = null;
function showDay(i) {
  shownDay = i; const tip = $('#tip'), marker = $('#marker'); if (!marker) return;
  if (i === null) { tip.hidden = true; marker.setAttribute('visibility', 'hidden'); return; }
  const d = days[i]; marker.setAttribute('visibility', 'visible'); for (const [k, v] of Object.entries({ x1: d.x, x2: d.x, y1: d.top, y2: d.bottom })) marker.setAttribute(k, v);
  tip.replaceChildren(make('p', {}, d.date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })), make('div', {}, 'Added', make('b', {}, String(d.added))), make('div', {}, 'Downloaded', make('b', {}, String(d.downloaded)))); tip.hidden = false;
  const W = $('#flow').clientWidth; tip.style.left = (d.x + 16 + tip.offsetWidth < W ? d.x + 16 : d.x - 16 - tip.offsetWidth) + 'px'; tip.style.top = Math.max(0, $('#flow').clientHeight / 2 - tip.offsetHeight / 2 - 12) + 'px';
}
function drawKinds() {
  const total = data.files.reduce((sum, f) => sum + f.size, 0), sums = Object.keys(KINDS).map(k => [k, data.files.filter(f => kindOf(f.name) === k).reduce((sum, f) => sum + f.size, 0), data.files.filter(f => kindOf(f.name) === k).length]).filter(k => k[2]).sort((a, b) => b[1] - a[1]);
  const shown = sums.slice(0, sums.length > 3 ? 2 : 3), rest = sums.slice(sums.length > 3 ? 2 : 3); $('#pill-count').textContent = data.files.length.toLocaleString();
  const groups = shown.map(([k, bytes]) => [KINDS[k][0], bytes, KINDS[k][1]]); if (rest.length) groups.push(['The rest', rest.reduce((sum, r) => sum + r[1], 0), '#25a5c8']);
  $('#blocks').replaceChildren(...(groups.length ? groups : [['', 1, '#dbe8fb']]).map(([, bytes, color]) => { const block = make('i', { dot: color }); block.style.flexGrow = Math.max(.02, total ? bytes / total : 1); return block; }));
  $('#kinds').replaceChildren(...(groups.length ? groups.map(([text, bytes, color]) => make('li', {}, make('span', {}, make('i', { dot: color }), text), size(bytes))) : [make('li', {}, 'Add a file to begin')]));
}
function drawSignins() {
  const week = Array.from({ length: 7 }, (_, i) => ({ date: daysBack(6 - i), good: 0, failed: 0 }));
  data.events.forEach(e => { const age = dayAge(e.time); if (age < 0 || age > 6) return; if (['unlocked', 'recovered', 'created'].includes(e.kind)) week[6 - age].good++; if (e.kind === 'failed') week[6 - age].failed++; });
  const most = Math.max(1, ...week.map(d => d.good + d.failed)), sum = key => week.reduce((total, d) => total + d[key], 0);
  $('#signin-totals').replaceChildren(make('p', {}, make('span', {}, 'Unlocked'), make('b', {}, String(sum('good')))), make('p', { class: sum('failed') ? 'no' : '' }, make('span', {}, 'Wrong password'), make('b', {}, String(sum('failed')))));
  $('#signins').replaceChildren(...week.map((d, i) => { const part = (value, name) => { if (!value) return null; const bar = make('i', { class: name }); bar.style.height = value / most * 92 + '%'; return bar; }, name = d.date.toLocaleDateString('en-GB', { weekday: 'short' }); return make('div', { class: i === 6 ? 'bar today' : 'bar', role: 'img', 'aria-label': `${name}: ${d.good} unlocked, ${d.failed} wrong` }, make('span', {}, d.good + d.failed ? String(d.good + d.failed) : ''), make('div', {}, part(d.failed, 'no'), part(d.good, 'yes')), name); }));
}
const fileButton = f => make('button', { class: 'file', on: () => details(f.id) }, fileTile(f.name), make('span', {}, make('b', {}, f.name), make('small', {}, size(f.size))), make('small', {}, ago(f.added)));
function drawLatest() {
  const list = [...data.files].sort((a, b) => b.added - a.added).slice(0, 4);
  $('#latest').replaceChildren(...(list.length ? list.map(f => make('li', {}, fileButton(f))) : [make('li', { class: 'empty' }, make('h2', {}, 'No files yet'), 'Drop files anywhere on this page.')]));
}

// Files --------------------------------------------------------------------------------
function chips(target, options, current, pick) { target.replaceChildren(...options.map(([key, text]) => make('button', { type: 'button', 'aria-pressed': String(key === current), on: () => pick(key) }, text))); }
function drawFiles() {
  const words = $('#find').value.trim().toLowerCase(), used = Object.keys(KINDS).filter(k => data.files.some(f => kindOf(f.name) === k)); if (kind !== 'all' && !used.includes(kind)) kind = 'all';
  chips($('#kind-chips'), [['all', `All ${data.files.length}`], ...used.map(k => [k, `${KINDS[k][0]} ${data.files.filter(f => kindOf(f.name) === k).length}`])], kind, key => { kind = key; drawFiles(); });
  const heads = [['name', 'Name'], ['size', 'Size'], ['added', 'Added'], ['health', 'Health']];
  $('#heads').replaceChildren(...heads.map(([key, text]) => make('th', { 'aria-sort': sort[0] === key ? (sort[1] > 0 ? 'ascending' : 'descending') : 'none' }, make('button', { on: () => { sort = [key, sort[0] === key ? -sort[1] : key === 'name' || key === 'health' ? 1 : -1]; drawFiles(); } }, text + (sort[0] === key ? (sort[1] > 0 ? ' ↑' : ' ↓') : '')))), make('th', { 'aria-label': 'Actions' }));
  const list = data.files.filter(f => (kind === 'all' || kindOf(f.name) === kind) && f.name.toLowerCase().includes(words)).sort((a, b) => (typeof a[sort[0]] === 'string' ? a[sort[0]].localeCompare(b[sort[0]], undefined, { numeric: true }) : a[sort[0]] - b[sort[0]]) * sort[1]);
  const act = (text, path, run, name = '') => make('button', { class: 'round ' + name, 'aria-label': text, title: text.split(':')[0], on: run }, icon(path));
  $('#rows').replaceChildren(...list.map(f => make('tr', {}, make('td', {}, make('button', { class: 'name', on: () => details(f.id) }, fileTile(f.name), make('b', {}, f.name))), make('td', {}, size(f.size)), make('td', { title: full(f.added) }, ago(f.added)), make('td', {}, make('span', { class: 'state ' + (f.health === 'damaged' ? 'bad' : 'good') }, f.health === 'damaged' ? 'Damaged' : 'Intact')),
    make('td', {}, make('div', { class: 'acts' }, act(`Download: ${f.name}`, EVENTS.downloaded[2], () => download(f)), act(`Rename: ${f.name}`, EVENTS.renamed[2], () => rename(f)), act(`Delete: ${f.name}`, EVENTS.deleted[2], () => remove(f), 'erase'))))));
  $('#files table').hidden = !list.length; $('#no-files').hidden = !!list.length;
  $('#no-files').replaceChildren(make('h2', {}, data.files.length ? 'No file matches' : 'Your vault is empty'), data.files.length ? 'Try another name or kind.' : 'Drop files anywhere on this page, or choose them.', make('div', {}, data.files.length ? make('button', { class: 'plain', on: () => { $('#find').value = ''; kind = 'all'; drawFiles(); } }, 'Show all files') : make('button', { class: 'primary', on: () => $('#picker').click() }, 'Add files')));
}
const download = attempt(async f => {
  const answer = await post(`/api/files/${f.id}/check`); // proves the whole file is intact before the browser starts saving it
  if (answer.health === 'damaged') { await load(); throw new Error(`“${f.name}” was changed or is missing on the disk, so it can’t be opened.`); }
  make('a', { href: `/api/files/${f.id}`, download: f.name }).click(); setTimeout(attempt(load), 1200);
});
function upload(files) {
  for (const file of files) {
    if (file.size > data.limit) { note(`“${file.name}” is larger than ${size(data.limit)}.`, true); continue; }
    const bar = make('progress', { max: 1, value: 0 }), item = note(`Encrypting ${file.name}`), request = new XMLHttpRequest(); item.append(bar); uploads++;
    const end = (text, bad) => { item.remove(); note(text, bad); if (!--uploads && !$('#app').hidden) attempt(load)(); };
    request.open('POST', '/api/files'); request.setRequestHeader('X-Fortix', '1'); request.setRequestHeader('X-Name', encodeURIComponent(file.name)); request.setRequestHeader('Content-Type', 'application/octet-stream');
    request.upload.onprogress = event => { bar.value = event.loaded / (event.total || 1); lastUse = Date.now(); };
    request.onload = () => { let answer = {}; try { answer = JSON.parse(request.responseText); } catch { /* shown below */ } end(request.status === 200 ? `${answer.name} is encrypted` : `“${file.name}” wasn’t added. ${answer.error || ''}`, request.status !== 200); };
    request.onerror = () => end(`“${file.name}” wasn’t added. The connection was cut off, or it is a folder.`, true); request.send(file);
  }
}
const checkAll = attempt(async () => {
  if (checking || !data.files.length) return data.files.length || note('There are no files to check yet.', false);
  checking = true; $('#do-check').disabled = $('#check-too').disabled = true; const bar = make('progress', { max: data.files.length, value: 0 }), item = note('Checking your files'); item.append(bar); let damaged = 0, left = '';
  try {
    const reader = (await call('/api/check', { method: 'POST', raw: true })).body.pipeThrough(new TextDecoderStream()).getReader();
    for (;;) { const { value, done } = await reader.read(); if (done) break; const lines = (left + value).split('\n'); left = lines.pop(); for (const line of lines) { bar.value++; lastUse = Date.now(); if (JSON.parse(line).health === 'damaged') damaged++; } }
    await load(); note(damaged ? `${plural(damaged, 'file')} damaged` : 'All files are intact', !!damaged);
  } finally { checking = false; $('#do-check').disabled = $('#check-too').disabled = false; item.remove(); }
});

// Dialogs -----------------------------------------------------------------------------
function dialog(title, content, stay) { const box = $('#dialog'); box.dataset.stay = stay ? '1' : ''; box.replaceChildren(make('h2', { id: 'dialog-title' }, title), content); if (!box.open) box.showModal(); return box; }
const close = () => $('#dialog').close(), cancel = () => make('button', { type: 'button', class: 'plain', on: close }, 'Cancel');
function details(id) {
  const f = data.files.find(x => x.id === id); if (!f) return;
  const ending = f.name.split('.').pop().toLowerCase(), view = make('div', {}), image = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }[ending], text = ['txt', 'md', 'csv'].includes(ending);
  const show = attempt(async () => {
    const blob = await (await call(`/api/files/${f.id}?view=1`, { raw: true })).blob();
    if (image) { const url = URL.createObjectURL(new Blob([blob], { type: image })), picture = make('img', { class: 'preview', alt: `Preview of ${f.name}`, src: url }); picture.onload = picture.onerror = () => URL.revokeObjectURL(url); view.replaceChildren(picture); }
    else { const content = await blob.text(); view.replaceChildren(make('pre', { tabindex: 0 }, content.slice(0, 20000) + (content.length > 20000 ? '\n…' : ''))); }
  });
  const can = f.health === 'intact' && (image && f.size < 15e6 || text && f.size < 1e6);
  dialog(f.name, make('div', { class: 'stack' }, view, make('dl', { class: 'info' }, ...[['Size', size(f.size)], ['Added', full(f.added)], ['Checked', full(f.checked)], ['Health', f.health === 'damaged' ? 'Damaged: changed or missing on the disk' : 'Intact'], ['SHA-256', f.sha256]].flatMap(([a, b]) => [make('dt', {}, a), make('dd', {}, b)])),
    make('div', { class: 'row' }, make('button', { class: 'primary', on: () => { close(); download(f); } }, 'Download'), can ? make('button', { class: 'plain', on: event => { event.currentTarget.remove(); show(); } }, 'Preview') : null, make('button', { class: 'plain', on: () => rename(f) }, 'Rename'), make('button', { class: 'plain', on: () => remove(f) }, 'Delete'), make('button', { class: 'plain', on: close }, 'Close'))));
}
function rename(f) {
  const box = make('input', { value: f.name, maxlength: 180, required: true, 'aria-label': 'New name' }), form = make('form', {}, box, make('div', { class: 'row' }, make('button', { class: 'primary' }, 'Rename'), cancel()));
  form.addEventListener('submit', attempt(async event => { event.preventDefault(); if (!box.value.trim()) return; close(); await post(`/api/files/${f.id}/name`, { name: box.value }); await load(); note('Renamed', false); }));
  dialog('Rename file', form); box.focus(); box.setSelectionRange(0, f.name.lastIndexOf('.') > 0 ? f.name.lastIndexOf('.') : f.name.length);
}
function remove(f) {
  dialog(`Delete ${f.name}?`, make('div', { class: 'stack' }, make('p', {}, 'Its key is deleted too, so it can’t be brought back.'), make('div', { class: 'row' }, make('button', { class: 'primary bad', on: attempt(async () => { close(); await call(`/api/files/${f.id}`, { method: 'DELETE' }); await load(); note(`${f.name} was deleted`, false); }) }, 'Delete file'), cancel())));
}

// Activity and security ------------------------------------------------------------------
function drawEvents() {
  chips($('#event-chips'), [['all', 'All'], ['files', 'Files'], ['access', 'Sign-ins'], ['checks', 'Checks']], eventKind, key => { eventKind = key; drawEvents(); });
  const list = data.events.filter(e => eventKind === 'all' || EVENTS[e.kind][3] === eventKind).slice(-200).reverse();
  $('#events').replaceChildren(...(list.length ? list.map(e => { const [name, color, path] = EVENTS[e.kind]; return make('li', {}, tile(color, path), make('span', {}, make('b', {}, name), e.text ? ` ${e.text}` : ''), make('small', { title: full(e.time) }, ago(e.time))); }) : [make('li', { class: 'empty' }, 'Nothing here yet')]));
}
function drawDiskList() {
  const select = $('#disk-file'), before = select.value, list = [...data.files].sort((a, b) => b.added - a.added); select.hidden = !list.length;
  select.replaceChildren(...list.map(f => make('option', { value: f.id }, f.name))); if (list.some(f => f.id === before)) select.value = before;
  if (location.hash === '#/security') attempt(drawDisk)();
}
async function drawDisk() {
  const f = data.files.find(x => x.id === $('#disk-file').value);
  if (!f) { $('#readable').textContent = 'Add a file to compare'; $('#disk-name').textContent = ''; $('#disk-bytes').textContent = ''; return; }
  $('#readable').replaceChildren(make('div', { class: 'file' }, fileTile(f.name), make('span', {}, make('b', {}, f.name), make('small', {}, size(f.size))), ''));
  const { bytes } = await call(`/api/files/${f.id}/disk`); $('#disk-name').textContent = f.id; $('#disk-bytes').textContent = bytes ? bytes.match(/../g).join(' ') + ' …' : 'The file is missing';
}
$('#change').addEventListener('submit', async event => {
  event.preventDefault(); const error = $('#change-error'); error.hidden = true;
  try { await post('/api/password', { old: $('#old').value, password: $('#new').value }); event.target.reset(); note('Password changed', false); await load(); } catch (problem) { error.textContent = problem.message; error.hidden = false; }
});

// Page ------------------------------------------------------------------------------------
function route() {
  if ($('#app').hidden) return;
  const page = PAGES[location.hash.slice(2)] ? location.hash.slice(2) : 'overview';
  $$('.page').forEach(section => { section.hidden = section.id !== page; }); $$('nav a').forEach(link => link.getAttribute('href') === '#/' + page ? link.setAttribute('aria-current', 'page') : link.removeAttribute('aria-current'));
  $('#title').textContent = PAGES[page]; document.title = `${PAGES[page]} - FORTIX`; scrollTo(0, 0); if (page === 'overview') drawFlow(); if (page === 'security') attempt(drawDisk)();
}
const lock = async () => { try { await post('/api/lock'); } catch { /* it shows the lock page either way */ } showGate(); };
function tick() {
  const now = new Date(); $('#date').textContent = now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }); $('#time').textContent = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  if ($('#app').hidden || uploads || checking) return;
  if (Date.now() - lastUse > data.lock_after * 1000) return lock();
  if (lastUse > lastCall && Date.now() - lastCall > 60000) post('/api/awake').catch(() => {});
}
addEventListener('hashchange', route); $('#gate-form').addEventListener('submit', enter); $('#gate-switch').addEventListener('click', () => { recovering = !recovering; setGate(); $(recovering ? '#recovery' : '#password').focus(); });
$('#password').addEventListener('input', () => drawGate(Math.min(1, $('#password').value.length / 16)));
$('#do-lock').addEventListener('click', lock); $('#do-check').addEventListener('click', checkAll); $('#check-too').addEventListener('click', checkAll); $('#do-add').addEventListener('click', () => $('#picker').click());
$('#picker').addEventListener('change', event => { upload([...event.target.files]); event.target.value = ''; });
$('#find').addEventListener('input', () => { if (location.hash !== '#/files') location.hash = '/files'; drawFiles(); });
$('#span').addEventListener('change', drawFlow); $('#disk-file').addEventListener('change', attempt(drawDisk));
$('#flow').addEventListener('pointermove', event => { const x = event.clientX - $('#flow').getBoundingClientRect().left; showDay(days.reduce((best, d, i) => Math.abs(d.x - x) < Math.abs(days[best].x - x) ? i : best, 0)); });
$('#flow').addEventListener('pointerleave', () => showDay(null)); $('#flow').addEventListener('blur', () => showDay(null));
$('#flow').addEventListener('keydown', event => { const move = { ArrowLeft: -1, ArrowRight: 1 }[event.key]; if (move) { event.preventDefault(); showDay(Math.max(0, Math.min(days.length - 1, (shownDay ?? days.length - (move < 0 ? 0 : 1)) + move))); } });
$('#dialog').addEventListener('cancel', event => { if ($('#dialog').dataset.stay) event.preventDefault(); }); $('#dialog').addEventListener('click', event => { if (event.target === $('#dialog') && !$('#dialog').dataset.stay) close(); });
let dragging = 0; const hasFiles = event => !$('#app').hidden && event.dataTransfer && [...event.dataTransfer.types].includes('Files');
addEventListener('dragenter', event => { if (hasFiles(event)) { dragging++; $('#drop').hidden = false; } }); addEventListener('dragleave', event => { if (hasFiles(event) && --dragging <= 0) { dragging = 0; $('#drop').hidden = true; } });
addEventListener('dragover', event => event.preventDefault()); addEventListener('drop', event => { event.preventDefault(); dragging = 0; $('#drop').hidden = true; if (hasFiles(event)) upload([...event.dataTransfer.files]); });
for (const name of ['pointerdown', 'keydown', 'pointermove']) addEventListener(name, () => { lastUse = Date.now(); }, { passive: true });
let resizing; addEventListener('resize', () => { clearTimeout(resizing); resizing = setTimeout(() => { if (!$('#app').hidden) drawFlow(); }, 100); }); setInterval(tick, 5000); tick();
(async () => { try { const state = await call('/api/state'); exists = state.exists; minimum = state.minimum; if (state.unlocked) await open(); else showGate(); } catch (error) { showGate(error.message); } })();
