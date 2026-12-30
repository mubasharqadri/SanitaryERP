/* Client-safe URL helpers for path-based tenancy (/{tenant}/...).
 * Pure string functions only — no environment access, safe anywhere. */

const RESERVED_FIRST_SEGMENTS = new Set(["api", "uploads", "_next", "favicon.ico"]);

/** Extract the tenant slug from a pathname like "/shakeel/accounts/chart". */
export function tenantFromPathname(pathname: string | null | undefined): string | null {
  if (!pathname) return null;
  const first = pathname.split("/").filter(Boolean)[0];
  if (!first) return null;
  const slug = first.toLowerCase();
  if (RESERVED_FIRST_SEGMENTS.has(slug)) return null;
  return /^[a-z0-9][a-z0-9-]{0,62}$/.test(slug) ? slug : null;
}

/** Prefix an app-internal path ("/dashboard") with the tenant segment. */
export function tenantPath(slug: string | null | undefined, path: string): string {
  if (!slug) return path;
  if (path === "/") return `/${slug}`;
  return `/${slug}${path.startsWith("/") ? path : `/${path}`}`;
}

/** Prefix an API path ("/api/…") with the tenant segment; idempotent. */
export function tenantApiPath(slug: string | null | undefined, path: string): string {
  if (!slug || !path.startsWith("/api/")) return path;
  return `/${slug}${path}`;
}

/** Strip the tenant segment: "/shakeel/accounts" -> "/accounts"; "/" -> "/". */
export function stripTenantPrefix(pathname: string, slug: string | null | undefined): string {
  if (!slug) return pathname;
  const prefix = `/${slug}`;
  if (pathname === prefix) return "/";
  if (pathname.startsWith(`${prefix}/`)) return pathname.slice(prefix.length);
  return pathname;
}
