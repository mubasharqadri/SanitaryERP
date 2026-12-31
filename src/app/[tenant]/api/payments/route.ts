import { tenantRoute } from "@/lib/tenant";
import { claimImportPosting, completeImportPosting, ImportPostingError, importPostingErrorResponse, getImportPosting } from "@/lib/import-posting";
import { permitted, forbidden } from "@/lib/authorization";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { parties, vouchers, voucherLines, paymentPromises } from "@/db/schema";
import { eq, and } from "drizzle-orm";
import { requireTenantUser } from "@/lib/tenant";
import { ensureSeed } from "@/lib/seed";
import { num, todayISO } from "@/lib/utils";
import { nextVoucherNo, audit, round2, accountIdByCode } from "@/lib/posting";
import { scopedWhere, resolveWriteScope, type ScopedUser } from "@/lib/scope";

export const dynamic = "force-dynamic";

/**
 * Customer Receipts, Vendor Payments and refunds — one professional flow:
 *  - receipt (customer pays us):  Dr Cash/Bank/(Chq-in-Hand) + Dr Discount Allowed 4100 = Cr Receivable 1100
 *  - payment (we pay vendor):     Dr Payable 2001 = Cr Cash/Bank/(Chq-Issued) + Cr Discount Received 4300
 *  - refund to customer:          Dr Receivable 1100 = Cr Cash/Bank/(Chq-Issued)
 *  - refund from vendor:          Dr Cash/Bank/(Chq-in-Hand) = Cr Payable 2001
 * Cheque instruments park in 1110/1115 with chequeStatus='pending' and do NOT
 * settle the party balance until an authorized user clears them (Cheque Register).
 * An optional balance promise (waada) is recorded in payment_promises.
 */
