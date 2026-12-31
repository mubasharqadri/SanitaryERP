import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { AsyncLocalStorage } from "async_hooks";
import { resolveTenantDatabaseUrl } from "@/lib/tenant-catalog";

/*
 * Multi-tenant database access: ONE SEPARATE DATABASE PER CUSTOMER.
 *
 * Each tenant (path slug, e.g. "shakeel") owns its own PostgreSQL
 * database, resolved from the tenant catalog (see src/lib/tenant-catalog.ts).
 * The current tenant for a request is carried in AsyncLocalStorage —
 * set explicitly by every route handler/page entry point via
 * src/lib/tenant.ts — and the exported `db` proxy resolves to that
 * tenant's Drizzle instance. The proxy FAILS CLOSED: any query attempted
 * without a tenant context throws instead of silently touching the
 * wrong database.
 *
 * Connection pools are cached per tenant slug (server infrastructure,
 * never request data). No tenant data is ever stored in globals:
 * the only shared state is the slug-keyed pool/instance cache.
 *
 * Connection strings are secrets: they are read from the environment,
 * used to build pools, and never printed or logged anywhere.
 */

type DbInstance = NodePgDatabase<Record<string, never>>;

const tenantContext = new AsyncLocalStorage<{ tenant: string }>();
const executorContext = new AsyncLocalStorage<{ tenant:string; executor:DbExecutor }>();
/** Bind all nested queries (including normal posting transactions/savepoints) to one tenant write fence. */
export function runDbExecutorContext<T>(executor:DbExecutor, callback:()=>T):T {
  return executorContext.run({tenant:getCurrentTenantSlug(),executor},callback);
}
export function isDbExecutorBound():boolean {return executorContext.getStore()?.tenant===getCurrentTenantSlug();}


export function runTenantContext<T>(tenant: string, callback: () => T): T { return tenantContext.run({ tenant }, callback); }

export function enterTenantContext(tenant: string): void {
  tenantContext.enterWith({ tenant });
}

export function getCurrentTenantSlug(): string {
  const store = tenantContext.getStore();
  if (!store?.tenant) {
    throw new Error(
      "Tenant context is not set. Every route handler and page must enter the tenant context (src/lib/tenant.ts) before querying the database.",
    );
  }
  return store.tenant;
}

type TenantDbEntry = { pool: Pool; db: DbInstance };

const globalForDb = globalThis as typeof globalThis & {
  __sanitaryErpTenantDbs?: Map<string, TenantDbEntry>;
};

function tenantDbCache(): Map<string, TenantDbEntry> {
  if (!globalForDb.__sanitaryErpTenantDbs) {
    globalForDb.__sanitaryErpTenantDbs = new Map();
  }
  return globalForDb.__sanitaryErpTenantDbs;
}

/** Drizzle instance for a tenant's own database (pool created lazily). */
export function getTenantDb(slug: string): DbInstance {
  const cache = tenantDbCache();
  const hit = cache.get(slug);
  if (hit) return hit.db;

  const connectionString = resolveTenantDatabaseUrl(slug);
  if (!connectionString) {
    throw new Error(
      `No database is configured for tenant "${slug}". Set TENANT_${slug.toUpperCase().replaceAll("-", "_")}_DATABASE_URL in the environment.`,
    );
  }
  const pool = new Pool({
    connectionString,
    max: 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    // Set DATABASE_SSL=require for managed PostgreSQL providers that require TLS.
    ssl: process.env.DATABASE_SSL === "require" ? { rejectUnauthorized: true } : undefined,
  });
  const instance = drizzle(pool);
  cache.set(slug, { pool, db: instance });
  return instance;
}

/** Drizzle instance for the tenant bound to the current request. */
export function getDb(): DbInstance {
  const slug=getCurrentTenantSlug();
  const bound=executorContext.getStore();
  if(bound && bound.tenant!==slug)throw new Error("Cross-tenant transaction denied");
  return (bound?.executor ?? getTenantDb(slug)) as DbInstance;
}

/**
 * Shared `db` handle used across the app. Forwards every call to the
 * current tenant's database (see AsyncLocalStorage note above) and
 * throws when no tenant context has been entered.
 */
export const db: DbInstance = new Proxy({} as DbInstance, {
  get(_target, prop) {
    const instance = getDb();
    const value = Reflect.get(instance, prop, instance);
    return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(instance) : value;
  },
  has(_target, prop) {
    return prop in getDb();
  },
});

export type DbTransaction = Parameters<Parameters<DbInstance["transaction"]>[0]>[0];
export type DbExecutor = DbInstance | DbTransaction;
