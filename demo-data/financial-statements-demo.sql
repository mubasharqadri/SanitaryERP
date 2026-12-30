-- =====================================================================
-- DEMO DATA for the new Financial Statements
-- (Cash Flow Statement · Statement of Changes in Financial Position · Notes)
-- File: demo-data/financial-statements-demo.sql
--
-- WHY THIS FILE?
--   The built-in seed data has no fixed assets, loans, depreciation,
--   capital movements or drawings, so on a fresh install the Investing
--   and Financing sections of the Cash Flow Statement show "—" and
--   Notes 5 (PPE) / 7 (Borrowings) are empty. This script adds demo
--   accounts + balanced journals (all dated in 2026) so that EVERY
--   section displays real figures:
--
--     Cash Flow – Operating   : depreciation add-back Rs 58,000,
--                               advance from customer +85,000,
--                               salaries payable +30,000, tax payable +32,000,
--                               prepaid insurance −24,000
--     Cash Flow – Investing   : Purchase of PPE Rs 130,000 (outflow)
--                               (bought 225,000 − sold old vehicle 95,000)
--     Cash Flow – Financing   : Loans raised/(repaid) net +380,000
--                               Capital introduced/(withdrawn) net +90,000
--                               (partner capital +150,000 − drawings 60,000)
--     Funds Flow              : Provided = loans 380,000 + capital 90,000 …
--                               Applied  = purchase of fixed assets 130,000 …
--     Notes                   : PPE, Payables, Borrowings, Capital and
--                               Taxation notes get live account tables.
--
-- SAFETY
--   * Opening balances of the new accounts net to zero
--     (Debit 770,000 = Credit 770,000), so your Trial Balance and
--     Balance Sheet remain balanced after running this script.
--   * Every journal is double-entry balanced (total Dr = total Cr).
--   * Safe to run more than once: accounts use ON CONFLICT DO NOTHING
--     and each voucher is inserted only if its number is absent.
--
-- BEFORE RUNNING
--   1. Open the app once and log in — this creates the seed chart of
--      accounts (codes 1001, 1002, 2200, 4200, 5400 …) that this
--      script posts against.
--   2. Run this file against your PostgreSQL database, e.g.:
--        psql -h localhost -U postgres -d <your_database> -f financial-statements-demo.sql
--      or paste it into pgAdmin / any SQL editor and execute.
--   3. Open Accounts → Cash Flow Statement (period 2026) to see it live.
--
-- To discard demo data, discard the isolated test database; never run cleanup on real records.
-- =====================================================================

-- Guard: use only on disposable, single-company demo database.
-- The operator must explicitly opt in: SET erp.allow_financial_demo = 'yes';
-- Guard and all writes share one transaction.
BEGIN;
DO $$
BEGIN
  IF current_setting('erp.allow_financial_demo',true) IS DISTINCT FROM 'yes' OR
     (SELECT count(*) FROM companies)<>1 OR (SELECT count(*) FROM branches)<>1 OR
     NOT EXISTS(SELECT 1 FROM companies WHERE name='Awami ERP') THEN
    RAISE EXCEPTION 'Only an explicitly opted-in, disposable single-company demo database is allowed.';
  END IF;
  IF (SELECT count(*) FROM accounts WHERE company_id=(SELECT id FROM companies LIMIT 1) AND code IN ('1001','1002','2200','4200','5400')) < 5 THEN
    RAISE EXCEPTION 'Seed chart of accounts not found. Please open the app and log in once first, then run this script again.';
  END IF;
END $$;

-- ---------------------------------------------------------------------
-- 1) Demo accounts (opening balances net to zero: Dr 770,000 = Cr 770,000)
-- ---------------------------------------------------------------------
WITH co AS (SELECT id FROM companies ORDER BY id LIMIT 1),
     br AS (SELECT id FROM branches ORDER BY id LIMIT 1)
