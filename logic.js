// Pure logic: date handling, statement parsing, receipt text guessing, matching, purge selection.
// No DOM here, so it can be tested in Node.
(function (root) {
  'use strict';
  const MONTHS = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
  const MON = '(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|SEPT|OCT|NOV|DEC)[A-Z]*';
  const FX = ['USD','EUR','GBP','JPY','MYR','AUD','THB','IDR','HKD','CNY','RMB','KRW','TWD','NZD','CHF','CAD','INR','PHP','VND'];

  const pad = n => String(n).padStart(2, '0');
  const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
  function localToday() { const d = new Date(); return iso(d.getFullYear(), d.getMonth() + 1, d.getDate()); }
  function addDays(isoDate, n) { const d = new Date(isoDate + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
  function addMonths(isoDate, n) {
    const [y, m, d] = isoDate.split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1 + n, 1));
    const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
    return iso(t.getUTCFullYear(), t.getUTCMonth() + 1, Math.min(d, last));
  }
  function dayDiff(a, b) { return Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 86400000); }
  function validDate(y, m, d) { return m >= 1 && m <= 12 && d >= 1 && d <= 31 && y > 1990 && y < 2100; }
  function monIdx(s) { return MONTHS.indexOf(String(s).slice(0, 3).toUpperCase()) + 1; }

  // Parse a statement date token like "12 NOV", "12NOV", "12/11", "12 Nov 2026", "12/11/26".
  // Singapore banks print day before month. Year is inferred from the statement date when missing.
  function parseDateToken(tok, refISO) {
    if (!tok) return null;
    const t = tok.trim().toUpperCase();
    const ref = refISO || localToday();
    const [ry, rm] = ref.split('-').map(Number);
    let d, m, y;
    let x = t.match(new RegExp(`^(\\d{1,2})\\s?(${MON})[\\s,]*(\\d{2,4})?$`));
    if (x) { d = +x[1]; m = monIdx(x[2]); y = x[3] ? +x[3] : null; }
    else if ((x = t.match(/^(\d{1,2})[\/.-](\d{1,2})(?:[\/.-](\d{2,4}))?$/))) { d = +x[1]; m = +x[2]; y = x[3] ? +x[3] : null; }
    else if ((x = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) { y = +x[1]; m = +x[2]; d = +x[3]; }
    else if ((x = t.match(new RegExp(`^(${MON})\\s?(\\d{1,2}),?\\s?(\\d{4})?$`)))) { m = monIdx(x[1]); d = +x[2]; y = x[3] ? +x[3] : null; }
    else return null;
    if (y !== null && y < 100) y += 2000;
    if (y === null) { y = ry; if (m > rm) y -= 1; }
    if (!validDate(y, m, d)) return null;
    return iso(y, m, d);
  }

  function parseAmount(s) {
    if (s == null) return NaN;
    const t = String(s).trim();
    const neg = /^\(.*\)$/.test(t) || /^-/.test(t) || /-$/.test(t) || /CR$/i.test(t);
    const n = parseFloat(t.replace(/[^\d.]/g, ''));
    return isNaN(n) ? NaN : (neg ? -n : n);
  }

  const DATE = `(\\d{1,2}\\s?${MON}(?:\\s?\\d{4})?|\\d{1,2}[\\/.-]\\d{1,2}(?:[\\/.-]\\d{2,4})?)`;
  const AMT = '(\\(?-?(?:S?\\$\\s?)?\\d{1,3}(?:,\\d{3})*\\.\\d{2}\\)?)\\s*(CR|DR|-)?';
  const TXN = new RegExp(`^${DATE}\\s+(?:${DATE}\\s+)?(.+?)\\s+${AMT}$`, 'i');
  const SKIP = /(PREVIOUS\s+(STATEMENT\s+)?BALANCE|BALANCE\s+(B\/F|BROUGHT|FROM)|SUB[- ]?TOTAL|^TOTAL\b|\bTOTAL\s+(AMOUNT|DUE|BALANCE|FOR)|NEW\s+BALANCE|MINIMUM\s+(PAYMENT|AMOUNT)|CLOSING\s+BALANCE|CREDIT\s+LIMIT)/i;
  const PAYMENT = /(PAYMENT\s*(-|–)?\s*THANK|THANK\s*YOU|^PAYMENT\b|GIRO\s+PAYMENT|PAYMENT\s+RECEIVED|BILL\s+PAYMENT|PAYMENT\s+VIA|AXS\s+PAYMENT|FAST\s+PAYMENT|PAYNOW\s+PAYMENT|INTERNET\s+PAYMENT)/i;
  const FEE = /(ANNUAL\s+FEE|LATE\s+(PAYMENT\s+)?(FEE|CHARGE)|FINANCE\s+CHARGE|INTEREST\s+CHARGE|^INTEREST\b|SERVICE\s+FEE|CONVERSION\s+FEE|FOREIGN\s+TRANSACTION\s+FEE|ADMIN(ISTRATIVE)?\s+FEE|CASH\s+ADVANCE\s+FEE|OVERLIMIT)/i;
  const CARDHDR = /(?:\d{4}|[X*•]{4})[\s-]?(?:\d{2,4}|[X*•]{2,4})[\s-]?(?:\d{2,4}|[X*•]{2,4})[\s-]?(\d{4})\b/;
  const CARDHDR2 = /(?:ENDING(?:\s+WITH|\s+IN)?|CARD\s*(?:NO|NUMBER)\.?\s*:?|SUPP(?:LEMENTARY)?\s+CARD[^0-9]*)\s*[X*•\d\s-]*?(\d{4})\b/i;
  const STMTDATE = new RegExp(`STATEMENT\\s+DATE\\s*:?\\s*(\\d{1,2}\\s?${MON}\\s?,?\\s?\\d{4}|\\d{1,2}[\\/.-]\\d{1,2}[\\/.-]\\d{2,4}|${MON}\\s\\d{1,2},?\\s\\d{4})`, 'i');
  const FXLINE = new RegExp(`^(?:FOREIGN\\s+(?:CURRENCY|AMOUNT|CCY)\\s*:?\\s*)?(${FX.join('|')})\\s*([\\d,]+\\.\\d{2})$`, 'i');

  function findStatementDate(lines) {
    for (const l of lines) { const m = l.match(STMTDATE); if (m) { const d = parseDateToken(m[1].replace(/,/g, ' ').replace(/\s+/g, ' ')); if (d) return d; } }
    return null;
  }

  // lines: array of text lines (one visual row each). Returns {statementDate, rows:[{date, postDate, description, amount, card_last4, kind, fx_note}]}
  function parseStatementLines(lines, fallbackDate) {
    const clean = lines.map(l => String(l).replace(/\s+/g, ' ').trim()).filter(Boolean);
    const statementDate = findStatementDate(clean) || fallbackDate || localToday();
    const rows = [];
    let card = '';
    for (const l of clean) {
      const m = l.match(TXN);
      if (m) {
        const desc = m[3].trim();
        if (SKIP.test(desc)) continue;
        const date = parseDateToken(m[1], statementDate);
        if (!date) continue;
        let amount = parseAmount(m[4]);
        if (isNaN(amount)) continue;
        if (m[5] && /CR|-/i.test(m[5])) amount = -Math.abs(amount);
        let kind = 'charge';
        if (PAYMENT.test(desc)) kind = 'payment';
        else if (FEE.test(desc)) kind = 'fee';
        else if (amount < 0) kind = 'credit';
        rows.push({ date, postDate: m[2] ? parseDateToken(m[2], statementDate) : null, description: desc, amount: Math.round(amount * 100) / 100, card_last4: card, kind, fx_note: '' });
        continue;
      }
      const fx = l.match(FXLINE);
      if (fx && rows.length && !rows[rows.length - 1].fx_note) { rows[rows.length - 1].fx_note = `${fx[1].toUpperCase()} ${fx[2]}`; continue; }
      const h = l.match(CARDHDR) || l.match(CARDHDR2);
      if (h && !/\.\d{2}\b/.test(l.replace(h[0], ''))) card = h[1];
    }
    return { statementDate, rows };
  }

  // CSV statements (e.g. bank downloads). Looks for date, description and amount (or debit/credit) columns.
  function parseCsv(text) {
    const out = []; let row = [], cur = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
      else if (c === '"') q = true;
      else if (c === ',') { row.push(cur); cur = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); out.push(row); row = []; cur = ''; }
      else cur += c;
    }
    if (cur || row.length) { row.push(cur); out.push(row); }
    return out.filter(r => r.some(x => x.trim()));
  }
  function parseStatementCsv(text, fallbackDate) {
    const rows = parseCsv(text);
    let hi = rows.findIndex(r => r.some(c => /date/i.test(c)) && r.some(c => /desc|detail|merchant|particular|transaction/i.test(c)));
    if (hi < 0) return parseStatementLines(rows.map(r => r.join(' ')), fallbackDate);
    const H = rows[hi].map(c => c.trim().toLowerCase());
    const col = re => H.findIndex(h => re.test(h));
    const cDate = col(/^(transaction\s*)?date|trans.*date/), cDesc = col(/desc|detail|merchant|particular|transaction(?!.*date)/);
    const cAmt = col(/^amount|amount\s*\(sgd\)|sgd\s*amount/), cDr = col(/debit|withdraw/), cCr = col(/credit|deposit/);
    const cCard = col(/card/);
    const sd = fallbackDate || localToday();
    const res = [];
    for (const r of rows.slice(hi + 1)) {
      const date = parseDateToken((r[cDate] || '').replace(/\s+/g, ' '), sd) || parseDateToken((r[cDate] || '').split(' ')[0], sd);
      if (!date) continue;
      let amount;
      if (cAmt >= 0) amount = parseAmount(r[cAmt]);
      else { const dr = parseAmount(r[cDr]), cr = parseAmount(r[cCr]); amount = !isNaN(dr) && dr ? Math.abs(dr) : (!isNaN(cr) ? -Math.abs(cr) : NaN); }
      if (isNaN(amount)) continue;
      const description = (r[cDesc] || '').trim();
      if (SKIP.test(description)) continue;
      const last4 = cCard >= 0 ? ((r[cCard] || '').match(/(\d{4})\s*$/) || [])[1] || '' : '';
      let kind = PAYMENT.test(description) ? 'payment' : FEE.test(description) ? 'fee' : amount < 0 ? 'credit' : 'charge';
      res.push({ date, postDate: null, description, amount: Math.round(amount * 100) / 100, card_last4: last4, kind, fx_note: '' });
    }
    return { statementDate: sd, rows: res };
  }

  // Guess total, date, merchant and currency from receipt text (OCR or PDF text).
  function guessReceipt(text) {
    const lines = String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const amtRe = /(?:S?\$|SGD|USD|EUR|MYR|RM)?\s?(\d{1,3}(?:,\d{3})*\.\d{2}|\d+\.\d{2})\b/g;
    const amountsIn = l => [...l.matchAll(amtRe)].map(m => parseFloat(m[1].replace(/,/g, ''))).filter(n => n > 0 && n < 100000);
    let amount = null, best = -1;
    lines.forEach((l, i) => {
      if (/SUB\s*-?\s*TOTAL|TOTAL\s+(QTY|ITEMS?|SAVINGS?|DISCOUNT)|GST\s+\d|CHANGE\b|CASH\s+TENDERED|ROUNDING/i.test(l)) return;
      let w = 0;
      if (/GRAND\s*TOTAL|AMOUNT\s*(DUE|PAYABLE|PAID)|TOTAL\s*(DUE|PAYABLE|AMOUNT|SGD|\(SGD\))|NETT?\s*TOTAL|BALANCE\s*DUE|TOTAL\s*CHARGED|AMOUNT\s*CHARGED/i.test(l)) w = 3;
      else if (/\bTOTAL\b/i.test(l)) w = 2;
      else if (/VISA|MASTER|AMEX|CARD|CREDIT/i.test(l)) w = 1;
      if (!w) return;
      let a = amountsIn(l);
      if (!a.length && lines[i + 1]) a = amountsIn(lines[i + 1]);
      if (!a.length) return;
      const v = a[a.length - 1];
      if (w > best || (w === best && v > amount)) { best = w; amount = v; }
    });
    if (amount === null) { const all = lines.flatMap(amountsIn); if (all.length) amount = Math.max(...all); }

    let date = null;
    const today = localToday();
    for (const l of lines) {
      let m;
      if ((m = l.match(/\b(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})\b/))) { if (validDate(+m[1], +m[2], +m[3])) { date = iso(+m[1], +m[2], +m[3]); break; } }
      if ((m = l.match(/\b(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{2,4})\b/))) { let y = +m[3]; if (y < 100) y += 2000; if (validDate(y, +m[2], +m[1])) { date = iso(y, +m[2], +m[1]); break; } }
      if ((m = l.match(new RegExp(`\\b(\\d{1,2})[\\s-]?(${MON})[\\s,-]*(\\d{2,4})\\b`, 'i')))) { let y = +m[3]; if (y < 100) y += 2000; const mm = monIdx(m[2]); if (validDate(y, mm, +m[1])) { date = iso(y, mm, +m[1]); break; } }
      if ((m = l.match(new RegExp(`\\b(${MON})\\s(\\d{1,2}),?\\s(\\d{4})\\b`, 'i')))) { const mm = monIdx(m[1]); if (validDate(+m[3], mm, +m[2])) { date = iso(+m[3], mm, +m[2]); break; } }
    }
    if (date && date > addDays(today, 1)) date = null;

    let currency = 'SGD';
    const cm = String(text).match(new RegExp(`\\b(${FX.join('|')}|RM)\\b`));
    if (cm && !/\bSGD\b|S\$/.test(text)) currency = cm[1] === 'RM' ? 'MYR' : cm[1];
    const merchant = (lines.find(l => /[A-Za-z]{3,}/.test(l) && !/receipt|invoice|tax|welcome|thank/i.test(l)) || '').replace(/[^\w&'.\- ]/g, '').slice(0, 40).trim();
    return { amount, date, merchant, currency };
  }

  // ---------- matching
  const STOP = new Set(['SGP','SINGAPORE','PTE','LTD','THE','COM','WWW','SG','SIN','PL','INC','LLC','CO','AND','BRANCH','STORE','SHOP','OUTLET','SDN','BHD','PAYPAL']);
  const toks = s => String(s || '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).filter(w => w.length >= 3 && !STOP.has(w));
  function nameSim(a, b) {
    const A = toks(a), B = toks(b);
    if (!A.length || !B.length) return 0;
    let hit = 0;
    for (const x of A) if (B.some(y => y.startsWith(x.slice(0, 4)) || x.startsWith(y.slice(0, 4)))) hit++;
    return hit / A.length;
  }

  // Rough SGD per unit, only used when a foreign receipt has no SGD amount and the statement shows no foreign amount.
  // [Guess] values as of late 2026; tolerance is wide (8%) so small drift does not matter.
  const APPROX_SGD = { USD: 1.30, EUR: 1.50, GBP: 1.72, JPY: 0.0088, MYR: 0.30, AUD: 0.86, THB: 0.039, IDR: 0.000082, HKD: 0.167, CNY: 0.18, RMB: 0.18, KRW: 0.00095, TWD: 0.041, NZD: 0.78, CHF: 1.6, CAD: 0.94, INR: 0.0155, PHP: 0.023, VND: 0.000051 };
  // ctx: {cardLast4: id -> last4}. Returns 0..1 (0 = impossible).
  function scorePair(line, r, ctx) {
    let lAmt = Number(line.amount), rAmt = Number(r.amount_sgd != null && r.amount_sgd !== '' ? r.amount_sgd : r.amount);
    let fxMode = '';
    if (r.currency && r.currency !== 'SGD' && !(Number(r.amount_sgd) > 0)) {
      const fx = String(line.fx_note || '').match(/^([A-Z]{3})\s*([\d,.]+)/);
      if (fx && fx[1] === r.currency) { lAmt = Math.sign(lAmt) * parseFloat(fx[2].replace(/,/g, '')); fxMode = 'exact'; }
      else if (APPROX_SGD[r.currency]) { rAmt = rAmt * APPROX_SGD[r.currency]; fxMode = 'approx'; }
      else return 0;
    }
    if (!lAmt || !rAmt || Math.sign(lAmt) !== Math.sign(rAmt)) return 0;
    const rl4 = r.card_id ? (ctx.cardLast4[r.card_id] || '') : '';
    let cardFactor = 1;
    if (line.card_last4 && rl4) { if (line.card_last4 !== rl4) return 0; }
    else cardFactor = 0.92;
    const foreign = !!fxMode || !!line.fx_note;
    const a = Math.abs(lAmt), b = Math.abs(rAmt), diff = Math.abs(a - b) / a;
    let amountScore = 0;
    if (Math.abs(a - b) < 0.011) amountScore = fxMode === 'approx' ? 0.8 : 1;
    else if (fxMode === 'approx' && diff <= 0.08) amountScore = 0.75 - diff * 3;
    else if (foreign && diff <= 0.03) amountScore = 0.8 - diff * 3;
    else if (diff <= 0.02) amountScore = 0.7;
    else if (a > b && diff <= 0.2) amountScore = 0.4;   // tip or service charge added after the receipt
    if (!amountScore) return 0;
    const days = Math.abs(dayDiff(line.date, r.date));
    const maxDays = foreign ? 14 : 10;
    if (days > maxDays) return 0;
    const dateScore = days === 0 ? 1 : days <= 3 ? 0.85 : days <= 7 ? 0.5 : 0.25;
    const ns = nameSim(r.merchant, line.description);
    return Math.round((0.6 * amountScore + 0.25 * dateScore + 0.15 * ns) * cardFactor * 1000) / 1000;
  }

  const THRESHOLD = 0.6;
  // Returns [{line_id, receipt_ids:[...], score, type:'auto'|'auto-split', unsure:boolean}]
  function autoMatch(lines, receipts, ctx) {
    const openLines = lines.filter(l => (l.kind === 'charge' || l.kind === 'credit') && l.status !== 'no_receipt');
    const pairs = [];
    for (const l of openLines) for (const r of receipts) { const s = scorePair(l, r, ctx); if (s >= THRESHOLD) pairs.push({ l, r, s }); }
    pairs.sort((x, y) => y.s - x.s);
    const usedL = new Set(), usedR = new Set(), out = [];
    for (const p of pairs) {
      if (usedL.has(p.l.id) || usedR.has(p.r.id)) continue;
      const rivals = pairs.filter(q => q !== p && !usedR.has(q.r.id) && !usedL.has(q.l.id) && ((q.l.id === p.l.id) || (q.r.id === p.r.id)) && q.s >= p.s - 0.05);
      usedL.add(p.l.id); usedR.add(p.r.id);
      out.push({ line_id: p.l.id, receipt_ids: [p.r.id], score: p.s, type: 'auto', unsure: rivals.length > 0 || p.s < 0.75 });
    }
    // split charges: two receipts adding up to one card line (e.g. one bill paid as two receipts, or a deposit + balance)
    const restL = openLines.filter(l => !usedL.has(l.id));
    const restR = receipts.filter(r => !usedR.has(r.id));
    for (const l of restL) {
      const cands = restR.filter(r => !usedR.has(r.id) && Math.sign(r.amount) === Math.sign(l.amount) && Math.abs(dayDiff(l.date, r.date)) <= 5 &&
        (!l.card_last4 || !r.card_id || ctx.cardLast4[r.card_id] === l.card_last4));
      outer: for (let i = 0; i < cands.length; i++) for (let j = i + 1; j < cands.length; j++) {
        const sum = Number(cands[i].amount_sgd || cands[i].amount) + Number(cands[j].amount_sgd || cands[j].amount);
        if (Math.abs(sum - l.amount) < 0.011) {
          usedR.add(cands[i].id); usedR.add(cands[j].id); usedL.add(l.id);
          out.push({ line_id: l.id, receipt_ids: [cands[i].id, cands[j].id], score: 0.7, type: 'auto-split', unsure: true });
          break outer;
        }
      }
    }
    return out;
  }

  // Which records may be purged. Only statements that are closed and older than the retention period;
  // only lines that are settled (matched, no receipt needed, payments/fees) and the receipts tied to them.
  function purgeSelection(state, retentionMonths, today) {
    const cutoff = addMonths(today || localToday(), -retentionMonths);
    const stmts = state.statements.filter(s => s.status === 'closed' && s.statement_date && s.statement_date <= cutoff);
    const sIds = new Set(stmts.map(s => s.id));
    const recByLine = {};
    for (const r of state.receipts) if (r.line_id) (recByLine[r.line_id] = recByLine[r.line_id] || []).push(r);
    const lines = state.lines.filter(l => sIds.has(l.statement_id) && (recByLine[l.id] || l.status === 'no_receipt' || l.kind === 'payment' || l.kind === 'fee'));
    const lineIds = new Set(lines.map(l => l.id));
    const receipts = state.receipts.filter(r => r.line_id && lineIds.has(r.line_id) && !r.keep);
    const keptLines = new Set(state.receipts.filter(r => r.keep && r.line_id).map(r => r.line_id));
    const finalLines = lines.filter(l => !keptLines.has(l.id));
    const finalIds = new Set(finalLines.map(l => l.id));
    const statements = stmts.filter(s => state.lines.filter(l => l.statement_id === s.id).every(l => finalIds.has(l.id)));
    const keptCount = state.lines.filter(l => sIds.has(l.statement_id) && !finalIds.has(l.id)).length;
    return { cutoff, statements, lines: finalLines, receipts, keptCount };
  }

  async function sha256(buf) {
    const h = await crypto.subtle.digest('SHA-256', buf);
    return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
  }

  const api = { parseDateToken, parseAmount, parseStatementLines, parseStatementCsv, parseCsv, guessReceipt, nameSim, scorePair, autoMatch, purgeSelection, addMonths, addDays, dayDiff, localToday, sha256, FX, THRESHOLD };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Logic = api;
})(typeof window !== 'undefined' ? window : globalThis);