async function handlePOST(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  await ensureSeed();
  const body = await req.json().catch(() => ({}));
  const partyId = Number(body.partyId);
  const kind = String(body.kind || ""); // receipt | payment | refund
  const method = String(body.method || "cash").toLowerCase(); // cash | bank | cheque
  const date = String(body.date || todayISO()).slice(0, 10);
  const amount = round2(num(body.amount));
  const earlyDiscount = round2(num(body.earlyDiscount));
  const discount = round2(num(body.discount));
  const narration = body.narration ? String(body.narration) : null;

  const partyScope = scopedWhere(user as ScopedUser, parties.companyId, parties.branchId, { allowCompanyWide: true });
  const partyRows = await db.select().from(parties).where(and(eq(parties.id, partyId), partyScope)).limit(1);
  const party = partyRows[0];
  if (!party) return NextResponse.json({ error: "Party not found in your selected company/branch" }, { status: 404 });
  if (!(["receipt", "payment", "refund"] as string[]).includes(kind)) return NextResponse.json({ error: "kind must be receipt, payment or refund" }, { status: 400 });
  if (!(["cash", "bank", "cheque"] as string[]).includes(method)) return NextResponse.json({ error: "method must be cash, bank or cheque" }, { status: 400 });
  if (amount <= 0) return NextResponse.json({ error: "Amount must be greater than zero" }, { status: 400 });
  if (earlyDiscount < 0 || discount < 0) return NextResponse.json({ error: "Discounts cannot be negative" }, { status: 400 });

  const isCustomer = party.type !== "vendor";
  if (!(await permitted(user, isCustomer ? "customer_receipts" : "vendor_payments", "create"))) return forbidden();
  if (isCustomer && kind === "payment") return NextResponse.json({ error: "For a customer use Receipt or Refund" }, { status: 400 });
  if (!isCustomer && kind === "receipt") return NextResponse.json({ error: "For a vendor use Payment or Refund" }, { status: 400 });
  const flow = isCustomer ? (kind === "refund" ? "out" : "in") : (kind === "refund" ? "in" : "out");

  if (kind === "refund" && (earlyDiscount > 0 || discount > 0)) return NextResponse.json({ error: "Discounts are not allowed on refunds" }, { status: 400 });

  const chequeNo = body.chequeNo ? String(body.chequeNo) : null;
  const chequeDate = body.chequeDate ? String(body.chequeDate).slice(0, 10) : null;
  if (method === "cheque" && (!chequeNo || !chequeDate)) return NextResponse.json({ error: "Cheque number and cheque date are required for cheque payments" }, { status: 400 });

  const settled = round2(amount + (kind === "refund" ? 0 : earlyDiscount + discount));
  const voucherType = flow === "in" ? (method === "cash" ? "CRV" : "BRV") : (method === "cash" ? "CPV" : "BPV");

  let writeScope;
  try { const imp=getImportPosting(); writeScope = await resolveWriteScope(user as ScopedUser, party.companyId ?? undefined, imp?.branchId ?? (user.role === "admin" ? (party.branchId ?? undefined) : undefined)); }
  catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : "Invalid company/branch" }, { status: 400 }); }

  const result = await db.transaction(async (tx) => {
    const importId=await claimImportPosting(tx,isCustomer?"receipt":"payment",writeScope,user.id);
    const cashId = await accountIdByCode("1001", tx, writeScope.companyId);
    const bankId = await accountIdByCode("1002", tx, writeScope.companyId);
    const recvId = await accountIdByCode("1100", tx, writeScope.companyId);
    const payId = await accountIdByCode("2001", tx, writeScope.companyId);
    const discAllowId = await accountIdByCode("4100", tx, writeScope.companyId);
    const discRecvId = await accountIdByCode("4300", tx, writeScope.companyId);
    const chqHandId = await accountIdByCode("1110", tx, writeScope.companyId);
    const chqIssuedId = await accountIdByCode("1115", tx, writeScope.companyId);
    const need: Array<[string, number | null]> = [["1001 Cash in Hand", cashId], ["1002 Bank", bankId], isCustomer ? ["1100 Accounts Receivable", recvId] : ["2001 Accounts Payable", payId]];
    if (method === "cheque") need.push(flow === "in" ? ["1110 Cheques in Hand", chqHandId] : ["1115 Cheques Issued", chqIssuedId]);
    if (kind === "receipt") need.push(["4100 Sales Discount Allowed", discAllowId]);
    if (kind === "payment") need.push(["4300 Discount Received", discRecvId]);
    const missing = need.filter(([, id]) => !id).map(([n]) => n);
    if (missing.length) throw new Error(`Missing system account(s): ${missing.join(", ")} — apply migration 0011 / check Chart of Accounts`);

    const instrumentId = method === "cheque" ? (flow === "in" ? chqHandId! : chqIssuedId!) : method === "bank" ? bankId! : cashId!;
    const vNo = await nextVoucherNo(voucherType, date, tx);
    const vRows = await tx.insert(vouchers).values({
      voucherType, voucherNo: vNo, date, narration,
      partyId: party.id, companyId: writeScope.companyId, branchId: writeScope.branchId,
      createdBy: user.id, totalDebit: String(settled), totalCredit: String(settled),
      flow, kind, paymentMode: method,
      earlyDiscount: String(earlyDiscount), discount: String(discount),
      chequeNo: method === "cheque" ? chequeNo : null,
      chequeDate: method === "cheque" ? chequeDate : null,
      chequeAmount: method === "cheque" ? String(amount) : null,
      chequeStatus: method === "cheque" ? "pending" : null,
    }).returning();
    const v = vRows[0];
    const lines: Array<{ accountId: number; debit: number; credit: number; narration: string; partyId?: number | null; chequeNo?: string | null; chequeDate?: string | null }> = [];
    const chq = { chequeNo: method === "cheque" ? chequeNo : null, chequeDate: method === "cheque" ? chequeDate : null };
    if (kind === "receipt") {
      lines.push({ accountId: instrumentId, debit: amount, credit: 0, narration: method === "cheque" ? `Cheque ${chequeNo} received (pending clearance)` : "Received from customer", partyId: null, ...chq });
      if (earlyDiscount > 0) lines.push({ accountId: discAllowId!, debit: earlyDiscount, credit: 0, narration: "Early payment discount" });
      if (discount > 0) lines.push({ accountId: discAllowId!, debit: discount, credit: 0, narration: "Discount allowed" });
      lines.push({ accountId: recvId!, debit: 0, credit: settled, narration: "Receivable settled", partyId: party.id });
    } else if (kind === "payment") {
      lines.push({ accountId: payId!, debit: settled, credit: 0, narration: "Payable settled", partyId: party.id });
      lines.push({ accountId: instrumentId, debit: 0, credit: amount, narration: method === "cheque" ? `Cheque ${chequeNo} issued (pending presentation)` : "Paid to vendor", partyId: null, ...chq });
      if (earlyDiscount > 0) lines.push({ accountId: discRecvId!, debit: 0, credit: earlyDiscount, narration: "Early payment discount received" });
      if (discount > 0) lines.push({ accountId: discRecvId!, debit: 0, credit: discount, narration: "Discount received" });
    } else if (isCustomer) { // refund to customer
      lines.push({ accountId: recvId!, debit: amount, credit: 0, narration: "Refund paid to customer", partyId: party.id });
      lines.push({ accountId: instrumentId, debit: 0, credit: amount, narration: method === "cheque" ? `Cheque ${chequeNo} issued (pending presentation)` : "Refund paid", partyId: null, ...chq });
    } else { // refund from vendor
      lines.push({ accountId: instrumentId, debit: amount, credit: 0, narration: method === "cheque" ? `Cheque ${chequeNo} received (pending clearance)` : "Refund received from vendor", partyId: null, ...chq });
      lines.push({ accountId: payId!, debit: 0, credit: amount, narration: "Refund received — payable restored", partyId: party.id });
    }
    await tx.insert(voucherLines).values(lines.map((l) => ({
      voucherId: v.id, accountId: l.accountId, debit: String(l.debit), credit: String(l.credit),
      narration: l.narration, partyId: l.partyId ?? null, chequeNo: l.chequeNo ?? null, chequeDate: l.chequeDate ?? null,
    })));

    // Balance promise (waada) recorded on the same posting
    let promise: { id: number; promisedDate: string } | null = null;
    if (body.promiseDate) {
      const pRows = await tx.insert(paymentPromises).values({
        partyId: party.id, voucherId: v.id,
        direction: isCustomer ? "receivable" : "payable",
        promisedDate: String(body.promiseDate).slice(0, 10),
        amount: body.promiseAmount !== undefined && body.promiseAmount !== "" ? String(round2(num(body.promiseAmount))) : null,
        note: body.promiseNote ? String(body.promiseNote) : null,
        companyId: writeScope.companyId, branchId: writeScope.branchId, createdBy: user.id,
      }).returning();
      promise = { id: pRows[0].id, promisedDate: String(pRows[0].promisedDate).slice(0, 10) };
    }
    await audit(user.id, user.username, "create", "vouchers", String(v.id), { via: "payments", kind, method, flow, settled, chequeNo }, tx);
    await completeImportPosting(tx,importId,vNo);
    return { voucher: v, promise };
  }).catch((e) => e instanceof ImportPostingError ? e : ({ error: e instanceof Error ? e.message : "Save failed" } as const));
  if(result instanceof ImportPostingError)return importPostingErrorResponse(result)!;

  if ("error" in result) return NextResponse.json({ error: /failed query|params:|select .* from|insert into/i.test(result.error) ? "Payment posting failed. Check the input and chart of accounts." : result.error }, { status: 400 });
  return NextResponse.json({
    voucher: result.voucher, settledAmount: settled, promise: result.promise,
    party: { id: party.id, name: party.name, type: party.type },
  });
}

export const POST = tenantRoute(handlePOST);