INSERT INTO accounts (code, name, type, opening_debit, opening_credit, prev_year_debit, prev_year_credit, company_id, branch_id)
SELECT v.code, v.name, v.type, v.op_dr, v.op_cr, v.pv_dr, v.pv_cr, co.id, br.id
FROM (VALUES
  ('1400', 'Office Furniture & Fixtures',              'Asset',    120000,      0, 120000,      0),
  ('1410', 'Delivery Vehicle',                         'Asset',    650000,      0, 650000,      0),
  ('1420', 'Accumulated Depreciation - Fixed Assets',  'Asset',         0,  85000,      0,  85000),
  ('1430', 'Generator (Plant & Machinery)',            'Asset',         0,      0,      0,      0),
  ('1320', 'Prepaid Insurance',                        'Asset',         0,      0,      0,      0),
  ('2300', 'Bank Running Finance Facility',            'Liability',     0, 300000,      0, 300000),
  ('2310', 'Bank Long-Term Loan',                      'Liability',     0,      0,      0,      0),
  ('2220', 'Salaries Payable',                         'Liability',     0,      0,      0,      0),
  ('2230', 'Advance from Customers',                   'Liability',     0,      0,      0,      0),
  ('3200', 'Partner Capital (Demo)',                   'Equity',        0, 385000,      0, 385000),
  ('3210', 'Drawings - Owner',                         'Equity',        0,      0,      0,      0),
  ('5700', 'Depreciation Expense',                     'Expense',       0,      0,      0,      0),
  ('5800', 'Income Tax Expense',                       'Expense',       0,      0,      0,      0),
  ('5900', 'Miscellaneous Expense (Demo)',             'Expense',       0,      0,      0,      0)
) AS v(code, name, type, op_dr, op_cr, pv_dr, pv_cr), co, br
ON CONFLICT (company_id,code) DO NOTHING;

-- ---------------------------------------------------------------------
-- 2) Demo journals — all balanced, all dated within 2026
-- ---------------------------------------------------------------------

-- V01 · Purchase of fixed assets (generator + furniture) — Investing outflow
INSERT INTO vouchers (voucher_type, voucher_no, date, narration, company_id, branch_id, total_debit, total_credit, status)
SELECT 'JV','DEMO-FIN-01','2026-02-10','Purchase of generator and office furniture (demo)',
       (SELECT id FROM companies ORDER BY id LIMIT 1), (SELECT id FROM branches ORDER BY id LIMIT 1),
       225000, 225000, 'Posted'
WHERE NOT EXISTS (SELECT 1 FROM vouchers WHERE voucher_no = 'DEMO-FIN-01');
INSERT INTO voucher_lines (voucher_id, account_id, debit, credit, narration)
SELECT v.id, a.id, 180000, 0, 'Generator purchased'
FROM vouchers v JOIN accounts a ON a.company_id=v.company_id AND a.code = '1430'
WHERE v.voucher_no = 'DEMO-FIN-01' AND NOT EXISTS (SELECT 1 FROM voucher_lines vl WHERE vl.voucher_id = v.id);
INSERT INTO voucher_lines (voucher_id, account_id, debit, credit, narration)
SELECT v.id, a.id, 45000, 0, 'Office furniture purchased'
FROM vouchers v JOIN accounts a ON a.company_id=v.company_id AND a.code = '1400'
WHERE v.voucher_no = 'DEMO-FIN-01' AND NOT EXISTS (SELECT 1 FROM voucher_lines vl WHERE vl.voucher_id = v.id AND vl.account_id = a.id);
INSERT INTO voucher_lines (voucher_id, account_id, debit, credit, narration)
SELECT v.id, a.id, 0, 225000, 'Paid to supplier through bank'
FROM vouchers v JOIN accounts a ON a.company_id=v.company_id AND a.code = '1002'
WHERE v.voucher_no = 'DEMO-FIN-01' AND NOT EXISTS (SELECT 1 FROM voucher_lines vl WHERE vl.voucher_id = v.id AND vl.account_id = a.id);

-- V02 · Long-term loan obtained — Financing inflow
INSERT INTO vouchers (voucher_type, voucher_no, date, narration, company_id, branch_id, total_debit, total_credit, status)
SELECT 'JV','DEMO-FIN-02','2026-03-05','Long-term bank loan obtained (demo)',
       (SELECT id FROM companies ORDER BY id LIMIT 1), (SELECT id FROM branches ORDER BY id LIMIT 1),
       500000, 500000, 'Posted'
