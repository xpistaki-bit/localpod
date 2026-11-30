'use strict';

/* =====================================================================
   Local Pod – web app (no framework, no build step)
   ===================================================================== */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDur = (s) => (s ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}` : '');
const trackLabel = (t) => (t.artist ? `${t.artist} – ${t.title}` : t.title);

function timeAgo(ts) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  const units = [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]];
  for (const [u, n] of units) if (s >= n) { const v = Math.floor(s / n); return `${v} ${u}${v > 1 ? 's' : ''} ago`; }
  return '';
}

const S = {
  auth: {},        // /api/auth/me
  me: null,
  editor: null,    // playlist being edited
  dirty: false,
  lastHash: location.hash,
  libQuery: '',
};

/* ------------------------------------------------------------------ API */

async function api(path, opts = {}) {
  const isForm = opts.body instanceof FormData;
  const res = await fetch(`api/${path}`, {
    method: opts.method || 'GET',
    headers: { 'X-Requested-With': 'localpod', ...(opts.body && !isForm ? { 'Content-Type': 'application/json' } : {}) },
    body: opts.body && !isForm ? JSON.stringify(opts.body) : opts.body,
    credentials: 'same-origin',
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (res.status === 401 && !path.startsWith('auth/')) {
    S.me = null;
    location.hash = '#/login';
    throw new Error('Please sign in');
  }
  if (!res.ok) throw new Error(data?.error || `Error ${res.status}`);
  return data;
}

let toastTimer;
function toast(msg, isErr = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = isErr ? 'err' : '';
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
}

/* ------------------------------------------------------------------ popup menu */

function showMenu(anchor, items) {
  const m = $('#menu');
  m.innerHTML = items.map((it, i) => (it.heading
    ? `<div class="label">${esc(it.heading)}</div>`
    : `<button data-i="${i}"${it.danger ? ' class="danger"' : ''}>${esc(it.label)}</button>`)).join('');
  m.hidden = false;
  const r = anchor.getBoundingClientRect();
  const w = m.offsetWidth;
  const h = m.offsetHeight;
  m.style.left = `${Math.max(8, Math.min(r.right - w, innerWidth - w - 8))}px`;
  m.style.top = `${r.bottom + h + 8 > innerHeight ? Math.max(8, r.top - h - 4) : r.bottom + 4}px`;
  m.onclick = (e) => {
    const b = e.target.closest('button[data-i]');
    if (!b) return;
    hideMenu();
    items[Number(b.dataset.i)].action();
  };
}
const hideMenu = () => { $('#menu').hidden = true; };
document.addEventListener('click', (e) => { if (!e.target.closest('#menu') && !e.target.closest('[data-menu]')) hideMenu(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideMenu(); });

async function trackMenu(anchor, track, onDeleted) {
  const playlists = await api('playlists');
  showMenu(anchor, [
    { label: '▶  Preview in browser', action: () => preview(track) },
    { heading: 'Add to playlist' },
    ...(playlists.length ? playlists.map((p) => ({ label: `＋  ${p.name}`, action: () => addToPlaylist(p.id, [track]) }))
      : [{ label: 'Create a playlist first…', action: () => { location.hash = '#/playlists'; } }]),
    ...(S.me?.isAdmin ? [
      { heading: 'Manage' },
      { label: '🗑  Delete song…', danger: true, action: () => deleteTrack(track, onDeleted) },
    ] : []),
  ]);
}

async function deleteTrack(track, onDeleted) {
  const ok = confirm(`Delete “${trackLabel(track)}” permanently?\n\n`
    + `The file ${track.path} is removed from your music folder and from all playlists. This cannot be undone.`);
  if (!ok) return;
  try {
    await api(`tracks/${track.id}`, { method: 'DELETE' });
    if (!$('#audio').paused && $('#audio').src.includes(track.id)) $('#playerClose').click();
    toast(`Deleted “${track.title}”`);
    if (onDeleted) onDeleted();
  } catch (err) { toast(err.message, true); }
}

async function addToPlaylist(playlistId, tracks) {
  const p = await api(`playlists/${playlistId}`);
  const ids = p.manualTracks.map((t) => t.id);
  const fresh = tracks.filter((t) => !ids.includes(t.id));
  await api(`playlists/${playlistId}`, {
    method: 'PUT',
    body: { name: p.name, aliases: p.aliases, folder: p.folder, shuffle: p.shuffle, trackIds: [...ids, ...fresh.map((t) => t.id)] },
  });
  toast(fresh.length ? `Added to “${p.name}”` : `Already in “${p.name}”`);
}

function preview(t) {
  const a = $('#audio');
  a.src = `api/tracks/${t.id}/stream`;
  a.play().catch(() => {});
  $('#playerTitle').textContent = trackLabel(t);
  $('#player').hidden = false;
}

/* ------------------------------------------------------------------ router */

function parseHash() {
  const h = location.hash || '#/';
  if (!h.startsWith('#/')) return null; // in-page anchor (#features)
  const [path, query = ''] = h.slice(2).split('?');
  return { parts: path.split('/').filter(Boolean), query: new URLSearchParams(query) };
}

async function route() {
  const r = parseHash();
  if (!r) return;
  // leaving an unsaved playlist?
  if (S.dirty && S.lastHash !== location.hash) {
    if (!confirm('Discard unsaved changes?')) { history.replaceState(null, '', S.lastHash); return; }
    S.dirty = false;
  }
  S.lastHash = location.hash;
  hideMenu();
  clearInterval(S.logTimer);
  const [page, arg] = r.parts;
  const authPages = ['login', 'register', 'forgot', 'reset'];

  if (!S.me) {
    $('#app').hidden = true;
    $('#landing').hidden = false;
    $$('[data-if-registration]').forEach((el) => { el.hidden = !S.auth.registrationOpen; });
    if (authPages.includes(page)) showAuth(page, r.query);
    else $('#authOverlay').hidden = true;
    return;
  }

  $('#landing').hidden = true;
  $('#authOverlay').hidden = true;
  $('#app').hidden = false;
  $$('[data-admin-only]').forEach((el) => { el.hidden = !S.me.isAdmin; });
  if (!page || authPages.includes(page)) { location.replace('#/recent'); return; }
  $$('.side-nav a[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === page));
  window.scrollTo(0, 0);
  const views = { recent: viewRecent, playlists: arg ? () => viewPlaylist(Number(arg)) : viewPlaylists, library: viewLibrary, help: viewHelp, account: viewAccount, settings: viewSettings };
  try {
    await (views[page] || viewRecent)();
  } catch (e) {
    if (S.me) render('Error', [], `<p class="error">${esc(e.message)}</p>`);
  }
}

function render(title, crumbs, html) {
  $('#pageTitle').textContent = title;
  $('#crumbs').innerHTML = ['<a href="#/recent">Home</a>', ...crumbs.map((c, i) => (i === crumbs.length - 1
    ? `<span class="cur">${esc(c.label)}</span>` : `<a href="${c.href}">${esc(c.label)}</a>`))].join(' &nbsp;»&nbsp; ');
  $('#view').onclick = null; // drop handlers of the previous page
  $('#view').innerHTML = html;
}

/* ------------------------------------------------------------------ auth dialog */

function showAuth(page, query) {
  $('#authOverlay').hidden = false;
  const body = $('#authBody');
  const min = S.auth.minPasswordLength || 8;
  const regLink = S.auth.registrationOpen ? '<a href="#/register">Create account</a>' : '<span></span>';

  if (page === 'login') {
    body.innerHTML = `
      <h2>Sign in</h2>
      <form id="f">
        <label>E-mail <input name="email" type="email" autocomplete="username" required autofocus></label>
        <label>Password <input name="password" type="password" autocomplete="current-password" required></label>
        <div class="error" id="err"></div>
        <button type="submit" class="primary">Sign in</button>
      </form>
      <div class="auth-links"><a href="#/forgot">Forgot password?</a>${regLink}</div>`;
    onSubmit(async (d) => {
      const { user } = await api('auth/login', { method: 'POST', body: d });
      await signedIn(user);
    });
  }

  if (page === 'register') {
    if (!S.auth.registrationOpen) {
      body.innerHTML = `<h2>Create account</h2>
        <div class="notice">Registration is closed on this server. Ask the administrator to create an account for you.</div>
        <div class="auth-links"><a href="#/login">Back to sign in</a><span></span></div>`;
      return;
    }
    body.innerHTML = `
      <h2>Create account</h2>
      ${S.auth.firstRun ? '<div class="notice" style="margin-bottom:16px">Welcome! This is the first account on this server – it becomes the <b>administrator</b>.</div>' : ''}
      <form id="f">
        <label>E-mail <input name="email" type="email" autocomplete="username" required autofocus></label>
        <label>Password <input name="password" type="password" autocomplete="new-password" minlength="${min}" required placeholder="at least ${min} characters"></label>
        <label>Repeat password <input name="password2" type="password" autocomplete="new-password" required></label>
        <div class="error" id="err"></div>
        <button type="submit" class="primary">Create account</button>
      </form>
      <div class="auth-links"><a href="#/login">I already have an account</a><span></span></div>`;
    onSubmit(async (d) => {
      if (d.password !== d.password2) throw new Error('Passwords do not match');
      const { user } = await api('auth/register', { method: 'POST', body: { email: d.email, password: d.password } });
      await signedIn(user);
    });
  }

  if (page === 'forgot') {
    const shell = `<div class="notice">
        You can always reset a password on the server shell:<br><br>
        <code>docker compose exec localpod node src/cli.js reset-password you@example.com</code><br><br>
        This prints a new password. Add a second argument to choose one yourself.
      </div>`;
    if (!S.auth.mailEnabled) {
      body.innerHTML = `<h2>Forgot password</h2>
        <p class="muted small">E-mail is not configured on this server, so no reset link can be sent.</p>
        ${shell}
        <div class="auth-links"><a href="#/login">Back to sign in</a><span></span></div>`;
      return;
    }
    body.innerHTML = `
      <h2>Forgot password</h2>
      <p class="muted small">Enter your e-mail and we'll send you a link to choose a new password.</p>
      <form id="f">
        <label>E-mail <input name="email" type="email" required autofocus></label>
        <div class="error" id="err"></div>
        <button type="submit" class="primary">Send reset link</button>
      </form>
      <div class="auth-links"><a href="#/login">Back to sign in</a><span></span></div>`;
    onSubmit(async (d) => {
      await api('auth/forgot', { method: 'POST', body: d });
      body.innerHTML = `<h2>Check your inbox</h2>
        <div class="notice">If an account exists for <b>${esc(d.email)}</b>, a reset link is on its way. It is valid for one hour.<br><br>No e-mail? Check the spam folder – or use the shell:</div>
        <p></p>${shell}
        <div class="auth-links"><a href="#/login">Back to sign in</a><span></span></div>`;
    });
  }

  if (page === 'reset') {
    const token = query.get('token') || '';
    body.innerHTML = `
      <h2>Choose a new password</h2>
      <form id="f">
        <label>New password <input name="password" type="password" autocomplete="new-password" minlength="${min}" required autofocus></label>
        <label>Repeat password <input name="password2" type="password" autocomplete="new-password" required></label>
        <div class="error" id="err"></div>
        <button type="submit" class="primary">Save password</button>
      </form>`;
    onSubmit(async (d) => {
      if (d.password !== d.password2) throw new Error('Passwords do not match');
      await api('auth/reset', { method: 'POST', body: { token, password: d.password } });
      body.innerHTML = `<h2>Password changed</h2><div class="notice">You can now sign in with your new password.</div>
        <p style="text-align:center;margin-top:18px"><a class="btn primary" href="#/login">Sign in</a></p>`;
    });
  }
}

function onSubmit(fn) {
  const f = $('#f');
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = f.querySelector('button[type=submit]');
    btn.disabled = true;
    $('#err').textContent = '';
    try {
      await fn(Object.fromEntries(new FormData(f)));
    } catch (err) {
      $('#err').textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });
}

async function signedIn(user) {
  S.me = user;
  S.auth = await api('auth/me');
  location.hash = '#/recent';
  route();
}

/* ------------------------------------------------------------------ view: Recent */

const tileFor = (t, i) => (t.has_cover
  ? `<button class="tile cover" data-play="${i}" title="Preview" style="background-image:url('api/tracks/${t.id}/cover')"></button>`
  : `<button class="tile" data-play="${i}" title="Preview"></button>`);

async function viewRecent() {
  const items = await api('recent?limit=100');
  render('Recently Played', [{ label: 'Recently Played' }], items.length ? `<div class="cards">${items.map((t, i) => `
    <div class="item">
      ${tileFor(t, i)}
      <div class="meta">
        <div class="title">${esc(trackLabel(t))}</div>
        <div class="sub">${esc(timeAgo(t.playedAt))}${t.label ? ` · ${esc(t.label)}` : ''}</div>
      </div>
      <button class="icon kebab" data-menu="${i}" title="More">⋮</button>
    </div>`).join('')}</div>`
    : `<div class="empty">Nothing played yet.<br><br>Try: <i>„Alexa, sage Local Pod, spiele alles“</i></div>`);
  $('#view').onclick = (e) => {
    const p = e.target.closest('[data-play]');
    if (p) return preview(items[Number(p.dataset.play)]);
    const b = e.target.closest('[data-menu]');
    if (b) trackMenu(b, items[Number(b.dataset.menu)], viewRecent);
  };
}

/* ------------------------------------------------------------------ view: Playlists */

async function viewPlaylists() {
  const [playlists, status] = await Promise.all([api('playlists'), api('status')]);
  const scan = status.lastScanAt ? `last scan ${timeAgo(status.lastScanAt)}` : 'not scanned yet';
  render('My Playlists', [{ label: 'My Playlists' }], `
    <h2>Create new Playlist</h2>
    <form id="newForm" class="input-group">
      <input name="name" placeholder="Playlist Name" required autocomplete="off">
      <button class="primary">Create</button>
    </form>
    <p class="hint">Call your playlist something simple that Alexa will understand, e.g. party, kitchen, chill, workout.</p>

    <div class="stats">
      <div><b>Playlists</b><div class="bar"><div style="width:${playlists.length ? 100 : 0}%"></div></div>
        <span class="muted">${playlists.length} playlist${playlists.length === 1 ? '' : 's'} · no limits</span></div>
      <div><b>Library</b><div class="bar"><div style="width:${status.trackCount ? 100 : 0}%"></div></div>
        <span class="muted">${status.trackCount} tracks on your own storage · ${esc(scan)}</span>
        <div><a href="#/library">Manage library ›</a></div></div>
    </div>

    <div class="cards">${playlists.map((p) => `
      <div class="item clickable" data-id="${p.id}">
        <div class="tile big" title="Open"></div>
        <div class="meta">
          <div class="title" style="font-size:20px">${esc(p.name)}${p.shuffle ? '<span class="badge">shuffle</span>' : ''}${p.folder ? `<span class="badge">📁 ${esc(p.folder)}</span>` : ''}</div>
          <div class="quote">„Alexa, sage Local Pod, spiele die Playlist ${esc(p.name)}“</div>
          <div class="sub">${p.trackCount} track${p.trackCount === 1 ? '' : 's'}${p.aliases.length ? ` · also answers to: ${esc(p.aliases.join(', '))}` : ''}</div>
        </div>
      </div>`).join('') || '<div class="empty">No playlists yet – create your first one above.</div>'}
    </div>`);

  $('#newForm').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const p = await api('playlists', { method: 'POST', body: { name: e.target.name.value } });
      location.hash = `#/playlists/${p.id}`;
    } catch (err) { toast(err.message, true); }
  };
  $$('.item[data-id]').forEach((el) => { el.onclick = () => { location.hash = `#/playlists/${el.dataset.id}`; }; });
}

