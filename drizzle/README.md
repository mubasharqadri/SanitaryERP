# Safe database migrations
Run per tenant against a verified isolated test database or backed-up production target during an approved maintenance window. Do not use the database containing live customer data for development tests.

Windows PowerShell:
```powershell
$env:DATABASE_URL = "<direct target database connection string>"
npm ci
npm run db:migrate
```

The guarded runner examines the Drizzle migration history hashes, holds a database lock, and:
- Fresh empty database: applies the baseline and current incremental files.
- Legacy database with the known archived journal: applies missing archive steps, then current increments.
- Already-baselined database: applies current incremental steps only.
- Unknown, manually applied, divergent or incomplete metadata: refuses to apply any schema changes. Investigate in a restored test copy first. Never reset migration history blindly.

Before deployment, run the migration on each isolated tenant DB. Application code expects new auth_sessions, auth_login_attempts and attachments tables. Existing unscoped account rows and historic incorrect references must be reconciled with an accountant before production. New accounts use a company-specific code uniqueness constraint.

Provision a fresh real tenant explicitly (one distinct admin and cashier password per tenant, no fictitious opening balances):
```powershell
npm run db:provision -- default
```
For an isolated demo deployment, explicitly set SEED_DEMO_DATA=true and SEED_DEMO_TENANTS=default (or the exact dedicated test slug); provide distinct >=12-character seed passwords, run migrations then visit /default/login. Never enable this on a live tenant. Demo setup is opt-in only; no automatic changes to existing tenants.

Use a private Blob store for Vercel attachments. Existing legacy attachment files are left untouched but shared legacy URLs intentionally stop serving them; identify ownership before migration. Server upload limit on Vercel is 4 MB; Windows local mode supports 25 MB. Larger direct-to-Blob client uploads need a separate authorized upload-token workflow.

For a new customer evaluation and permanent activation, see [Demo-to-Live onboarding](../docs/DEMO_TO_LIVE.md). Existing databases without a lifecycle marker are intentionally ineligible for reset.