WHERE NOT EXISTS (SELECT 1 FROM vouchers WHERE voucher_no = 'DEMO-FIN-02');
INSERT INTO voucher_lines (voucher_id, account_id, debit, credit, narration)
SELECT v.id, a.id, 500000, 0, 'Loan received in bank'
FROM vouchers v JOIN accounts a ON a.company_id=v.company_id AND a.code = '1002'
WHERE v.voucher_no = 'DEMO-FIN-02' AND NOT EXISTS (SELECT 1 FROM voucher_lines vl WHERE vl.voucher_id = v.id);
INSERT INTO voucher_lines (voucher_id, account_id, debit, credit, narration)
SELECT v.id, a.id, 0, 500000, 'Long-term loan liability'
FROM vouchers v JOIN accounts a ON a.company_id=v.company_id AND a.code = '2310'
WHERE v.voucher_no = 'DEMO-FIN-02' AND NOT EXISTS (SELECT 1 FROM voucher_lines vl WHERE vl.voucher_id = v.id AND vl.account_id = a.id);

-- V03 · Running finance principal repaid — Financing outflow
INSERT INTO vouchers (voucher_type, voucher_no, date, narration, company_id, branch_id, total_debit, total_credit, status)
SELECT 'JV','DEMO-FIN-03','2026-04-18','Running finance principal repaid (demo)',
       (SELECT id FROM companies ORDER BY id LIMIT 1), (SELECT id FROM branches ORDER BY id LIMIT 1),
       120000, 120000, 'Posted'
WHERE NOT EXISTS (SELECT 1 FROM vouchers WHERE voucher_no = 'DEMO-FIN-03');
INSERT INTO voucher_lines (voucher_id, account_id, debit, credit, narration)
SELECT v.id, a.id, 120000, 0, 'Principal repaid'
FROM vouchers v JOIN accounts a ON a.company_id=v.company_id AND a.code = '2300'
WHERE v.voucher_no = 'DEMO-FIN-03' AND NOT EXISTS (SELECT 1 FROM voucher_lines vl WHERE vl.voucher_id = v.id);
INSERT INTO voucher_lines (voucher_id, account_id, debit, credit, narration)
SELECT v.id, a.id, 0, 120000, 'Paid from bank'
FROM vouchers v JOIN accounts a ON a.company_id=v.company_id AND a.code = '1002'
WHERE v.voucher_no = 'DEMO-FIN-03' AND NOT EXISTS (SELECT 1 FROM voucher_lines vl WHERE vl.voucher_id = v.id AND vl.account_id = a.id);

-- V04 · Incentive income received
INSERT INTO vouchers (voucher_type, voucher_no, date, narration, company_id, branch_id, total_debit, total_credit, status)
SELECT 'JV','DEMO-FIN-04','2026-05-22','Incentive income received (demo)',
       (SELECT id FROM companies ORDER BY id LIMIT 1), (SELECT id FROM branches ORDER BY id LIMIT 1),
       45000, 45000, 'Posted'
WHERE NOT EXISTS (SELECT 1 FROM vouchers WHERE voucher_no = 'DEMO-FIN-04');
INSERT INTO voucher_lines (voucher_id, account_id, debit, credit, narration)
SELECT v.id, a.id, 45000, 0, 'Received in bank'
FROM vouchers v JOIN accounts a ON a.company_id=v.company_id AND a.code = '1002'
WHERE v.voucher_no = 'DEMO-FIN-04' AND NOT EXISTS (SELECT 1 FROM voucher_lines vl WHERE vl.voucher_id = v.id);
INSERT INTO voucher_lines (voucher_id, account_id, debit, credit, narration)
SELECT v.id, a.id, 0, 45000, 'Incentive income'
FROM vouchers v JOIN accounts a ON a.company_id=v.company_id AND a.code = '4200'
WHERE v.voucher_no = 'DEMO-FIN-04' AND NOT EXISTS (SELECT 1 FROM voucher_lines vl WHERE vl.voucher_id = v.id AND vl.account_id = a.id);