/* ------------------------------------------------------------------ view: Playlist editor */

async function viewPlaylist(id) {
  const [p, folders] = await Promise.all([api(`playlists/${id}`), api('folders')]);
  S.editor = { ...p, tracks: p.manualTracks, lib: [] };
  S.dirty = false;
  const folderOpts = (sel) => `<option value="">– none –</option>${folders.map((f) => `<option ${f === sel ? 'selected' : ''} value="${esc(f)}">${esc(f)}</option>`).join('')}`;

  render(p.name, [{ label: 'My Playlists', href: '#/playlists' }, { label: p.name }], `
    <div class="panel">
      <form id="plForm">
        <div class="row">
          <label class="grow">Name <input id="fName" value="${esc(p.name)}" required></label>
          <label class="grow">Voice aliases <input id="fAliases" value="${esc(p.aliases.join(', '))}" placeholder="comma separated, e.g. Sommerhits, Strand"></label>
        </div>
        <div class="row">
          <label class="grow">Include a folder (updates automatically) <select id="fFolder">${folderOpts(p.folder)}</select></label>
          <label class="check"><input type="checkbox" id="fShuffle" ${p.shuffle ? 'checked' : ''}> Always shuffle</label>
        </div>
        <div class="row">
          <span class="quote muted">„Alexa, sage Local Pod, spiele die Playlist <span id="sayName">${esc(p.name)}</span>“</span>
          <span class="spacer"></span>
          <span id="summary" class="muted small"></span>
          <button type="button" id="delBtn" class="danger">Delete</button>
          <button type="submit" class="primary" id="saveBtn">Save</button>
        </div>
      </form>
    </div>

    <div class="two-col section">
      <div class="panel">
        <h2>Tracks <span class="muted small">drag to reorder</span></h2>
        <p id="folderInfo" class="muted small"></p>
        <ol id="trackList" class="tracklist"></ol>
      </div>
      <div class="panel">
        <h2>Add from library</h2>
        <div class="row" style="margin-bottom:10px">
          <input id="libQ" class="grow" placeholder="Search title, artist, album…">
        </div>
        <div class="row" style="margin-bottom:10px">
          <select id="libFolder" class="grow"><option value="">All folders</option>${folders.map((f) => `<option value="${esc(f)}">${esc(f)}</option>`).join('')}</select>
          <button id="addAll" type="button" title="Add all listed tracks">Add all</button>
        </div>
        <div id="libCount" class="muted small"></div>
        <ul id="libList" class="tracklist"></ul>
      </div>
    </div>`);

  const markDirty = () => { S.dirty = true; $('#saveBtn').textContent = 'Save •'; };
  ['#fName', '#fAliases', '#fShuffle'].forEach((s) => $(s).addEventListener('input', markDirty));
  $('#fName').addEventListener('input', () => { $('#sayName').textContent = $('#fName').value; });
  $('#fFolder').addEventListener('change', async () => {
    markDirty();
    const f = $('#fFolder').value;
    S.editor.folder = f;
    S.editor.folderTrackCount = f ? (await api(`tracks?folder=${encodeURIComponent(f)}&limit=1`)).total : 0;
    renderEditorTracks();
  });

  $('#plForm').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const saved = await api(`playlists/${id}`, {
        method: 'PUT',
        body: {
          name: $('#fName').value, aliases: $('#fAliases').value, folder: $('#fFolder').value,
          shuffle: $('#fShuffle').checked, trackIds: S.editor.tracks.map((t) => t.id),
        },
      });
      S.dirty = false;
      $('#saveBtn').textContent = 'Save';
      $('#pageTitle').textContent = saved.name;
      $('#crumbs .cur').textContent = saved.name;
      toast('Saved');
    } catch (err) { toast(err.message, true); }
  };
  $('#delBtn').onclick = async () => {
    if (!confirm(`Delete playlist “${p.name}”? Your music files are not touched.`)) return;
    await api(`playlists/${id}`, { method: 'DELETE' });
    S.dirty = false;
    location.hash = '#/playlists';
  };

  // track list: buttons + drag & drop
  const ol = $('#trackList');
  ol.onclick = (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const i = Number(b.closest('li').dataset.i);
    const tr = S.editor.tracks;
    if (b.dataset.act === 'play') return preview(tr[i]);
    if (b.dataset.act === 'remove') tr.splice(i, 1);
    if (b.dataset.act === 'up' && i > 0) [tr[i - 1], tr[i]] = [tr[i], tr[i - 1]];
    if (b.dataset.act === 'down' && i < tr.length - 1) [tr[i + 1], tr[i]] = [tr[i], tr[i + 1]];
    renderEditorTracks();
    markDirty();
  };
  let dragFrom = null;
  ol.addEventListener('dragstart', (e) => {
    const li = e.target.closest('li[data-i]');
    if (!li) return;
    dragFrom = Number(li.dataset.i);
    li.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
  });
  ol.addEventListener('dragend', (e) => e.target.closest('li')?.classList.remove('dragging'));
  ol.addEventListener('dragover', (e) => e.preventDefault());
  ol.addEventListener('drop', (e) => {
    e.preventDefault();
    const li = e.target.closest('li[data-i]');
    if (!li || dragFrom === null) return;
    const tr = S.editor.tracks;
    const [moved] = tr.splice(dragFrom, 1);
    tr.splice(Number(li.dataset.i), 0, moved);
    dragFrom = null;
    renderEditorTracks();
    markDirty();
  });

  // library panel
  let timer;
  const search = async () => {
    const q = encodeURIComponent($('#libQ').value.trim());
    const f = encodeURIComponent($('#libFolder').value);
    const { total, items } = await api(`tracks?q=${q}&folder=${f}&limit=300`);
    S.editor.lib = items;
    $('#libCount').textContent = total > items.length ? `${items.length} of ${total} shown` : `${total} tracks`;
    $('#libList').innerHTML = items.map((t, i) => `
      <li data-i="${i}">
        <button class="playbtn" data-act="play" title="Preview"></button>
        <div class="meta"><div class="title">${esc(t.title)}</div><div class="sub">${esc([t.artist, t.album].filter(Boolean).join(' – ') || t.folder)}</div></div>
        <span class="dur">${fmtDur(t.duration)}</span>
        <button class="icon" data-act="add" title="Add">＋</button>
      </li>`).join('') || '<li class="muted">No tracks found</li>';
  };
  $('#libQ').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(search, 250); });
  $('#libFolder').addEventListener('change', search);
  $('#libList').onclick = (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const t = S.editor.lib[Number(b.closest('li').dataset.i)];
    if (b.dataset.act === 'play') preview(t);
    else addEditorTracks([t], markDirty);
  };
  $('#addAll').onclick = () => addEditorTracks(S.editor.lib, markDirty);

  renderEditorTracks();
  search();
}

