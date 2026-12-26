import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

const databaseUrl = process.env.DATABASE_URL;

// `next build` imports every route module while collecting page data, but
// does not execute any (all API routes are force-dynamic). Creating a pg
// Pool does not open a connection, so during the production-build phase we
// may fall back to a placeholder URL and let the build finish without real
// credentials. At runtime a missing DATABASE_URL must still fail fast with
// a clear error instead of silently trying to connect somewhere else.
const isBuildPhase = process.env.NEXT_PHASE === "phase-production-build";

if (!databaseUrl && !isBuildPhase) {
  throw new Error("DATABASE_URL is required");
}

const connectionString =
  databaseUrl ?? "postgresql://placeholder:placeholder@localhost:5432/placeholder";

const globalForDb = globalThis as typeof globalThis & {
  __arenaNextJsPostgresqlPool?: Pool;
};

export const pool =
  globalForDb.__arenaNextJsPostgresqlPool ??
  new Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    // Set DATABASE_SSL=require for managed PostgreSQL providers that require TLS.
    ssl: process.env.DATABASE_SSL === "require" ? { rejectUnauthorized: true } : undefined,
  });

// Reuse the pool across hot reloads and serverless invocations in every environment.
globalForDb.__arenaNextJsPostgresqlPool = pool;

export const db = drizzle(pool);

export type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type DbExecutor = typeof db | DbTransaction;