-- V05 · Depreciation charged — non-cash expense (Operating add-back)
INSERT INTO vouchers (voucher_type, voucher_no, date, narration, company_id, branch_id, total_debit, total_credit, status)
SELECT 'JV','DEMO-FIN-05','2026-06-30','Depreciation charged for the period (demo)',
       (SELECT id FROM companies ORDER BY id LIMIT 1), (SELECT id FROM branches ORDER BY id LIMIT 1),
       58000, 58000, 'Posted'
WHERE NOT EXISTS (SELECT 1 FROM vouchers WHERE voucher_no = 'DEMO-FIN-05');
INSERT INTO voucher_lines (voucher_id, account_id, debit, credit, narration)
SELECT v.id, a.id, 58000, 0, 'Depreciation expense'
FROM vouchers v JOIN accounts a ON a.company_id=v.company_id AND a.code = '5700'
WHERE v.voucher_no = 'DEMO-FIN-05' AND NOT EXISTS (SELECT 1 FROM voucher_lines vl WHERE vl.voucher_id = v.id);
INSERT INTO voucher_lines (voucher_id, account_id, debit, credit, narration)
SELECT v.id, a.id, 0, 58000, 'Accumulated depreciation'
FROM vouchers v JOIN accounts a ON a.company_id=v.company_id AND a.code = '1420'
WHERE v.voucher_no = 'DEMO-FIN-05' AND NOT EXISTS (SELECT 1 FROM voucher_lines vl WHERE vl.voucher_id = v.id AND vl.account_id = a.id);

-- V06 · Old delivery vehicle sold at book value — Investing inflow (netted)
INSERT INTO vouchers (voucher_type, voucher_no, date, narration, company_id, branch_id, total_debit, total_credit, status)
SELECT 'JV','DEMO-FIN-06','2026-07-15','Old delivery vehicle sold at book value (demo)',
       (SELECT id FROM companies ORDER BY id LIMIT 1), (SELECT id FROM branches ORDER BY id LIMIT 1),
       95000, 95000, 'Posted'
WHERE NOT EXISTS (SELECT 1 FROM vouchers WHERE voucher_no = 'DEMO-FIN-06');
INSERT INTO voucher_lines (voucher_id, account_id, debit, credit, narration)
SELECT v.id, a.id, 95000, 0, 'Sale proceeds received in bank'
FROM vouchers v JOIN accounts a ON a.company_id=v.company_id AND a.code = '1002'
WHERE v.voucher_no = 'DEMO-FIN-06' AND NOT EXISTS (SELECT 1 FROM voucher_lines vl WHERE vl.voucher_id = v.id);
INSERT INTO voucher_lines (voucher_id, account_id, debit, credit, narration)
SELECT v.id, a.id, 0, 95000, 'Vehicle derecognised at book value'
FROM vouchers v JOIN accounts a ON a.company_id=v.company_id AND a.code = '1410'
WHERE v.voucher_no = 'DEMO-FIN-06' AND NOT EXISTS (SELECT 1 FROM voucher_lines vl WHERE vl.voucher_id = v.id AND vl.account_id = a.id);

-- V07 · Owner drawings — Financing outflow
INSERT INTO vouchers (voucher_type, voucher_no, date, narration, company_id, branch_id, total_debit, total_credit, status)
SELECT 'JV','DEMO-FIN-07','2026-08-10','Owner drawings for personal use (demo)',
       (SELECT id FROM companies ORDER BY id LIMIT 1), (SELECT id FROM branches ORDER BY id LIMIT 1),
       60000, 60000, 'Posted'
WHERE NOT EXISTS (SELECT 1 FROM vouchers WHERE voucher_no = 'DEMO-FIN-07');
INSERT INTO voucher_lines (voucher_id, account_id, debit, credit, narration)
SELECT v.id, a.id, 60000, 0, 'Drawings'
FROM vouchers v JOIN accounts a ON a.company_id=v.company_id AND a.code = '3210'
WHERE v.voucher_no = 'DEMO-FIN-07' AND NOT EXISTS (SELECT 1 FROM voucher_lines vl WHERE vl.voucher_id = v.id);
INSERT INTO voucher_lines (voucher_id, account_id, debit, credit, narration)
SELECT v.id, a.id, 0, 60000, 'Paid in cash'
FROM vouchers v JOIN accounts a ON a.company_id=v.company_id AND a.code = '1001'
WHERE v.voucher_no = 'DEMO-FIN-07' AND NOT EXISTS (SELECT 1 FROM voucher_lines vl WHERE vl.voucher_id = v.id AND vl.account_id = a.id);

