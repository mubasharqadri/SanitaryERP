# SanitaryERP release and bulk migration handbook

## Bulk import from Excel (CSV / TSV / Unicode Text)
- Download the exact entity template. Keep all headings; the EXAMPLE row is instructional and skipped. Excel users should save as CSV UTF-8 or Unicode Text (tab-separated UTF-16), preserving codes as text and dates as YYYY-MM-DD. Comma, tab and semicolon delimiters are automatically detected from headings regardless of extension. Standard quoted fields and escaped inch marks (e.g. `"Top 24"""` for `Top 24"`) are preserved; invalid encoding is rejected instead of silently replacing Urdu text.
- Select the file to preflight every source row before posting. Review/filter Ready, Rejected, Not posted, and Example rows; actual database checks distinguish Imported from Duplicate/skipped. Source line numbers include blank, quoted multi-line and example rows. Download the full row-result CSV including original field values, exact rejection reason and source-to-ERP number mapping. Rejected lookup/master rows do not block correctly parsed neighbors. A malformed or unidentified financial row blocks the file; a known invalid reference rejects all lines of that transaction without partially posting it.
- Do not blindly retry after a disconnected/unknown response: check the register, then re-upload corrected records. Lookup names and financial external references have duplicate protection. Other masters may not be inherently idempotent.
- Import active master data first: companies/branches/warehouses, accounts, items, customers and vendors. Verify opening balances separately. New items may import signed opening stock (for example -5 or -2.50) with up to two decimal places. Assign a valid warehouse for every nonzero opening stock. Existing item opening stock/warehouse cannot be overwritten by import; use the audited stock adjustment workflow. Prices, reorder levels and financial debit/credit amounts must remain nonnegative.
- **Every financial transaction needs stable externalRef.** Repeat it for all lines belonging to the same invoice or manual voucher; use distinct references for distinct invoices even on the same day for the same party. Warehouse code must identify the selected branch's active warehouse (single warehouse may default).
- Purchase/sales/returns/adjustments go through the standard posting path: document, stock movement, financial voucher and import receipt are one committed transaction. Quotations/orders do not post accounting.
- Customer receipts/vendor payments and refunds use their own templates. Cash/bank/cheque, discounts and promises are supported. Cheques stay pending until cleared through the existing workflow.
- Manual vouchers require exact balanced debit/credit lines. A unique, valid source voucher number for the proper type/date is preserved; unavailable or incompatible numbers get a locked ERP sequence. Download the source-to-local number mapping. Do **not** import the source's generated invoice/receipt/payment vouchers again as manual vouchers; the dedicated imports generate them.
- An exact reference replay is skipped, even after a browser/network interruption. A reference with different data is rejected; investigate before correcting or using a new reference. Groups are atomic, files/batches are not all-or-nothing. A failed group leaves no partial posting. Reports retain the generated numbers and rejected references. No automatic external FBR submission occurs during an import.
- Browser batches up to 25 complete financial transactions, 2 MiB each. Split any very large single transaction. Import one source batch at a time per branch and keep the mapping with the original source file.
- Perform a source vs ERP document-count, stock-quantity/value, party outstanding, and debit/credit reconciliation after each batch, then secure the accepted source CSV and result mapping.

## Go-live gates (do not deploy against an unknown or unmigrated customer DB)
1. Freeze writes during migration. Inventory every tenant's real database URL using the secure deployment console, never print secrets. Confirm backup/restore on a separate clone for *each* tenant.
2. Run the guarded migration runner in the same commit against the restored clone. It refuses unknown/manual migration history; compare columns, constraints, indexes and migration hashes and reconcile explicitly rather than blindly inserting journal rows.
3. Apply 0003 (import receipt table) and 0004 (scoped indexes) after prior migrations. Index creation may block writes on large databases; benchmark on restored realistic copies, schedule a maintenance window, and validate execution plans. Do not mark migrations applied unless the actual DDL and checks succeed.
4. Verify real tenant catalog and strong distinct secrets, TLS verify-full (or equivalent validated TLS), correct scoped Preview vs Production env, disable demo seeding in all Production tenants, private attachment storage, no unnecessary admin accounts.
5. Validate admin/staff permissions, source-origin controls, login lockout and resets; ensure auth cookies are HTTPS, HttpOnly and tenant-bound. Use admin MFA for Vercel, GitHub and Neon. App-level MFA or SSO is a future enhancement, not implied by provider MFA.
6. Run live Preview checks on a restored copy: sales/purchase/returns/POS, receipts and payments including discounts/cheques, duplicate imports, balances, reports, exports, audit log. Have an accountant validate AIT settings, valuation and settlement treatment. FBR sandbox/production credentials and real submission require separate explicit validation.
7. Use private Blob storage and malware scanning for attachments; restrict WAF/login/import resource use; limit DB roles to required schema rights; rotate secrets after suspected exposure. Set monthly restore drills, daily backup review, monitor slow SQL and API p95/p99 latency, 429/5xx errors, pool saturation, and anomalous login/import failures.
8. Use the stable branch Preview until acceptance. Merge only the approved reviewed commit, then deploy to Production after migrations succeed. Perform a smoke check on all tenants (no demo transaction in real data). If deployment fails, roll back application to a compatible known-good deployment; restore DB only with explicit recovery approval, preserving post-backup transactions.

## Capacity and dependency notes
Database-side grouped aggregates avoid per-party repeated queries and large history materialization; customer/vendor list uses server-side pagination and debounced search. The five composite indexes support scoped report/ledger filters. For six-figure catalogs introduce remote typeahead for all selectors; for very large exports introduce asynchronous jobs or streaming and an audit trail. Establish baseline and p95 under realistic concurrent traffic before choosing Neon compute/region and Vercel plan. Local PGlite benchmark is not a claim about live internet response speed.
Production dependency audit must be clean, and CI must pass lint, typecheck, regression tests and production build. Drizzle Kit's transitive development-only deprecated loader remains pending an upstream stable fix; do not force an incompatible ORM downgrade. Keep lockfile pinned, schedule dependency review and use the audit result rather than implying perpetual immunity.

### Advance sales and negative stock

Sales invoices and POS may be posted by users who already have the appropriate
Create/Edit permission even when the selected warehouse has insufficient
saleable stock. The editor/cart shows available quantity, total requested
quantity (including repeated lines), and projected signed balance. The
posting API returns the authoritative stock warnings calculated inside the
existing stock transaction; order-to-invoice conversion and financial imports
use the same policy. A warning does not prevent posting.

Example: stock 0, sell 5 → stock -5; purchase 8 in the same warehouse → stock
3. Purchases in a different warehouse do not settle the original warehouse
shortage. Stock Status and Item Ledger retain real signed balances.
No stock movement or accounting voucher is fabricated; existing tax,
sale-below-cost, warehouse, reference, return-limit, and authorization checks
remain in force. The negative_stock Edit permission still governs purchase
returns and stock-out adjustments. No database migration is required.

A posted invoice is financially recognized under the application's existing
accounting policy; an order/quotation remains the appropriate option when
financial recognition must wait until delivery.
