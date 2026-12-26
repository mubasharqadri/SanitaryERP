# SanitaryERP

SanitaryERP is a multi-company, multi-branch ERP for sanitary ware, tiles, brass fittings, and accessories. It uses Next.js 16, React 19, PostgreSQL, and Drizzle ORM.

See [FEATURES_AND_INSTALLATION.md](./FEATURES_AND_INSTALLATION.md) for the full feature guide.

## Setup

1. Copy `.env.example` to `.env` and replace every placeholder.
2. Set a strong, random `SESSION_SECRET` (at least 32 characters).
3. Set `DATABASE_URL` to your PostgreSQL database. Set `DATABASE_SSL=require` when the provider requires TLS.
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

All API routes are `force-dynamic`, so `npm run build` also succeeds in CI without real credentials: runtime secrets (`DATABASE_URL`, `SESSION_SECRET`) are only required when the built app actually serves requests, where a missing value fails fast instead of silently falling back.

## Uploads

Uploads require an authenticated, active user. The API accepts a fixed set of document and image MIME types and limits each file to 10 MB. New files are stored in `uploads/`, outside `public/`, with random names. Existing files in `public/uploads/` remain supported only through the authenticated `/api/uploads/[file]` handler; `/uploads/*` is rewritten before static file serving.

## FBR synchronization

Sandbox mode uses the built-in simulator and clearly marks its IRN/QR values as simulated. Production mode fails closed until a verified PRAL connector is configured; the application does not report a simulated submission as a live FBR sync.