-- V08 · Advance received from a customer — working-capital inflow
INSERT INTO vouchers (voucher_type, voucher_no, date, narration, company_id, branch_id, total_debit, total_credit, status)
SELECT 'JV','DEMO-FIN-08','2026-09-01','Advance received from customer against order (demo)',
       (SELECT id FROM companies ORDER BY id LIMIT 1), (SELECT id FROM branches ORDER BY id LIMIT 1),
       85000, 85000, 'Posted'
WHERE NOT EXISTS (SELECT 1 FROM vouchers WHERE voucher_no = 'DEMO-FIN-08');
INSERT INTO voucher_lines (voucher_id, account_id, debit, credit, narration)
SELECT v.id, a.id, 85000, 0, 'Advance received in bank'
FROM vouchers v JOIN accounts a ON a.company_id=v.company_id AND a.code = '1002'
WHERE v.voucher_no = 'DEMO-FIN-08' AND NOT EXISTS (SELECT 1 FROM voucher_lines vl WHERE vl.voucher_id = v.id);
INSERT INTO voucher_lines (voucher_id, account_id, debit, credit, narration)
SELECT v.id, a.id, 0, 85000, 'Advance liability'
FROM vouchers v JOIN accounts a ON a.company_id=v.company_id AND a.code = '2230'
WHERE v.voucher_no = 'DEMO-FIN-08' AND NOT EXISTS (SELECT 1 FROM voucher_lines vl WHERE vl.voucher_id = v.id AND vl.account_id = a.id);

-- V09 · Prepaid insurance paid — other current asset outflow
INSERT INTO vouchers (voucher_type, voucher_no, date, narration, company_id, branch_id, total_debit, total_credit, status)
SELECT 'JV','DEMO-FIN-09','2026-10-20','Prepaid insurance paid (demo)',
       (SELECT id FROM companies ORDER BY id LIMIT 1), (SELECT id FROM branches ORDER BY id LIMIT 1),
       24000, 24000, 'Posted'
WHERE NOT EXISTS (SELECT 1 FROM vouchers WHERE voucher_no = 'DEMO-FIN-09');
INSERT INTO voucher_lines (voucher_id, account_id, debit, credit, narration)
SELECT v.id, a.id, 24000, 0, 'Prepaid insurance'
FROM vouchers v JOIN accounts a ON a.company_id=v.company_id AND a.code = '1320'
WHERE v.voucher_no = 'DEMO-FIN-09' AND NOT EXISTS (SELECT 1 FROM voucher_lines vl WHERE vl.voucher_id = v.id);
INSERT INTO voucher_lines (voucher_id, account_id, debit, credit, narration)
SELECT v.id, a.id, 0, 24000, 'Paid from bank'
FROM vouchers v JOIN accounts a ON a.company_id=v.company_id AND a.code = '1002'
WHERE v.voucher_no = 'DEMO-FIN-09' AND NOT EXISTS (SELECT 1 FROM voucher_lines vl WHERE vl.voucher_id = v.id AND vl.account_id = a.id);

-- V10 · Capital introduced by partner — Financing inflow
INSERT INTO vouchers (voucher_type, voucher_no, date, narration, company_id, branch_id, total_debit, total_credit, status)
SELECT 'JV','DEMO-FIN-10','2026-11-08','Capital introduced by partner (demo)',
       (SELECT id FROM companies ORDER BY id LIMIT 1), (SELECT id FROM branches ORDER BY id LIMIT 1),
       150000, 150000, 'Posted'
WHERE NOT EXISTS (SELECT 1 FROM vouchers WHERE voucher_no = 'DEMO-FIN-10');
INSERT INTO voucher_lines (voucher_id, account_id, debit, credit, narration)
SELECT v.id, a.id, 150000, 0, 'Capital received in cash'
FROM vouchers v JOIN accounts a ON a.company_id=v.company_id AND a.code = '1001'
WHERE v.voucher_no = 'DEMO-FIN-10' AND NOT EXISTS (SELECT 1 FROM voucher_lines vl WHERE vl.voucher_id = v.id);
INSERT INTO voucher_lines (voucher_id, account_id, debit, credit, narration)
SELECT v.id, a.id, 0, 150000, 'Partner capital'
FROM vouchers v JOIN accounts a ON a.company_id=v.company_id AND a.code = '3200'
WHERE v.voucher_no = 'DEMO-FIN-10' AND NOT EXISTS (SELECT 1 FROM voucher_lines vl WHERE vl.voucher_id = v.id AND vl.account_id = a.id);

