# SanitaryERP

SanitaryERP is a multi-company, multi-branch ERP for sanitary ware, tiles, brass fittings, and accessories. It uses Next.js 16, React 19, PostgreSQL, and Drizzle ORM.

See [FEATURES_AND_INSTALLATION.md](./FEATURES_AND_INSTALLATION.md) for the full feature guide.

## Setup

1. Copy `.env.example` to `.env` and replace every placeholder.
2. Set a strong, random `SESSION_SECRET` (at least 32 characters).
3. Configure the tenant catalog: one **separate database per customer**, reached at `/<tenant>/…` (e.g. `/shakeel`). Set `TENANT_SLUGS=shakeel,alraheem,serwar` and one `TENANT_<SLUG>_DATABASE_URL` per tenant (see `.env.example`). Set `DATABASE_SSL=require` when the provider requires TLS. For local development only, leaving `TENANT_SLUGS` unset serves a single `default` tenant from `DATABASE_URL` at `/default/…`.
4. When seeding a new database, set `SEED_ADMIN_PASSWORD` and `SEED_CASHIER_PASSWORD` to unique initial passwords. Existing databases with an administrator do not need these seed variables.
5. Install and start the app:

```bash
npm ci
npm run dev
```

`APP_TIME_ZONE` defaults to `Asia/Karachi` for business dates.

## Validation

```bash
npm test
npm run typecheck
npm run lint
npm run build
```

TypeScript strict mode is enabled in `tsconfig.json`.

All API routes are `force-dynamic`, so `npm run build` also succeeds in CI without real credentials: runtime secrets (tenant database URLs, `SESSION_SECRET`) are only required when the built app actually serves requests, where a missing value fails fast instead of silently falling back.

## Multi-tenancy (one database per customer)

- URLs are path-based: `/shakeel/…`, `/alraheem/…`, `/serwar/…`. The root `/` is a tenant picker.
- Each tenant's users, sessions, data and uploads live in **its own database** (`TENANT_<SLUG>_DATABASE_URL`). Sessions are signed, carry the tenant slug, and the cookie is scoped to `/<tenant>`; every page and API route re-verifies tenant + session + permissions.
- To add a customer: create their database, run the migrations against it (`DATABASE_URL=<tenant url> npx drizzle-kit migrate`), add the slug to `TENANT_SLUGS` with its `TENANT_<SLUG>_DATABASE_URL`, redeploy. First login seeds that tenant's company, chart of accounts and admin (`SEED_ADMIN_PASSWORD`).
- Uploads are stored per tenant under `uploads/<tenant>/` and served from `/<tenant>/api/uploads/…` (legacy `/uploads/…` links keep working for already-stored files).

## Uploads

Uploads require an authenticated, active user. The API accepts a fixed set of document and image MIME types and limits each file to 10 MB. New files are stored in `uploads/`, outside `public/`, with random names. Existing files in `public/uploads/` remain supported only through the authenticated `/api/uploads/[file]` handler; `/uploads/*` is rewritten before static file serving.

## FBR synchronization

Sandbox mode uses the built-in simulator and clearly marks its IRN/QR values as simulated. Production mode fails closed until a verified PRAL connector is configured; the application does not report a simulated submission as a live FBR sync.

## Audit-hardening release
Before upgrading an existing deployment, see [safe migration / provisioning instructions](drizzle/README.md). This release changes login session storage, account code uniqueness, API authorization and attachment access. Existing cookies require a new login. Admins should review per-user module rights. Real tenants are never populated with sample data through a regular page request. For new customer evaluation workspaces, use the protected demo allowlist and the [Demo-to-Live onboarding workflow](docs/DEMO_TO_LIVE.md). The JSON Backup screen is a business-data export, not a complete disaster-recovery backup; use PostgreSQL backup/restore and private file storage backups for disaster recovery.

FBR remains fail-closed in production pending a verified live PRAL connector. Do not enable live invoicing until approved and tested.

### Bulk import and operational readiness
See [the release and bulk migration handbook](docs/PRODUCTION_READINESS.md) for CSV templates, automatic vouchers, duplicate-safe external references, number mapping, warehouse validation, production security, scaling, backup and rollback requirements.
