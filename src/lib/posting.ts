import { db, type DbExecutor } from "@/db";
import { documents, documentLines, stockLedger, vouchers, voucherLines, accounts, sequences, auditLog, fbrLogs, items, itemRateHistory } from "@/db/schema";
import { eq, and, desc, sql } from "drizzle-orm";
import { num, periodOf, docNoFor, DOC_PREFIX, VOUCHER_PREFIX } from "@/lib/utils";

/** Fallback when the sequence table drifts from real data (restore / manual edit):
 *  recover the highest existing number for this prefix+period so numbering never collides. */
async function recoverNextNo(
  table: "documents" | "vouchers",
  prefix: string,
  period: string,
  executor: DbExecutor = db,
): Promise<number> {
  const col = table === "documents" ? documents.docNo : vouchers.voucherNo;
  const rows = await executor
    .select({ no: col })
    .from(table === "documents" ? documents : vouchers)
    .where(sql`${col} like ${prefix + "-" + period + "-%"}`);
  let max = 0;
  for (const r of rows) {
    const tail = Number(String(r.no).split("-").pop());
    if (Number.isFinite(tail) && tail > max) max = tail;
  }
  return max + 1;
}

async function allocateNo(
  table: "documents" | "vouchers",
  prefix: string,
  dateStr: string,
  executor: DbExecutor = db,
  preferred?: string,
): Promise<string> {
  const period = periodOf(dateStr);
  return executor.transaction(async (tx) => {
    // Serialize allocation for this table/prefix/period, including first-time inserts.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${table + ":" + prefix}), hashtext(${period}))`);
    const seqRows = await tx.select().from(sequences)
      .where(and(eq(sequences.prefix, prefix), eq(sequences.period, period)));
    let candidate = seqRows[0] ? seqRows[0].lastNo + 1 : await recoverNextNo(table, prefix, period, tx);
    const col = table === "documents" ? documents.docNo : vouchers.voucherNo;
    // Preserve a valid source voucher number if it is unused; otherwise use our locked sequence.
    if (preferred && table === "vouchers") {
      const tail=Number(preferred.split("-").at(-1));
      if(Number.isSafeInteger(tail) && tail>0 && tail<=999999999 && preferred===docNoFor(prefix,dateStr,tail)) {
        const exists=await tx.select({id:col}).from(vouchers).where(eq(col,preferred)).limit(1);
        if(!exists[0]) {
          const high=Math.max(seqRows[0]?.lastNo??0,candidate-1,tail);
          await tx.insert(sequences).values({prefix,period,lastNo:high}).onConflictDoUpdate({target:[sequences.prefix,sequences.period],set:{lastNo:high}});
          return preferred;
        }
      }
    }
    let no = docNoFor(prefix, dateStr, candidate);
    const clash = await tx.select({ id: col }).from(table === "documents" ? documents : vouchers).where(eq(col, no)).limit(1);
    if (clash[0]) {
      candidate = await recoverNextNo(table, prefix, period, tx);
      no = docNoFor(prefix, dateStr, candidate);
    }
    await tx.insert(sequences).values({ prefix, period, lastNo: candidate })
      .onConflictDoUpdate({
        target: [sequences.prefix, sequences.period],
        set: { lastNo: candidate },
      });
    return no;
  });
}

export async function nextDocNo(docType: string, dateStr: string, executor: DbExecutor = db): Promise<string> {
  const prefix = DOC_PREFIX[docType] ?? docType;
  return allocateNo("documents", prefix, dateStr, executor);
}

export async function nextVoucherNo(vType: string, dateStr: string, executor: DbExecutor = db, preferred?:string): Promise<string> {
  const prefix = VOUCHER_PREFIX[vType] ?? vType;
  return allocateNo("vouchers", prefix, dateStr, executor, preferred);
}

/* ---------- Party settlement rules (receipts, payments, refunds, cheques) ---------- */
export type SettlementVoucher = {
  voucherType: string;
  flow?: string | null;
  kind?: string | null;
  chequeStatus?: string | null;
  status?: string | null;
  totalDebit?: string | number | null;
  totalCredit?: string | number | null;
};

