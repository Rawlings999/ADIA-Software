const express = require('express'), multer = require('multer'), bcrypt = require('bcryptjs'),
  jwt = require('jsonwebtoken'), rateLimit = require('express-rate-limit'),
  fs = require('fs'), path = require('path'), crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const KEY = process.env.ANTHROPIC_API_KEY;
const MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-6';
fs.mkdirSync(DATA_DIR, { recursive: true });

const SECRET = process.env.JWT_SECRET || (() => {
  const f = path.join(DATA_DIR, '.secret');
  if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8');
  const s = crypto.randomBytes(32).toString('hex'); fs.writeFileSync(f, s); return s;
})();

/* ---------- tiny JSON database ---------- */
const DB_FILE = path.join(DATA_DIR, 'db.json');
let db = fs.existsSync(DB_FILE) ? JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) : { users: [], docs: [], logs: [], queries: 0 };
const save = () => { const t = DB_FILE + '.tmp'; fs.writeFileSync(t, JSON.stringify(db)); fs.renameSync(t, DB_FILE); };
const uid = () => crypto.randomBytes(6).toString('hex');
const now = () => new Date().toISOString();
const log = (user, action) => { db.logs.unshift({ t: now(), user, action }); db.logs = db.logs.slice(0, 1000); save(); };

if (!db.users.length) {
  const u = process.env.ADMIN_USER || 'admin', p = process.env.ADMIN_PASSWORD || 'adia-change-me';
  db.users.push({ id: uid(), username: u, hash: bcrypt.hashSync(p, 10), role: 'admin' });
  if (!process.env.ADMIN_PASSWORD) console.warn('WARNING: using default admin password. Set ADMIN_PASSWORD.');
}
if (!db.docs.length) {
  const seed = [
    ['Administrative Report — Q3 2026', 'Reports', 'The quarterly administrative review identifies three areas requiring attention. Professional training demand has increased across departments and current schedules cannot absorb it. Selected administrative records are incomplete and require review before the next audit cycle. Resource planning would improve with better allocation tracking and monthly monitoring of equipment and supplies.'],
    ['Professional Training Summary', 'Training', 'Professional development enrolment rose this quarter. Staff requested additional courses in information management, secure communications and leadership. Training capacity is limited by instructor availability and scheduling conflicts. A phased schedule with shared course material is recommended to expand access without extra cost.'],
    ['Monthly Activities Report', 'Administration', 'This month the office processed routine correspondence, completed records filing for two units and held three coordination meetings. Documentation backlogs were reduced but some files still need classification review. Resource monitoring procedures remain manual and can be improved with a tracking register.']
  ];
  seed.forEach(([title, category, text]) => db.docs.push({ id: uid(), title, category, text, updated: now(), by: 'system' }));
}
save();

/* ---------- text helpers (local AI fallback) ---------- */
const STOP = new Set('the a an and or of to in on for with is are was were be been by as at from that this it its into than then their there which will can should have has had not but also more such'.split(' '));
const words = t => (t.toLowerCase().match(/[a-z]{3,}/g) || []).filter(w => !STOP.has(w));
const sentences = t => (t.replace(/\s+/g, ' ').match(/[^.!?]+[.!?]+/g) || [t]).map(s => s.trim()).filter(s => s.length > 25);
function topSentences(text, n = 3, query = '') {
  const ss = sentences(text); if (!ss.length) return [];
  const f = {}; words(text).forEach(w => f[w] = (f[w] || 0) + 1);
  const q = new Set(words(query));
  return ss.map((s, i) => { const ws = words(s); return { s, i, v: ws.reduce((a, w) => a + (f[w] || 0) + (q.has(w) ? 20 : 0), 0) / (ws.length || 1) }; })
    .sort((a, b) => b.v - a.v).slice(0, n).sort((a, b) => a.i - b.i).map(x => x.s);
}
function relevance(doc, q) {
  const qw = new Set(words(q)); if (!qw.size) return 0;
  const hay = words(doc.title + ' ' + doc.text); let s = 0;
  for (const w of hay) if (qw.has(w)) s++;
  return s / Math.sqrt(hay.length || 1);
}
const CATS = {
  Training: ['training', 'course', 'instructor', 'curriculum', 'enrolment', 'enrollment', 'workshop', 'learning'],
  Policy: ['policy', 'regulation', 'guideline', 'compliance', 'directive', 'procedure', 'standard'],
  Administration: ['administration', 'records', 'filing', 'correspondence', 'meeting', 'office', 'logistics'],
  Reports: ['report', 'quarterly', 'review', 'findings', 'summary', 'analysis', 'assessment']
};
function classify(title, text) {
  const ws = words(title + ' ' + title + ' ' + text); let best = 'Reports', bs = 0;
  for (const [c, kws] of Object.entries(CATS)) { const s = ws.filter(w => kws.includes(w)).length; if (s > bs) { bs = s; best = c; } }
  return best;
}