-- V11 · Salaries accrued (not yet paid) — working-capital inflow
INSERT INTO vouchers (voucher_type, voucher_no, date, narration, company_id, branch_id, total_debit, total_credit, status)
SELECT 'JV','DEMO-FIN-11','2026-11-25','Salaries accrued for the month (demo)',
       (SELECT id FROM companies ORDER BY id LIMIT 1), (SELECT id FROM branches ORDER BY id LIMIT 1),
       30000, 30000, 'Posted'
WHERE NOT EXISTS (SELECT 1 FROM vouchers WHERE voucher_no = 'DEMO-FIN-11');
INSERT INTO voucher_lines (voucher_id, account_id, debit, credit, narration)
SELECT v.id, a.id, 30000, 0, 'Salaries expense'
FROM vouchers v JOIN accounts a ON a.company_id=v.company_id AND a.code = '5400'
WHERE v.voucher_no = 'DEMO-FIN-11' AND NOT EXISTS (SELECT 1 FROM voucher_lines vl WHERE vl.voucher_id = v.id);
INSERT INTO voucher_lines (voucher_id, account_id, debit, credit, narration)
SELECT v.id, a.id, 0, 30000, 'Salaries payable'
FROM vouchers v JOIN accounts a ON a.company_id=v.company_id AND a.code = '2220'
WHERE v.voucher_no = 'DEMO-FIN-11' AND NOT EXISTS (SELECT 1 FROM voucher_lines vl WHERE vl.voucher_id = v.id AND vl.account_id = a.id);

-- V12 · Income-tax expense accrued — Taxation note
INSERT INTO vouchers (voucher_type, voucher_no, date, narration, company_id, branch_id, total_debit, total_credit, status)
SELECT 'JV','DEMO-FIN-12','2026-12-15','Income tax expense accrued (demo)',
       (SELECT id FROM companies ORDER BY id LIMIT 1), (SELECT id FROM branches ORDER BY id LIMIT 1),
       32000, 32000, 'Posted'
WHERE NOT EXISTS (SELECT 1 FROM vouchers WHERE voucher_no = 'DEMO-FIN-12');
INSERT INTO voucher_lines (voucher_id, account_id, debit, credit, narration)
SELECT v.id, a.id, 32000, 0, 'Income tax expense'
FROM vouchers v JOIN accounts a ON a.company_id=v.company_id AND a.code = '5800'
WHERE v.voucher_no = 'DEMO-FIN-12' AND NOT EXISTS (SELECT 1 FROM voucher_lines vl WHERE vl.voucher_id = v.id);
INSERT INTO voucher_lines (voucher_id, account_id, debit, credit, narration)
SELECT v.id, a.id, 0, 32000, 'Income tax payable'
FROM vouchers v JOIN accounts a ON a.company_id=v.company_id AND a.code = '2200'
WHERE v.voucher_no = 'DEMO-FIN-12' AND NOT EXISTS (SELECT 1 FROM voucher_lines vl WHERE vl.voucher_id = v.id AND vl.account_id = a.id);

-- ---------------------------------------------------------------------
-- 3) Sanity checks (printed when you run the script)
-- ---------------------------------------------------------------------
SELECT 'Total opening Debit'  AS check_item, sum(opening_debit)  AS amount FROM accounts
UNION ALL
SELECT 'Total opening Credit' AS check_item, sum(opening_credit) AS amount FROM accounts;

SELECT voucher_no, date, total_debit, total_credit, total_debit - total_credit AS difference
FROM vouchers WHERE voucher_no LIKE 'DEMO-FIN-%' ORDER BY voucher_no;

COMMIT;

-- =====================================================================
-- Cleanup: discard the isolated demo database; never delete business data by account code.