/** Money direction vs the party: 'in' = party pays us / vendor refunds us; 'out' = we pay party. */
export function voucherFlow(v: SettlementVoucher): "in" | "out" | null {
  if (v.flow === "in" || v.flow === "out") return v.flow;
  if (v.voucherType === "CRV" || v.voucherType === "BRV") return "in";
  if (v.voucherType === "CPV" || v.voucherType === "BPV") return "out";
  return null;
}

/**
 * A voucher counts toward party outstanding only when Posted and its cheque
 * (if any) has cleared. Pending/bounced cheques stay visible in the ledger
 * but never settle the balance (staff clear cheques via the Cheque Register).
 */
export function countsTowardSettlement(v: SettlementVoucher): boolean {
  if (v.status === "Cancelled") return false;
  if (v.chequeStatus === "pending" || v.chequeStatus === "bounced") return false;
  return voucherFlow(v) !== null;
}

/** Settled amount of a receipt/payment voucher (credits for money-in, debits for money-out). */
export function settlementAmount(v: SettlementVoucher): number {
  return voucherFlow(v) === "out" ? num(v.totalDebit) : num(v.totalCredit);
}

/**
 * +1 when the voucher reduces what the party owes / is owed (normal receipt or
 * payment), -1 for refunds moving money the other way, 0 when not a settlement.
 */
export function settlementEffect(v: SettlementVoucher, partyType: string): number {
  if (!countsTowardSettlement(v)) return 0;
  const flowIn = voucherFlow(v) === "in";
  if (partyType === "customer") return flowIn ? 1 : -1;
  if (partyType === "vendor") return flowIn ? -1 : 1;
  return 0;
}

export async function accountIdByCode(code: string, executor: DbExecutor, companyId: number | null | undefined): Promise<number | null> {
  if (!companyId) throw new Error("Company is required for accounting posting");
  const rows = await executor.select({id:accounts.id}).from(accounts).where(and(eq(accounts.code, code),eq(accounts.companyId,companyId),eq(accounts.active,true))).limit(1);
  return rows[0]?.id ?? null;
}

export type DocLineInput = {
  itemId?: number | null; description?: string; qty: number; unit?: string; rate: number;
  discountPct?: number; returnCondition?: string;
  itemType?: string; taxExempt?: boolean; salesTaxRate?: number | string; furtherTaxRate?: number | string;
  aitSection?: string; aitRate?: number | string;
  /** Stock-adjustment lines only: 'in' adds stock, 'out' reduces it (qty stays positive). */
  adjDirection?: string;
};

/** A single line's own tax + its own AIT withholding (goods vs services vs contract). */
export function computeLineTax(l: DocLineInput, opts: {
  defaultRate: number; buyerRegistered: boolean; chargeFurtherTax: boolean; furtherRate: number;
  enableAit: boolean; defaultAitSection: string; buyerFiler: string;
  aitGoodsFiler: number | string; aitGoodsLate: number | string; aitGoodsNon: number | string;
  aitServicesFiler: number | string; aitServicesLate: number | string; aitServicesNon: number | string;
  aitContractFiler: number | string; aitContractLate: number | string; aitContractNon: number | string;
}) {
  const gross = num(l.qty) * num(l.rate);
  const dPct = num(l.discountPct);
  const discountAmt = round2((gross * dPct) / 100);
  const taxable = round2(gross - discountAmt);
  const exempt = l.taxExempt === true;
  const stRate = exempt ? 0 : Math.max(0, num(l.salesTaxRate ?? opts.defaultRate));
  const salesTax = round2((taxable * stRate) / 100);
  // Further tax u/s 3(1A) — supplies to unregistered persons, on the tax-inclusive value
  const applyFt = opts.chargeFurtherTax && !opts.buyerRegistered && !exempt && taxable > 0;
  const ftRate = applyFt ? Math.max(0, num(l.furtherTaxRate ?? opts.furtherRate)) : 0;
  const furtherTax = round2(((taxable + salesTax) * ftRate) / 100);

  // AIT u/s 153 withholding — resolved per line
  const rawSection = (l as { aitSection?: string }).aitSection;
  const section = (!opts.enableAit || rawSection === "none") ? "none"
    : (rawSection && ["goods", "services", "contract"].includes(rawSection) ? rawSection
      : (["goods", "services", "contract"].includes(opts.defaultAitSection) ? opts.defaultAitSection : "none"));
  const rawRate = (l as { aitRate?: number | string }).aitRate;
  const filer = opts.buyerFiler;
  const scheduled = section === "goods"
    ? (filer === "filer" ? num(opts.aitGoodsFiler) : filer === "late_filer" ? num(opts.aitGoodsLate) : num(opts.aitGoodsNon))
    : section === "services"
      ? (filer === "filer" ? num(opts.aitServicesFiler) : filer === "late_filer" ? num(opts.aitServicesLate) : num(opts.aitServicesNon))
      : (filer === "filer" ? num(opts.aitContractFiler) : filer === "late_filer" ? num(opts.aitContractLate) : num(opts.aitContractNon));
  // Exempt / zero-rated supplies carry no withholding unless a rate is explicitly given
  const aitRate = section === "none" || (exempt && rawRate === undefined) ? 0
    : (rawRate !== undefined && rawRate !== null && rawRate !== "" ? num(rawRate) : scheduled);
  const aitAmount = round2((taxable * aitRate) / 100);

  const adjDirection = l.adjDirection === "out" ? "out" : "in";
  return {
    discountAmt, amount: taxable, adjDirection, signedAmount: adjDirection === "out" ? -taxable : taxable,
    itemType: l.itemType === "services" ? "services" : "goods",
    salesTaxRate: stRate, salesTax, furtherTaxRate: ftRate, furtherTax, taxExempt: exempt,
    aitSection: section as string, aitRate, aitAmount,
    lineTotal: round2(taxable + salesTax + furtherTax),
  };
}

