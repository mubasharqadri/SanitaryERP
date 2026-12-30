import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

/*
 * Tenant-routing guard (defense in depth — every page/API ALSO verifies
 * tenant + session server-side; see src/lib/tenant.ts).
 * Protected ERP sections live under /{tenant}/<section>/...; without a
 * session cookie the visitor is sent to that tenant's login page.
 * The session cookie itself is Path-scoped to /{tenant}, so a browser
 * only ever sends the correct tenant's cookie here.
 */
const PROTECTED_SECTIONS = ["dashboard", "customers", "vendors", "inventory", "pos", "accounts", "reports", "settings", "audit-log"];
const RESERVED_FIRST_SEGMENTS = new Set(["api", "uploads", "_next", "favicon.ico"]);

export function middleware(req: NextRequest) {
  const path = req.nextUrl.pathname;
  const segments = path.split("/").filter(Boolean);
  const tenant = segments[0];
  const section = segments[1];
  if (!tenant || !section || RESERVED_FIRST_SEGMENTS.has(tenant)) return NextResponse.next();
  if (!PROTECTED_SECTIONS.includes(section)) return NextResponse.next();

  const token = req.cookies.get("erp_session")?.value;
  if (!token) {
    const url = req.nextUrl.clone();
    url.pathname = `/${tenant}/login`;
    url.searchParams.set("next", path);
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  // NOTE: must stay a static literal so Next can parse it at build time.
  matcher: [
    "/:tenant/dashboard/:path*",
    "/:tenant/customers/:path*",
    "/:tenant/vendors/:path*",
    "/:tenant/inventory/:path*",
    "/:tenant/pos/:path*",
    "/:tenant/accounts/:path*",
    "/:tenant/reports/:path*",
    "/:tenant/settings/:path*",
    "/:tenant/audit-log/:path*",
  ],
};
