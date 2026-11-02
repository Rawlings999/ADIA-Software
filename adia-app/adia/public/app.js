const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const NAV = [['dashboard', 'Dashboard'], ['assistant', 'AI Assistant'], ['documents', 'Documents'], ['briefing', 'Briefing Generator'], ['analytics', 'Analytics'], ['activity', 'Activity Log'], ['settings', 'Settings']];
const CATS = ['All', 'Reports', 'Training', 'Administration', 'Policy'];
let token = localStorage.getItem('adia_token'), me = null, chat = [], briefSel = [], pendingAsk = null, docFilter = { q: '', c: 'All' };

async function api(p, o = {}) {
  const opt = { method: o.method || 'GET', headers: token ? { Authorization: 'Bearer ' + token } : {} };
  if (o.body instanceof FormData) opt.body = o.body;
  else if (o.body) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(o.body); }
  const r = await fetch('/api' + p, opt), j = await r.json().catch(() => ({}));
  if (r.status === 401 && p !== '/login') { logout(); throw new Error('Session expired. Sign in again.'); }
  if (!r.ok) throw new Error(j.error || 'Request failed');
  return j;
}
function toast(m, bad) { const t = $('#toast'); t.textContent = m; t.className = 'toast' + (bad ? ' bad' : ''); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('hidden'), 3200); }
function modal(html) { $('#modalBody').innerHTML = html; $('#modal').classList.remove('hidden'); }
$('#modalClose').onclick = () => $('#modal').classList.add('hidden');
$('#modal').onclick = e => { if (e.target.id === 'modal') $('#modal').classList.add('hidden'); };
const when = t => new Date(t).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
const hm = t => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
function download(name, text) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' })); a.download = name; a.click(); URL.revokeObjectURL(a.href); }

/* auth */
$('#loginForm').onsubmit = async e => {
  e.preventDefault(); $('#loginErr').textContent = '';
  try {
    const r = await api('/login', { method: 'POST', body: { username: $('#u').value.trim(), password: $('#p').value } });
    token = r.token; localStorage.setItem('adia_token', token); me = r.user; $('#p').value = ''; start();
  } catch (err) { $('#loginErr').textContent = err.message; }
};
function logout() { token = null; me = null; chat = []; localStorage.removeItem('adia_token'); $('#app').classList.add('hidden'); $('#login').classList.remove('hidden'); }
$('#logout').onclick = logout;
async function boot() { if (!token) return logout(); try { me = await api('/me'); start(); } catch { logout(); } }
function start() {
  $('#login').classList.add('hidden'); $('#app').classList.remove('hidden');
  $('#whoName').textContent = `${me.username} · ${me.role}`;
  $('#nav').innerHTML = NAV.map(([k, l]) => `<a href="#${k}" data-k="${k}">${l}</a>`).join('');
  route();
}
window.onhashchange = () => me && route();