/** PK-compliant invoice totals computed from LINE-level taxes + per-line AIT. */
export function computeTotals(lines: DocLineInput[], opts: {
  discountPct?: number; discountLumpsum?: number;
  defaultSalesTaxRate?: number; buyerRegistered?: boolean; chargeFurtherTax?: boolean; furtherTaxRate?: number;
  enableAit?: boolean; defaultAitSection?: string; buyerFiler?: string;
  aitGoodsFiler?: number | string; aitGoodsLate?: number | string; aitGoodsNon?: number | string;
  aitServicesFiler?: number | string; aitServicesLate?: number | string; aitServicesNon?: number | string;
  aitContractFiler?: number | string; aitContractLate?: number | string; aitContractNon?: number | string;
  transport?: number; labor?: number;
  /** ADJ notes: line amounts are signed by adjDirection and the grand total may go negative. */
  allowNegativeGrand?: boolean;
}) {
  const ctx = {
    defaultRate: num(opts.defaultSalesTaxRate ?? 18),
    buyerRegistered: !!opts.buyerRegistered,
    chargeFurtherTax: opts.chargeFurtherTax !== false,
    furtherRate: num(opts.furtherTaxRate ?? 4),
    enableAit: opts.enableAit !== false,
    defaultAitSection: opts.defaultAitSection ?? "goods",
    buyerFiler: opts.buyerFiler ?? "non_filer",
    aitGoodsFiler: opts.aitGoodsFiler ?? 0, aitGoodsLate: opts.aitGoodsLate ?? 0, aitGoodsNon: opts.aitGoodsNon ?? 0,
    aitServicesFiler: opts.aitServicesFiler ?? 0, aitServicesLate: opts.aitServicesLate ?? 0, aitServicesNon: opts.aitServicesNon ?? 0,
    aitContractFiler: opts.aitContractFiler ?? 0, aitContractLate: opts.aitContractLate ?? 0, aitContractNon: opts.aitContractNon ?? 0,
  };
  const signed = opts.allowNegativeGrand === true;
  let subtotal = 0, salesTax = 0, furtherTax = 0, aitAmount = 0;
  const computed = lines.map((l) => {
    const t = computeLineTax(l, ctx);
    subtotal += signed ? t.signedAmount : t.amount;
    salesTax += t.salesTax;
    furtherTax += t.furtherTax;
    aitAmount += t.aitAmount;
    return { ...l, ...t };
  });
  const dPct = num(opts.discountPct);
  const afterPct = subtotal - (subtotal * dPct) / 100;
  const grand = afterPct - num(opts.discountLumpsum) + round2(salesTax) + round2(furtherTax) + num(opts.transport) + num(opts.labor);
  return {
    lines: computed,
    subtotal: round2(subtotal),
    salesTax: round2(salesTax),
    furtherTax: round2(furtherTax),
    aitAmount: round2(aitAmount),
    netPayable: round2(signed ? round2(grand) - round2(aitAmount) : Math.max(0, round2(grand) - round2(aitAmount))),
    grandTotal: round2(signed ? grand : Math.max(0, grand)),
  };
}

