import { validateReferences } from "@/lib/write-validation";
import { validateVoucherLines } from "@/lib/financial-validation";
import { tenantRoute } from "@/lib/tenant";
import { claimImportPosting, completeImportPosting, importPostingErrorResponse, getImportPosting } from "@/lib/import-posting";
import { permitted, forbidden } from "@/lib/authorization";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { vouchers, voucherLines } from "@/db/schema";
import { eq, desc, and } from "drizzle-orm";
import { can } from "@/lib/auth";
import { requireTenantUser } from "@/lib/tenant";
import { ensureSeed } from "@/lib/seed";
import { num, todayISO } from "@/lib/utils";
import { nextVoucherNo, audit, round2, accountIdByCode, settlementAmount } from "@/lib/posting";
import { scopedWhere, resolveWriteScope, type ScopedUser } from "@/lib/scope";

export const dynamic = "force-dynamic";

async function handleGET(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  if (!(await permitted(user, ["vouchers","customer_receipts","vendor_payments","cheque_clearance"]))) return forbidden();
  await ensureSeed();
  const url = new URL(req.url);
  const id = url.searchParams.get("id");
  const type = url.searchParams.get("type");
  const scope = scopedWhere(user as ScopedUser, vouchers.companyId, vouchers.branchId, { branchOperational: true });
  if (id) {
    const v = await db.select().from(vouchers).where(and(eq(vouchers.id, Number(id)), scope));
    if (!v[0]) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const lines = await db.select().from(voucherLines).where(eq(voucherLines.voucherId, Number(id)));
    return NextResponse.json({ voucher: v[0], lines });
  }
  const rows = await db.select().from(vouchers).where(and(scope, type ? eq(vouchers.voucherType, type) : undefined)).orderBy(desc(vouchers.date), desc(vouchers.id)).limit(300);
  return NextResponse.json({ vouchers: rows });
}