function addEditorTracks(tracks, markDirty) {
  const have = new Set(S.editor.tracks.map((t) => t.id));
  const fresh = tracks.filter((t) => !have.has(t.id));
  S.editor.tracks.push(...fresh);
  renderEditorTracks();
  if (fresh.length) markDirty();
  toast(`${fresh.length} track${fresh.length === 1 ? '' : 's'} added${fresh.length < tracks.length ? ` (${tracks.length - fresh.length} already in the list)` : ''}`);
}

function renderEditorTracks() {
  const e = S.editor;
  const fc = e.folder ? (e.folderTrackCount ?? 0) : 0;
  $('#folderInfo').textContent = e.folder ? `+ ${fc} tracks from folder “${e.folder}” (played first, kept up to date automatically)` : '';
  $('#summary').textContent = `${e.tracks.length + fc} tracks`;
  $('#trackList').innerHTML = e.tracks.map((t, i) => `
    <li draggable="true" data-i="${i}" class="${t.missing ? 'missing' : ''}">
      <span class="num">${i + 1}</span>
      <button type="button" class="playbtn" data-act="play" title="Preview" ${t.missing ? 'disabled' : ''}></button>
      <div class="meta"><div class="title">${esc(t.title)}</div><div class="sub">${esc([t.artist, t.album].filter(Boolean).join(' – ') || t.path || '')}</div></div>
      <span class="dur">${fmtDur(t.duration)}</span>
      <button type="button" class="icon" data-act="up" title="Up">▲</button>
      <button type="button" class="icon" data-act="down" title="Down">▼</button>
      <button type="button" class="icon" data-act="remove" title="Remove">✕</button>
    </li>`).join('') || '<li class="muted">No single tracks yet – add some from the library or include a folder.</li>';
}

