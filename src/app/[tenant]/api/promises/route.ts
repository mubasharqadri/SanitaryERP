import { tenantRoute } from "@/lib/tenant";
import { permitted, forbidden } from "@/lib/authorization";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { parties, vouchers, paymentPromises } from "@/db/schema";
import { eq, and } from "drizzle-orm";
import { requireTenantUser } from "@/lib/tenant";
import { ensureSeed } from "@/lib/seed";
import { num, todayISO } from "@/lib/utils";
import { audit, round2 } from "@/lib/posting";
import { scopedWhere, resolveWriteScope, type ScopedUser } from "@/lib/scope";

export const dynamic = "force-dynamic";

async function handleGET(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  if (!(await permitted(user, "payment_promises"))) return forbidden();
  await ensureSeed();
  const url = new URL(req.url);
  const status = url.searchParams.get("status") ?? "open";
  const direction = url.searchParams.get("direction") ?? "";
  const partyId = url.searchParams.get("partyId") ?? "";
  const scope = scopedWhere(user as ScopedUser, paymentPromises.companyId, paymentPromises.branchId, { allowCompanyWide: true });
  const conds = [];
  if (scope) conds.push(scope);
  if (status !== "all") conds.push(eq(paymentPromises.status, status));
  if (direction) conds.push(eq(paymentPromises.direction, direction));
  if (partyId) conds.push(eq(paymentPromises.partyId, Number(partyId)));
  const rows = await db.select().from(paymentPromises)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(paymentPromises.promisedDate, paymentPromises.id)
    .limit(500);

  const allP = await db.select({ id: parties.id, name: parties.name, type: parties.type, phone: parties.phone })
    .from(parties).where(scopedWhere(user as ScopedUser, parties.companyId, parties.branchId, { allowCompanyWide: true }));
  const pmap: Record<number, { name: string; type: string; phone: string | null }> = {};
  for (const p of allP) pmap[p.id] = p;

  const vIds = [...new Set(rows.map((r) => r.voucherId).filter((x): x is number => !!x))];
  const vRows = vIds.length ? await db.select({ id: vouchers.id, voucherNo: vouchers.voucherNo }).from(vouchers) : [];
  const vmap: Record<number, string> = {};
  for (const v of vRows) if (vIds.includes(v.id)) vmap[v.id] = v.voucherNo;

  // Full chain history for each promise (walk previousPromiseId links)
  const allChain = await db.select().from(paymentPromises);
  const byId: Record<number, typeof allChain[number]> = {};
  for (const r of allChain) byId[r.id] = r;

  const out = rows.map((r) => {
    const history: string[] = [];
    let guard = 0;
    let prev = r.previousPromiseId;
    while (prev && byId[prev] && guard++ < 50) {
      history.unshift(String(byId[prev].promisedDate).slice(0, 10));
      prev = byId[prev].previousPromiseId;
    }
    return {
      ...r,
      partyName: r.partyId ? pmap[r.partyId]?.name ?? "—" : "—",
      partyType: r.partyId ? pmap[r.partyId]?.type ?? "" : "",
      partyPhone: r.partyId ? pmap[r.partyId]?.phone ?? null : null,
      voucherNo: r.voucherId ? vmap[r.voucherId] ?? null : null,
      history,
    };
  });
  return NextResponse.json({ rows: out, today: todayISO() });
}

async function handlePOST(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  if (!(await permitted(user, "payment_promises", "edit"))) return forbidden();
  await ensureSeed();
  const body = await req.json().catch(() => ({}));
  const action = String(body.action || "create");
  const scope = scopedWhere(user as ScopedUser, paymentPromises.companyId, paymentPromises.branchId, { allowCompanyWide: true });

  if (action === "create") {
    const partyId = Number(body.partyId);
    const promisedDate = String(body.promisedDate || "").slice(0, 10);
    if (!partyId || !promisedDate) return NextResponse.json({ error: "Party and promise date are required" }, { status: 400 });
    const partyScope = scopedWhere(user as ScopedUser, parties.companyId, parties.branchId, { allowCompanyWide: true });
    const partyRows = await db.select().from(parties).where(and(eq(parties.id, partyId), partyScope)).limit(1);
    if (!partyRows[0]) return NextResponse.json({ error: "Party not found" }, { status: 404 });
    let writeScope;
    try { writeScope = await resolveWriteScope(user as ScopedUser, partyRows[0].companyId ?? undefined, partyRows[0].branchId ?? undefined); }
    catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : "Invalid company/branch" }, { status: 400 }); }
    const rows = await db.insert(paymentPromises).values({
      partyId, voucherId: body.voucherId ? Number(body.voucherId) : null,
      direction: partyRows[0].type === "vendor" ? "payable" : "receivable",
      promisedDate,
      amount: body.amount !== undefined && body.amount !== "" ? String(round2(num(body.amount))) : null,
      note: body.note ? String(body.note) : null,
      companyId: writeScope.companyId, branchId: writeScope.branchId, createdBy: user.id,
    }).returning();
    await audit(user.id, user.username, "create", "payment_promises", String(rows[0].id), rows[0]);
    return NextResponse.json({ promise: rows[0] });
  }

  const id = Number(body.id);
  const existing = await db.select().from(paymentPromises).where(and(eq(paymentPromises.id, id), scope)).limit(1);
  const old = existing[0];
  if (!old) return NextResponse.json({ error: "Promise not found" }, { status: 404 });

  if (action === "fulfill") {
    if (old.status !== "open") return NextResponse.json({ error: "Only an open promise can be fulfilled" }, { status: 400 });
    await db.update(paymentPromises).set({ status: "fulfilled", fulfilledAt: new Date(), updatedAt: new Date() }).where(eq(paymentPromises.id, id));
    await audit(user.id, user.username, "update", "payment_promises", String(id), { action: "fulfill" });
    return NextResponse.json({ ok: true });
  }

  if (action === "cancel") {
    await db.update(paymentPromises).set({ status: "cancelled", updatedAt: new Date() }).where(eq(paymentPromises.id, id));
    await audit(user.id, user.username, "update", "payment_promises", String(id), { action: "cancel" });
    return NextResponse.json({ ok: true });
  }

  if (action === "reschedule") {
    const newDate = String(body.newDate || "").slice(0, 10);
    if (!newDate) return NextResponse.json({ error: "New date is required" }, { status: 400 });
    if (old.status !== "open") return NextResponse.json({ error: "Only an open promise can be rescheduled" }, { status: 400 });
    const created = await db.transaction(async (tx) => {
      await tx.update(paymentPromises).set({
        status: "rescheduled", rescheduleReason: body.reason ? String(body.reason) : null, updatedAt: new Date(),
      }).where(eq(paymentPromises.id, id));
      const rows = await tx.insert(paymentPromises).values({
        partyId: old.partyId, voucherId: old.voucherId, direction: old.direction,
        promisedDate: newDate, amount: old.amount,
        note: body.note ? String(body.note) : old.note,
        previousPromiseId: old.id,
        companyId: old.companyId, branchId: old.branchId, createdBy: user.id,
      }).returning();
      await audit(user.id, user.username, "create", "payment_promises", String(rows[0].id), { action: "reschedule", from: old.id, fromDate: String(old.promisedDate).slice(0, 10), toDate: newDate }, tx);
      return rows[0];
    });
    return NextResponse.json({ promise: created, ok: true });
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}

export const GET = tenantRoute(handleGET);
export const POST = tenantRoute(handlePOST);
