/* Tenant catalog — the control-plane registry of customers.
 *
 * Multi-tenancy model: ONE SEPARATE DATABASE PER CUSTOMER, addressed by
 * path-based URLs (/{tenant}/...). This module is the single source of
 * truth for which tenants exist and which database each tenant uses.
 *
 * Configuration (environment variables only — never commit real values):
 *   TENANT_SLUGS=shakeel,alraheem,serwar     the catalog (comma separated)
 *   TENANT_SHAKEEL_DATABASE_URL=postgres://…  one database per tenant
 *   TENANT_SHAKEEL_NAME=Shakeel Traders       optional display name
 *
 * Development convenience: when TENANT_SLUGS is unset, a single tenant
 * named "default" is catalogued and backed by DATABASE_URL.
 *
 * SECURITY: connection strings resolved here must never be printed,
 * logged, returned to clients, or committed. Only slugs/names leave
 * this module.
 */

const RESERVED_SLUGS = new Set(["api", "uploads", "_next", "favicon.ico", "login"]);

export function normalizeSlug(raw: string | null | undefined): string {
  return (raw ?? "").trim().toLowerCase();
}

/** Shape check only (no catalog/env access): safe for URL parsing anywhere. */
export function isValidSlugFormat(slug: string): boolean {
  return /^[a-z0-9][a-z0-9-]{0,62}$/.test(slug) && !RESERVED_SLUGS.has(slug);
}

export type TenantInfo = { slug: string; name: string };

function titleCaseSlug(slug: string): string {
  return slug
    .split("-")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

export function tenantEnvironmentValue(slug: string, suffix: string): string | undefined {
  const upper = slug.toUpperCase();
  return process.env[`TENANT_${upper.replaceAll("-", "_")}_${suffix}`] ?? process.env[`TENANT_${upper}_${suffix}`];
}

function tenantDisplayName(slug: string): string {
  const configured = tenantEnvironmentValue(slug, "NAME")?.trim();
  return configured ? configured : titleCaseSlug(slug);
}

/** The catalog: every configured tenant. Order follows TENANT_SLUGS. */
export function listTenants(): TenantInfo[] {
  const raw = process.env.TENANT_SLUGS ?? "";
  const slugs = raw
    .split(",")
    .map(normalizeSlug)
    .filter((s) => s.length > 0 && isValidSlugFormat(s));
  const unique = [...new Set(slugs)];
  if (unique.length === 0) {
    // Local-development / preview mode: one "default" tenant on DATABASE_URL.
    return process.env.DATABASE_URL ? [{ slug: "default", name: "Default" }] : [];
  }
  return unique.map((slug) => ({ slug, name: tenantDisplayName(slug) }));
}

export function isCatalogSlug(rawSlug: string | null | undefined): boolean {
  const slug = normalizeSlug(rawSlug);
  if (!isValidSlugFormat(slug)) return false;
  return listTenants().some((t) => t.slug === slug);
}

export function getTenantInfo(rawSlug: string): TenantInfo | null {
  const slug = normalizeSlug(rawSlug);
  return listTenants().find((t) => t.slug === slug) ?? null;
}

/** Database connection string for a tenant. SECRET — never log or expose. */
export function resolveTenantDatabaseUrl(rawSlug: string): string | undefined {
  const slug = normalizeSlug(rawSlug);
  const perTenant = tenantEnvironmentValue(slug, "DATABASE_URL");
  if (perTenant) return perTenant;
  if (slug === "default") return process.env.DATABASE_URL;
  return undefined;
}