/* ---------- AI provider ---------- */
async function ai(system, user, max = 1000) {
  if (!KEY) return null;
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: MODEL, max_tokens: max, system, messages: [{ role: 'user', content: user }] })
    });
    if (!r.ok) throw new Error('status ' + r.status);
    const j = await r.json();
    return j.content.filter(c => c.type === 'text').map(c => c.text).join('\n');
  } catch (e) { console.error('AI error:', e.message); return null; }
}
const SYS = 'You are ADIA, an AI Defence Information Assistant for an internal, authorized document workspace. Answer ONLY from the provided documents. Name the document titles you rely on. If the documents do not contain the answer, say so plainly. Be concise, structured and professional. Plain text, no markdown symbols.';
const ctx = docs => docs.map(d => `### ${d.title} [${d.category}]\n${d.text.slice(0, 6000)}`).join('\n\n');

/* ---------- app ---------- */
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));
app.use((req, res, next) => { res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' }); next(); });
app.get('/health', (_, res) => res.json({ ok: true }));
app.use(express.static(path.join(__dirname, 'public')));

const auth = (req, res, next) => {
  try { req.user = jwt.verify((req.headers.authorization || '').replace('Bearer ', ''), SECRET); next(); }
  catch { res.status(401).json({ error: 'Not authenticated' }); }
};
const admin = (req, res, next) => req.user.role === 'admin' ? next() : res.status(403).json({ error: 'Administrator access required' });
const wrap = fn => (req, res) => Promise.resolve(fn(req, res)).catch(e => { console.error(e); res.status(500).json({ error: 'Server error' }); });

app.post('/api/login', rateLimit({ windowMs: 15 * 60 * 1000, max: 15, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many attempts. Try again in 15 minutes.' } }), (req, res) => {
  const { username, password } = req.body || {};
  const u = db.users.find(x => x.username === username);
  if (!u || !bcrypt.compareSync(String(password || ''), u.hash)) { log(String(username || '?'), 'Failed sign-in'); return res.status(401).json({ error: 'Invalid username or password' }); }
  log(u.username, 'Signed in');
  res.json({ token: jwt.sign({ id: u.id, username: u.username, role: u.role }, SECRET, { expiresIn: '8h' }), user: { username: u.username, role: u.role } });
});
app.get('/api/me', auth, (req, res) => res.json({ username: req.user.username, role: req.user.role }));

app.get('/api/stats', auth, (req, res) => res.json({
  documents: db.docs.length, reports: db.docs.filter(d => d.category === 'Reports').length, users: db.users.length, queries: db.queries
}));

/* documents */
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const brief = d => ({ id: d.id, title: d.title, category: d.category, updated: d.updated, words: d.text.split(/\s+/).length });
app.get('/api/documents', auth, (req, res) => {
  const q = (req.query.q || '').toLowerCase(), c = req.query.category;
  res.json(db.docs.filter(d => (!c || c === 'All' || d.category === c) && (!q || (d.title + ' ' + d.text).toLowerCase().includes(q)))
    .sort((a, b) => b.updated.localeCompare(a.updated)).map(brief));
});
app.get('/api/documents/:id', auth, (req, res) => {
  const d = db.docs.find(x => x.id === req.params.id); if (!d) return res.status(404).json({ error: 'Document not found' });
  log(req.user.username, `Document retrieved: ${d.title}`); res.json(d);
});
app.post('/api/documents', auth, upload.single('file'), wrap(async (req, res) => {
  let text = (req.body.text || '').trim(), title = (req.body.title || '').trim();
  if (req.file) {
    const name = req.file.originalname, ext = path.extname(name).toLowerCase();
    title = title || name.replace(/\.[^.]+$/, '');
    if (ext === '.pdf') { try { text = (await require('pdf-parse')(req.file.buffer)).text; } catch { return res.status(400).json({ error: 'Could not read this PDF. It may be scanned or encrypted.' }); } }
    else if (['.txt', '.md', '.csv', '.json', '.log'].includes(ext)) text = req.file.buffer.toString('utf8');
    else return res.status(400).json({ error: 'Unsupported file type. Upload PDF, TXT, MD, CSV or JSON.' });
  }
  text = text.replace(/\u0000/g, '').trim();
  if (!title || text.length < 20) return res.status(400).json({ error: 'Provide a title and at least a few sentences of text, or upload a readable file.' });
  const category = req.body.category && req.body.category !== 'Auto' ? req.body.category : classify(title, text);
  const d = { id: uid(), title, category, text, updated: now(), by: req.user.username };
  db.docs.push(d); log(req.user.username, `Document uploaded: ${title} (sorted to ${category})`);
  res.json(brief(d));
}));
app.delete('/api/documents/:id', auth, admin, (req, res) => {
  const i = db.docs.findIndex(x => x.id === req.params.id); if (i < 0) return res.status(404).json({ error: 'Document not found' });
  const [d] = db.docs.splice(i, 1); log(req.user.username, `Document deleted: ${d.title}`); res.json({ ok: true });
});
app.post('/api/documents/:id/summarize', auth, wrap(async (req, res) => {
  const d = db.docs.find(x => x.id === req.params.id); if (!d) return res.status(404).json({ error: 'Document not found' });
  db.queries++;
  const out = await ai(SYS, `Summarize this document in a short overview followed by the key issues as a numbered list.\n\n${ctx([d])}`, 700)
    || 'Summary\n' + topSentences(d.text, 4).map((s, i) => `${i + 1}. ${s}`).join('\n');
  log(req.user.username, `Report summarized: ${d.title}`); res.json({ summary: out });
}));

/* assistant */
app.post('/api/chat', auth, wrap(async (req, res) => {
  const q = String(req.body.message || '').trim(); if (!q) return res.status(400).json({ error: 'Type a question first.' });
  const pool = (req.body.docIds && req.body.docIds.length) ? db.docs.filter(d => req.body.docIds.includes(d.id)) : db.docs;
  let top = pool.map(d => ({ d, s: relevance(d, q) })).sort((a, b) => b.s - a.s).slice(0, 3);
  const hits = top.filter(x => x.s > 0).map(x => x.d);
  const used = hits.length ? hits : (/summar|issue|overview|report|all/i.test(q) ? pool.slice(0, 3) : []);
  db.queries++;
  let answer;
  if (!used.length) answer = 'I could not find this in the authorized documents. Try different keywords or upload the relevant document.';
  else answer = await ai(SYS, `Question: ${q}\n\nDocuments:\n${ctx(used)}`, 900)
    || 'Based on the authorized documents:\n' + used.flatMap(d => topSentences(d.text, 2, q).map(s => `• ${s}`)).join('\n');
  log(req.user.username, `AI query: ${q.slice(0, 60)}`);
  res.json({ answer, sources: used.map(d => ({ id: d.id, title: d.title })) });
}));

/* briefing */
const BRIEF = {
  'Executive Summary': 'a one-page Executive Information Brief with sections: Overview, Key Developments (numbered), Recommended Actions.',
  'Management Brief': 'a Management Brief with sections: Purpose, Current Situation, Issues, Risks, Recommended Actions with owners left blank.',
  'Presentation Outline': 'a Presentation Outline as numbered slides, each with a title and 2-3 short bullet points.'
};
app.post('/api/briefing', auth, wrap(async (req, res) => {
  const { docIds = [], type = 'Executive Summary' } = req.body || {};
  const docs = db.docs.filter(d => docIds.includes(d.id));
  if (!docs.length) return res.status(400).json({ error: 'Select at least one source document.' });
  if (!BRIEF[type]) return res.status(400).json({ error: 'Unknown briefing type.' });
  db.queries++;
  const out = await ai(SYS, `Produce ${BRIEF[type]}\n\nDocuments:\n${ctx(docs)}`, 1200) ||
    `${type.toUpperCase()}\n\nOverview\nThis brief draws on ${docs.length} document(s): ${docs.map(d => d.title).join('; ')}.\n\nKey developments\n` +
    docs.flatMap(d => topSentences(d.text, 2)).map((s, i) => `${i + 1}. ${s}`).join('\n') +
    '\n\nRecommended actions\nReview the flagged items above, assign owners and schedule follow-up.';
  log(req.user.username, `Briefing generated: ${type}`); res.json({ briefing: out, type, sources: docs.map(d => d.title) });
}));

/* analytics + activity */
app.get('/api/analytics', auth, (req, res) => {
  const cats = {}; db.docs.forEach(d => cats[d.category] = (cats[d.category] || 0) + 1);
  const byCategory = Object.entries(cats).map(([name, n]) => ({ name, n, pct: Math.round(n / db.docs.length * 100) })).sort((a, b) => b.n - a.n);
  const days = []; for (let i = 6; i >= 0; i--) { const d = new Date(Date.now() - i * 864e5).toISOString().slice(0, 10); days.push({ day: d, n: db.logs.filter(l => l.t.startsWith(d)).length }); }
  res.json({ byCategory, days });
});
app.get('/api/activity', auth, (req, res) => res.json(db.logs.slice(0, Math.min(+req.query.limit || 100, 500))));

/* settings */
app.post('/api/password', auth, (req, res) => {
  const { current, next } = req.body || {}; const u = db.users.find(x => x.id === req.user.id);
  if (!u || !bcrypt.compareSync(String(current || ''), u.hash)) return res.status(400).json({ error: 'Current password is incorrect.' });
  if (String(next || '').length < 8) return res.status(400).json({ error: 'New password must be at least 8 characters.' });
  u.hash = bcrypt.hashSync(next, 10); log(u.username, 'Password changed'); res.json({ ok: true });
});
app.post('/api/users', auth, admin, (req, res) => {
  const { username, password, role } = req.body || {};
  if (!/^[a-zA-Z0-9._-]{3,32}$/.test(username || '')) return res.status(400).json({ error: 'Username must be 3-32 letters, numbers, . _ -' });
  if (String(password || '').length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  if (db.users.some(u => u.username === username)) return res.status(400).json({ error: 'That username already exists.' });
  db.users.push({ id: uid(), username, hash: bcrypt.hashSync(password, 10), role: role === 'admin' ? 'admin' : 'user' });
  log(req.user.username, `User created: ${username}`); res.json({ ok: true });
});

app.listen(PORT, () => console.log(`ADIA running on :${PORT} | AI: ${KEY ? 'Anthropic (' + MODEL + ')' : 'local fallback (set ANTHROPIC_API_KEY)'}`));