/* ------------------------------------------------------------------ view: Library */

async function viewLibrary() {
  const [folders, status] = await Promise.all([api('folders'), api('status')]);
  render('Library', [{ label: 'Library' }], `
    <div class="row" style="margin-bottom:12px">
      <input id="q" class="grow" placeholder="Search title, artist, album, file…" value="${esc(S.libQuery)}">
      <select id="folder" style="max-width:300px"><option value="">All folders</option>${folders.map((f) => `<option value="${esc(f)}">${esc(f)}</option>`).join('')}</select>
      <label class="btn" style="margin:0">⬆ Upload<input id="upload" type="file" accept=".mp3,.m4a,.aac" multiple hidden></label>
      <button id="rescan">⟳ Rescan</button>
    </div>
    <p id="status" class="muted small"></p>
    <div id="count" class="muted small"></div>
    <ul id="list" class="tracklist"></ul>`);
  S.libQuery = '';

  const showStatus = (s) => {
    $('#status').textContent = `${s.trackCount} tracks in ${s.musicDir} · ${s.lastScanAt ? `last scan ${timeAgo(s.lastScanAt)}` : 'never scanned'}${s.scanning ? ' · scanning…' : ''}${s.publicBaseUrl ? '' : ' · ⚠ PUBLIC_BASE_URL is not set'}`;
  };
  showStatus(status);

  let items = [];
  let timer;
  const search = async () => {
    const q = encodeURIComponent($('#q').value.trim());
    const f = encodeURIComponent($('#folder').value);
    const res = await api(`tracks?q=${q}&folder=${f}&limit=500`);
    items = res.items;
    $('#count').textContent = res.total > items.length ? `${items.length} of ${res.total} shown – refine your search` : `${res.total} tracks`;
    $('#list').innerHTML = items.map((t, i) => `
      <li data-i="${i}">
        <button class="playbtn" data-act="play" title="Preview"></button>
        <div class="meta"><div class="title">${esc(trackLabel(t))}</div><div class="sub">${esc([t.album, t.path].filter(Boolean).join(' · '))}</div></div>
        <span class="dur">${fmtDur(t.duration)}</span>
        <button class="icon kebab" data-act="menu" data-menu title="More">⋮</button>
      </li>`).join('') || '<li class="empty">No tracks found. Copy music into your music folder and press Rescan.</li>';
  };
  $('#q').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(search, 250); });
  $('#folder').addEventListener('change', search);
  $('#list').onclick = (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const t = items[Number(b.closest('li').dataset.i)];
    if (b.dataset.act === 'play') preview(t);
    else trackMenu(b, t, () => { search(); api('status').then(showStatus).catch(() => {}); });
  };

  const waitScan = async () => {
    for (let i = 0; i < 600; i++) {
      const s = await api('status');
      showStatus(s);
      if (!s.scanning) break;
      await new Promise((r) => setTimeout(r, 1500));
    }
    if (location.hash.startsWith('#/library')) search();
  };
  $('#rescan').onclick = async () => { await api('rescan', { method: 'POST' }); toast('Scan started'); waitScan(); };
  $('#upload').onchange = async (e) => {
    const files = [...e.target.files];
    if (!files.length) return;
    const folder = prompt('Upload into which sub-folder (inside “uploads”)? Leave empty for none.', '');
    if (folder === null) { e.target.value = ''; return; }
    const fd = new FormData();
    files.forEach((f) => fd.append('files', f));
    toast(`Uploading ${files.length} file(s)…`);
    try {
      const r = await api(`upload?folder=${encodeURIComponent(folder)}`, { method: 'POST', body: fd });
      toast(`${r.uploaded.length} file(s) uploaded`);
      waitScan();
    } catch (err) { toast(err.message, true); }
    e.target.value = '';
  };
  search();
}