async function handlePOST(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  const body = await req.json();
  // ---- Cheque clearance (permission-gated) ----
  if (body.action === "clear-cheque" || body.action === "bounce-cheque") {
    if (!(await can(user as never, "cheque_clearance", "edit"))) {
      return NextResponse.json({ error: "You are not authorized to clear/bounce cheques. Ask the admin to grant the 'cheque_clearance' (Edit) right to your user (Settings → Permissions)." }, { status: 403 });
    }
    const scope = scopedWhere(user as ScopedUser, vouchers.companyId, vouchers.branchId, { branchOperational: true });
    const vId = Number(body.id ?? body.voucherId);
    const rows = await db.select().from(vouchers).where(and(eq(vouchers.id, vId), scope)).limit(1);
    const v = rows[0];
    if (!v) return NextResponse.json({ error: "Voucher not found" }, { status: 404 });
    if (v.chequeStatus !== "pending") return NextResponse.json({ error: `Cheque is not pending (current: ${v.chequeStatus ?? "none"})` }, { status: 400 });
    const isClear = body.action === "clear-cheque";
    const actDate = String(body.date || todayISO()).slice(0, 10);
    const amt = round2(num(v.chequeAmount) || settlementAmount(v));
    const flowIn = v.flow !== "out";
    const discount = round2(num(v.earlyDiscount)+num(v.discount));
    const restored = round2(amt+discount);
    const outcome = await db.transaction(async (tx) => {
      const locked=(await tx.select({status:vouchers.chequeStatus, posted:vouchers.status}).from(vouchers).where(and(eq(vouchers.id,vId),scope)).for("update").limit(1))[0];
      if (!locked || locked.status !== "pending" || locked.posted !== "Posted") throw new Error("Cheque is no longer pending");
      const bankId = await accountIdByCode("1002", tx, v.companyId);
      const handId = await accountIdByCode("1110", tx, v.companyId);
      const issuedId = await accountIdByCode("1115", tx, v.companyId);
      const recvId = await accountIdByCode("1100", tx, v.companyId);
      const payId = await accountIdByCode("2001", tx, v.companyId);
      const missing = [["1002 Bank", bankId], ["1110 Cheques in Hand", handId], ["1115 Cheques Issued", issuedId]].filter(([, x]) => !x).map(([n]) => n);
      if (missing.length) throw new Error(`Missing system account(s): ${missing.join(", ")} — apply migration 0011`);
      const jNo = await nextVoucherNo("JV", actDate, tx);
      const jv = await tx.insert(vouchers).values({
        voucherType: "JV", voucherNo: jNo, date: actDate,
        narration: isClear ? `Cheque ${v.chequeNo ?? ""} cleared against ${v.voucherNo}` : `Cheque ${v.chequeNo ?? ""} dishonoured (bounce) — ${v.voucherNo}`,
        partyId: v.partyId, companyId: v.companyId, branchId: v.branchId, createdBy: user.id,
        totalDebit: String(isClear ? amt : restored), totalCredit: String(isClear ? amt : restored),
      }).returning();
      const L: Array<{ accountId: number; debit: number; credit: number; narration: string; partyId?: number | null }> = [];
      if (isClear && flowIn) { L.push({ accountId: bankId!, debit: amt, credit: 0, narration: "Cheque cleared into bank" }, { accountId: handId!, debit: 0, credit: amt, narration: "Cheques in hand relieved" }); }
      else if (isClear && !flowIn) { L.push({ accountId: issuedId!, debit: amt, credit: 0, narration: "Issued cheque presented" }, { accountId: bankId!, debit: 0, credit: amt, narration: "Bank paid" }); }
      else if (!isClear && flowIn) { if (!recvId) throw new Error("Missing system account: 1100 Accounts Receivable"); L.push({ accountId: recvId, debit: restored, credit: 0, narration: "Receivable restored (cheque dishonoured)", partyId: v.partyId }, { accountId: handId!, debit: 0, credit: amt, narration: "Cheque reversed" }); }
      else { if (!payId) throw new Error("Missing system account: 2001 Accounts Payable"); L.push({ accountId: issuedId!, debit: amt, credit: 0, narration: "Issued cheque reversed" }, { accountId: payId, debit: 0, credit: restored, narration: "Payable restored (cheque dishonoured)", partyId: v.partyId }); }
      if (!isClear && discount>0) {
        const discountId=await accountIdByCode(flowIn?"4100":"4300",tx,v.companyId);
        if (!discountId) throw new Error("Missing discount account for cheque reversal");
        L.push({accountId:discountId,debit:flowIn?0:discount,credit:flowIn?discount:0,narration:"Reverse discount on dishonoured cheque"});
      }
      await tx.insert(voucherLines).values(L.map((l) => ({ voucherId: jv[0].id, accountId: l.accountId, debit: String(l.debit), credit: String(l.credit), narration: l.narration, partyId: l.partyId ?? null })));
      await tx.update(vouchers).set({
        chequeStatus: isClear ? "cleared" : "bounced",
        clearedBy: isClear ? user.id : null,
        clearedAt: isClear ? new Date() : null,
        clearedDate: isClear ? actDate : null,
        updatedAt: new Date(),
      }).where(eq(vouchers.id, v.id));
      await audit(user.id, user.username, "update", "vouchers", String(v.id), { action: body.action, clearingVoucherNo: jNo, chequeNo: v.chequeNo, amount: amt }, tx);
      return jNo;
    }).catch((e) => ({ error: e instanceof Error ? e.message : "Clearance failed" } as const));
    if (typeof outcome === "object" && outcome && "error" in outcome) return NextResponse.json({ error: outcome.error }, { status: 400 });
    const fresh = await db.select().from(vouchers).where(eq(vouchers.id, vId)).limit(1);
    return NextResponse.json({ ok: true, clearingVoucherNo: outcome, voucher: fresh[0] });
  }
  if (!(await permitted(user, "vouchers", "create"))) return forbidden();
  const h = body.header ?? {};
  const lines = (body.lines ?? []) as Array<{ accountId: number; debit?: number; credit?: number; narration?: string; partyId?: number | null; analyticalDistribution?: string; chequeNo?: string; chequeDate?: string }>;
  let td:number,tc:number;
  try { ({td,tc}=validateVoucherLines(lines)); }
  catch(e) { return NextResponse.json({error:e instanceof Error?e.message:"Invalid voucher"},{status:400}); }
  const vType = String(h.voucherType || "JV");
  const date = String(h.date || todayISO());
  let writeScope;
  try { writeScope = await resolveWriteScope(user as ScopedUser, h.companyId ? Number(h.companyId) : undefined, h.branchId ? Number(h.branchId) : undefined); }
  catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : "Invalid company/branch" }, { status: 400 }); }

  try{await validateReferences(writeScope,{accountIds:lines.map(l=>l.accountId),partyIds:[h.partyId,...lines.map(l=>l.partyId)]});}
  catch(e){return NextResponse.json({error:e instanceof Error?e.message:"Invalid references"},{status:400});}
  const voucher = await db.transaction(async (tx) => {
    const importId=await claimImportPosting(tx,"voucher",writeScope,user.id);
    const vNo = await nextVoucherNo(vType, date, tx,getImportPosting()?.sourceNo);
    const vRows = await tx.insert(vouchers).values({
      voucherType: vType, voucherNo: vNo, date, narration: h.narration || null,
      partyId: h.partyId ? Number(h.partyId) : null,
      documentId: null,
      companyId: writeScope.companyId, branchId: writeScope.branchId,
      currencyId: h.currencyId ? Number(h.currencyId) : null,
      createdBy: user.id, totalDebit: String(td), totalCredit: String(tc),
      documents: h.documents || null,
    }).returning();
    await tx.insert(voucherLines).values(lines.map(l=>({
        voucherId: vRows[0].id,
        accountId: Number(l.accountId),
        debit: String(num(l.debit)),
        credit: String(num(l.credit)),
        narration: l.narration || null,
        partyId: l.partyId ? Number(l.partyId) : null,
        analyticalDistribution: l.analyticalDistribution || null,
        chequeNo: l.chequeNo || null,
        chequeDate: l.chequeDate || null,
      })));
    await audit(user.id, user.username, "create", "vouchers", String(vRows[0].id), { vType, vNo, total: td }, tx);
    await completeImportPosting(tx,importId,vNo);
    return vRows[0];
  }).catch(e=>{const response=importPostingErrorResponse(e);if(response)return response;console.error("voucher posting failed",e instanceof Error?e.name:"UnknownError");return NextResponse.json({error:"Voucher posting failed; verify amounts and account setup."},{status:400});});
  if(voucher instanceof Response)return voucher;
  return NextResponse.json({ voucher });
}

