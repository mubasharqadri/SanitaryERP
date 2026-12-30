import { tenantRoute } from "@/lib/tenant";
import { permitted, forbidden } from "@/lib/authorization";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { accounts, voucherLines, vouchers, branches } from "@/db/schema";
import { eq, sql, and, gte, lte } from "drizzle-orm";
import { requireTenantUser } from "@/lib/tenant";
import { ensureSeed } from "@/lib/seed";
import { num } from "@/lib/utils";
import { audit } from "@/lib/posting";
import { scopedWhere, resolveWriteScope, type ScopedUser } from "@/lib/scope";

export const dynamic = "force-dynamic";

async function handleGET(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  if (!(await permitted(user, ["chart","trial","pl","balance_sheet","vouchers","general_ledger","cash_flow","funds_flow","account_notes"]))) return forbidden();
  await ensureSeed();
  
  const url = new URL(req.url);
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  const masterScope = scopedWhere(user as ScopedUser, accounts.companyId, accounts.branchId, { allowCompanyWide: true });
  const voucherScope = scopedWhere(user as ScopedUser, vouchers.companyId, vouchers.branchId, { branchOperational: true });

  // Branch mode: "branch" (session branch, default) | "consolidated" (all branches of the company)
  // | "comparative" (consolidated totals + per-branch split). Optional branchId pins one branch.
  const mode = user.role === "admin" ? (url.searchParams.get("mode") ?? "branch") : "branch";
  const su = user as ScopedUser;
  const companyOnlyScope = su.companyId != null ? eq(vouchers.companyId, su.companyId) : voucherScope;
  const pinBranch = user.role === "admin" && url.searchParams.get("branchId") ? Number(url.searchParams.get("branchId")) : null;

  const rows = await db.select().from(accounts).where(masterScope).orderBy(accounts.code);

  const conds = [eq(vouchers.status, "Posted")];
  if (mode === "consolidated" || mode === "comparative") { if (companyOnlyScope) conds.push(companyOnlyScope); }
  else if (pinBranch) { if (companyOnlyScope) conds.push(companyOnlyScope); conds.push(eq(vouchers.branchId, pinBranch)); }
  else if (voucherScope) conds.push(voucherScope);
  if (from) conds.push(gte(vouchers.date, from));
  if (to) conds.push(lte(vouchers.date, to));

  // ledger sums per account filtered by date range
  const sums = await db
    .select({
      accountId: voucherLines.accountId,
      dr: sql<string>`coalesce(sum(${voucherLines.debit}),0)`,
      cr: sql<string>`coalesce(sum(${voucherLines.credit}),0)`,
    })
    .from(voucherLines)
    .innerJoin(vouchers, eq(voucherLines.voucherId, vouchers.id))
    .where(and(...conds))
    .groupBy(voucherLines.accountId);

  const map: Record<number, { dr: number; cr: number }> = {};
  for (const s of sums) if (s.accountId) map[s.accountId] = { dr: num(s.dr), cr: num(s.cr) };

  const out = rows.map((a) => {
    const m = map[a.id] ?? { dr: 0, cr: 0 };
    const tdr = num(a.openingDebit) + m.dr;
    const tcr = num(a.openingCredit) + m.cr;
    return { ...a, periodDr: m.dr, periodCr: m.cr, totalDr: tdr, totalCr: tcr, balance: tdr - tcr };
  });

  if (mode === "comparative") {
    const brConds = [eq(vouchers.status, "Posted")];
    if (companyOnlyScope) brConds.push(companyOnlyScope);
    if (from) brConds.push(gte(vouchers.date, from));
    if (to) brConds.push(lte(vouchers.date, to));
    const bsums = await db
      .select({
        accountId: voucherLines.accountId, branchId: vouchers.branchId,
        dr: sql<string>`coalesce(sum(${voucherLines.debit}),0)`,
        cr: sql<string>`coalesce(sum(${voucherLines.credit}),0)`,
      })
      .from(voucherLines)
      .innerJoin(vouchers, eq(voucherLines.voucherId, vouchers.id))
      .where(and(...brConds))
      .groupBy(voucherLines.accountId, vouchers.branchId);
    const byBranch: Record<number, Record<number, { dr: number; cr: number }>> = {};
    for (const b of bsums) {
      if (!b.accountId) continue;
      const bid = b.branchId ?? 0;
      byBranch[b.accountId] = byBranch[b.accountId] ?? {};
      byBranch[b.accountId][bid] = { dr: num(b.dr), cr: num(b.cr) };
    }
    const branchRows = su.companyId != null
      ? await db.select({ id: branches.id, name: branches.name, isHeadOffice: branches.isHeadOffice }).from(branches).where(eq(branches.companyId, su.companyId)).orderBy(sql`${branches.isHeadOffice} desc`, branches.name)
      : [];
    return NextResponse.json({ accounts: out, mode, branches: branchRows, byBranch });
  }

  return NextResponse.json({ accounts: out, mode });
}