/* ------------------------------------------------------------------ view: Help */

function viewHelp() {
  render('Help', [{ label: 'Help' }], `<div class="help">
    <p>Local Pod plays music from <b>your own server</b> on your Echo devices. Create playlists here, then ask Alexa to play them.
       The Alexa skill speaks German; the phrases below are what you say.</p>

    <h2>Voice commands</h2>
    <table>
      <tr><th>Say</th><th>What happens</th></tr>
      <tr><td>„Alexa, öffne Local Pod“</td><td>Greeting, lists some playlists and asks what to play</td></tr>
      <tr><td>„Alexa, sage Local Pod, spiele die Playlist <i>Sommer</i>“</td><td>Plays a playlist</td></tr>
      <tr><td>„Alexa, sage Local Pod, spiele <i>AC DC</i>“</td><td>No playlist with that name? Album, artist or folder are tried next</td></tr>
      <tr><td>„Alexa, sage Local Pod, spiele alles“</td><td>Whole library, shuffled</td></tr>
      <tr><td>„Alexa, frage Local Pod, welche Playlists es gibt“</td><td>Lists your playlists</td></tr>
      <tr><td>„Alexa, frage Local Pod, was läuft“</td><td>Current track</td></tr>
      <tr><td>„Alexa, Pause“ · „Alexa, weiter“</td><td>Pause · resume where you left off</td></tr>
      <tr><td>„Alexa, nächster Titel“ · „Alexa, zurück“</td><td>Skip forward / back</td></tr>
      <tr><td>„Alexa, Zufallswiedergabe an/aus“</td><td>Shuffle on / off</td></tr>
      <tr><td>„Alexa, Wiederholung an/aus“</td><td>Loop the playlist</td></tr>
    </table>
    <p class="muted small">Pause, next, shuffle etc. work without the skill name while Local Pod is playing.</p>

    <h2>Tips for playlist names</h2>
    <ul>
      <li>Use short names Alexa understands easily: <i>Party, Küche, Chill, Workout</i>.</li>
      <li>If Alexa keeps mishearing a name, add what she hears as a <b>voice alias</b> in the playlist settings (e.g. “Achtziger” for “80er”).</li>
      <li><b>Include a folder</b> to make a playlist that updates itself when you add files to that folder.</li>
    </ul>

    <h2>Adding music</h2>
    <p>Copy files into your music folder (NAS share, mounted drive, rclone mount…) and press <b>Rescan</b> in the Library – or upload them in the browser. Supported: MP3, M4A, AAC.
       The library is also rescanned automatically every hour.</p>

    <h2>Forgot your password?</h2>
    <p>If e-mail (SMTP) is configured, use “Forgot password?” on the sign-in page. Otherwise reset it on the server:</p>
    <p><code>docker compose exec localpod node src/cli.js reset-password you@example.com</code></p>

    <h2>Something doesn't play?</h2>
    <ul>
      <li>Alexa fetches the music over the internet, so <code>PUBLIC_BASE_URL</code> must be reachable via HTTPS from outside your network.</li>
      <li>Administrators: turn on <b>Log Alexa requests</b> under <b>Settings</b> and watch the live log there.</li>
      <li>Multi-room speaker groups are not supported by Alexa for custom skills.</li>
      <li>Echo devices with <b>Alexa+</b> (Early Access) currently reject custom audio skills (“wird auf diesem Gerät leider nicht unterstützt”). Devices with the classic Alexa work.</li>
    </ul>
  </div>`);
}