export function round2(n: number) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export async function audit(
  userId: number | null,
  username: string | null,
  action: string,
  tableName: string,
  recordId: string,
  payload: unknown,
  executor: DbExecutor = db,
) {
  await executor.insert(auditLog).values({ userId, username, action, tableName, recordId, payload: payload as never });
}

/** Post inventory movements for a document. direction: 'out' reduces stock, 'in' adds stock, 'none' skips. */

/** Append one row to the item rate-change history (sale/cost price audit trail). */
export async function recordRateChange(
  executor: DbExecutor,
  rec: {
    itemId: number; companyId: number | null; branchId: number | null;
    field: "sale_price" | "cost_price"; oldRate: number; newRate: number;
    source: "manual" | "bulk" | "purchase" | "item-edit";
    sourceDocNo?: string | null; createdBy?: number | null; createdByName?: string | null;
  },
) {
  await executor.insert(itemRateHistory).values({
    itemId: rec.itemId, companyId: rec.companyId, branchId: rec.branchId,
    field: rec.field, oldRate: String(round2(rec.oldRate)), newRate: String(round2(rec.newRate)),
    source: rec.source, sourceDocNo: rec.sourceDocNo || null,
    createdBy: rec.createdBy ?? null, createdByName: rec.createdByName || null,
  });
}

/**
 * Re-sync item purchase (cost) rates from the LATEST purchase-invoice line
 * for each affected item. Runs inside the PINV create/edit/cancel/delete
 * transaction, so the catalog cost price always mirrors the most recent
 * purchase — and every change lands in the rate history with the source
 * invoice number. Items with no remaining purchase keep their last rate.
 */
export async function syncPurchaseRates(
  executor: DbExecutor,
  companyId: number | null,
  branchId: number | null,
  itemIds: number[],
  user: { id: number; username: string },
) {
  const unique = [...new Set(itemIds.filter((n) => !!n))];
  for (const itemId of unique) {
    const latest = await executor
      .select({ rate: documentLines.rate, docNo: documents.docNo })
      .from(documentLines)
      .innerJoin(documents, eq(documentLines.documentId, documents.id))
      .where(and(
        eq(documentLines.itemId, itemId),
        eq(documents.docType, "PINV"),
        sql`${documents.status} != 'Cancelled'`,
        ...(companyId != null ? [eq(documents.companyId, companyId)] : []),
      ))
      .orderBy(desc(documents.date), desc(documentLines.id))
      .limit(1);
    if (!latest[0]) continue;
    const newRate = round2(num(latest[0].rate));
    const cur = await executor.select({ costPrice: items.costPrice }).from(items).where(eq(items.id, itemId)).limit(1);
    if (!cur[0]) continue;
    const oldRate = round2(num(cur[0].costPrice));
    if (Math.abs(oldRate - newRate) < 0.005) continue;
    await executor.update(items).set({ costPrice: String(newRate), updatedAt: new Date() }).where(eq(items.id, itemId));
    await recordRateChange(executor, {
      itemId, companyId, branchId, field: "cost_price", oldRate, newRate,
      source: "purchase", sourceDocNo: latest[0].docNo, createdBy: user.id, createdByName: user.username,
    });
  }
}

export async function postStock(
  docId: number,
  docType: string,
  dateStr: string,
  warehouseId: number | null,
  lines: Array<{ itemId?: number | null; qty: number; rate: number; returnCondition?: string; adjDirection?: string; itemType?: string }>,
  direction: "in" | "out" | "none",
  narration: string,
  companyId: number | null = null,
  branchId: number | null = null,
  executor: DbExecutor = db,
) {
  if (direction === "none") return;
  return executor.transaction(async (tx) => {
    for (const l of lines) {
      if (!l.itemId || l.itemType === "services") continue;

      // Damaged/broken sales returns ARE recorded at their real quantity so the ledger and the
      // damaged/broken report stay visible, but stockMap() excludes them from SALEABLE stock
      // (normal → back on the shelf, damaged → returnable to vendor, broken → written off as loss).
      // Stock-adjustment (ADJ) lines carry their own direction: 'in' → qtyIn, 'out' → qtyOut.
      const lineDir = docType === "ADJ" ? (l.adjDirection === "out" ? "out" : "in") : direction;
      const finalQtyIn = lineDir === "in" ? String(l.qty) : "0";

      await tx.insert(stockLedger).values({
        date: dateStr,
        itemId: l.itemId,
        warehouseId,
        companyId,
        branchId,
        qtyIn: finalQtyIn,
        qtyOut: lineDir === "out" ? String(l.qty) : "0",
        rate: String(l.rate),
        docType,
        documentId: docId,
        returnCondition: l.returnCondition ?? "normal",
        narration,
      });
    }
  });
}