async function handlePOST(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  if (!(await permitted(user, "chart", "create"))) return forbidden();
  const body = await req.json();
  let writeScope;
  try { writeScope = await resolveWriteScope(user as ScopedUser, body.companyId ? Number(body.companyId) : undefined, body.branchId ? Number(body.branchId) : undefined); }
  catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : "Invalid company/branch" }, { status: 400 }); }
  try {
    const rows = await db.insert(accounts).values({
      code: body.code, name: body.name, type: body.type,
      companyId: writeScope.companyId, branchId: writeScope.branchId,
      parentId: body.parentId ? Number(body.parentId) : null,
      openingDebit: String(body.openingDebit ?? 0), openingCredit: String(body.openingCredit ?? 0),
      prevYearDebit: String(body.prevYearDebit ?? 0), prevYearCredit: String(body.prevYearCredit ?? 0),
      active: body.active ?? true,
    }).returning();
    await audit(user.id, user.username, "create", "accounts", String(rows[0].id), rows[0]);
    return NextResponse.json({ account: rows[0] });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Insert failed";
    if (msg.includes("duplicate") || msg.includes("unique")) return NextResponse.json({ error: `Account code "${body.code}" already exists.` }, { status: 400 });
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

async function handlePUT(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  if (!(await permitted(user, "chart", "edit"))) return forbidden();
  const body = await req.json();
  const id = Number(body.id);
  const rowScope = scopedWhere(user as ScopedUser, accounts.companyId, accounts.branchId, { allowCompanyWide: true });
  const existing = await db.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.id, id), rowScope)).limit(1);
  if (!existing[0]) return NextResponse.json({ error: "Account not found in your selected company/branch" }, { status: 404 });
  await db.update(accounts).set({
    code: body.code, name: body.name, type: body.type,
    openingDebit: body.openingDebit !== undefined ? String(body.openingDebit) : undefined,
    openingCredit: body.openingCredit !== undefined ? String(body.openingCredit) : undefined,
    prevYearDebit: body.prevYearDebit !== undefined ? String(body.prevYearDebit) : undefined,
    prevYearCredit: body.prevYearCredit !== undefined ? String(body.prevYearCredit) : undefined,
    active: body.active, updatedAt: new Date(),
  }).where(and(eq(accounts.id, id), rowScope));
  await audit(user.id, user.username, "update", "accounts", String(body.id), body);
  return NextResponse.json({ ok: true });
}

async function handleDELETE(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  if (!(await permitted(user, "chart", "del"))) return forbidden();
  const url = new URL(req.url);
  const id = Number(url.searchParams.get("id"));
  const rowScope = scopedWhere(user as ScopedUser, accounts.companyId, accounts.branchId, { allowCompanyWide: true });
  try {
    await db.delete(accounts).where(and(eq(accounts.id, id), rowScope));
  } catch {
    return NextResponse.json({ error: "Cannot delete: this account has voucher entries." }, { status: 400 });
  }
  await audit(user.id, user.username, "delete", "accounts", String(id), {});
  return NextResponse.json({ ok: true });
}

export const GET = tenantRoute(handleGET);
export const POST = tenantRoute(handlePOST);
export const PUT = tenantRoute(handlePUT);
export const DELETE = tenantRoute(handleDELETE);
