import { tenantRoute } from "@/lib/tenant";
import { permitted, forbidden } from "@/lib/authorization";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { parties, partySites, documents, vouchers } from "@/db/schema";
import { eq, and, ilike, or, desc, sql, inArray } from "drizzle-orm";
import { requireTenantUser } from "@/lib/tenant";
import { ensureSeed } from "@/lib/seed";
import { num } from "@/lib/utils";
import { audit, countsTowardSettlement, settlementEffect, settlementAmount, voucherFlow } from "@/lib/posting";
import { scopedWhere, resolveWriteScope, type ScopedUser } from "@/lib/scope";

async function balances(partyId: number, type: string, user: ScopedUser) {
  const ds = scopedWhere(user, documents.companyId, documents.branchId, { branchOperational: true });
  const vs = scopedWhere(user, vouchers.companyId, vouchers.branchId, { branchOperational: true });
  const docs = await db.select().from(documents).where(and(eq(documents.partyId, partyId), ds));
  const vchs = await db.select().from(vouchers).where(and(eq(vouchers.partyId, partyId), vs));
  let invoiced = 0, returned = 0, settled = 0;
  for (const d of docs) {
    if (type === "customer") {
      if (d.docType === "SINV" || d.docType === "POS") invoiced += num(d.grandTotal);
      if (d.docType === "SRET") returned += num(d.grandTotal);
    } else {
      if (d.docType === "PINV") invoiced += num(d.grandTotal);
      if (d.docType === "PRET") returned += num(d.grandTotal);
    }
  }
  for (const v of vchs) {
    // Receipts/payments settle; refunds move money back; pending/bounced cheques never count.
    settled += settlementEffect(v, type) * settlementAmount(v);
  }
  return { invoiced, returned, settled, balance: invoiced - returned - settled };
}

export const dynamic = "force-dynamic";

async function handleGET(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  await ensureSeed();
  const url = new URL(req.url);
  const type = url.searchParams.get("type") ?? undefined;
  const allowedTypes: string[] = [];
  if (await permitted(user, ["customers","sales","pos","customer_receipts","party_ledger","vouchers"])) allowedTypes.push("customer");
  if (await permitted(user, ["vendors","purchases","vendor_payments","party_ledger","vouchers"])) allowedTypes.push("vendor");
  if (!allowedTypes.length || (type && !allowedTypes.includes(type))) return forbidden();
  const search = url.searchParams.get("search") ?? "";
  const id = url.searchParams.get("id");
  const scoped = and(scopedWhere(user as ScopedUser, parties.companyId, parties.branchId, { allowCompanyWide: true }), inArray(parties.type, allowedTypes));
  if (id) {
    const rows = await db.select().from(parties).where(and(eq(parties.id, Number(id)), scoped));
    const p = rows[0];
    if (!p) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const sites = await db.select().from(partySites).where(eq(partySites.partyId, p.id));
    const docScope = scopedWhere(user as ScopedUser, documents.companyId, documents.branchId, { branchOperational: true });
    const docs = await db.select().from(documents).where(and(eq(documents.partyId, p.id), docScope)).orderBy(desc(documents.date)).limit(50);
    const b = await balances(p.id, p.type, user as ScopedUser);
    // ---- Party ledger: docs + settlement vouchers; pending cheques listed but excluded ----
    const vScope = scopedWhere(user as ScopedUser, vouchers.companyId, vouchers.branchId, { branchOperational: true });
    const vchRows = await db.select().from(vouchers)
      .where(and(eq(vouchers.partyId, p.id), vScope, sql`${vouchers.status} != 'Cancelled'`))
      .orderBy(vouchers.date, vouchers.id);
    type LEntry = { date: string; ref: string; label: string; debit: number; credit: number; excluded: boolean; chequeStatus?: string | null; seq: number };
    const ledger: LEntry[] = [];
    const isCust = p.type !== "vendor";
    const opening = num(p.openingBalance);
    let running = opening;
    if (opening !== 0) ledger.push({ date: "", ref: "—", label: "Opening Balance", debit: isCust ? opening : 0, credit: isCust ? 0 : opening, excluded: false, seq: -1 });
    for (const d of docs) {
      const amt = num(d.grandTotal);
      if (isCust && (d.docType === "SINV" || d.docType === "POS")) { running += amt; ledger.push({ date: String(d.date).slice(0, 10), ref: d.docNo, label: "Sales Invoice", debit: amt, credit: 0, excluded: false, seq: d.id }); }
      else if (isCust && d.docType === "SRET") { running -= amt; ledger.push({ date: String(d.date).slice(0, 10), ref: d.docNo, label: "Sales Return", debit: 0, credit: amt, excluded: false, seq: d.id }); }
      else if (!isCust && d.docType === "PINV") { running += amt; ledger.push({ date: String(d.date).slice(0, 10), ref: d.docNo, label: "Purchase Invoice", debit: 0, credit: amt, excluded: false, seq: d.id }); }
      else if (!isCust && d.docType === "PRET") { running -= amt; ledger.push({ date: String(d.date).slice(0, 10), ref: d.docNo, label: "Purchase Return", debit: amt, credit: 0, excluded: false, seq: d.id }); }
    }
    for (const v of vchRows) {
      const flow = voucherFlow(v);
      if (!flow) continue;
      const amt = settlementAmount(v);
      const excluded = !countsTowardSettlement(v);
      const eff = settlementEffect({ ...v, chequeStatus: null, status: "Posted" }, p.type);
      const signed = -eff * amt; // + increases the tracked balance (customer receivable / vendor payable)
      const debit = isCust ? (signed > 0 ? signed : 0) : (signed < 0 ? -signed : 0);
      const credit = isCust ? (signed < 0 ? -signed : 0) : (signed > 0 ? signed : 0);
      if (!excluded) running += signed;
      const label = v.kind === "refund" ? (flow === "in" ? "Refund Received" : "Refund Paid")
        : flow === "in" ? "Receipt" : "Payment";
      ledger.push({ date: String(v.date).slice(0, 10), ref: v.voucherNo, label: `${label}${v.chequeNo ? ` · Chq ${v.chequeNo}` : ""}${v.narration ? ` — ${v.narration}` : ""}`, debit: amt > 0 ? debit : 0, credit: amt > 0 ? credit : 0, excluded, chequeStatus: v.chequeStatus ?? null, seq: 1000000 + v.id });
    }
    ledger.sort((a, b2) => a.date.localeCompare(b2.date) || a.seq - b2.seq);
    // recompute running balance in sorted order (excluded rows do not move it)
    let run2 = opening; const withBalance = ledger.map((e) => { if (!e.excluded && e.seq !== -1) run2 += isCust ? e.debit - e.credit : e.credit - e.debit; return { ...e, balance: Math.round(run2 * 100) / 100 }; });
    return NextResponse.json({ party: { ...p, ...b, outstanding: num(p.openingBalance) + b.balance }, sites, docs, ledger: withBalance });
  }
  const conds = [];
  if (scoped) conds.push(scoped);
  if (type) conds.push(eq(parties.type, type));
  if (search) conds.push(or(ilike(parties.name, `%${search}%`), ilike(parties.city, `%${search}%`), ilike(parties.phone, `%${search}%`))!);
  const rows = await db.select().from(parties).where(conds.length ? and(...conds) : undefined).orderBy(parties.name);
  const out = [];
  for (const p of rows) {
    const b = await balances(p.id, p.type, user as ScopedUser);
    const siteCount = await db.select({ c: sql<number>`count(*)` }).from(partySites).where(eq(partySites.partyId, p.id));
    out.push({ ...p, ...b, outstanding: num(p.openingBalance) + b.balance, siteCount: Number(siteCount[0]?.c ?? 0) });
  }
  return NextResponse.json({ parties: out });
}

