const L = require('../logic.js');
const assert = require('assert');
const text = `DBS CARDS
STATEMENT DATE: 05 Nov 2026   CREDIT LIMIT 20,000.00
CARD NO.: 4119 1100 2233 4455  COLIN LEE  (MAIN)
PREVIOUS BALANCE 1,234.56
08 OCT PAYMENT - THANK YOU 1,234.56 CR
10 OCT NTUC FAIRPRICE SINGAPORE SG 86.40
12 OCT GRAB* A-12345 SINGAPORE 23.10
15 OCT AMAZON.COM SEATTLE US 64.88
USD 47.50
20 OCT ZARA ION ORCHARD 120.00 CR
SUB-TOTAL 50.00
CARD NO.: XXXX XXXX XXXX 9876 SUELI TAN (SUPPLEMENTARY)
11 OCT 12 OCT GUARDIAN HEALTH 32.50
30 OCT SHENG SIONG SUPERMARKET 1,045.20
03 NOV ANNUAL FEE 196.20
TOTAL AMOUNT DUE 2,000.00`;
const r = L.parseStatementLines(text.split('\n'));
console.log(r.statementDate, r.rows);
assert.equal(r.statementDate, '2026-11-05');
assert.equal(r.rows.length, 8);
assert.equal(r.rows[0].kind, 'payment');
assert.equal(r.rows[1].card_last4, '4455');
assert.equal(r.rows[3].fx_note, 'USD 47.50');
assert.equal(r.rows[4].amount, -120); assert.equal(r.rows[4].kind, 'credit');
assert.equal(r.rows[5].card_last4, '9876'); assert.equal(r.rows[5].date, '2026-10-11');
assert.equal(r.rows[6].amount, 1045.2);
assert.equal(r.rows[7].kind, 'fee');
assert.equal(L.parseDateToken('28 DEC', '2027-01-05'), '2026-12-28');

const g = L.guessReceipt(`NTUC FairPrice\nHougang Mall\n12/10/2026 14:22\nSUBTOTAL 80.00\nGST 9% 7.20\nTOTAL 86.40\nVISA 86.40\nCHANGE 0.00`);
console.log(g); assert.equal(g.amount, 86.4); assert.equal(g.date, '2026-10-12'); assert.equal(g.merchant, 'NTUC FairPrice');

const ctx = { cardLast4: { c1: '4455', c2: '9876' } };
const lines = r.rows.map((x, i) => ({ ...x, id: 'l' + i, statement_id: 's' }));
const receipts = [
  { id: 'r1', card_id: 'c1', date: '2026-10-10', amount: 86.40, currency: 'SGD', merchant: 'NTUC FairPrice' },
  { id: 'r2', card_id: 'c1', date: '2026-10-12', amount: 20.10, currency: 'SGD', merchant: 'Grab' }, // + tip
  { id: 'r3', card_id: 'c1', date: '2026-10-14', amount: 47.50, currency: 'USD', merchant: 'Amazon' },
  { id: 'r4', card_id: 'c2', date: '2026-10-11', amount: 32.50, currency: 'SGD', merchant: 'Guardian' },
  { id: 'r5', card_id: 'c2', date: '2026-10-30', amount: 545.20, currency: 'SGD', merchant: 'Sheng Siong' },
  { id: 'r6', card_id: 'c2', date: '2026-10-30', amount: 500.00, currency: 'SGD', merchant: 'Sheng Siong' },
  { id: 'r7', card_id: 'c1', date: '2026-10-20', amount: -120, currency: 'SGD', merchant: 'Zara refund' },
  { id: 'r8', card_id: 'c1', date: '2026-10-11', amount: 32.50, currency: 'SGD', merchant: 'Guardian' }, // wrong card: must not match l5
  { id: 'r9', card_id: 'c2', date: '2026-09-01', amount: 15, currency: 'SGD', merchant: 'Old' },
];
receipts.forEach(x => { x.amount_sgd = x.currency === 'SGD' ? x.amount : null; });
const m = L.autoMatch(lines, receipts, ctx);
console.log(m);
const byLine = Object.fromEntries(m.map(x => [x.line_id, x.receipt_ids.join('+')]));
assert.equal(byLine.l1, 'r1'); assert.equal(byLine.l2, 'r2'); assert.equal(byLine.l3, 'r3'); assert.equal(byLine.l4, 'r7');
assert.equal(byLine.l5, 'r4'); assert.equal(byLine.l6, 'r5+r6'); assert.ok(!byLine.l0 && !byLine.l7);
assert.ok(!Object.values(byLine).some(v => v.includes('r8')));

const st = { statements: [{ id: 's', status: 'closed', statement_date: '2026-11-05' }], lines: lines.map(l => l.id === 'l7' ? { ...l, status: 'open', kind: 'charge' } : l), receipts: receipts.map(x => ({ ...x, line_id: byLine && Object.keys(byLine).find(k => byLine[k].split('+').includes(x.id)) || null })) };
const p = L.purgeSelection(st, 1, '2026-12-10');
console.log(p.lines.length, p.receipts.length, p.statements.length, p.keptCount);
assert.equal(p.statements.length, 0); assert.equal(p.keptCount, 1);
assert.equal(L.purgeSelection(st, 3, '2026-12-10').lines.length, 0);
const csv = L.parseStatementCsv('Transaction Date,Description,Amount (SGD),Card\n10/10/2026,NTUC,86.40,4119 xxxx xxxx 4455\n11/10/2026,"PAYMENT, THANK YOU",-100.00,4455\n', '2026-11-05');
console.log(csv.rows); assert.equal(csv.rows.length, 2); assert.equal(csv.rows[0].card_last4, '4455'); assert.equal(csv.rows[1].kind, 'payment');
console.log('ALL OK');
