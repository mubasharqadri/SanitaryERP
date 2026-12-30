# Database migrations

This folder contains the **single squashed baseline** migration for the
current schema:

- `0000_baseline.sql` — the complete final schema (all tables, indexes,
  constraints and sequences) as one SQL file.
- `meta/_journal.json` — one journal entry (`0000_baseline`).
- `meta/0000_snapshot.json` — the drizzle-kit schema snapshot the
  baseline was generated from.

The original incremental migrations (`0000_regular_wendigo` …
`0014_item_lookups_rates`) are preserved for reference in
[`../drizzle-archive/`](../drizzle-archive/). They are **not** executed
any more — drizzle-kit only reads the journal in `meta/`.

## Applying migrations

Migrations run per tenant database (one database per customer):

```bash
DATABASE_URL=<tenant-db-url> npx drizzle-kit migrate
```

- **Brand-new database:** the baseline applies once and builds the full
  current schema. (Verified equivalent to the old 15-migration chain:
  identical tables, columns and indexes.)
- **Existing database** (already migrated through the old `0014` chain):
  nothing happens. The baseline journal entry keeps the original
  `0000` timestamp (`when: 1791281596702`), and drizzle-kit only applies
  entries newer than the database's last applied migration — so
  already-migrated databases skip the baseline safely. Do **not** reset
  or delete their `__drizzle_migrations` history.

## Making future schema changes

Never edit `0000_baseline.sql` in place for new changes. Change
`src/db/schema.ts`, then generate the next incremental migration:

```bash
DATABASE_URL=<any-tenant-db-url> npx drizzle-kit generate --name <change-name>
```

This adds `0001_<change-name>.sql` plus a new snapshot here. Such
entries carry a fresh timestamp, so they apply to **both** fresh
databases (baseline → 0001) and existing databases (0014 history → 0001).