async function handlePOST(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  const body = await req.json();
  if (body.action === "site") {
    const { partyId, ...site } = body.site;
    const ps = scopedWhere(user as ScopedUser, parties.companyId, parties.branchId, { allowCompanyWide: true });
    const owner = await db.select({ id: parties.id, type: parties.type }).from(parties).where(and(eq(parties.id, Number(partyId)), ps)).limit(1);
    if (!owner[0]) return NextResponse.json({ error: "Party not found in your selected company/branch" }, { status: 404 });
    if (!(await permitted(user, owner[0].type === "vendor" ? "vendors" : "customers", "edit"))) return forbidden();
    const partyScope = scopedWhere(user as ScopedUser, parties.companyId, parties.branchId, { allowCompanyWide: true });
    const parent = await db.select({ id: parties.id }).from(parties).where(and(eq(parties.id, Number(partyId)), partyScope)).limit(1);
    if (!parent[0]) return NextResponse.json({ error: "Party not found in your selected company/branch" }, { status: 404 });
    const rows = await db.insert(partySites).values({ partyId: Number(partyId), ...site, creditLimit: String(site.creditLimit ?? 0) }).returning();
    await audit(user.id, user.username, "create", "party_sites", String(rows[0].id), rows[0]);
    return NextResponse.json({ site: rows[0] });
  }
  if (body.action === "site-delete" || body.action === "site-toggle") {
    const siteScope = scopedWhere(user as ScopedUser, parties.companyId, parties.branchId, {allowCompanyWide:true});
    const owner = (await db.select({type:parties.type}).from(partySites).innerJoin(parties, eq(partySites.partyId, parties.id)).where(and(eq(partySites.id, Number(body.siteId)), siteScope)).limit(1))[0];
    if (!owner || !(await permitted(user, owner.type === "vendor" ? "vendors" : "customers", body.action === "site-delete" ? "del" : "edit"))) return forbidden();
  }
  if (body.action === "site-delete") {
    await db.delete(partySites).where(eq(partySites.id, Number(body.siteId)));
    await audit(user.id, user.username, "delete", "party_sites", String(body.siteId), {});
    return NextResponse.json({ ok: true });
  }
  if (body.action === "site-toggle") {
    const r = await db.select().from(partySites).where(eq(partySites.id, Number(body.siteId)));
    if (!r[0]) return NextResponse.json({ error: "Not found" }, { status: 404 });
    await db.update(partySites).set({ isClosed: !r[0].isClosed }).where(eq(partySites.id, Number(body.siteId)));
    return NextResponse.json({ ok: true });
  }
  const p = body.party ?? body;
  if (!["customer","vendor"].includes(p.type) || !(await permitted(user, p.type === "vendor" ? "vendors" : "customers", "create"))) return forbidden();
  let writeScope;
  try { writeScope = await resolveWriteScope(user as ScopedUser, p.companyId ? Number(p.companyId) : undefined, p.branchId ? Number(p.branchId) : undefined); }
  catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : "Invalid company/branch" }, { status: 400 }); }
  const rows = await db.insert(parties).values({
    type: p.type, name: p.name, cnic: p.cnic ?? null, ntn: p.ntn ?? null, strn: p.strn ?? null,
    phone: p.phone ?? null, mobile: p.mobile ?? null, email: p.email ?? null,
    area: p.area ?? null, city: p.city ?? null,
    openingBalance: String(p.openingBalance ?? 0), creditLimit: String(p.creditLimit ?? 0),
    salesmanId: p.salesmanId ? Number(p.salesmanId) : null,
    filerStatus: p.filerStatus ?? "filer", salesTaxRegistered: p.salesTaxRegistered ?? false,
    province: p.province ?? null, contactPerson: p.contactPerson || null, contactPic: p.contactPic || null,
    nameUrdu: p.nameUrdu || null,
    companyId: writeScope.companyId, branchId: writeScope.branchId, active: p.active ?? true,
  }).returning();
  await audit(user.id, user.username, "create", "parties", String(rows[0].id), rows[0]);
  return NextResponse.json({ party: rows[0] });
}