/* ------------------------------------------------------------------ view: Account */

async function viewAccount() {
  const me = S.me;
  render('My Account', [{ label: 'My Account' }], `
    <div class="two-col">
      <div class="panel">
        <h2>Profile</h2>
        <p>${esc(me.email)} ${me.isAdmin ? '<span class="badge">administrator</span>' : ''}</p>
        <h2 class="section">Change password</h2>
        <form id="pwForm">
          <label>Current password <input name="current" type="password" autocomplete="current-password" required></label>
          <label>New password <input name="password" type="password" autocomplete="new-password" minlength="${S.auth.minPasswordLength || 8}" required></label>
          <label>Repeat new password <input name="password2" type="password" autocomplete="new-password" required></label>
          <div class="error" id="pwErr"></div>
          <button class="primary">Change password</button>
        </form>
      </div>
      <div id="adminPanel"></div>
    </div>`);

  $('#pwForm').onsubmit = async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(e.target));
    $('#pwErr').textContent = '';
    try {
      if (d.password !== d.password2) throw new Error('Passwords do not match');
      await api('auth/password', { method: 'POST', body: { current: d.current, password: d.password } });
      e.target.reset();
      toast('Password changed');
    } catch (err) { $('#pwErr').textContent = err.message; }
  };

  if (me.isAdmin) renderUsers(await api('auth/users'));
}