async function route() {
  const k = (location.hash.slice(1) || 'dashboard'); const key = NAV.some(n => n[0] === k) ? k : 'dashboard';
  document.querySelectorAll('nav a').forEach(a => a.classList.toggle('on', a.dataset.k === key));
  $('#modal').classList.add('hidden');
  try { await views[key](); } catch (e) { $('#view').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
  $('#view').focus({ preventScroll: true }); window.scrollTo(0, 0);
}
const head = (t, s) => `<div class="head"><h2>${t}</h2><p>${s}</p></div>`;

const views = {
  async dashboard() {
    const [s, a] = await Promise.all([api('/stats'), api('/activity?limit=4')]);
    const h = new Date().getHours(), g = h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
    $('#view').innerHTML = `${head('Command dashboard', 'Secure information workspace')}
      <h3>${g}, ${esc(me.username)}.</h3><p class="muted" style="margin:4px 0 0">How can ADIA assist you today?</p>
      <form class="ask" id="dashAsk"><input id="dq" placeholder="Ask ADIA about authorized information..." aria-label="Ask ADIA"><button class="btn primary">Ask</button></form>
      <div class="grid g4">
        ${[['documents', 'Document search', 'Find authorized documents and records.'], ['documents', 'Report summary', 'Summarize reports and documents.'], ['briefing', 'Briefing generator', 'Create structured briefing material.'], ['analytics', 'Data analytics', 'Analyze approved datasets.']].map(t => `<button class="tile" onclick="location.hash='${t[0]}'"><b>${t[1]}</b><span>${t[2]}</span></button>`).join('')}
      </div>
      <div class="grid g4" style="margin:14px 0">
        ${[['Documents', s.documents], ['Reports', s.reports], ['Active users', s.users], ['AI queries', s.queries]].map(x => `<div class="panel stat"><b>${x[1].toLocaleString()}</b><span>${x[0]}</span></div>`).join('')}
      </div>
      <div class="panel"><h3 style="margin-bottom:8px">Recent activity</h3><ul class="act">${a.map(l => `<li><time>${hm(l.t)}</time><span>${esc(l.action)}</span></li>`).join('') || '<li class="muted">No activity yet.</li>'}</ul></div>`;
    $('#dashAsk').onsubmit = e => { e.preventDefault(); const v = $('#dq').value.trim(); if (!v) return; pendingAsk = v; location.hash = 'assistant'; };
  },

  async assistant() {
    $('#view').innerHTML = `${head('AI assistant', 'Ask questions about authorized information.')}
      <div class="chat" id="chat"></div>
      <div class="sticky-ask"><form class="ask-form" id="chatForm"><input id="cq" placeholder="Type your question..." aria-label="Question" autocomplete="off"><button class="btn primary">Send</button></form></div>`;
    const render = () => {
      $('#chat').innerHTML = chat.length ? chat.map((m, i) => m.role === 'user' ? `<div class="msg user">${esc(m.text)}</div>` :
        `<div class="msg adia"><h4>ADIA</h4>${m.loading ? '<span class="dots"><span>●</span><span>●</span><span>●</span></span>' : esc(m.text)}
        ${m.sources?.length ? `<div class="row"><button class="btn sm" data-a="brief" data-i="${i}">Generate briefing</button><button class="btn sm" data-a="src" data-i="${i}">View source</button><button class="btn sm" data-a="exp" data-i="${i}">Export report</button></div>` : ''}</div>`).join('')
        : '<p class="muted">Try: “Summarize the administrative report and identify the major issues.”</p>';
    };
    $('#chat').onclick = e => {
      const b = e.target.closest('button[data-a]'); if (!b) return; const m = chat[+b.dataset.i];
      if (b.dataset.a === 'brief') { briefSel = m.sources.map(s => s.id); location.hash = 'briefing'; }
      if (b.dataset.a === 'exp') download('adia-report.txt', `ADIA REPORT\n\n${m.text}\n\nSources: ${m.sources.map(s => s.title).join('; ')}\n`);
      if (b.dataset.a === 'src') modal(`<h3>Sources</h3><div class="list">${m.sources.map(s => `<div><span>${esc(s.title)}</span><button class="btn sm" onclick="openDoc('${s.id}')">Open</button></div>`).join('')}</div>`);
    };
    const send = async q => {
      chat.push({ role: 'user', text: q }); const a = { role: 'adia', loading: true }; chat.push(a); render();
      try { const r = await api('/chat', { method: 'POST', body: { message: q } }); Object.assign(a, { text: r.answer, sources: r.sources, loading: false }); }
      catch (e) { Object.assign(a, { text: e.message, loading: false }); }
      render(); window.scrollTo(0, document.body.scrollHeight);
    };
    $('#chatForm').onsubmit = e => { e.preventDefault(); const v = $('#cq').value.trim(); if (!v) return; $('#cq').value = ''; send(v); };
    render(); if (pendingAsk) { const q = pendingAsk; pendingAsk = null; send(q); }
  },

  async documents() {
    $('#view').innerHTML = `${head('Document intelligence', 'Search, summarize and upload authorized documents.')}
      <div class="row" style="margin-bottom:12px"><input id="dsearch" style="flex:1;min-width:220px" placeholder="Search authorized documents..." value="${esc(docFilter.q)}" aria-label="Search documents"></div>
      <div class="row" id="chips" style="margin-bottom:16px">${CATS.map(c => `<button class="chip ${c === docFilter.c ? 'on' : ''}" data-c="${c}">${c === 'All' ? 'All categories' : c}</button>`).join('')}</div>
      <div class="panel list" id="dlist"></div>
      <div class="panel" style="margin-top:16px"><h3 style="margin-bottom:4px">Add a document</h3><p class="muted" style="margin:0 0 8px">Upload a PDF, TXT, MD or CSV. ADIA reads it and sorts it into a category automatically.</p>
        <form id="upForm"><div class="grid g2"><div><label for="uf">File</label><input id="uf" type="file" accept=".pdf,.txt,.md,.csv,.json,.log"></div>
        <div><label for="ut">Title (optional for files)</label><input id="ut" placeholder="Document title"></div></div>
        <label for="ux">Or paste text</label><textarea id="ux" rows="4" placeholder="Paste document text here..."></textarea>
        <div class="row" style="margin-top:12px"><select id="ucat" style="width:auto"><option>Auto</option>${CATS.slice(1).map(c => `<option>${c}</option>`).join('')}</select><button class="btn primary" id="upBtn">Add document</button></div></form></div>`;
    const load = async () => {
      const list = await api(`/documents?q=${encodeURIComponent(docFilter.q)}&category=${docFilter.c}`);
      $('#dlist').innerHTML = list.map(d => `<div><div><b>${esc(d.title)}</b><br><span class="tag">${esc(d.category)}</span><span class="muted" style="font-size:13px">Updated ${when(d.updated)} · ${d.words} words</span></div>
        <div class="row"><button class="btn sm" onclick="openDoc('${d.id}')">Open</button><button class="btn sm" onclick="sumDoc('${d.id}',this)">Summarize</button>${me.role === 'admin' ? `<button class="btn sm danger" onclick="delDoc('${d.id}')">Delete</button>` : ''}</div></div>`).join('') || '<p class="muted">No documents match. Clear the search or upload one below.</p>';
    };
    let t; $('#dsearch').oninput = e => { docFilter.q = e.target.value; clearTimeout(t); t = setTimeout(load, 250); };
    $('#chips').onclick = e => { const c = e.target.dataset.c; if (!c) return; docFilter.c = c; document.querySelectorAll('.chip').forEach(x => x.classList.toggle('on', x.dataset.c === c)); load(); };
    $('#upForm').onsubmit = async e => {
      e.preventDefault(); const fd = new FormData(); const f = $('#uf').files[0];
      if (f) fd.append('file', f); fd.append('title', $('#ut').value); fd.append('text', $('#ux').value); fd.append('category', $('#ucat').value);
      $('#upBtn').disabled = true;
      try { const d = await api('/documents', { method: 'POST', body: fd }); toast(`Added and sorted into ${d.category}`); $('#upForm').reset(); load(); }
      catch (err) { toast(err.message, true); } $('#upBtn').disabled = false;
    };
    load(); window.reloadDocs = load;
  },

  async briefing() {
    const docs = await api('/documents');
    $('#view').innerHTML = `${head('Briefing generator', 'Turn approved documents into structured briefing material.')}
      <div class="grid g2 noprint"><div class="panel"><h3>Source documents</h3>${docs.map(d => `<label class="check"><input type="checkbox" name="src" value="${d.id}" ${briefSel.includes(d.id) ? 'checked' : ''}>${esc(d.title)}</label>`).join('')}</div>
      <div class="panel"><h3>Briefing type</h3>${['Executive Summary', 'Management Brief', 'Presentation Outline'].map((t, i) => `<label class="check"><input type="radio" name="bt" value="${t}" ${i ? '' : 'checked'}>${t}</label>`).join('')}
      <button class="btn primary" id="gen" style="margin-top:12px">Generate briefing</button></div></div>
      <div class="panel" id="bout" style="margin-top:16px"><p class="muted">Select documents and a type, then generate.</p></div>`;
    $('#gen').onclick = async () => {
      const ids = [...document.querySelectorAll('[name=src]:checked')].map(x => x.value), type = document.querySelector('[name=bt]:checked').value;
      $('#gen').disabled = true; $('#bout').innerHTML = '<span class="dots muted"><span>●</span><span>●</span><span>●</span></span>';
      try {
        const r = await api('/briefing', { method: 'POST', body: { docIds: ids, type } });
        $('#bout').innerHTML = `<h3 style="margin-bottom:10px">${esc(r.type)}</h3><div class="out">${esc(r.briefing)}</div><p class="muted" style="font-size:13px">Sources: ${esc(r.sources.join('; '))}</p>
          <div class="row noprint"><button class="btn primary" onclick="window.print()">Export PDF</button><button class="btn" id="dlTxt">Download text</button></div>`;
        $('#dlTxt').onclick = () => download('adia-briefing.txt', `${r.type}\n\n${r.briefing}\n\nSources: ${r.sources.join('; ')}\n`);
      } catch (e) { $('#bout').innerHTML = `<p class="err">${esc(e.message)}</p>`; }
      $('#gen').disabled = false;
    };
  },

  async analytics() {
    const [s, a] = await Promise.all([api('/stats'), api('/analytics')]); const mx = Math.max(1, ...a.days.map(d => d.n));
    $('#view').innerHTML = `${head('Information analytics', 'Live metrics from this workspace.')}
      <div class="grid g4">${[['Documents', s.documents], ['Reports', s.reports], ['Active users', s.users], ['AI queries', s.queries]].map(x => `<div class="panel stat"><b>${x[1].toLocaleString()}</b><span>${x[0]}</span></div>`).join('')}</div>
      <div class="grid g2" style="margin-top:14px"><div class="panel"><h3>Documents by category</h3>${a.byCategory.map(c => `<div class="bar"><span>${esc(c.name)}</span><div><i style="width:${c.pct}%"></i></div><span>${c.pct}%</span></div>`).join('')}</div>
      <div class="panel"><h3 style="margin-bottom:14px">Activity, last 7 days</h3><div class="cols">${a.days.map(d => `<div><i style="height:${d.n / mx * 100}%"></i>${d.n}<br>${d.day.slice(8)}</div>`).join('')}</div></div></div>`;
  },

  async activity() {
    const l = await api('/activity?limit=200');
    $('#view').innerHTML = `${head('Activity log', 'Every sign-in, query and document action is recorded.')}<div class="panel" style="overflow-x:auto"><table><thead><tr><th>Time</th><th>User</th><th>Action</th></tr></thead><tbody>${l.map(x => `<tr><td>${when(x.t)}</td><td>${esc(x.user)}</td><td>${esc(x.action)}</td></tr>`).join('')}</tbody></table></div>`;
  },

  async settings() {
    $('#view').innerHTML = `${head('Settings', `Signed in as ${esc(me.username)} (${me.role}).`)}
      <div class="grid g2"><form class="panel" id="pw"><h3>Change password</h3><label for="cp">Current password</label><input id="cp" type="password" autocomplete="current-password" required><label for="np">New password (8+ characters)</label><input id="np" type="password" autocomplete="new-password" required minlength="8"><div style="margin-top:14px"><button class="btn primary">Update password</button></div></form>
      ${me.role === 'admin' ? `<form class="panel" id="nu"><h3>Add a user</h3><label for="nn">Username</label><input id="nn" required><label for="npw">Temporary password</label><input id="npw" type="password" required minlength="8" autocomplete="new-password"><label for="nr">Role</label><select id="nr"><option value="user">User</option><option value="admin">Administrator</option></select><div style="margin-top:14px"><button class="btn primary">Create user</button></div></form>` : ''}</div>`;
    $('#pw').onsubmit = async e => { e.preventDefault(); try { await api('/password', { method: 'POST', body: { current: $('#cp').value, next: $('#np').value } }); toast('Password updated'); e.target.reset(); } catch (x) { toast(x.message, true); } };
    if ($('#nu')) $('#nu').onsubmit = async e => { e.preventDefault(); try { await api('/users', { method: 'POST', body: { username: $('#nn').value, password: $('#npw').value, role: $('#nr').value } }); toast('User created'); e.target.reset(); } catch (x) { toast(x.message, true); } };
  }
};

window.openDoc = async id => { try { const d = await api('/documents/' + id); modal(`<h3>${esc(d.title)}</h3><span class="tag">${esc(d.category)}</span><pre>${esc(d.text)}</pre>`); } catch (e) { toast(e.message, true); } };
window.sumDoc = async (id, btn) => { btn.disabled = true; btn.textContent = 'Summarizing…'; try { const r = await api(`/documents/${id}/summarize`, { method: 'POST' }); modal(`<h3>Summary</h3><pre>${esc(r.summary)}</pre>`); } catch (e) { toast(e.message, true); } btn.disabled = false; btn.textContent = 'Summarize'; };
window.delDoc = async id => { if (!confirm('Delete this document permanently?')) return; try { await api('/documents/' + id, { method: 'DELETE' }); toast('Document deleted'); window.reloadDocs(); } catch (e) { toast(e.message, true); } };
boot();