async function handlePUT(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  const body = await req.json();
  const url = new URL(req.url);
  const id = Number(body.id ?? url.searchParams.get("id"));
  const p = body.party ?? body;
  const rowScope = scopedWhere(user as ScopedUser, parties.companyId, parties.branchId, { allowCompanyWide: true });
  const existing = await db.select().from(parties).where(and(eq(parties.id, id), rowScope)).limit(1);
  if (!existing[0]) return NextResponse.json({ error: "Party not found in your selected company/branch" }, { status: 404 });
  if (!(await permitted(user, existing[0].type === "vendor" ? "vendors" : "customers", "edit"))) return forbidden();
  await db.update(parties).set({
    name: p.name, cnic: p.cnic, ntn: p.ntn, strn: p.strn, phone: p.phone, mobile: p.mobile,
    email: p.email, area: p.area, city: p.city,
    openingBalance: p.openingBalance !== undefined ? String(p.openingBalance) : undefined,
    creditLimit: p.creditLimit !== undefined ? String(p.creditLimit) : undefined,
    salesmanId: p.salesmanId === null || p.salesmanId === "" ? null : (p.salesmanId !== undefined ? Number(p.salesmanId) : undefined),
    filerStatus: p.filerStatus, salesTaxRegistered: p.salesTaxRegistered, province: p.province,
    contactPerson: p.contactPerson !== undefined ? (p.contactPerson || null) : undefined,
    nameUrdu: p.nameUrdu !== undefined ? (p.nameUrdu || null) : undefined,
    contactPic: p.contactPic, documents: p.documents,
    active: p.active, updatedAt: new Date(),
  }).where(and(eq(parties.id, id), rowScope));
  await audit(user.id, user.username, "update", "parties", String(id), p);
  return NextResponse.json({ ok: true });
}

async function handleDELETE(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  const url = new URL(req.url);
  const id = Number(url.searchParams.get("id"));
  const rowScope = scopedWhere(user as ScopedUser, parties.companyId, parties.branchId, { allowCompanyWide: true });
  const existing = (await db.select({type:parties.type}).from(parties).where(and(eq(parties.id,id),rowScope)).limit(1))[0];
  if (!existing || !(await permitted(user, existing.type === "vendor" ? "vendors" : "customers", "del"))) return forbidden();
  await db.delete(parties).where(and(eq(parties.id, id), rowScope));
  await audit(user.id, user.username, "delete", "parties", String(id), {});
  return NextResponse.json({ ok: true });
}

export const GET = tenantRoute(handleGET);
export const POST = tenantRoute(handlePOST);
export const PUT = tenantRoute(handlePUT);
export const DELETE = tenantRoute(handleDELETE);