function renderUsers({ users, registration }) {
  const regText = {
    first: 'Only the first account could register itself. Add more people here.',
    open: 'Anyone who can reach this page can create an account (REGISTRATION=open).',
    closed: 'Self-registration is disabled (REGISTRATION=closed).',
  }[registration];
  $('#adminPanel').innerHTML = `
    <div class="panel">
      <h2>Users</h2>
      <p class="muted small">${esc(regText)}</p>
      <table>
        <tr><th>E-mail</th><th>Admin</th><th>Last sign-in</th><th></th></tr>
        ${users.map((u) => `<tr>
          <td>${esc(u.email)}</td>
          <td><input type="checkbox" data-admin="${u.id}" ${u.isAdmin ? 'checked' : ''} ${u.id === S.me.id ? 'disabled' : ''}></td>
          <td class="muted small">${u.lastLoginAt ? esc(timeAgo(u.lastLoginAt)) : 'never'}</td>
          <td>${u.id === S.me.id ? '' : `<button class="danger" data-del="${u.id}" data-email="${esc(u.email)}">Delete</button>`}</td>
        </tr>`).join('')}
      </table>
      <h2 class="section">Add user</h2>
      <form id="addUser">
        <label>E-mail <input name="email" type="email" required></label>
        <label>Password <input name="password" type="text" placeholder="leave empty to generate one"></label>
        <label class="check"><input type="checkbox" name="isAdmin"> Administrator</label>
        <p></p>
        <button class="primary">Add user</button>
      </form>
    </div>`;

  $('#adminPanel').onchange = async (e) => {
    const id = e.target.dataset.admin;
    if (!id) return;
    try { renderUsers(await api(`auth/users/${id}`, { method: 'PUT', body: { isAdmin: e.target.checked } })); } catch (err) { toast(err.message, true); e.target.checked = !e.target.checked; }
  };
  $('#adminPanel').onclick = async (e) => {
    const b = e.target.closest('[data-del]');
    if (!b || !confirm(`Delete account ${b.dataset.email}?`)) return;
    try { await api(`auth/users/${b.dataset.del}`, { method: 'DELETE' }); renderUsers(await api('auth/users')); } catch (err) { toast(err.message, true); }
  };
  $('#addUser').onsubmit = async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(e.target));
    try {
      const r = await api('auth/users', { method: 'POST', body: { email: d.email, password: d.password || undefined, isAdmin: !!d.isAdmin } });
      renderUsers(await api('auth/users'));
      if (r.password) alert(`Account created.\n\nE-mail: ${r.user.email}\nPassword: ${r.password}\n\nPlease pass this on securely.`);
      else toast('Account created');
    } catch (err) { toast(err.message, true); }
  };
}

/* ------------------------------------------------------------------ view: Settings (admins) */

const SRC_LABEL = { web: 'set here', env: 'from .env', default: 'default' };

async function viewSettings() {
  if (!S.me.isAdmin) { location.hash = '#/recent'; return; }
  const data = await api('settings');
  renderSettings(data);
  startLogPolling();
}

