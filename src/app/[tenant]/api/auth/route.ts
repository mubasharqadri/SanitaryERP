import { tenantRoute } from "@/lib/tenant";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { users, companies, branches } from "@/db/schema";
import { eq, and } from "drizzle-orm";
import { verifyLoginPassword, issueSession, revokeCurrentSession, sessionCookie, clearSessionCookie, legacyClearSessionCookie, getSessionUser, getUserPermissions } from "@/lib/auth";
import { ensureSeed } from "@/lib/seed";
import { clearDurableLoginAttempts, loginSourceBudget, reserveLoginAttempt } from "@/lib/rate-limit";
import { enterTenant } from "@/lib/tenant";
import { normalizeSlug as normalizeTenantSlug } from "@/lib/tenant-catalog";
import { readBodyBounded, RequestTooLarge } from "@/lib/request-security";
import { tenantDemoMode } from "@/lib/demo-lifecycle";

export const dynamic = "force-dynamic";

async function handleGET(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant: rawTenant } = await ctx.params;
  const tenant = normalizeTenantSlug(rawTenant);
  const gate = enterTenant(tenant);
  if (gate) return gate;
  const url = new URL(req.url);
  if (url.searchParams.get("options") === "1") {
    // Public pre-login lookup. On a brand-new tenant database this used to
    // return an empty company list (or fail outright before migrations),
    // leaving the login page with nothing to select. Best-effort seed
    // first: when SEED_ADMIN_PASSWORD/SEED_CASHIER_PASSWORD are configured
    // the tenant initializes itself here; when they are missing (or tables
    // do not exist yet) seeding simply fails silently and the queries
    // below produce the existing clear error/empty states.
    try {
      await ensureSeed();
    } catch {
      // Fresh/unmigrated database without seed credentials: fall through.
    }
    try {
      const companyRows = await db.select({ id: companies.id, name: companies.name, isDefault: companies.isDefault })
        .from(companies).orderBy(companies.name);
      const branchRows = await db.select({ id: branches.id, companyId: branches.companyId, code: branches.code, name: branches.name, isHeadOffice: branches.isHeadOffice })
        .from(branches).where(eq(branches.active, true)).orderBy(branches.name);
      return NextResponse.json({ companies: companyRows, branches: branchRows });
    } catch {
      return NextResponse.json(
        { error: "Company and branch list is unavailable right now. Please try again in a moment." },
        { status: 503 },
      );
    }
  }
  await ensureSeed();

  const user = await getSessionUser();
  if (!user) return NextResponse.json({ user: null }, { status: 401 });
  const dbu = await db.select({ picture: users.picture }).from(users).where(eq(users.id, user.id)).limit(1);
  const company = user.companyId ? await db.select({ name: companies.name }).from(companies).where(eq(companies.id, user.companyId)).limit(1) : [];
  const branch = user.branchId ? await db.select({ name: branches.name }).from(branches).where(eq(branches.id, user.branchId)).limit(1) : [];
  const perms = await getUserPermissions(user.id);
  return NextResponse.json({
    user: { ...user, picture: dbu[0]?.picture ?? null, companyName: company[0]?.name ?? null, branchName: user.allBranches ? "All Branches" : branch[0]?.name ?? null },
    permissions: perms,
    demoMode:(await tenantDemoMode(tenant))==="demo",
  });
}

