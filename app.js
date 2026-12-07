/* Family Receipts: home-screen web app. Vanilla JS, no build step. */
(function () {
  'use strict';
  const L = window.Logic;
  const TABLES = ['people', 'cards', 'receipts', 'statements', 'lines', 'settings'];
  const CATEGORIES = ['Groceries', 'Dining', 'Transport', 'Shopping', 'Health', 'Utilities', 'Travel', 'Education', 'Entertainment', 'Household', 'Other'];
  const CURRENCIES = ['SGD', ...L.FX.filter(c => c !== 'RMB')];
  const DEFAULT_PEOPLE = ['SueLi', 'Colin', 'Cherelle', 'Cayla'];
  const TESSERACT_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
  const APP_VERSION = '0.2.4';
  const PREVIEW = !!window.claude || /claude\.ai|claudeusercontent|anthropic/.test(location.hostname);
  if (window.pdfjsLib) pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';

  // ---------- small helpers
  const $ = (s, el = document) => el.querySelector(s);
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now() + '-' + Math.random().toString(16).slice(2));
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = v => (v === '' || v == null || isNaN(Number(v))) ? null : Math.round(Number(v) * 100) / 100;
  const money = (n, cur = 'SGD') => n == null ? '–' : (n < 0 ? '−' : '') + (cur === 'SGD' ? '$' : cur + ' ') + Math.abs(Number(n)).toLocaleString('en-SG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtDate = d => d ? new Date(d + 'T00:00:00').toLocaleDateString('en-SG', { day: 'numeric', month: 'short', year: '2-digit' }) : '–';
  const monthKey = d => (d || '').slice(0, 7);
  const monthLabel = k => k ? new Date(k + '-01T00:00:00').toLocaleDateString('en-SG', { month: 'long', year: 'numeric' }) : '';
  const ls = { get(k, d) { try { const v = localStorage.getItem('fr.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }, set(k, v) { try { localStorage.setItem('fr.' + k, JSON.stringify(v)); } catch (e) { } } };
  function toast(msg, ms = 2000) { const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; document.body.appendChild(t); setTimeout(() => { t.style.opacity = 0; setTimeout(() => t.remove(), 400); }, ms); }
  function loadScript(src) { return new Promise((res, rej) => { if ([...document.scripts].some(s => s.src === src)) return res(); const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load ' + src)); document.head.appendChild(s); }); }
  function download(blob, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000); }
  const safeName = s => String(s || '').replace(/[^\w.-]+/g, '_').slice(0, 40);

  // ---------- storage: this phone (IndexedDB) or family cloud (Supabase)
  class LocalStore {
    constructor() { this.mode = 'local'; }
    async init() {
      this.db = await new Promise((res, rej) => {
        const r = indexedDB.open('family-receipts', 1);
        r.onupgradeneeded = () => { for (const t of TABLES) r.result.createObjectStore(t, { keyPath: 'id' }); r.result.createObjectStore('files', { keyPath: 'key' }); };
        r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
      });
    }
    _tx(t, mode, fn) { return new Promise((res, rej) => { const tx = this.db.transaction(t, mode); const req = fn(tx.objectStore(t)); tx.oncomplete = () => res(req && req.result); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); }); }
    all(t) { return this._tx(t, 'readonly', s => s.getAll()); }
    async put(t, o) { await this._tx(t, 'readwrite', s => s.put(o)); return o; }
    async putMany(t, arr) { if (!arr.length) return; await this._tx(t, 'readwrite', s => { arr.forEach(o => s.put(o)); return null; }); }
    del(t, id) { return this._tx(t, 'readwrite', s => s.delete(id)); }
    async delMany(t, ids) { if (!ids.length) return; await this._tx(t, 'readwrite', s => { ids.forEach(id => s.delete(id)); return null; }); }
    putFile(key, blob) { return this._tx('files', 'readwrite', s => s.put({ key, blob })); }
    async getFile(key) { const r = await this._tx('files', 'readonly', s => s.get(key)); return r ? r.blob : null; }
    delFile(key) { return this._tx('files', 'readwrite', s => s.delete(key)); }
  }
  class CloudStore {
    constructor(url, key) { this.mode = 'cloud'; this.sb = supabase.createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true } }); }
    async init() { }
    async all(t) {
      const out = []; let from = 0;
      for (;;) { const { data, error } = await this.sb.from(t).select('*').range(from, from + 999); if (error) throw error; out.push(...data); if (data.length < 1000) break; from += 1000; }
      return out;
    }
    async put(t, o) { const { error } = await this.sb.from(t).upsert(o); if (error) throw error; return o; }
    async putMany(t, arr) { for (let i = 0; i < arr.length; i += 500) { const { error } = await this.sb.from(t).upsert(arr.slice(i, i + 500)); if (error) throw error; } }
    async del(t, id) { const { error } = await this.sb.from(t).delete().eq('id', id); if (error) throw error; }
    async delMany(t, ids) { for (let i = 0; i < ids.length; i += 200) { const { error } = await this.sb.from(t).delete().in('id', ids.slice(i, i + 200)); if (error) throw error; } }
    async putFile(key, blob) { const { error } = await this.sb.storage.from('files').upload(key, blob, { upsert: true, contentType: blob.type || 'application/octet-stream' }); if (error) throw error; }
    async getFile(key) { const { data, error } = await this.sb.storage.from('files').download(key); if (error) throw error; return data; }
    async delFile(key) { await this.sb.storage.from('files').remove([key]); }
  }

  // ---------- state
  const S = { people: [], cards: [], receipts: [], statements: [], lines: [], settings: { id: 'main', retention_months: 3 }, me: null, tab: 'receipts', view: null, filter: { person: 'mine', status: 'all', month: '' }, session: null };
  let store;
  const byId = (t, id) => S[t].find(x => x.id === id);
  const isAdmin = () => !!(S.me && S.me.role === 'admin');
  const cardLabel = c => c ? `${c.name || 'Card'} ••${c.last4 || '??'}` : 'No card';
  const personName = id => (byId('people', id) || {}).name || '—';
  const ctx = () => ({ cardLast4: Object.fromEntries(S.cards.map(c => [c.id, c.last4])) });
  const linkedReceipts = lineId => S.receipts.filter(r => r.line_id === lineId);

  async function loadAll() {
    const res = await Promise.all(TABLES.map(t => store.all(t)));
    TABLES.forEach((t, i) => { if (t !== 'settings') S[t] = res[i]; });
    S.settings = res[TABLES.indexOf('settings')].find(x => x.id === 'main') || { id: 'main', retention_months: 3 };
    if (store.mode === 'local') S.me = byId('people', ls.get('me', null)) || null;
    else S.me = S.people.find(p => p.email && S.session && p.email.toLowerCase() === (S.session.user.email || '').toLowerCase()) || null;
  }

  // ---------- rendering shell
  const ICONS = {
    receipts: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/></svg>',
    reconcile: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18M7 15h4"/></svg>',
    summary: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M5 20V10M12 20V4M19 20v-7"/></svg>',
    settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>'
  };
  function renderTabs() {
    const tabs = [['receipts', 'Receipts'], ...(isAdmin() ? [['reconcile', 'Statements']] : []), ['summary', 'Summary'], ['settings', 'Settings']];
    $('#tabs').innerHTML = S.me ? tabs.map(([k, n]) => `<button class="${S.tab === k ? 'on' : ''}" onclick="App.go('${k}')">${ICONS[k]}<span>${n}</span></button>`).join('') : '';
    $('#who').textContent = (S.me ? `${S.me.name}${isAdmin() ? ' · admin' : ''}${store.mode === 'local' ? ' · this phone' : ''} · ` : '') + 'v' + APP_VERSION;
  }
  function setTitle(t) { $('#title').textContent = t; }
  function render() {
    renderTabs();
    const m = $('#main');
    try {
      if (store.mode === 'cloud' && (!S.session || S.recovery)) { setTitle(S.recovery ? 'New password' : 'Sign in'); m.innerHTML = viewSignIn(); return; }
      if (!S.people.length || !S.me) { setTitle('Welcome'); m.innerHTML = viewSetup(); return; }
      const v = S.view;
      if (v && v.type === 'receipt') return void (m.innerHTML = viewReceipt(v), afterReceiptView(v));
      if (v && v.type === 'import') return void (m.innerHTML = viewImport(v));
      if (v && v.type === 'statement') return void (m.innerHTML = viewStatement(v));
      if (S.tab === 'receipts') { setTitle('Receipts'); m.innerHTML = (PREVIEW ? `<div class="notice info small">Preview copy. Try it with a few receipts and a statement. Data stays in this browser, and the archive download and home-screen install only work in the hosted version.</div>` : '') + viewReceipts(); loadThumbs(); }
      else if (S.tab === 'reconcile') { setTitle('Statements'); m.innerHTML = viewStatements(); }
      else if (S.tab === 'summary') { setTitle('Summary'); m.innerHTML = viewSummary(); }
      else { setTitle('Settings'); m.innerHTML = viewSettings(); }
    } catch (e) { console.error(e); m.innerHTML = `<div class="notice bad">Something went wrong: ${esc(e.message)}</div>`; }
  }
  function sheet(html) { $('#sheet').innerHTML = html ? `<div class="sheet-bg" onclick="if(event.target===this)App.closeSheet()"><div class="sheet">${html}</div></div>` : ''; }

  // ---------- first run / sign-in
  function viewSetup() {
    if (store.mode === 'cloud') {
      if (!S.people.length) return `<div class="card"><h3>Set up the family</h3><p class="muted small">You are the first person signed in, so you become the admin. You can add the others in Settings with their email addresses.</p>
        <label>Your name</label><input id="su-name" value="Colin"><p></p><button class="primary block" onclick="App.claimAdmin()">Start as admin</button><p></p><button class="link block" onclick="App.changePassword()">Change my password</button></div>`;
      return `<div class="card"><h3>Almost there</h3><p>You are signed in as <b>${esc(S.session.user.email)}</b>, but this email is not on the family list yet.</p><p class="muted small">Ask the admin to add this email in Settings › People, then reopen the app.</p><button onclick="App.signOut()">Sign out</button></div>`;
    }
    if (!S.people.length) return `<div class="card"><h3>Welcome</h3><p class="muted small">This first version keeps everything on this phone. Family sharing turns on once the cloud is connected (Settings › Storage).</p>
      <label>Family members (one per line, first is admin)</label><textarea id="su-people">${['Colin', ...DEFAULT_PEOPLE.filter(n => n !== 'Colin')].join('\n')}</textarea>
      <p></p><button class="primary block" onclick="App.setupLocal()">Continue</button></div>`;
    return `<div class="card"><h3>Who is using this phone?</h3><div class="list">${S.people.map(p => `<div class="item tap" onclick="App.pickMe('${p.id}')"><div class="grow">${esc(p.name)}</div>${p.role === 'admin' ? '<span class="pill acc">admin</span>' : ''}</div>`).join('')}</div></div>`;
  }
  function viewSignIn() {
    if (S.recovery) return `<div class="card"><h3>Set a new password</h3>
      <label>New password (at least 8 characters)</label><input id="np-pass" type="password" autocomplete="new-password">
      <p></p><button class="primary block" onclick="App.setNewPassword()">Save new password</button><p class="muted small" id="si-msg"></p></div>`;
    return `<div class="card"><h3>Family Receipts</h3><p class="muted small"><b>Very first person (the admin):</b> tap “First time? Create my password” and use any email you own.<br><b>Everyone else:</b> use the exact email the admin typed for you in Settings › People. First time, tap “First time? Create my password”; after that, “Sign in”.</p>
      <label>Email</label><input id="si-email" type="email" autocomplete="username" inputmode="email" autocapitalize="off" autocorrect="off" spellcheck="false">
      <label>Password</label><input id="si-pass" type="password" autocomplete="current-password">
      <p></p><button class="primary block" onclick="App.signIn()">Sign in</button>
      <p></p><button class="block" onclick="App.signUp()">First time? Create my password</button>
      <p></p><button class="link block" onclick="App.forgotPassword()">Forgot password?</button>
      <p class="muted small" id="si-msg"></p></div>`;
  }

  // ---------- receipts list
  function visibleReceipts() {
    let r = S.receipts;
    if (!isAdmin() || S.filter.person === 'mine') r = r.filter(x => x.person_id === S.me.id);
    else if (S.filter.person !== 'all') r = r.filter(x => x.person_id === S.filter.person);
    if (S.filter.status === 'unmatched') r = r.filter(x => !x.line_id);
    if (S.filter.status === 'matched') r = r.filter(x => x.line_id);
    if (S.filter.month) r = r.filter(x => monthKey(x.date) === S.filter.month);
    if (S.filter.q) { const q = S.filter.q.toLowerCase(); r = r.filter(x => `${x.merchant} ${x.note} ${x.category} ${x.amount}`.toLowerCase().includes(q)); }
    return [...r].sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.created_at || '').localeCompare(a.created_at || ''));
  }
  function receiptStatus(r) {
    if (r.line_id) { const l = byId('lines', r.line_id); return r.match_unsure ? '<span class="pill warn">check match</span>' : `<span class="pill ok">matched</span>`; }
    return '<span class="pill">not on statement yet</span>';
  }
  function viewReceipts() {
    const f = S.filter;
    const months = [...new Set(S.receipts.map(r => monthKey(r.date)).filter(Boolean))].sort().reverse();
    const list = visibleReceipts();
    const total = list.reduce((a, r) => a + Number(r.amount_sgd ?? (r.currency === 'SGD' ? r.amount : 0) ?? 0), 0);
    const chip = (k, v, label) => `<button class="${f[k] === v ? 'on' : ''}" onclick="App.setFilter('${k}','${v}')">${esc(label)}</button>`;
    return `<button class="primary big-add" onclick="App.pickReceiptFile()">＋ Add receipt</button>
      <input type="file" id="rc-file" class="hidden" accept="image/*,application/pdf" multiple onchange="App.onReceiptFile(this)">
      ${isAdmin() ? `<div class="chips">${chip('person', 'mine', 'Mine')}${chip('person', 'all', 'Everyone')}${S.people.filter(p => p.id !== S.me.id).map(p => chip('person', p.id, p.name)).join('')}</div>` : ''}
      <div class="chips">${chip('status', 'all', 'All')}${chip('status', 'unmatched', 'Not on a statement yet')}${chip('status', 'matched', 'Matched')}</div>
      <p class="muted small" style="margin-top:-4px">“Matched” = found on an imported card statement. “Not on statement yet” = no statement line found so far (normal until that month's statement is imported).</p>
      <div class="row" style="margin-bottom:10px"><select class="grow" onchange="App.setFilter('month',this.value)"><option value="">All months</option>${months.map(m => `<option value="${m}" ${m === f.month ? 'selected' : ''}>${monthLabel(m)}</option>`).join('')}</select>
      <input class="grow" placeholder="Search" value="${esc(f.q || '')}" onchange="App.setFilter('q',this.value)"></div>
      <p class="muted small">${list.length} receipt${list.length === 1 ? '' : 's'} · ${money(total)} in SGD</p>
      ${list.length ? `<div class="list">${list.map(r => `<div class="item tap" onclick="App.openReceipt('${r.id}')">
          <div class="thumb" data-thumb="${esc(r.file_key || '')}" data-type="${esc(r.file_type || '')}">${(r.file_type || '').includes('pdf') ? 'PDF' : '🧾'}</div>
          <div class="grow"><div>${esc(r.merchant || 'Receipt')}</div><div class="muted small">${fmtDate(r.date)} · ${esc(personName(r.person_id))} · ${esc(cardLabel(byId('cards', r.card_id)))}</div></div>
          <div class="right"><div class="amt">${money(r.amount, r.currency)}</div>${receiptStatus(r)}</div></div>`).join('')}</div>`
        : '<p class="muted">No receipts here yet. Tap “Add receipt” to snap a photo, or pick a screenshot or PDF.</p>'}`;
  }
  const thumbCache = {};
  async function loadThumbs() {
    for (const el of document.querySelectorAll('[data-thumb]')) {
      const key = el.dataset.thumb; if (!key || !el.dataset.type.startsWith('image')) continue;
      try { if (!thumbCache[key]) { const b = await store.getFile(key); if (b) thumbCache[key] = URL.createObjectURL(b); } if (thumbCache[key]) el.innerHTML = `<img src="${thumbCache[key]}" alt="">`; } catch (e) { }
    }
  }

  // ---------- add / edit receipt
  async function compressImage(file) {
    try {
      const bmp = await createImageBitmap(file);
      const max = 1800, sc = Math.min(1, max / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas'); c.width = Math.round(bmp.width * sc); c.height = Math.round(bmp.height * sc);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.82));
      return blob && blob.size < file.size ? blob : file;
    } catch (e) { return file; }
  }
  async function pdfText(data, password, onPassword) {
    const task = pdfjsLib.getDocument({ data, password: password || undefined, isEvalSupported: false });
    if (onPassword) task.onPassword = onPassword;
    const pdf = await task.promise;
    const lines = [];
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p); const tc = await page.getTextContent();
      const rows = [];
      for (const it of tc.items) { if (!it.str || !it.str.trim()) continue; const y = it.transform[5], x = it.transform[4]; let row = rows.find(r => Math.abs(r.y - y) < 3); if (!row) rows.push(row = { y, items: [] }); row.items.push({ x, s: it.str }); }
      rows.sort((a, b) => b.y - a.y).forEach(r => lines.push(r.items.sort((a, b) => a.x - b.x).map(i => i.s.trim()).join(' ')));
    }
    return { lines, numPages: pdf.numPages, pdf };
  }
  async function pdfToImage(pdf) { // used for OCR of scanned PDFs
    const out = [];
    for (let p = 1; p <= Math.min(pdf.numPages, 8); p++) {
      const page = await pdf.getPage(p); const vp = page.getViewport({ scale: 2 });
      const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
      await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
      out.push(await new Promise(r => c.toBlob(r, 'image/png')));
    }
    return out;
  }
  async function ocr(blobs, onProgress) {
    await loadScript(TESSERACT_URL);
    const worker = await Tesseract.createWorker('eng', 1, { logger: m => onProgress && m.status === 'recognizing text' && onProgress(Math.round(m.progress * 100)) });
    let text = '';
    for (const b of [].concat(blobs)) { const r = await worker.recognize(b); text += r.data.text + '\n'; }
    await worker.terminate();
    return text;
  }

  let draft = null; // receipt being added
  let rQueue = [], rTotal = 0;
  async function onReceiptFile(input) {
    const files = [...(input.files || [])]; input.value = '';
    if (!files.length) return;
    rQueue = files.slice(1); rTotal = files.length;
    await startDraft(files[0]);
  }
  function nextInQueue() {
    if (!rQueue.length) { rTotal = 0; return false; }
    startDraft(rQueue.shift()); window.scrollTo(0, 0); return true;
  }
  async function startDraft(file) {
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    const buf = await file.arrayBuffer();
    const hash = await L.sha256(buf);
    const dupe = S.receipts.find(r => r.hash === hash);
    const blob = isPdf ? new Blob([buf], { type: 'application/pdf' }) : await compressImage(file);
    const myCard = S.cards.find(c => c.person_id === S.me.id && c.primary_for_person) || S.cards.find(c => c.person_id === S.me.id);
    draft = { id: uid(), person_id: S.me.id, card_id: myCard ? myCard.id : null, date: L.localToday(), amount: null, currency: 'SGD', amount_sgd: null, merchant: '', category: '', note: '', file_name: file.name, file_type: blob.type || file.type, hash, blob, dupe: dupe ? dupe.id : null, reading: true, qPos: rTotal > 1 ? rTotal - rQueue.length : 0, qTotal: rTotal };
    S.view = { type: 'receipt', id: draft.id, isNew: true };
    render();
    try {
      let text = '';
      if (isPdf) { const t = await pdfText(new Uint8Array(buf.slice(0)), null); text = t.lines.join('\n'); if (text.replace(/\s/g, '').length < 20) text = await ocr(await pdfToImage(t.pdf), p => setReadStatus(`Reading… ${p}%`)); }
      else text = await ocr(blob, p => setReadStatus(`Reading the receipt… ${p}%`));
      const g = L.guessReceipt(text);
      if (draft && S.view && S.view.id === draft.id) {
        if (g.amount != null) draft.amount = g.amount; if (g.date) draft.date = g.date; if (g.merchant) draft.merchant = g.merchant; if (g.currency) draft.currency = g.currency;
        draft.reading = false; draft.readNote = g.amount != null ? 'Filled in from the receipt. Please check the amount and date.' : 'Could not read the total. Please type it in.';
        if (!draft.dupe) { const d2 = S.receipts.find(r => r.person_id === draft.person_id && Number(r.amount) === Number(draft.amount) && r.date === draft.date); if (d2) draft.dupe = d2.id; }
        render();
      }
    } catch (e) {
      console.warn('read failed', e);
      if (draft) { draft.reading = false; draft.readNote = 'Could not read it automatically. Please type in the amount and date.'; render(); }
    }
  }
  function setReadStatus(t) { const el = $('#read-status'); if (el) el.textContent = t; }

  function receiptForm(r, isNew) {
    const people = isAdmin() ? S.people : S.people.filter(p => p.id === S.me.id);
    const cards = S.cards;
    return `
      ${r.dupe ? `<div class="notice">This looks like a receipt already saved (${esc((byId('receipts', r.dupe) || {}).merchant || '')} ${money((byId('receipts', r.dupe) || {}).amount)}). Save only if it is a different purchase.</div>` : ''}
      ${r.reading ? `<div class="notice info"><span class="spinner"></span> <span id="read-status">Reading the receipt…</span> You can type while it reads.</div>` : r.readNote ? `<div class="notice info">${esc(r.readNote)}</div>` : ''}
      <div class="grid2">
        <div><label>Amount</label><input id="f-amount" inputmode="decimal" value="${r.amount ?? ''}" placeholder="0.00"></div>
        <div><label>Currency</label><select id="f-currency" onchange="App.toggleSgd()">${CURRENCIES.map(c => `<option ${c === r.currency ? 'selected' : ''}>${c}</option>`).join('')}</select></div>
      </div>
      <div id="sgd-wrap" class="${r.currency === 'SGD' ? 'hidden' : ''}"><label>Amount in SGD (optional, from the card app)</label><input id="f-sgd" inputmode="decimal" value="${r.amount_sgd ?? ''}"></div>
      <label>Date</label><input id="f-date" type="date" value="${esc(r.date || '')}">
      <label>Merchant</label><input id="f-merchant" value="${esc(r.merchant || '')}" placeholder="Shop or restaurant">
      <div class="grid2">
        <div><label>Person</label><select id="f-person" onchange="App.personChanged(this.value)">${people.map(p => `<option value="${p.id}" ${p.id === r.person_id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div>
        <div><label>Card</label><select id="f-card"><option value="">Not sure</option>${cards.map(c => `<option value="${c.id}" ${c.id === r.card_id ? 'selected' : ''}>${esc(cardLabel(c))}${c.person_id ? ' (' + esc(personName(c.person_id)) + ')' : ''}</option>`).join('')}<option value="cash" ${r.card_id === 'cash' ? 'selected' : ''}>Cash / other payment</option></select></div>
      </div>
      <label>Category</label><select id="f-category"><option value="">—</option>${CATEGORIES.map(c => `<option ${c === r.category ? 'selected' : ''}>${c}</option>`).join('')}</select>
      <label>Note</label><input id="f-note" value="${esc(r.note || '')}" placeholder="Optional">
      <label class="row" style="gap:8px;color:var(--ink)"><input type="checkbox" id="f-keep" style="width:auto" ${r.keep ? 'checked' : ''}> Keep forever (warranty, claims) — never auto-purge</label>
      <p></p><button class="primary block" onclick="App.saveReceipt(${isNew ? 'true' : 'false'})">${isNew ? 'Save receipt' : 'Save changes'}</button>`;
  }
  function viewReceipt(v) {
    const r = v.isNew ? draft : byId('receipts', v.id);
    if (!r) { S.view = null; return viewReceipts(); }
    setTitle(v.isNew ? 'New receipt' : (r.merchant || 'Receipt'));
    const line = r.line_id ? byId('lines', r.line_id) : null;
    const st = line ? byId('statements', line.statement_id) : null;
    return `<button class="link" onclick="App.back()">‹ Back</button>
      ${v.isNew && r.qTotal > 1 ? `<div class="notice info">Receipt ${r.qPos} of ${r.qTotal}. Check it and save; the next one opens straight after. <button class="link small" onclick="App.skipReceipt()">Skip this one</button></div>` : ''}
      <div class="card viewer" id="viewer"><span class="spinner"></span></div>
      ${line ? `<div class="card"><h3>On statement</h3><div class="small">${fmtDate(line.date)} · ${esc(line.description)} · <b>${money(line.amount)}</b></div><div class="muted small">${esc(st ? st.label : '')} · card ••${esc(line.card_last4 || '?')}</div>
        ${isAdmin() ? `<p></p><button class="small" onclick="App.unmatch('${r.id}')">Unlink from this charge</button>` : ''}</div>` : ''}
      <div class="card">${receiptForm(r, v.isNew)}</div>
      ${!v.isNew ? `<button class="danger block" onclick="App.deleteReceipt('${r.id}')">Delete receipt</button>` : ''}`;
  }
  async function afterReceiptView(v) {
    const r = v.isNew ? draft : byId('receipts', v.id);
    const el = $('#viewer'); if (!r || !el) return;
    try {
      const blob = v.isNew ? r.blob : (r.file_key ? await store.getFile(r.file_key) : null);
      if (!blob) { el.innerHTML = '<p class="muted small">No file attached.</p>'; return; }
      const url = URL.createObjectURL(blob);
      el.innerHTML = (r.file_type || '').includes('pdf')
        ? `<iframe src="${url}" title="Receipt PDF"></iframe><p><a class="btn" href="${url}" target="_blank" rel="noopener">Open PDF full screen</a></p>`
        : `<a href="${url}" target="_blank" rel="noopener"><img src="${url}" alt="Receipt"></a>`;
    } catch (e) { el.innerHTML = `<p class="muted small">Could not load the file: ${esc(e.message)}</p>`; }
  }
  async function saveReceipt(isNew) {
    const base = isNew ? draft : byId('receipts', S.view.id);
    const amount = num($('#f-amount').value);
    if (amount == null) return toast('Please enter the amount.');
    const date = $('#f-date').value; if (!date) return toast('Please enter the date.');
    const currency = $('#f-currency').value;
    const r = {
      id: base.id, person_id: $('#f-person').value, card_id: $('#f-card').value || null, date, amount, currency,
      amount_sgd: currency === 'SGD' ? amount : num($('#f-sgd').value), merchant: $('#f-merchant').value.trim(), category: $('#f-category').value,
      note: $('#f-note').value.trim(), keep: $('#f-keep').checked, file_name: base.file_name || null, file_type: base.file_type || null, hash: base.hash || null,
      file_key: base.file_key || null, line_id: base.line_id || null, match_score: base.match_score ?? null, match_type: base.match_type || null, match_unsure: !!base.match_unsure,
      created_at: base.created_at || new Date().toISOString(), created_by: base.created_by || S.me.id
    };
    if (r.card_id === 'cash') r.card_id = null, r.note = r.note || 'Cash / other';
    const btn = document.activeElement; if (btn && btn.tagName === 'BUTTON') btn.disabled = true;
    try {
      if (isNew && base.blob) {
        const ext = (base.file_type || '').includes('pdf') ? 'pdf' : (base.file_type || '').split('/')[1] || 'jpg';
        r.file_key = `receipts/${r.person_id}/${r.id}.${ext}`;
        await store.putFile(r.file_key, base.blob);
      }
      await store.put('receipts', r);
      const i = S.receipts.findIndex(x => x.id === r.id); if (i >= 0) S.receipts[i] = r; else S.receipts.push(r);
      draft = null; S.view = null;
      if (isNew && nextInQueue()) { toast('Saved. Next receipt…'); return; }
      render(); toast(isNew ? 'Receipt saved' : 'Saved');
    } catch (e) { console.error(e); toast('Could not save: ' + e.message, 5000); if (btn) btn.disabled = false; }
  }
  async function deleteReceipt(id) {
    if (!confirmInline('del-' + id, 'Delete this receipt and its photo? This cannot be undone.')) return;
    const r = byId('receipts', id);
    if (r.file_key) await store.delFile(r.file_key).catch(() => { });
    await store.del('receipts', id);
    S.receipts = S.receipts.filter(x => x.id !== id); S.view = null; render(); toast('Deleted');
  }
  // two-tap confirmation without browser dialogs
  const pendingConfirm = {};
  function confirmInline(key, msg) {
    // First tap: the same button turns into the confirm button and the warning appears just above it (never covering it).
    if (pendingConfirm[key] && Date.now() - pendingConfirm[key] < 15000) { delete pendingConfirm[key]; return true; }
    pendingConfirm[key] = Date.now();
    document.querySelectorAll('.toast').forEach(t => t.remove());
    const btn = document.activeElement && document.activeElement.tagName === 'BUTTON' ? document.activeElement : null;
    if (btn) {
      const old = btn.innerHTML, note = document.createElement('div');
      note.className = 'notice bad'; note.style.marginTop = '8px'; note.textContent = msg;
      btn.parentNode.insertBefore(note, btn); note.scrollIntoView({ block: 'center', behavior: 'smooth' });
      btn.innerHTML = 'Yes, confirm'; btn.classList.add('primary'); btn.style.background = 'var(--bad)'; btn.style.borderColor = 'var(--bad)'; btn.style.color = '#fff';
      setTimeout(() => { if (pendingConfirm[key]) { delete pendingConfirm[key]; note.remove(); btn.innerHTML = old; btn.classList.remove('primary'); btn.style.background = ''; btn.style.borderColor = ''; btn.style.color = ''; } }, 15000);
    } else toast(msg + ' Tap again to confirm.', 5000);
    return false;
  }

  // ---------- statements
  function stmtStats(s) {
    const lines = S.lines.filter(l => l.statement_id === s.id);
    const charges = lines.filter(l => l.kind === 'charge' || l.kind === 'credit');
    const matched = charges.filter(l => linkedReceipts(l.id).length || l.status === 'no_receipt');
    return { lines, charges, matched, open: charges.length - matched.length };
  }
  function viewStatements() {
    const list = [...S.statements].sort((a, b) => (b.statement_date || '').localeCompare(a.statement_date || ''));
    return `<button class="primary big-add" onclick="App.startImport()">＋ Import card statement</button>
      <p class="muted small">Upload the month's statement PDF (password-protected is fine), a scan or photo, or the bank's CSV download. The main card's statement normally lists the supplementary cards too.</p>
      ${list.length ? `<div class="list">${list.map(s => { const st = stmtStats(s); return `<div class="item tap" onclick="App.openStatement('${s.id}')"><div class="grow"><div>${esc(s.label)}</div><div class="muted small">${fmtDate(s.statement_date)} · ${st.charges.length} charges</div></div>
        <div class="right">${s.status === 'closed' ? '<span class="pill">closed</span>' : st.open ? `<span class="pill warn">${st.open} to check</span>` : '<span class="pill ok">all matched</span>'}</div></div>`; }).join('')}</div>` : '<p class="muted">No statements yet.</p>'}`;
  }
  function startImport() { S.view = { type: 'import', step: 'pick' }; render(); }
  function viewImport(v) {
    setTitle('Import statement');
    const back = `<button class="link" onclick="App.back()">‹ Back</button>`;
    if (v.step === 'pick') return `${back}<div class="card">
      <button class="primary block" onclick="$('#st-cam').click()">📷 Take photos of the statement</button>
      <input type="file" id="st-cam" class="hidden" accept="image/*" capture="environment" onchange="App.addStatementPhotos(this)">
      <p class="muted small">One photo per page, flat and in good light, with the whole page in the frame.</p>
      <button class="block" onclick="$('#st-file').click()">Choose a file (PDF, CSV or saved photos)</button>
      <input type="file" id="st-file" class="hidden" accept="application/pdf,image/*,.csv,text/csv" multiple onchange="App.onStatementFile(this)">
      <p class="muted small">PDF from the bank app or email, photos/screenshots of the pages, or a CSV export.</p>
      <label>Or paste the statement text</label><textarea id="st-paste" placeholder="Copy the transaction lines from the bank website and paste here"></textarea>
      <p></p><button class="block" onclick="App.onStatementPaste()">Use pasted text</button></div>`;
    if (v.step === 'password') return `${back}<div class="card"><h3>This PDF is password-protected</h3>
      <p class="muted small">Singapore banks usually lock e-statements with a password built from your NRIC and date of birth; the exact format is printed in the bank's e-statement email. The password is only used on this phone to open the file and is never saved.</p>
      ${v.wrong ? '<div class="notice bad">That password did not work. Try again.</div>' : ''}
      <label>PDF password</label><input id="st-pass" type="password" autocomplete="off">
      <p></p><button class="primary block" onclick="App.unlockStatement()">Open</button></div>`;
    if (v.step === 'photos') return `${back}<div class="card"><h3>${v.pages.length} page${v.pages.length === 1 ? '' : 's'} added</h3>
      <div class="row wrap">${v.pages.map((p, i) => `<div style="position:relative"><img src="${p.url}" style="width:72px;height:96px;object-fit:cover;border-radius:6px;border:1px solid var(--line)"><button class="small" style="position:absolute;top:-6px;right:-6px;padding:0 7px" onclick="App.removeStatementPhoto(${i})" aria-label="Remove page">×</button></div>`).join('')}</div>
      <p></p><button class="block" onclick="$('#st-cam2').click()">📷 Add another page</button>
      <input type="file" id="st-cam2" class="hidden" accept="image/*" capture="environment" onchange="App.addStatementPhotos(this)">
      <p></p><button class="block" onclick="$('#st-lib2').click()">Add from photo library</button>
      <input type="file" id="st-lib2" class="hidden" accept="image/*" multiple onchange="App.addStatementPhotos(this)">
      <p></p><button class="primary block" onclick="App.readStatementPhotos()" ${v.pages.length ? '' : 'disabled'}>Done, read ${v.pages.length} page${v.pages.length === 1 ? '' : 's'}</button></div>`;
    if (v.step === 'reading') return `${back}<div class="card"><span class="spinner"></span> <span id="read-status">${esc(v.msg || 'Reading the statement…')}</span></div>`;
    // review step
    const last4s = [...new Set([...S.cards.map(c => c.last4).filter(Boolean), ...v.rows.map(r => r.card_last4).filter(Boolean)])];
    const unknown = [...new Set(v.rows.map(r => r.card_last4).filter(l => l && !S.cards.some(c => c.last4 === l)))];
    const kinds = [['charge', 'Purchase'], ['credit', 'Refund/credit'], ['payment', 'Payment'], ['fee', 'Fee/interest']];
    const sum = v.rows.filter(r => !r.skip && r.kind !== 'payment').reduce((a, r) => a + Number(r.amount || 0), 0);
    return `${back}
      <div class="notice info">Found ${v.rows.length} line${v.rows.length === 1 ? '' : 's'}${v.source === 'ocr' ? ' by reading the scan, so please check the numbers carefully' : ''}. Check each line against the statement, fix anything wrong, then save. New charges total ${money(sum)}.</div>
      ${unknown.length ? `<div class="notice">Card${unknown.length > 1 ? 's' : ''} ending ${unknown.map(esc).join(', ')} ${unknown.length > 1 ? 'are' : 'is'} not set up yet. Add ${unknown.length > 1 ? 'them' : 'it'} in Settings › Cards so the charges go to the right person.</div>` : ''}
      <div class="card"><label>Statement name</label><input id="st-label" value="${esc(v.label)}">
        <div class="grid2"><div><label>Statement date</label><input id="st-date" type="date" value="${esc(v.statementDate)}"></div>
        <div><label>Card for lines without one</label><select id="st-defcard" onchange="App.setDefaultLast4(this.value)"><option value="">—</option>${last4s.map(l => `<option value="${l}">••${l}</option>`).join('')}</select></div></div></div>
      <div class="card">${v.rows.map((r, i) => `<div class="edit-line" style="${r.skip ? 'opacity:.45' : ''}">
          <div class="grid2"><input type="date" value="${esc(r.date)}" onchange="App.editRow(${i},'date',this.value)">
            <input inputmode="decimal" value="${r.amount == null ? '' : Number(r.amount).toFixed(2)}" onchange="App.editRow(${i},'amount',this.value)" aria-label="Amount"></div>
          <input style="margin-top:6px" value="${esc(r.description)}" onchange="App.editRow(${i},'description',this.value)" aria-label="Description">
          <div class="grid2" style="margin-top:6px"><select onchange="App.editRow(${i},'card_last4',this.value)" aria-label="Card"><option value="">Card ••?</option>${last4s.map(l => `<option ${l === r.card_last4 ? 'selected' : ''} value="${l}">Card ••${l}</option>`).join('')}</select>
            <select onchange="App.editRow(${i},'kind',this.value)" aria-label="Type">${kinds.map(([k, n]) => `<option value="${k}" ${k === r.kind ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
          ${r.fx_note ? `<div class="muted small">Foreign amount: ${esc(r.fx_note)}</div>` : ''}
          <button class="link small" onclick="App.editRow(${i},'skip',${!r.skip})">${r.skip ? 'Include this line' : 'Remove this line'}</button></div>`).join('')}
        <button class="small" onclick="App.addRow()">＋ Add a line</button></div>
      <button class="primary block" onclick="App.saveStatement()">Save and match receipts</button>`;
  }
  let importFile = null, importPages = null;
  async function addStatementPhotos(input) {
    const files = [...(input.files || [])].filter(f => f.type.startsWith('image') || /\.(jpe?g|png|heic|webp)$/i.test(f.name)); input.value = '';
    if (!files.length) return;
    const pages = S.view && S.view.step === 'photos' ? S.view.pages : [];
    for (const f of files) { const b = await compressImage(f); pages.push({ blob: b, url: URL.createObjectURL(b) }); }
    importFile = null; importPages = pages;
    S.view = { type: 'import', step: 'photos', pages }; render();
  }
  function removeStatementPhoto(i) { S.view.pages.splice(i, 1); render(); }
  async function readStatementPhotos() {
    const pages = S.view.pages; importPages = pages.map(p => p.blob); importFile = null;
    S.view = { type: 'import', step: 'reading', msg: 'Reading the pages…' }; render();
    try {
      let text = '';
      for (let i = 0; i < pages.length; i++) text += (await ocr(pages[i].blob, p => setReadStatus(`Reading page ${i + 1} of ${pages.length}… ${p}%`))) + '\n';
      const lines = text.split('\n');
      showReview(L.parseStatementLines(lines), 'ocr', guessLabel(lines));
    } catch (e) { S.view = { type: 'import', step: 'photos', pages }; render(); toast('Could not read the photos: ' + e.message, 5000); }
  }
  async function onStatementFile(input) {
    const all = [...(input.files || [])];
    if (all.length > 1 || (all[0] && (all[0].type || '').startsWith('image'))) return addStatementPhotos(input);
    const file = all[0]; input.value = ''; if (!file) return;
    importFile = file; importPages = null;
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    const isCsv = /csv/.test(file.type) || /\.csv$/i.test(file.name);
    const label = 'Statement ' + new Date().toLocaleDateString('en-SG', { month: 'short', year: 'numeric' });
    if (isCsv) { const r = L.parseStatementCsv(await file.text()); return showReview(r, 'csv', label); }
    if (isPdf) return readPdfStatement(null);
    S.view = { type: 'import', step: 'reading', msg: 'Reading the scan…' }; render();
    try { const text = await ocr(file, p => setReadStatus(`Reading the scan… ${p}%`)); showReview(L.parseStatementLines(text.split('\n')), 'ocr', label); }
    catch (e) { S.view = { type: 'import', step: 'pick' }; render(); toast('Could not read the scan: ' + e.message, 5000); }
  }
  async function readPdfStatement(password) {
    S.view = { type: 'import', step: 'reading' }; render();
    const buf = new Uint8Array(await importFile.arrayBuffer());
    try {
      const t = await pdfText(buf, password);
      let text = t.lines, source = 'pdf';
      if (t.lines.join('').replace(/\s/g, '').length < 40) { setReadStatus('This PDF is a scan. Reading it…'); text = (await ocr(await pdfToImage(t.pdf), p => setReadStatus(`Reading the scan… ${p}%`))).split('\n'); source = 'ocr'; }
      const r = L.parseStatementLines(text);
      showReview(r, source, guessLabel(text));
    } catch (e) {
      if (e && e.name === 'PasswordException') { S.view = { type: 'import', step: 'password', wrong: !!password }; render(); setTimeout(() => $('#st-pass') && $('#st-pass').focus(), 50); return; }
      console.error(e); S.view = { type: 'import', step: 'pick' }; render(); toast('Could not read this PDF: ' + e.message, 5000);
    }
  }
  function guessLabel(lines) {
    const t = lines.join(' ').toUpperCase();
    const bank = ['DBS', 'POSB', 'UOB', 'OCBC', 'CITIBANK', 'HSBC', 'STANDARD CHARTERED', 'MAYBANK', 'AMERICAN EXPRESS', 'CIMB', 'TRUST'].find(b => t.includes(b));
    return (bank ? bank.replace('CITIBANK', 'Citi').replace('AMERICAN EXPRESS', 'Amex') + ' ' : '') + 'statement';
  }
  function onStatementPaste() { const t = $('#st-paste').value; if (!t.trim()) return toast('Paste the statement text first.'); importFile = null; importPages = null; showReview(L.parseStatementLines(t.split('\n')), 'paste', 'Statement'); }
  function showReview(r, source, label) {
    const sd = r.statementDate;
    S.view = { type: 'import', step: 'review', rows: r.rows, statementDate: sd, source, label: `${label} ${new Date(sd + 'T00:00:00').toLocaleDateString('en-SG', { month: 'short', year: 'numeric' })}`.replace(/\s+/g, ' ').trim() };
    if (!r.rows.length) toast('No transaction lines found automatically. Add them with “Add a line”.', 5000);
    render();
  }
  function editRow(i, k, val) {
    const r = S.view.rows[i];
    if (k === 'amount') { r.amount = num(val); if (r.amount < 0 && r.kind === 'charge') r.kind = 'credit'; }
    else r[k] = val;
    if (k === 'skip' || k === 'kind') render();
  }
  function addRow() { syncImportHeader(); S.view.rows.push({ date: S.view.statementDate, description: '', amount: 0, card_last4: '', kind: 'charge', fx_note: '' }); render(); }
  function syncImportHeader() { if ($('#st-label')) S.view.label = $('#st-label').value; if ($('#st-date')) S.view.statementDate = $('#st-date').value; }
  function setDefaultLast4(v) { syncImportHeader(); S.view.rows.forEach(r => { if (!r.card_last4) r.card_last4 = v; }); render(); }
  async function saveStatement() {
    syncImportHeader();
    const v = S.view;
    const s = { id: uid(), label: v.label || 'Statement', statement_date: v.statementDate, status: 'open', file_key: null, file_name: importFile ? importFile.name : null, created_at: new Date().toISOString(), closed_at: null };
    const rows = v.rows.filter(r => !r.skip && r.date && r.amount != null);
    const lines = rows.map(r => ({ id: uid(), statement_id: s.id, card_last4: r.card_last4 || '', date: r.date, description: r.description || '', amount: Number(r.amount), fx_note: r.fx_note || '', kind: r.kind, status: 'open', note: '' }));
    try {
      if (importFile) { s.file_key = `statements/${s.id}.${/\.csv$/i.test(importFile.name) ? 'csv' : (importFile.type.split('/')[1] || 'pdf')}`; await store.putFile(s.file_key, importFile); }
      else if (importPages && importPages.length) {
        s.page_keys = [];
        for (let i = 0; i < importPages.length; i++) { const k = `statements/${s.id}-p${i + 1}.jpg`; await store.putFile(k, importPages[i]); s.page_keys.push(k); }
        s.file_key = s.page_keys[0]; s.file_name = `${importPages.length} photo${importPages.length > 1 ? 's' : ''}`;
      }
      await store.put('statements', s); await store.putMany('lines', lines);
      S.statements.push(s); S.lines.push(...lines);
      const n = await runMatch(s.id);
      S.view = { type: 'statement', id: s.id }; render(); toast(`Saved ${lines.length} lines · ${n} matched automatically`, 4000);
    } catch (e) { console.error(e); toast('Could not save: ' + e.message, 5000); }
  }
  async function runMatch(stmtId) {
    const lines = S.lines.filter(l => l.statement_id === stmtId && !linkedReceipts(l.id).length);
    if (!lines.length) return 0;
    const dates = S.lines.filter(l => l.statement_id === stmtId).map(l => l.date).sort();
    const from = L.addDays(dates[0], -14), to = L.addDays(dates[dates.length - 1], 3);
    const pool = S.receipts.filter(r => !r.line_id && r.date >= from && r.date <= to);
    const res = L.autoMatch(lines, pool, ctx());
    const changed = [];
    for (const m of res) for (const rid of m.receipt_ids) { const r = byId('receipts', rid); Object.assign(r, { line_id: m.line_id, match_score: m.score, match_type: m.type, match_unsure: m.unsure }); fillSgd(r, m.receipt_ids.length); changed.push(r); }
    await store.putMany('receipts', changed);
    return res.length;
  }
  // A foreign-currency receipt matched alone to a card line takes the SGD amount the bank actually charged.
  function fillSgd(r, n) { if (n === 1 && r.currency !== 'SGD' && r.amount_sgd == null) { const l = byId('lines', r.line_id); if (l) { r.amount_sgd = Number(l.amount); r.sgd_from_statement = true; } } return r; }
  function openStatement(id) { S.view = { type: 'statement', id, card: '' }; render(); window.scrollTo(0, 0); }
  function viewStatement(v) {
    const s = byId('statements', v.id); if (!s) { S.view = null; return viewStatements(); }
    setTitle(s.label);
    const all = S.lines.filter(l => l.statement_id === s.id).sort((a, b) => a.date.localeCompare(b.date));
    const last4s = [...new Set(all.map(l => l.card_last4))];
    const lines = v.card ? all.filter(l => l.card_last4 === v.card) : all;
    const charges = lines.filter(l => l.kind === 'charge' || l.kind === 'credit');
    const noRec = charges.filter(l => !linkedReceipts(l.id).length && l.status !== 'no_receipt');
    const matched = charges.filter(l => linkedReceipts(l.id).length);
    const waived = charges.filter(l => l.status === 'no_receipt');
    const other = lines.filter(l => l.kind === 'payment' || l.kind === 'fee');
    const dates = all.map(l => l.date).sort();
    const from = L.addDays(dates[0] || s.statement_date, -14), to = s.statement_date;
    const cardIds = v.card ? S.cards.filter(c => c.last4 === v.card).map(c => c.id) : null;
    const orphanRec = S.receipts.filter(r => !r.line_id && r.date >= from && r.date <= to && r.card_id && (!cardIds || cardIds.includes(r.card_id)) && S.cards.some(c => c.id === r.card_id && last4s.includes(c.last4)));
    const cardOf = l4 => S.cards.find(c => c.last4 === l4);
    const perCard = last4s.map(l4 => {
      const ls_ = all.filter(l => l.card_last4 === l4 && (l.kind === 'charge' || l.kind === 'credit'));
      const tot = ls_.reduce((a, l) => a + Number(l.amount), 0);
      const rec = ls_.filter(l => linkedReceipts(l.id).length || l.status === 'no_receipt').reduce((a, l) => a + Number(l.amount), 0);
      const c = cardOf(l4);
      return `<tr><td>${l4 ? '••' + esc(l4) : 'No card no.'}<div class="muted small">${c ? esc(personName(c.person_id)) : 'not set up'}</div></td><td class="right">${money(tot)}</td><td class="right">${money(rec)}</td><td class="right">${ls_.filter(l => !linkedReceipts(l.id).length && l.status !== 'no_receipt').length}</td></tr>`;
    }).join('');
    const lineRow = (l, actions) => `<div class="item"><div class="grow"><div class="small">${esc(l.description)}</div><div class="muted small">${fmtDate(l.date)} · ••${esc(l.card_last4 || '?')}${cardOf(l.card_last4) ? ' ' + esc(personName(cardOf(l.card_last4).person_id)) : ''}${l.fx_note ? ' · ' + esc(l.fx_note) : ''}</div>${actions}</div><div class="amt">${money(l.amount)}</div></div>`;
    return `<button class="link" onclick="App.back()">‹ Statements</button>
      <div class="stat"><div><b>${charges.length}</b><span>charges</span></div><div><b>${matched.length + waived.length}</b><span>settled</span></div><div><b>${noRec.length}</b><span>no receipt</span></div></div>
      ${last4s.length > 1 ? `<div class="chips"><button class="${!v.card ? 'on' : ''}" onclick="App.stmtCard('')">All cards</button>${last4s.map(l4 => `<button class="${v.card === l4 ? 'on' : ''}" onclick="App.stmtCard('${esc(l4)}')">••${esc(l4 || '?')}${cardOf(l4) ? ' ' + esc(personName(cardOf(l4).person_id)) : ''}</button>`).join('')}</div>` : ''}
      <div class="card"><h3>Tally by card</h3><table><tr><th>Card</th><th class="right">Statement</th><th class="right">Settled</th><th class="right">Open</th></tr>${perCard}</table>
        <p class="muted small">“Settled” is the statement amount that has a matching receipt or is marked as not needing one. When it equals the statement total, that card is fully tallied.</p></div>
      <h2>Card charges without a receipt (${noRec.length})</h2>
      ${noRec.length ? `<div class="list">${noRec.map(l => lineRow(l, `<div class="row" style="margin-top:6px"><button class="small" onclick="App.pickReceiptFor('${l.id}')">Match a receipt</button><button class="small" onclick="App.waive('${l.id}')">No receipt needed</button></div>`)).join('')}</div>` : '<p class="muted small">None. Every charge has a receipt.</p>'}
      <h2>Receipts without a card charge (${orphanRec.length})</h2>
      <p class="muted small">Receipts on these cards from ${fmtDate(from)} to ${fmtDate(to)} that are not on this statement. They may be on next month's statement, charged to another card, or a charge the bank missed.</p>
      ${orphanRec.length ? `<div class="list">${orphanRec.map(r => `<div class="item tap" onclick="App.openReceipt('${r.id}')"><div class="grow"><div class="small">${esc(r.merchant || 'Receipt')}</div><div class="muted small">${fmtDate(r.date)} · ${esc(personName(r.person_id))} · ${esc(cardLabel(byId('cards', r.card_id)))}</div></div><div class="amt">${money(r.amount, r.currency)}</div></div>`).join('')}</div>` : '<p class="muted small">None.</p>'}
      <h2>Matched (${matched.length})</h2>
      ${matched.length ? `<div class="list">${matched.map(l => { const rs = linkedReceipts(l.id); const unsure = rs.some(r => r.match_unsure); return lineRow(l, `<div class="small" style="margin-top:4px">${rs.map(r => `<a href="#" onclick="App.openReceipt('${r.id}');return false">🧾 ${esc(r.merchant || 'Receipt')} ${money(r.amount, r.currency)} · ${fmtDate(r.date)}</a>`).join('<br>')}</div>
          <div class="row" style="margin-top:4px">${unsure ? `<span class="pill warn">please check</span><button class="small" onclick="App.confirmMatch('${l.id}')">Looks right</button>` : `<span class="pill ok">${rs[0].match_type === 'manual' ? 'matched by you' : 'auto ' + Math.round((rs[0].match_score || 0) * 100) + '%'}</span>`}<button class="small" onclick="App.unmatchLine('${l.id}')">Unmatch</button></div>`); }).join('')}</div>` : '<p class="muted small">None yet.</p>'}
      ${waived.length ? `<h2>No receipt needed (${waived.length})</h2><div class="list">${waived.map(l => lineRow(l, `<button class="small" onclick="App.unwaive('${l.id}')">Undo</button>`)).join('')}</div>` : ''}
      ${other.length ? `<h2>Payments and fees (${other.length})</h2><div class="list">${other.map(l => lineRow(l, '')).join('')}</div>` : ''}
      <div class="card"><div class="row wrap">
        <button onclick="App.rematch('${s.id}')">Match again</button>
        ${s.file_key ? `<button onclick="App.viewStatementFile('${s.id}')">View statement file</button>` : ''}
        ${s.status === 'closed' ? `<button onclick="App.closeStatement('${s.id}',false)">Reopen</button>` : `<button class="primary" onclick="App.closeStatement('${s.id}',true)">Close statement</button>`}
        <button class="danger" onclick="App.deleteStatement('${s.id}')">Delete</button></div>
        <p class="muted small">Closing marks the month as done. Only closed statements are cleared by the auto-purge, and anything still unmatched is always kept.</p></div>`;
  }
  function pickReceiptFor(lineId) {
    const l = byId('lines', lineId);
    const c = ctx();
    const pool = S.receipts.filter(r => !r.line_id && Math.sign(Number(r.amount)) === Math.sign(Number(l.amount)));
    const scored = pool.map(r => ({ r, s: L.scorePair(l, r, c) })).sort((a, b) => b.s - a.s || Math.abs(L.dayDiff(a.r.date, l.date)) - Math.abs(L.dayDiff(b.r.date, l.date)));
    const top = scored.slice(0, 40);
    sheet(`<h3>Match: ${esc(l.description)} ${money(l.amount)}</h3><p class="muted small">${fmtDate(l.date)} · card ••${esc(l.card_last4 || '?')}. Pick one or more receipts (for a split bill, tick each part).</p>
      ${top.length ? `<div class="list">${top.map(({ r, s }) => `<label class="item" style="margin:0;color:var(--ink)"><input type="checkbox" value="${r.id}" style="width:auto"><div class="grow"><div class="small">${esc(r.merchant || 'Receipt')} · ${esc(personName(r.person_id))}</div><div class="muted small">${fmtDate(r.date)} · ${esc(cardLabel(byId('cards', r.card_id)))}${s ? ` · fit ${Math.round(s * 100)}%` : ''}</div></div><div class="amt">${money(r.amount, r.currency)}</div></label>`).join('')}</div>` : '<p class="muted">No unmatched receipts to choose from.</p>'}
      <div class="row"><button class="grow" onclick="App.closeSheet()">Cancel</button><button class="primary grow" onclick="App.doManualMatch('${l.id}')">Match selected</button></div>`);
  }
  async function doManualMatch(lineId) {
    const ids = [...document.querySelectorAll('.sheet input[type=checkbox]:checked')].map(x => x.value);
    if (!ids.length) return toast('Tick at least one receipt.');
    const changed = ids.map(id => fillSgd(Object.assign(byId('receipts', id), { line_id: lineId, match_type: 'manual', match_score: 1, match_unsure: false }), ids.length));
    await store.putMany('receipts', changed); sheet(''); render(); toast('Matched');
  }
  async function setLineStatus(id, status) { const l = byId('lines', id); l.status = status; await store.put('lines', l); render(); }
  async function unmatchLine(lineId) { const rs = linkedReceipts(lineId); rs.forEach(r => Object.assign(r, { line_id: null, match_type: null, match_score: null, match_unsure: false })); await store.putMany('receipts', rs); render(); }
  async function unmatch(rid) { const r = byId('receipts', rid); Object.assign(r, { line_id: null, match_type: null, match_score: null, match_unsure: false }); await store.put('receipts', r); render(); }
  async function confirmMatch(lineId) { const rs = linkedReceipts(lineId); rs.forEach(r => r.match_unsure = false); await store.putMany('receipts', rs); render(); }
  async function closeStatement(id, close) { const s = byId('statements', id); s.status = close ? 'closed' : 'open'; s.closed_at = close ? new Date().toISOString() : null; await store.put('statements', s); render(); toast(close ? 'Statement closed' : 'Reopened'); }
  async function deleteStatement(id) {
    if (!confirmInline('dels-' + id, 'Delete this statement? Receipts stay, and are unlinked.')) return;
    const s = byId('statements', id); const ids = S.lines.filter(l => l.statement_id === id).map(l => l.id);
    const rs = S.receipts.filter(r => ids.includes(r.line_id)); rs.forEach(r => Object.assign(r, { line_id: null, match_type: null, match_score: null, match_unsure: false }));
    await store.putMany('receipts', rs); await store.delMany('lines', ids); await store.del('statements', id); for (const k of stmtKeys(s)) await store.delFile(k).catch(() => { });
    S.lines = S.lines.filter(l => l.statement_id !== id); S.statements = S.statements.filter(x => x.id !== id); S.view = null; render(); toast('Statement deleted');
  }
  const stmtKeys = s => (s.page_keys && s.page_keys.length) ? s.page_keys : (s.file_key ? [s.file_key] : []);
  async function viewStatementFile(id) {
    const s = byId('statements', id);
    try {
      let html = '';
      for (const k of stmtKeys(s)) { const b = await store.getFile(k); const url = URL.createObjectURL(b); html += (b.type || '').startsWith('image') ? `<a href="${url}" target="_blank" rel="noopener"><img src="${url}" style="margin-bottom:8px"></a>` : `<iframe src="${url}"></iframe><p><a class="btn" href="${url}" target="_blank" rel="noopener">Open full screen</a></p>`; }
      sheet(`<div class="viewer">${html}</div><p><button onclick="App.closeSheet()">Close</button></p>`);
    } catch (e) { toast('Could not open the file: ' + e.message); }
  }

  // ---------- summary
  function viewSummary() {
    const mine = isAdmin() ? S.receipts : S.receipts.filter(r => r.person_id === S.me.id);
    const months = [...new Set(mine.map(r => monthKey(r.date)).filter(Boolean))].sort().reverse();
    const m = S.view && S.view.month || S.summaryMonth || months[0] || monthKey(L.localToday());
    const rs = mine.filter(r => monthKey(r.date) === m);
    const sgd = r => Number(r.amount_sgd ?? (r.currency === 'SGD' ? r.amount : 0) ?? 0);
    const total = rs.reduce((a, r) => a + sgd(r), 0);
    const group = key => { const g = {}; rs.forEach(r => { const k = key(r) || 'Uncategorised'; g[k] = (g[k] || 0) + sgd(r); }); return Object.entries(g).sort((a, b) => b[1] - a[1]); };
    const bars = rows => { const max = Math.max(1, ...rows.map(r => Math.abs(r[1]))); return rows.map(([k, v]) => `<div style="margin:8px 0"><div class="row"><div class="grow small">${esc(k)}</div><div class="amt small">${money(v)}</div></div><div class="bar"><i style="width:${Math.max(2, Math.abs(v) / max * 100)}%"></i></div></div>`).join('') || '<p class="muted small">No receipts this month.</p>'; };
    const noSgd = rs.filter(r => r.currency !== 'SGD' && r.amount_sgd == null).length;
    return `<select onchange="App.setSummaryMonth(this.value)">${(months.length ? months : [m]).map(x => `<option value="${x}" ${x === m ? 'selected' : ''}>${monthLabel(x)}</option>`).join('')}</select>
      <div class="stat" style="margin-top:12px"><div><b>${rs.length}</b><span>receipts</span></div><div><b>${money(total).replace('.00', '')}</b><span>spent (SGD)</span></div><div><b>${rs.filter(r => !r.line_id).length}</b><span>not on statement</span></div></div>
      ${noSgd ? `<div class="notice">${noSgd} foreign-currency receipt${noSgd > 1 ? 's have' : ' has'} no SGD amount and ${noSgd > 1 ? 'are' : 'is'} left out of the totals.</div>` : ''}
      ${isAdmin() ? `<div class="card"><h3>By person</h3>${bars(group(r => personName(r.person_id)))}</div>` : ''}
      <div class="card"><h3>By category</h3>${bars(group(r => r.category))}</div>
      <div class="card"><h3>By card</h3>${bars(group(r => r.card_id ? cardLabel(byId('cards', r.card_id)) : 'Cash / unknown'))}</div>`;
  }

  // ---------- settings
  function viewSettings() {
    const ret = S.settings.retention_months || 3;
    const ps = L.purgeSelection(S, ret);
    const cloud = store.mode === 'cloud';
    const cfg = ls.get('cloud', null) || {};
    return `
      ${isAdmin() ? `<h2>People</h2><div class="list">${S.people.map(p => `<div class="item tap" onclick="App.editPerson('${p.id}')"><div class="grow">${esc(p.name)}<div class="muted small">${esc(p.email || (cloud ? 'no email yet' : ''))}</div></div>${p.role === 'admin' ? '<span class="pill acc">admin</span>' : ''}</div>`).join('')}</div>
      <button class="small" onclick="App.editPerson('')">＋ Add person</button>
      <h2>Cards</h2><p class="muted small">Add the main card and every supplementary card with its last 4 digits, so statement lines go to the right person.</p>
      <div class="list">${S.cards.map(c => `<div class="item tap" onclick="App.editCard('${c.id}')"><div class="grow">${esc(cardLabel(c))}<div class="muted small">${esc(personName(c.person_id))}${c.main ? ' · main card' : ' · supplementary'}</div></div></div>`).join('') || '<div class="item muted small">No cards yet.</div>'}</div>
      <button class="small" onclick="App.editCard('')">＋ Add card</button>

      <h2>Clear old data</h2><div class="card">
        <label>Keep reconciled receipts for</label>
        <div class="chips">${[1, 3, 6].map(n => `<button class="${ret === n ? 'on' : ''}" onclick="App.setRetention(${n})">${n} month${n > 1 ? 's' : ''}</button>`).join('')}</div>
        <p class="muted small">Counted from the statement date. Only <b>closed</b> statements are cleared. Unmatched receipts, unmatched charges and receipts marked “keep forever” are never cleared.</p>
        <p>Ready to clear now (statements dated on or before ${fmtDate(ps.cutoff)}): <b>${ps.receipts.length}</b> receipt${ps.receipts.length === 1 ? '' : 's'}, <b>${ps.lines.length}</b> statement line${ps.lines.length === 1 ? '' : 's'}, <b>${ps.statements.length}</b> statement${ps.statements.length === 1 ? '' : 's'}.${ps.keptCount ? ` ${ps.keptCount} unsettled line${ps.keptCount > 1 ? 's are' : ' is'} kept.` : ''}</p>
        <div class="row wrap"><button onclick="App.exportArchive(true)" ${ps.receipts.length + ps.lines.length ? '' : 'disabled'}>1. Download archive of these</button>
        <button class="danger" onclick="App.purge()" ${ps.receipts.length + ps.lines.length ? '' : 'disabled'}>2. Clear them</button></div>
        <p class="muted small">Clearing asks for the archive first. The archive is a ZIP with a CSV of every line and receipt plus the receipt files.</p></div>
      <button class="block" onclick="App.exportArchive(false)">Download full backup (everything)</button>` : ''}

      <h2>Storage</h2><div class="card">
        ${cloud ? `<p>Family cloud · signed in as <b>${esc(S.session && S.session.user.email)}</b></p><div class="row wrap"><button onclick="App.changePassword()">Change password</button><button onclick="App.signOut()">Sign out</button></div>`
          : `<p>Everything is saved <b>on this phone only</b>. To share between the 4 phones, connect the family cloud.</p>
            ${isAdmin() ? `<label>Cloud URL</label><input id="cl-url" value="${esc(cfg.url || '')}" placeholder="https://xxxx.supabase.co"><label>Publishable key</label><input id="cl-key" value="${esc(cfg.key || '')}">
            <p></p><button onclick="App.connectCloud()">Connect</button>` : ''}
            <p></p><button class="link" onclick="App.switchUser()">Switch person on this phone</button>`}
      </div>
      ${cloud && isAdmin() && ls.get('hasLocalData', false) ? `<div class="card"><h3>Copy this phone's data to the cloud</h3><p class="muted small">Uploads receipts and statements saved on this phone before the cloud was connected.</p><button onclick="App.migrateLocal()">Copy now</button></div>` : ''}
      <p class="muted small" style="margin-top:20px">Family Receipts v${APP_VERSION} · ${cloud ? 'cloud' : 'this phone'} mode</p>`;
  }
  function editPerson(id) {
    const p = id ? byId('people', id) : { id: '', name: '', role: 'member', email: '' };
    sheet(`<h3>${id ? 'Edit person' : 'Add person'}</h3><label>Name</label><input id="p-name" value="${esc(p.name)}">
      <label>Email (used to sign in on the cloud version)</label><input id="p-email" type="email" value="${esc(p.email || '')}">
      <label>Role</label><select id="p-role"><option value="member" ${p.role !== 'admin' ? 'selected' : ''}>Member · sees own receipts</option><option value="admin" ${p.role === 'admin' ? 'selected' : ''}>Admin · sees everything, does statements</option></select>
      <p></p><div class="row"><button class="grow" onclick="App.closeSheet()">Cancel</button><button class="primary grow" onclick="App.savePerson('${id}')">Save</button></div>`);
  }
  async function savePerson(id) {
    const p = id ? byId('people', id) : { id: uid() };
    Object.assign(p, { name: $('#p-name').value.trim() || 'Person', email: $('#p-email').value.trim().toLowerCase() || null, role: $('#p-role').value });
    if (!S.people.some(x => x.role === 'admin' && x.id !== p.id) && p.role !== 'admin') return toast('Keep at least one admin.');
    await store.put('people', p); if (!id) S.people.push(p); sheet(''); render();
  }
  function editCard(id) {
    const c = id ? byId('cards', id) : { id: '', name: '', last4: '', person_id: S.me.id, main: false };
    sheet(`<h3>${id ? 'Edit card' : 'Add card'}</h3>
      <div class="grid2"><div><label>Card name</label><input id="c-name" value="${esc(c.name || '')}" placeholder="e.g. DBS Altitude"></div><div><label>Last 4 digits</label><input id="c-last4" inputmode="numeric" maxlength="4" value="${esc(c.last4 || '')}"></div></div>
      <label>Card holder</label><select id="c-person">${S.people.map(p => `<option value="${p.id}" ${p.id === c.person_id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
      <label class="row" style="gap:8px;color:var(--ink)"><input type="checkbox" id="c-main" style="width:auto" ${c.main ? 'checked' : ''}> Main card (the statement is addressed to this card)</label>
      <p></p><div class="row">${id ? `<button class="danger" onclick="App.deleteCard('${id}')">Delete</button>` : ''}<button class="grow" onclick="App.closeSheet()">Cancel</button><button class="primary grow" onclick="App.saveCard('${id}')">Save</button></div>`);
  }
  async function saveCard(id) {
    const last4 = $('#c-last4').value.replace(/\D/g, '');
    if (last4.length !== 4) return toast('Enter the last 4 digits of the card.');
    const c = id ? byId('cards', id) : { id: uid() };
    Object.assign(c, { name: $('#c-name').value.trim(), last4, person_id: $('#c-person').value, main: $('#c-main').checked });
    await store.put('cards', c); if (!id) S.cards.push(c); sheet(''); render();
  }
  async function deleteCard(id) { if (!confirmInline('delc-' + id, 'Delete this card? Receipts keep their data but lose the card link.')) return; await store.del('cards', id); S.cards = S.cards.filter(c => c.id !== id); sheet(''); render(); }
  async function setRetention(n) { S.settings = { ...S.settings, id: 'main', retention_months: n }; await store.put('settings', S.settings); render(); }

  let lastArchiveAt = 0;
  async function exportArchive(onlyPurge) {
    toast('Preparing archive…');
    const sel = onlyPurge ? L.purgeSelection(S, S.settings.retention_months || 3) : { receipts: S.receipts, lines: S.lines, statements: S.statements };
    const stIds = new Set(sel.lines.map(l => l.statement_id));
    const zip = new JSZip(); const zipPromises = [];
    const csv = rows => rows.map(r => r.map(v => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(',')).join('\n');
    zip.file('statement_lines.csv', csv([['statement', 'statement_date', 'date', 'card_last4', 'person', 'description', 'amount_sgd', 'foreign', 'type', 'status', 'receipt_files'],
      ...sel.lines.map(l => { const s = byId('statements', l.statement_id) || {}; const c = S.cards.find(x => x.last4 === l.card_last4); const rs = linkedReceipts(l.id);
        return [s.label, s.statement_date, l.date, l.card_last4, c ? personName(c.person_id) : '', l.description, l.amount, l.fx_note, l.kind, rs.length ? 'matched' : l.status === 'no_receipt' ? 'no receipt needed' : 'open', rs.map(r => fileNameFor(r)).join(' ')]; })]));
    zip.file('receipts.csv', csv([['date', 'person', 'card', 'merchant', 'amount', 'currency', 'amount_sgd', 'category', 'note', 'matched_line', 'file'],
      ...sel.receipts.map(r => { const l = r.line_id ? byId('lines', r.line_id) : null; return [r.date, personName(r.person_id), cardLabel(byId('cards', r.card_id)), r.merchant, r.amount, r.currency, r.amount_sgd, r.category, r.note, l ? `${l.date} ${l.description} ${l.amount}` : '', fileNameFor(r)]; })]));
    for (const r of sel.receipts) if (r.file_key) { try { const b = await store.getFile(r.file_key); if (b) zip.file('receipts/' + fileNameFor(r), b); } catch (e) { console.warn(e); } }
    for (const s of S.statements.filter(s => onlyPurge ? stIds.has(s.id) : true)) stmtKeys(s).forEach((k, i, a) => zipPromises.push(store.getFile(k).then(b => { if (b) zip.file('statements/' + safeName(s.label) + '_' + s.statement_date + (a.length > 1 ? '_p' + (i + 1) : '') + '.' + k.split('.').pop(), b); }).catch(() => { })));
    await Promise.all(zipPromises);
    const blob = await zip.generateAsync({ type: 'blob' });
    download(blob, `family-receipts-${onlyPurge ? 'archive' : 'backup'}-${L.localToday()}.zip`);
    lastArchiveAt = Date.now();
  }
  function fileNameFor(r) { const ext = (r.file_key || '').split('.').pop() || 'jpg'; return `${r.date}_${safeName(personName(r.person_id))}_${safeName(r.merchant || 'receipt')}_${Number(r.amount).toFixed(2)}_${r.id.slice(0, 6)}.${ext}`; }
  async function purge() {
    if (Date.now() - lastArchiveAt > 30 * 60 * 1000) return toast('Download the archive first (step 1), then clear.', 4000);
    if (!confirmInline('purge', 'Clear the reconciled receipts and lines shown? This cannot be undone.')) return;
    const sel = L.purgeSelection(S, S.settings.retention_months || 3);
    for (const r of sel.receipts) if (r.file_key) await store.delFile(r.file_key).catch(() => { });
    await store.delMany('receipts', sel.receipts.map(r => r.id));
    await store.delMany('lines', sel.lines.map(l => l.id));
    for (const s of sel.statements) { for (const k of stmtKeys(s)) await store.delFile(k).catch(() => { }); await store.del('statements', s.id); }
    const rIds = new Set(sel.receipts.map(r => r.id)), lIds = new Set(sel.lines.map(l => l.id)), sIds = new Set(sel.statements.map(s => s.id));
    S.receipts = S.receipts.filter(r => !rIds.has(r.id)); S.lines = S.lines.filter(l => !lIds.has(l.id)); S.statements = S.statements.filter(s => !sIds.has(s.id));
    render(); toast(`Cleared ${sel.receipts.length} receipts and ${sel.lines.length} lines`);
  }

  // ---------- cloud connection
  async function connectCloud() {
    const url = $('#cl-url').value.trim(), key = $('#cl-key').value.trim();
    if (!/^https:\/\//.test(url) || !key) return toast('Enter the cloud URL and key.');
    ls.set('cloud', { url, key }); ls.set('hasLocalData', S.receipts.length + S.statements.length > 0);
    location.reload();
  }
  async function signIn(isUp) {
    const email = $('#si-email').value.trim(), password = $('#si-pass').value;
    if (!email || password.length < 8) { $('#si-msg').textContent = 'Enter your email and a password of at least 8 characters.'; return; }
    const fn = isUp ? store.sb.auth.signUp({ email, password }) : store.sb.auth.signInWithPassword({ email, password });
    const { data, error } = await fn;
    if (error) { $('#si-msg').textContent = /invalid login/i.test(error.message) ? 'Email or password is wrong. Check for typos, or tap “Forgot password?” below to set a new one.' : error.message; return; }
    if (isUp && !data.session) { $('#si-msg').textContent = 'Done. Open the confirmation email from Supabase and tap its link, then come back to this app and tap “Sign in” with the same email and password.'; return; }
    S.session = data.session; await loadAll(); render();
  }
  async function forgotPassword() {
    const email = $('#si-email').value.trim();
    if (!email) { $('#si-msg').textContent = 'Type your email above first, then tap “Forgot password?”.'; return; }
    const { error } = await store.sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
    $('#si-msg').textContent = error ? error.message : 'Check your email for a reset link. It opens this app in Safari, where you set a new password. Then come back here and sign in.';
  }
  async function setNewPassword() {
    const password = $('#np-pass').value;
    if (password.length < 8) { $('#si-msg').textContent = 'Use at least 8 characters.'; return; }
    const { error } = await store.sb.auth.updateUser({ password });
    if (error) { $('#si-msg').textContent = error.message; return; }
    S.recovery = false; sheet(''); toast('Password saved'); await loadAll(); render();
  }
  async function claimAdmin() {
    const { error } = await store.sb.rpc('claim_admin', { p_name: $('#su-name').value.trim() || 'Admin' });
    if (error) return toast(error.message, 5000);
    await loadAll(); render();
  }
  async function migrateLocal() {
    const local = new LocalStore(); await local.init();
    const data = {}; for (const t of TABLES) data[t] = await local.all(t);
    const idMap = {}; // local people -> cloud people by name
    for (const p of data.people) { const c = S.people.find(x => x.name.toLowerCase() === p.name.toLowerCase()); idMap[p.id] = c ? c.id : p.id; if (!c) { await store.put('people', { ...p, role: p.role === 'admin' ? 'member' : p.role }); } }
    const fix = o => ({ ...o, person_id: o.person_id ? idMap[o.person_id] || o.person_id : o.person_id, created_by: o.created_by ? idMap[o.created_by] || o.created_by : o.created_by });
    await store.putMany('cards', data.cards.map(fix));
    await store.putMany('statements', data.statements);
    await store.putMany('lines', data.lines);
    for (const r of data.receipts) { const nr = fix(r); if (r.file_key) { const b = await local.getFile(r.file_key); nr.file_key = `receipts/${nr.person_id}/${r.id}.${r.file_key.split('.').pop()}`; if (b) await store.putFile(nr.file_key, b); } await store.put('receipts', nr); }
    for (const s of data.statements) if (s.file_key) { const b = await local.getFile(s.file_key); if (b) await store.putFile(s.file_key, b); }
    ls.set('hasLocalData', false); await loadAll(); render(); toast('Copied to the cloud');
  }

  // ---------- public actions
  window.App = {
    go(tab) { S.tab = tab; S.view = null; draft = null; render(); window.scrollTo(0, 0); },
    back() { draft = null; rQueue = []; rTotal = 0; S.view = null; sheet(''); render(); },
    skipReceipt() { draft = null; S.view = null; if (!nextInQueue()) render(); },
    closeSheet() { sheet(''); },
    setFilter(k, v) { S.filter[k] = v; render(); },
    pickReceiptFile() { $('#rc-file').click(); },
    onReceiptFile, saveReceipt, deleteReceipt,
    openReceipt(id) { sheet(''); S.view = { type: 'receipt', id }; render(); window.scrollTo(0, 0); },
    toggleSgd() { $('#sgd-wrap').classList.toggle('hidden', $('#f-currency').value === 'SGD'); },
    personChanged(pid) { const c = S.cards.find(c => c.person_id === pid); if (c) $('#f-card').value = c.id; },
    startImport, onStatementFile, addStatementPhotos, removeStatementPhoto, readStatementPhotos, onStatementPaste, editRow, addRow, setDefaultLast4, saveStatement,
    unlockStatement() { readPdfStatement($('#st-pass').value); },
    openStatement, stmtCard(l4) { S.view.card = l4; render(); },
    pickReceiptFor, doManualMatch, waive: id => setLineStatus(id, 'no_receipt'), unwaive: id => setLineStatus(id, 'open'),
    unmatchLine, unmatch, confirmMatch, closeStatement, deleteStatement, viewStatementFile,
    async rematch(id) { const n = await runMatch(id); render(); toast(n ? `${n} more matched` : 'No new matches found'); },
    setSummaryMonth(m) { S.summaryMonth = m; render(); },
    editPerson, savePerson, editCard, saveCard, deleteCard, setRetention, exportArchive, purge,
    connectCloud, signIn: () => signIn(false), signUp: () => signIn(true), forgotPassword, setNewPassword,
    changePassword() { sheet(`<h3>Change password</h3><label>New password (at least 8 characters)</label><input id="np-pass" type="password" autocomplete="new-password"><p class="muted small" id="si-msg"></p><div class="row"><button class="grow" onclick="App.closeSheet()">Cancel</button><button class="primary grow" onclick="App.setNewPassword()">Save</button></div>`); }, claimAdmin, migrateLocal,
    async signOut() { if (store.mode === 'cloud') { await store.sb.auth.signOut(); S.session = null; } render(); },
    switchUser() { ls.set('me', null); S.me = null; render(); },
    pickMe(id) { ls.set('me', id); S.me = byId('people', id); S.filter.person = 'mine'; render(); },
    async setupLocal() {
      const names = $('#su-people').value.split('\n').map(s => s.trim()).filter(Boolean);
      if (!names.length) return toast('Add at least one name.');
      const ppl = names.map((n, i) => ({ id: uid(), name: n, role: i === 0 ? 'admin' : 'member', email: null }));
      await store.putMany('people', ppl); await store.put('settings', S.settings); S.people = ppl; render();
    },
    _state: S, _logic: L
  };
  window.$ = $;

  // ---------- self-update: if a newer version is published, clear the cached copy and reload once.
  async function checkForUpdate() {
    try {
      const r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' }); if (!r.ok) return;
      const { v } = await r.json();
      if (!v || v === APP_VERSION) return;
      let tried = null; try { tried = sessionStorage.getItem('fr.updTo'); } catch (e) { }
      if (tried === v) return; // already tried once this session; avoid a reload loop
      try { sessionStorage.setItem('fr.updTo', v); } catch (e) { }
      if (draft || (S.view && S.view.type === 'import')) { toast('A new version is ready. It loads next time you open the app.', 4000); return; }
      if (window.caches) for (const k of await caches.keys()) await caches.delete(k);
      const reg = navigator.serviceWorker && await navigator.serviceWorker.getRegistration(); if (reg) await reg.update().catch(() => { });
      location.reload();
    } catch (e) { }
  }

  // ---------- boot
  (async function boot() {
    const cfg = (window.FAM_CONFIG && window.FAM_CONFIG.supabaseUrl) ? { url: window.FAM_CONFIG.supabaseUrl, key: window.FAM_CONFIG.supabaseKey } : ls.get('cloud', null);
    try {
      if (cfg && cfg.url && window.supabase) {
        store = new CloudStore(cfg.url, cfg.key); await store.init();
        const { data } = await store.sb.auth.getSession(); S.session = data.session;
        if (/type=recovery/.test(location.hash)) S.recovery = true;
        store.sb.auth.onAuthStateChange((e, session) => { S.session = session; if (e === 'PASSWORD_RECOVERY') { S.recovery = true; render(); } });
        if (S.session) await loadAll();
      } else { store = new LocalStore(); await store.init(); await loadAll(); }
    } catch (e) { console.error(e); $('#main').innerHTML = `<div class="notice bad">Could not start: ${esc(e.message)}</div>`; return; }
    render();
    if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => { });
    checkForUpdate(); document.addEventListener('visibilitychange', () => { if (!document.hidden) checkForUpdate(); });
  })();
})();