function settingInput(s) {
  const id = `set_${s.key}`;
  switch (s.type) {
    case 'bool':
      return `<label class="switch" style="margin:0"><input type="checkbox" id="${id}" data-key="${s.key}" ${s.value ? 'checked' : ''}><span></span></label>`;
    case 'enum':
      return `<select id="${id}" data-key="${s.key}">${s.options.map((o) => `<option ${o === s.value ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
    case 'int':
      return `<input type="number" id="${id}" data-key="${s.key}" value="${esc(s.value)}" ${s.min != null ? `min="${s.min}"` : ''} ${s.max != null ? `max="${s.max}"` : ''}>`;
    case 'secret':
      return `<input type="password" id="${id}" data-key="${s.key}" autocomplete="new-password" placeholder="${s.isSet ? '•••••••• (set – leave empty to keep)' : 'not set'}">`;
    default:
      return `<input type="text" id="${id}" data-key="${s.key}" value="${esc(s.value)}" spellcheck="false">`;
  }
}

function renderSettings({ settings, info }) {
  S.settings = settings;
  const groups = [...new Set(settings.map((s) => s.group))];
  render('Settings', [{ label: 'Settings' }], `
    <p class="muted" style="margin-top:-8px">Values set here override the <code>.env</code> file and take effect immediately – no restart needed.
      <b>Reset</b> returns a value to what <code>.env</code> (or the default) says. Settings like port, music folder or signature check stay in <code>.env</code>.</p>
    <form id="settingsForm">
      ${groups.map((g) => `
        <div class="panel settings-group">
          <h2>${esc(g)}</h2>
          ${settings.filter((s) => s.group === g).map((s) => `
            <div class="setting" data-row="${s.key}">
              <div class="s-label">${esc(s.label)}<div class="muted small">${esc(s.key)}</div></div>
              <div>${settingInput(s)}</div>
              <div class="s-side">
                <span class="src ${s.source}" title="${s.source === 'web' && s.type !== 'secret' ? `.env / default: ${esc(String(s.envValue ?? ''))}` : ''}">${SRC_LABEL[s.source]}</span>
                ${s.source === 'web' ? `<button type="button" class="icon" data-reset="${s.key}" title="Back to the .env value">Reset</button>` : ''}
              </div>
              ${s.help ? `<div class="s-help">${esc(s.help)}</div>` : ''}
            </div>`).join('')}
          ${g.startsWith('E-mail') ? `<div class="row" style="margin-top:12px"><button type="button" id="testMail">Send test e-mail to ${esc(S.me.email)}</button><span id="mailResult" class="muted small"></span></div>` : ''}
        </div>`).join('')}
      <div class="save-bar" id="saveBar" hidden>
        <span class="muted small" id="dirtyCount"></span>
        <button type="button" id="discardBtn">Discard</button>
        <button type="submit" class="primary">Save changes</button>
      </div>
    </form>

    <div class="two-col section">
      <div class="panel">
        <div class="row"><h2 style="margin:0">Log</h2><span class="spacer"></span>
          <label class="check" style="margin:0"><input type="checkbox" id="logFollow" checked> follow</label>
          <button type="button" id="logClear">Clear view</button></div>
        <p class="muted small">Live output of the server (newest at the bottom). Turn on <b>Log Alexa requests</b> above to see every request from your Echo devices.</p>
        <div class="logbox" id="logBox"></div>
      </div>
      <div class="panel">
        <h2>System</h2>
        <div class="info-grid">
          <span>Version</span><span>LocalPod v${esc(info.version)}</span>
          <span>Music folder</span><span>${esc(info.musicDir)}</span>
          <span>Data folder</span><span>${esc(info.dataDir)}</span>
          <span>Tracks</span><span>${info.trackCount}</span>
          <span>Port (in the container)</span><span>${info.port}</span>
          <span>Amazon signature check</span><span>${info.verifyAlexaSignature ? 'on' : '<b style="color:var(--danger)">OFF (testing only)</b>'}</span>
          <span>Node.js</span><span>${esc(info.nodeVersion)}</span>
          <span>Running for</span><span>${Math.floor(info.uptimeSec / 3600)} h ${Math.floor((info.uptimeSec % 3600) / 60)} min</span>
        </div>
      </div>
    </div>`);

  const form = $('#settingsForm');
  const original = (s) => (s.type === 'secret' ? '' : s.value);
  const current = (el, s) => {
    if (s.type === 'bool') return el.checked;
    if (s.type === 'int') return el.value === '' ? '' : Number(el.value);
    return el.value;
  };
  const changes = () => {
    const out = {};
    for (const s of S.settings) {
      const el = form.querySelector(`[data-key="${s.key}"]`);
      const v = current(el, s);
      const dirty = s.type === 'secret' ? v !== '' : v !== original(s);
      el.closest('.setting').classList.toggle('dirty', dirty);
      if (dirty) out[s.key] = v;
    }
    return out;
  };
  const refreshBar = () => {
    const n = Object.keys(changes()).length;
    S.dirty = n > 0;
    $('#saveBar').hidden = n === 0;
    $('#dirtyCount').textContent = `${n} unsaved change${n === 1 ? '' : 's'}`;
  };
  form.addEventListener('input', refreshBar);
  form.addEventListener('change', refreshBar);
  $('#discardBtn').onclick = () => { S.dirty = false; renderSettings({ settings: S.settings, info }); startLogPolling(); };
  form.onsubmit = async (e) => {
    e.preventDefault();
    try {
      const data = await api('settings', { method: 'PUT', body: { values: changes() } });
      S.dirty = false;
      renderSettings(data);
      startLogPolling();
      S.auth = await api('auth/me');
      toast('Settings saved');
    } catch (err) { toast(err.message, true); }
  };
  form.onclick = async (e) => {
    const b = e.target.closest('[data-reset]');
    if (!b) return;
    if (S.dirty && !confirm('Discard your other unsaved changes?')) return;
    try {
      const data = await api(`settings/${b.dataset.reset}`, { method: 'DELETE' });
      S.dirty = false;
      renderSettings(data);
      startLogPolling();
      toast('Reset to the .env value');
    } catch (err) { toast(err.message, true); }
  };
  const tm = $('#testMail');
  if (tm) {
    tm.onclick = async () => {
      $('#mailResult').textContent = 'sending…';
      try {
        const r = await api('settings/test-mail', { method: 'POST', body: {} });
        $('#mailResult').textContent = `sent to ${r.to} – check your inbox`;
      } catch (err) { $('#mailResult').textContent = err.message; }
    };
  }
  $('#logClear').onclick = () => { $('#logBox').innerHTML = ''; };
}

function startLogPolling() {
  clearInterval(S.logTimer);
  S.logSeq = 0;
  const box = $('#logBox');
  const fmt = (t) => new Date(t).toLocaleTimeString('de-DE');
  const poll = async () => {
    if (!document.body.contains(box)) { clearInterval(S.logTimer); return; }
    try {
      const { lines } = await api(`settings/logs?after=${S.logSeq}`);
      if (!lines.length) return;
      S.logSeq = lines[lines.length - 1].seq;
      box.insertAdjacentHTML('beforeend', lines.map((l) => `<div class="${l.level}"><span class="t">${fmt(l.time)}</span> ${esc(l.text)}</div>`).join(''));
      while (box.childElementCount > 1000) box.firstElementChild.remove();
      if ($('#logFollow').checked) box.scrollTop = box.scrollHeight;
    } catch { /* ignore, retry next tick */ }
  };
  poll();
  S.logTimer = setInterval(poll, 2000);
}

/* ------------------------------------------------------------------ start */

document.addEventListener('DOMContentLoaded', async () => {
  $('#signOut').onclick = async (e) => {
    e.preventDefault();
    if (S.dirty && !confirm('Discard unsaved changes?')) return;
    S.dirty = false;
    await api('auth/logout', { method: 'POST' }).catch(() => {});
    S.me = null;
    S.auth = await api('auth/me');
    location.hash = '#/';
    route();
  };
  $('#sideSearch').onsubmit = (e) => {
    e.preventDefault();
    S.libQuery = $('#sideSearchInput').value;
    $('#sideSearchInput').value = '';
    if (location.hash === '#/library') route(); else location.hash = '#/library';
  };
  $('#playerClose').onclick = () => { $('#audio').pause(); $('#player').hidden = true; };
  $('#authOverlay').addEventListener('click', (e) => { if (e.target.id === 'authOverlay') location.hash = '#/'; });
  window.addEventListener('beforeunload', (e) => { if (S.dirty) { e.preventDefault(); e.returnValue = ''; } });
  window.addEventListener('hashchange', route);

  try {
    S.auth = await api('auth/me');
    S.me = S.auth.user;
  } catch { S.auth = {}; }
  // version + GitHub link (sidebar and landing footer)
  if (S.auth.version) {
    $$('[data-version]').forEach((a) => {
      if (S.auth.repoUrl) a.href = S.auth.repoUrl;
      const span = a.querySelector('span');
      if (span) span.textContent = `LocalPod v${S.auth.version}`;
      else a.textContent = `GitHub · v${S.auth.version}`;
    });
  }
  // first start: go straight to registration
  if (!S.me && S.auth.firstRun && !parseHash()?.parts.length) location.replace('#/register');
  route();
});