async function handlePOST(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant: rawTenant } = await ctx.params;
  const tenant = normalizeTenantSlug(rawTenant);
  const gate = enterTenant(tenant);
  if (gate) return gate;
  let body: Record<string,unknown>;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(await readBodyBounded(req, 16 * 1024)));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid body");
    body = parsed as Record<string,unknown>;
  } catch (error) {
    return NextResponse.json({error:error instanceof RequestTooLarge ? "Request body too large" : "Invalid login request"},{status:error instanceof RequestTooLarge?413:400});
  }
  if (body.action === "logout") {
    await revokeCurrentSession();
    const res = NextResponse.json({ ok: true });
    res.headers.set("Set-Cookie", clearSessionCookie(tenant));
    res.headers.append("Set-Cookie", legacyClearSessionCookie());
    return res;
  }

  const { username, password } = body as { username?: string; password?: string };
  if (typeof username !== "string" || typeof password !== "string" || !username.trim() || !password || username.length > 60 || Buffer.byteLength(password,"utf8") > 1024) return NextResponse.json({ error: "Username and password required" }, { status: 400 });
  try {
    await ensureSeed();
  } catch {
    return NextResponse.json({error:"Server database is not ready yet. Contact the administrator."},{status:503});
  }
  const source = loginSourceBudget(req, tenant);
  const sourceLimit = await reserveLoginAttempt(source.key, source.max);
  if (!sourceLimit.allowed) return NextResponse.json({error:"Too many login requests. Try again later."},{status:429,headers:{"Retry-After":String(sourceLimit.retryAfter)}});
  const loginKey = `${tenant}:${username.trim().toLowerCase().slice(0, 60)}`;
  const limit = await reserveLoginAttempt(loginKey);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: "Too many failed login attempts. Try again later." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfter) } },
    );
  }

  const rows = await db.select().from(users).where(eq(users.username, username.trim())).limit(1);
  const u = rows[0];
  const passwordValid = await verifyLoginPassword(password, u?.active ? u.passwordHash : undefined);
  if (!u || !u.active || !passwordValid) {
    return NextResponse.json({ error: "Invalid username or password" }, { status: 401 });
  }

  const companyId = Number(body.companyId);
  if (!Number.isInteger(companyId) || companyId <= 0) return NextResponse.json({ error: "Select a company before signing in." }, { status: 400 });
  const companyRows = await db.select().from(companies).where(eq(companies.id, companyId)).limit(1);
  const company = companyRows[0];
  if (!company) return NextResponse.json({ error: "Selected company was not found." }, { status: 400 });

  const selectedBranchId = body.branchId === "" || body.branchId === null || body.branchId === undefined ? null : Number(body.branchId);
  let branch: typeof branches.$inferSelect | null = null;
  if (selectedBranchId !== null) {
    if (!Number.isSafeInteger(selectedBranchId) || selectedBranchId < 1) return NextResponse.json({error:"Invalid branch selection."},{status:400});
    const b = await db.select().from(branches).where(and(eq(branches.id, selectedBranchId), eq(branches.companyId, companyId), eq(branches.active, true))).limit(1);
    if (!b[0]) return NextResponse.json({ error: "Selected branch does not belong to this company or is inactive." }, { status: 400 });
    branch = b[0];
  }

  if (u.role !== "admin") {
    if (u.companyId !== companyId) return NextResponse.json({ error: "Your user account is not assigned to this company." }, { status: 403 });
    if (u.branchId == null) return NextResponse.json({ error: "Your user account has no assigned branch. Ask a company administrator to assign one." }, { status: 403 });
    if (selectedBranchId !== u.branchId) return NextResponse.json({ error: "Your user account is not assigned to this branch." }, { status: 403 });
  }

  const session = {
    tenant,
    id: u.id, username: u.username, fullName: u.fullName, role: u.role, picture: u.picture ?? null,
    companyId, branchId: selectedBranchId, companyName: company.name,
    branchName: branch?.name ?? null,
    allBranches: u.role === "admin" && selectedBranchId === null,
  };
  await clearDurableLoginAttempts(loginKey);
  const res = NextResponse.json({ ok: true, user: session });
  res.headers.set("Set-Cookie", sessionCookie(await issueSession(session, u.passwordHash, u.updatedAt), tenant));
  // Drop any pre-tenancy Path=/ cookie so it can never shadow this tenant's.
  res.headers.append("Set-Cookie", legacyClearSessionCookie());
  return res;
}

export const GET = tenantRoute(handleGET);
export const POST = tenantRoute(handlePOST);
