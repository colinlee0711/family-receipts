# Family Receipts (v0.1)

Home-screen web app for SueLi, Colin, Cherelle and Cayla: snap or upload receipts, import the monthly credit card statement, tally each line against receipts per card, clear old reconciled data after 1, 3 or 6 months.

## Files
- `index.html`, `app.js` (screens), `logic.js` (statement parsing, receipt reading, matching, purge rules), `sw.js` + `manifest.webmanifest` (home-screen app), `vendor/` (PDF reader, cloud client, ZIP), `config.js` (cloud URL and key).
- `supabase/schema.sql`: tables, privacy rules, private file bucket.
- `test/`: `node test/logic.test.js` (parsing and matching), `node test/e2e.js` (iPhone-sized run through the app; needs `python3 -m http.server 8765` in this folder).

## Modes
- **This phone only** (default): data in the phone's browser storage. Good for trying it out; not shared.
- **Family cloud**: fill `config.js` with the Supabase project URL and publishable key, host the folder on any HTTPS static host, and each person signs in with the email the admin added.

## How matching works
For every card line: same card (last 4 digits), same sign (charge vs refund), amount equal (or within 3% for foreign currency, within 8% when estimating FX, up to 20% higher for tips), date within 10 days (14 for foreign), plus a merchant-name bonus. Best pairs are taken first; close calls are flagged "please check". Two receipts that add up to one charge are matched as a split. Everything can be fixed by hand.

## Purge rules
Only closed statements older than the retention period. Only settled lines (matched, "no receipt needed", payments, fees) and their receipts. Unmatched items and "keep forever" receipts stay. The app requires downloading the archive ZIP first.
