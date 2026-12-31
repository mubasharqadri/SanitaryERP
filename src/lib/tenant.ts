import { NextResponse } from "next/server";
import { enterTenantContext, runTenantContext } from "@/db";
import { isCatalogSlug, normalizeSlug } from "@/lib/tenant-catalog";
import { isPublicApi, mutationOriginAllowed } from "@/lib/request-security";
import { guardDemoMutation, DemoResetError } from "@/lib/demo-lifecycle";
import { decodeSession, getSessionCookieValues, getSessionUser, type SessionUser } from "@/lib/auth";

/*
 * Per-request tenant guard. EVERY API route handler, page/layout and
 * server action must run through here (middleware/layout checks alone
 * are never enough):
 *   1. the slug from the URL must exist in the tenant catalog;
 *   2. that tenant's context is entered, so all `db` queries hit ONLY
 *      that tenant's own database;
 *   3. for protected routes, the signed session must exist, be bound
 *      to the SAME tenant, and belong to an active user of that
 *      tenant's database (enforced inside getSessionUser).
 */

export function enterTenant(rawSlug: string): NextResponse | null {
  const slug = normalizeSlug(rawSlug);
  if (!isCatalogSlug(slug)) {
    return NextResponse.json({ error: "Unknown tenant" }, { status: 404 });
  }
  enterTenantContext(slug);
  return null;
}

export async function requireTenantUser(
  rawSlug: string,
): Promise<{ user: SessionUser } | { response: NextResponse }> {
  const gate = enterTenant(rawSlug);
  if (gate) return { response: gate };
  const user = await getSessionUser();
  if (!user) {
    return { response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  }
  return { user };
}

/**
 * Legacy uploads route (pre-tenant URLs like /api/uploads/<file>): the
 * tenant is taken from the signed session's own tenant claim — never
 * from the URL or client input — then the full session is verified
 * against that tenant's database.
 */
export async function requireUserFromTokenTenant(): Promise<SessionUser | null> {
  // Browsers may hold several erp_session cookies (legacy Path=/ plus
  // tenant-scoped ones); try each signed token's tenant claim in turn.
  for (const value of await getSessionCookieValues()) {
    const decoded = decodeSession(value);
    const claimed = decoded?.tenant ? normalizeSlug(decoded.tenant) : "";
    if (!claimed || enterTenant(claimed)) continue;
    const user = await getSessionUser();
    if (user) return user;
  }
  return null;
}

/** Preserve the tenant context for the entire route promise, not only one call. */
export function tenantRoute<P extends {tenant:string}>(handler: (req:Request, ctx:{params:Promise<P>})=>Promise<Response>, options?:{lifecycleExclusive?:boolean}) {
  return async (req:Request, ctx:{params:Promise<P>}) => {
    const slug=normalizeSlug((await ctx.params).tenant);
    if (!isCatalogSlug(slug)) return NextResponse.json({error:"Unknown tenant"},{status:404});
    if (!mutationOriginAllowed(req)) return NextResponse.json({error:"Cross-origin write requests are not allowed."},{status:403,headers:{"Cache-Control":"private, no-store"}});
    try {
      const response = await runTenantContext(slug,()=> !options?.lifecycleExclusive && !["GET","HEAD","OPTIONS"].includes(req.method) ? guardDemoMutation(slug,()=>handler(req,ctx)) : handler(req,ctx));
      if (!isPublicApi(req)) response.headers.set("Cache-Control","private, no-store");
      return response;
    } catch(e) {
      if(e instanceof DemoResetError)return NextResponse.json({error:e.message},{status:e.status,headers:{"Cache-Control":"private, no-store"}});
      // PostgreSQL/driver exception strings can contain full SQL, values and credentials.
      // Do not disclose them to clients or shared deployment logs.
      console.error("Tenant API request failed", { method:req.method });
      return NextResponse.json({error:"Server could not complete the request. Try again or contact the administrator."},{status:500,headers:{"Cache-Control":"private, no-store"}});
    }
  };
}