async function handlePUT(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  if (!(await permitted(user, "vouchers", "edit"))) return forbidden();
  await ensureSeed();
  const body = await req.json();
  const url = new URL(req.url);
  const id = Number(body.id ?? url.searchParams.get("id"));

  const voucherScope = scopedWhere(user as ScopedUser, vouchers.companyId, vouchers.branchId, { branchOperational: true });
  const vRows = await db.select().from(vouchers).where(and(eq(vouchers.id, id), voucherScope)).limit(1);
  if (!vRows[0]) return NextResponse.json({ error: "Voucher not found in your selected company/branch" }, { status: 404 });

  if (vRows[0].documentId || vRows[0].chequeStatus || vRows[0].flow) return NextResponse.json({error:"Linked or settlement voucher must be reversed through its original workflow."},{status:409});
  if (body.action === "cancel") {
    await db.transaction(async (tx) => {
      await tx.update(vouchers).set({ status: "Cancelled", narration: `CANCELLED - ${vRows[0].narration ?? ""}` }).where(eq(vouchers.id, id));
      await audit(user.id, user.username, "cancel", "vouchers", String(id), {}, tx);
    });
    return NextResponse.json({ ok: true });
  }

  const h = body.header ?? {};
  const lines = (body.lines ?? []) as Array<{ accountId: number; debit?: number; credit?: number; narration?: string; partyId?: number | null; analyticalDistribution?: string; chequeNo?: string; chequeDate?: string }>;
  let td:number,tc:number;
  try { ({td,tc}=validateVoucherLines(lines)); }
  catch(e) { return NextResponse.json({error:e instanceof Error?e.message:"Invalid voucher"},{status:400}); }

  const ownScope={companyId:vRows[0].companyId!,branchId:vRows[0].branchId!};
  try{await validateReferences(ownScope,{accountIds:lines.map(l=>l.accountId),partyIds:[h.partyId,...lines.map(l=>l.partyId)]});}
  catch(e){return NextResponse.json({error:e instanceof Error?e.message:"Invalid references"},{status:400});}
  await db.transaction(async (tx) => {
    await tx.delete(voucherLines).where(eq(voucherLines.voucherId, id));
    await tx.update(vouchers).set({
      date: String(h.date || vRows[0].date),
      narration: h.narration || null,
      partyId: h.partyId ? Number(h.partyId) : null,
      totalDebit: String(td),
      totalCredit: String(tc),
      status: h.status || vRows[0].status,
      documents: h.documents !== undefined ? (h.documents || null) : vRows[0].documents,
      updatedAt: new Date(),
    }).where(eq(vouchers.id, id));

    for (const l of lines) {
      await tx.insert(voucherLines).values({
        voucherId: id,
        accountId: Number(l.accountId),
        debit: String(num(l.debit)),
        credit: String(num(l.credit)),
        narration: l.narration || null,
        partyId: l.partyId ? Number(l.partyId) : null,
        analyticalDistribution: l.analyticalDistribution || null,
        chequeNo: l.chequeNo || null,
        chequeDate: l.chequeDate || null,
      });
    }
    await audit(user.id, user.username, "update", "vouchers", String(id), { vNo: vRows[0].voucherNo, total: td }, tx);
  });
  return NextResponse.json({ ok: true });
}

async function handleDELETE(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  if (!(await permitted(user, "vouchers", "del"))) return forbidden();
  const url = new URL(req.url);
  const id = Number(url.searchParams.get("id"));
  const scope = scopedWhere(user as ScopedUser, vouchers.companyId, vouchers.branchId, { branchOperational: true });
  const existing = await db.select({ id: vouchers.id, documentId:vouchers.documentId, chequeStatus:vouchers.chequeStatus, flow:vouchers.flow }).from(vouchers).where(and(eq(vouchers.id, id), scope)).limit(1);
  if (!existing[0]) return NextResponse.json({ error: "Voucher not found in your selected company/branch" }, { status: 404 });
  if (existing[0].documentId || existing[0].chequeStatus || existing[0].flow) return NextResponse.json({error:"Linked or settlement voucher must be reversed through its original workflow."},{status:409});
  await db.transaction(async (tx) => {
    await tx.delete(voucherLines).where(eq(voucherLines.voucherId, id));
    await tx.delete(vouchers).where(and(eq(vouchers.id, id), scope));
    await audit(user.id, user.username, "delete", "vouchers", String(id), {}, tx);
  });
  return NextResponse.json({ ok: true });
}

export const GET = tenantRoute(handleGET);
export const POST = tenantRoute(handlePOST);
export const PUT = tenantRoute(handlePUT);
export const DELETE = tenantRoute(handleDELETE);