/** Auto-post double-entry voucher for sales/purchase docs (PK tax-aware). */
export async function postFinancialVoucher(opts: {
  docId: number; docType: string; docNo: string; date: string; partyId: number | null;
  grandTotal: number; paidAmount: number; paymentMode: string; salesTax: number;
  furtherTax?: number; aitAmount?: number;
  createdBy: number | null; companyId: number | null; branchId?: number | null; currencyId: number | null;
}, executor: DbExecutor = db) {
  // Quotations and orders are non-financial: no stock movement and no
  // voucher is ever posted for them. (Previously they fell through to the
  // "Unsupported financial document type" throw below, which rolled back
  // the whole save transaction and surfaced as a generic HTTP 500.)
  if (opts.docType === "QUOT" || opts.docType === "SO" || opts.docType === "PO") return;
  return executor.transaction(async (tx) => {
    const { docId, docType, docNo, date, partyId, grandTotal, createdBy, companyId, currencyId } = opts;
    const branchId = opts.branchId ?? null;
    const paid = num(opts.paidAmount);
    const st = num(opts.salesTax);
    const ft = num(opts.furtherTax);
    const ait = num(opts.aitAmount);
    const recvId = await accountIdByCode("1100", tx, companyId);
    const payId = await accountIdByCode("2001", tx, companyId);
    const salesId = await accountIdByCode("4000", tx, companyId);
    const purchId = await accountIdByCode("5000", tx, companyId);
    const cashId = await accountIdByCode("1001", tx, companyId);
    const bankId = await accountIdByCode("1002", tx, companyId);
    const taxId = await accountIdByCode("2100", tx, companyId);
    const ftId = (await accountIdByCode("2110", tx, companyId)) ?? taxId;
    const aitRecvId = await accountIdByCode("1310", tx, companyId);
    const aitPayId = await accountIdByCode("2200", tx, companyId);

    const isSale = docType === "SINV" || docType === "POS";
    const isPurch = docType === "PINV";
    const isSRet = docType === "SRET";
    const isPRet = docType === "PRET";
    const isAdj = docType === "ADJ";
    if (!isSale && !isPurch && !isSRet && !isPRet && !isAdj) {
      throw new Error(`Unsupported financial document type: ${docType}`);
    }

    if (!recvId || !payId || !salesId || !purchId || !cashId || !bankId) {
      const missing = [
        !recvId ? "1100" : null,
        !payId ? "2001" : null,
        !salesId ? "4000" : null,
        !purchId ? "5000" : null,
        !cashId ? "1001" : null,
        !bankId ? "1002" : null,
      ].filter((code): code is string => code !== null);
      throw new Error(`Missing required system account(s): ${missing.join(", ")}`);
    }
    if ((st > 0 || ft > 0) && !taxId) throw new Error("Missing required system account: 2100 (sales tax)");
    if (ait > 0) {
      if (isAdj) throw new Error("AIT posting is not supported for adjustment documents");
      const requiredAitAccount = isSale || isSRet ? aitRecvId : aitPayId;
      if (!requiredAitAccount) throw new Error("Missing required AIT system account (1310 or 2200)");
    }

    // Stock adjustment note: signed net value (stock-in minus stock-out at adjustment rates).
    // Net positive → Dr Inventory / Cr Adjustment; net negative → Dr Adjustment / Cr Inventory.
    // ADJ carries no sales tax / AIT (enforced at the API), so grandTotal here is the pure stock value.
    if (isAdj) {
      const invId = await accountIdByCode("1200", tx, companyId);
      const adjId = await accountIdByCode("5600", tx, companyId);
      if (!invId || !adjId) throw new Error("Missing required system account: 1200 or 5600");
      if (grandTotal === 0) return;
      const amt = String(round2(Math.abs(grandTotal)));
      const aNo = await nextVoucherNo("JV", date, tx);
      const av = await tx.insert(vouchers).values({
        voucherType: "JV", voucherNo: aNo, date,
        narration: `Inventory adjustment ${docNo}`,
        partyId, documentId: docId, companyId, branchId, currencyId, createdBy,
        totalDebit: amt, totalCredit: amt,
      }).returning();
      const inLines = grandTotal > 0;
      await tx.insert(voucherLines).values([
        { voucherId: av[0].id, accountId: inLines ? invId : adjId, debit: amt, credit: "0", narration: inLines ? `Stock adjusted in ${docNo}` : `Stock adjusted out ${docNo}`, partyId },
        { voucherId: av[0].id, accountId: inLines ? adjId : invId, debit: "0", credit: amt, narration: `Inventory adjustment ${docNo}`, partyId },
      ]);
      return;
    }

    const vType = isSale ? (docType === "POS" ? "POS" : "SINV") : "PINV";
    const vNo = await nextVoucherNo(vType, date, tx);
    const netSales = round2(grandTotal - st - ft);

    const vRows = await tx.insert(vouchers).values({
      voucherType: vType, voucherNo: vNo, date,
      narration: `Auto-post ${docType} ${docNo}`,
      partyId, documentId: docId, companyId, branchId, currencyId, createdBy,
      totalDebit: String(grandTotal), totalCredit: String(grandTotal),
    }).returning();
    const vId = vRows[0].id;

    const L: Array<{ accountId: number; debit: number; credit: number; narration: string }> = [];
    if (isSale) {
      L.push({ accountId: recvId, debit: grandTotal, credit: 0, narration: `Receivable ${docNo}` });
      L.push({ accountId: salesId, debit: 0, credit: netSales, narration: `Sales ${docNo}` });
      if (st > 0 && taxId) L.push({ accountId: taxId, debit: 0, credit: st, narration: `Sales tax ${docNo}` });
      if (ft > 0 && ftId) L.push({ accountId: ftId, debit: 0, credit: ft, narration: `Further tax u/s 3(1A) ${docNo}` });
    } else if (isPurch) {
      L.push({ accountId: purchId, debit: netSales, credit: 0, narration: `Purchase ${docNo}` });
      if (st > 0 && taxId) L.push({ accountId: taxId, debit: st, credit: 0, narration: `Input tax ${docNo}` });
      if (ft > 0 && ftId) L.push({ accountId: ftId, debit: ft, credit: 0, narration: `Further tax input ${docNo}` });
      L.push({ accountId: payId, debit: 0, credit: grandTotal, narration: `Payable ${docNo}` });
    } else if (isSRet) {
      L.push({ accountId: salesId, debit: netSales, credit: 0, narration: `Sales return ${docNo}` });
      if (st > 0 && taxId) L.push({ accountId: taxId, debit: st, credit: 0, narration: `Tax adj ${docNo}` });
      if (ft > 0 && ftId) L.push({ accountId: ftId, debit: ft, credit: 0, narration: `Further tax adj ${docNo}` });
      L.push({ accountId: recvId, debit: 0, credit: grandTotal, narration: `Receivable adj ${docNo}` });
    } else {
      L.push({ accountId: payId, debit: grandTotal, credit: 0, narration: `Payable adj ${docNo}` });
      L.push({ accountId: purchId, debit: 0, credit: netSales, narration: `Purchase return ${docNo}` });
      if (st > 0 && taxId) L.push({ accountId: taxId, debit: 0, credit: st, narration: `Tax adj ${docNo}` });
      if (ft > 0 && ftId) L.push({ accountId: ftId, debit: 0, credit: ft, narration: `Further tax adj ${docNo}` });
    }
    for (const l of L) {
      await tx.insert(voucherLines).values({ voucherId: vId, accountId: l.accountId, debit: String(l.debit), credit: String(l.credit), narration: l.narration, partyId });
    }

    // AIT withholding legs (s.153): sales → customer withholds from us (Dr 1310 / Cr 1100);
    // purchases → we withhold from vendor (Dr 2001 / Cr 2200). Returns reverse.
    if (ait > 0) {
      const wNo = await nextVoucherNo("JV", date, tx);
      const wv = await tx.insert(vouchers).values({
        voucherType: "JV", voucherNo: wNo, date,
        narration: `AIT u/s 153 withholding on ${docNo}`,
        partyId, documentId: docId, companyId, branchId, currencyId, createdBy,
        totalDebit: String(ait), totalCredit: String(ait),
      }).returning();
      if (isSale && aitRecvId) {
        await tx.insert(voucherLines).values([
          { voucherId: wv[0].id, accountId: aitRecvId, debit: String(ait), credit: "0", narration: "AIT deducted by customer", partyId },
          { voucherId: wv[0].id, accountId: recvId, debit: "0", credit: String(ait), narration: "Receivable reduced (WHT)", partyId },
        ]);
      } else if (isPurch && aitPayId) {
        await tx.insert(voucherLines).values([
          { voucherId: wv[0].id, accountId: payId, debit: String(ait), credit: "0", narration: "Payable reduced (WHT)", partyId },
          { voucherId: wv[0].id, accountId: aitPayId, debit: "0", credit: String(ait), narration: "WHT payable to FBR", partyId },
        ]);
      } else if (isSRet && aitRecvId) {
        await tx.insert(voucherLines).values([
          { voucherId: wv[0].id, accountId: recvId, debit: String(ait), credit: "0", narration: "WHT reversal", partyId },
          { voucherId: wv[0].id, accountId: aitRecvId, debit: "0", credit: String(ait), narration: "AIT receivable reversal", partyId },
        ]);
      } else if (isPRet && aitPayId) {
        await tx.insert(voucherLines).values([
          { voucherId: wv[0].id, accountId: aitPayId, debit: String(ait), credit: "0", narration: "WHT payable reversal", partyId },
          { voucherId: wv[0].id, accountId: payId, debit: "0", credit: String(ait), narration: "Payable reversal (WHT)", partyId },
        ]);
      }
    }

    // Immediate payment leg (POS or advance paid on invoice)
    if (paid > 0 && (isSale || isPurch)) {
      const cashBank = opts.paymentMode === "bank" || opts.paymentMode === "card" || opts.paymentMode === "online" ? bankId : cashId;
      const pvType = isSale ? (opts.paymentMode === "bank" || opts.paymentMode === "card" || opts.paymentMode === "online" ? "BRV" : "CRV") : (opts.paymentMode === "bank" || opts.paymentMode === "card" || opts.paymentMode === "online" ? "BPV" : "CPV");
      const pvNo = await nextVoucherNo(pvType, date, tx);
      const pv = await tx.insert(vouchers).values({
        voucherType: pvType, voucherNo: pvNo, date,
        narration: `Payment ${opts.paymentMode} against ${docNo}`,
        partyId, documentId: docId, companyId, branchId, currencyId, createdBy,
        totalDebit: String(paid), totalCredit: String(paid),
      }).returning();
      if (isSale) {
        await tx.insert(voucherLines).values([
          { voucherId: pv[0].id, accountId: cashBank, debit: String(paid), credit: "0", narration: "Cash/Bank received", partyId },
          { voucherId: pv[0].id, accountId: recvId, debit: "0", credit: String(paid), narration: "Receivable settled", partyId },
        ]);
      } else {
        await tx.insert(voucherLines).values([
          { voucherId: pv[0].id, accountId: payId, debit: String(paid), credit: "0", narration: "Payable settled", partyId },
          { voucherId: pv[0].id, accountId: cashBank, debit: "0", credit: String(paid), narration: "Cash/Bank paid", partyId },
        ]);
      }
    }
  });
}

export async function deleteDocumentCascade(docId: number, executor: DbExecutor = db) {
  return executor.transaction(async (tx) => {
    await tx.delete(fbrLogs).where(eq(fbrLogs.documentId, docId));
    await tx.delete(stockLedger).where(eq(stockLedger.documentId, docId));
    const linked = await tx.select().from(vouchers).where(eq(vouchers.documentId, docId));
    for (const v of linked) {
      await tx.delete(voucherLines).where(eq(voucherLines.voucherId, v.id));
      await tx.delete(vouchers).where(eq(vouchers.id, v.id));
    }
    await tx.delete(documentLines).where(eq(documentLines.documentId, docId));
    await tx.delete(documents).where(eq(documents.id, docId));
  });
}
