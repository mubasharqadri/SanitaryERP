import { tenantRoute } from "@/lib/tenant";
import { permitted, forbidden, REPORT_PERMISSIONS } from "@/lib/authorization";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { documents, documentLines, parties, items, stockLedger, vouchers, voucherLines, salesmen, accounts, warehouses } from "@/db/schema";
import { eq, sql, and, gte, lte, inArray, desc } from "drizzle-orm";
import { requireTenantUser } from "@/lib/tenant";
import { ensureSeed } from "@/lib/seed";
import { num, todayISO } from "@/lib/utils";
import { finBucket, isDepreciationAccount, stmtAmount, type FinAccount, type FinBucket } from "@/lib/financials";
import { countsTowardSettlement, settlementEffect, settlementAmount, voucherFlow } from "@/lib/posting";
import { scopedWhere, type ScopedUser } from "@/lib/scope";
import { emptyPartyBalance, loadPartyBalanceMap, settlementEligibleSql, settlementFlowSql } from "@/lib/party-balance-query";
import { createFifoConsumer } from "@/lib/fifo-allocation";

export const dynamic = "force-dynamic";


/** Accounts with opening/period/closing balances for statement reports
 *  (Cash Flow, Funds Flow, Notes). Mirrors /api/accounts scoping:
 *  mode=branch (session) or mode=consolidated (whole company). */
async function loadFinAccounts(su: ScopedUser, from: string, to: string, mode: string): Promise<FinAccount[]> {
  const masterScope = scopedWhere(su, accounts.companyId, accounts.branchId, { allowCompanyWide: true });
  const vScope = scopedWhere(su, vouchers.companyId, vouchers.branchId, { branchOperational: true });
  const conds = [eq(vouchers.status, "Posted")];
  if (mode === "consolidated" || mode === "comparative") { if (su.companyId != null) conds.push(eq(vouchers.companyId, su.companyId)); }
  else if (vScope) conds.push(vScope);
  conds.push(gte(vouchers.date, from), lte(vouchers.date, to));
  const rows = await db.select().from(accounts).where(masterScope);
  const sums = await db.select({
    accountId: voucherLines.accountId,
    dr: sql<string>`coalesce(sum(${voucherLines.debit}),0)`,
    cr: sql<string>`coalesce(sum(${voucherLines.credit}),0)`,
  }).from(voucherLines).innerJoin(vouchers, eq(voucherLines.voucherId, vouchers.id)).where(and(...conds)).groupBy(voucherLines.accountId);
  const smap = new Map(sums.map((x) => [x.accountId, { dr: num(x.dr), cr: num(x.cr) }]));
  return rows.map((a) => {
    const m = smap.get(a.id) ?? { dr: 0, cr: 0 };
    const openingBalance = num(a.openingDebit) - num(a.openingCredit);
    return { id: a.id, code: a.code, name: a.name, type: a.type, openingBalance, periodDr: m.dr, periodCr: m.cr, balance: openingBalance + m.dr - m.cr };
  });
}

function finMoney(n: number) {
  return Math.round(n * 100) / 100 === 0 ? "—" : (Math.round(n * 100) / 100).toLocaleString("en-US", { maximumFractionDigits: 2 });
}

async function handleGET(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  await ensureSeed();
  const url = new URL(req.url);
  const type = url.searchParams.get("type") ?? "sales";
  if (!(await permitted(user, Object.hasOwn(REPORT_PERMISSIONS, type) ? REPORT_PERMISSIONS[type] : undefined))) return forbidden();
  const from = url.searchParams.get("from") ?? "2000-01-01";
  const to = url.searchParams.get("to") ?? todayISO();
  const su = user as ScopedUser;
  const docScope = scopedWhere(su, documents.companyId, documents.branchId, { branchOperational: true });
  const voucherScope = scopedWhere(su, vouchers.companyId, vouchers.branchId, { branchOperational: true });
  const partyScope = scopedWhere(su, parties.companyId, parties.branchId, { allowCompanyWide: true });
  const itemScope = scopedWhere(su, items.companyId, items.branchId, { allowCompanyWide: true });
  const stockScope = scopedWhere(su, stockLedger.companyId, stockLedger.branchId, { branchOperational: true });
  const accountScope = scopedWhere(su, accounts.companyId, accounts.branchId, { allowCompanyWide: true });


  /* ---------- Cash Flow Statement (indirect method), Funds Flow
     (Statement of Changes in Financial Position) and Notes to the
     Accounts — all built on one exhaustive account classification. ---------- */
  if (type === "cashFlow" || type === "fundsFlow" || type === "accountNotes") {
    const r2 = (n: number) => Math.round(n * 100) / 100;
    const mode = user.role === "admin" ? (url.searchParams.get("mode") ?? "branch") : "branch";
    const accs = await loadFinAccounts(su, from, to, mode);
    const buckets = new Map<FinBucket, FinAccount[]>();
    for (const a of accs) {
      const b = finBucket(a);
      const arr = buckets.get(b) ?? [];
      arr.push(a);
      buckets.set(b, arr);
    }
    const inB = (b: FinBucket) => buckets.get(b) ?? [];
    const openAmt = (b: FinBucket) => r2(inB(b).reduce((x, a) => x + stmtAmount(a, "opening"), 0));
    const closeAmt = (b: FinBucket) => r2(inB(b).reduce((x, a) => x + stmtAmount(a, "closing"), 0));
    const delta = (b: FinBucket) => r2(closeAmt(b) - openAmt(b));
    const totalIncome = r2(inB("income").reduce((x, a) => x + (a.periodCr - a.periodDr), 0));
    const totalExpense = r2(inB("expense").reduce((x, a) => x + (a.periodDr - a.periodCr), 0));
    const netProfit = r2(totalIncome - totalExpense);
    const depreciation = r2(accs.filter(isDepreciationAccount).reduce((x, a) => x + (a.periodDr - a.periodCr), 0));
    const openingCash = openAmt("cash");
    const closingCash = closeAmt("cash");
    const dRecv = delta("receivable"), dInv = delta("inventory"), dOtherCA = delta("otherCA");
    const dPay = delta("payable"), dOtherCL = delta("otherCL");
    const dFixed = delta("fixed"), dLoans = delta("loan"), dEquity = delta("equity");
    const capexNet = r2(dFixed + depreciation); // >0 purchases (net of depreciation), <0 disposals

    if (type === "cashFlow") {
      const operating = r2(netProfit + depreciation - dRecv - dInv - dOtherCA + dPay + dOtherCL);
      const investing = r2(-capexNet);
      const financing = r2(dLoans + dEquity);
      const netChange = r2(operating + investing + financing);
      const checkDiff = r2(openingCash + netChange - closingCash);
      return NextResponse.json({
        from, to, mode, openingCash, closingCash, netProfit, depreciation,
        sections: [
          { title: "A. Cash flows from Operating Activities", total: operating, rows: [
            { label: "Net profit / (loss) for the period", amount: netProfit },
            { label: "Adjustments for: Depreciation & amortisation", amount: depreciation },
            { label: "(Increase) / decrease in trade receivables", amount: r2(-dRecv) },
            { label: "(Increase) / decrease in inventories", amount: r2(-dInv) },
            { label: "(Increase) / decrease in other current assets", amount: r2(-dOtherCA) },
            { label: "Increase / (decrease) in trade payables", amount: dPay },
            { label: "Increase / (decrease) in other current liabilities", amount: dOtherCL },
          ] },
          { title: "B. Cash flows from Investing Activities", total: investing, rows: [
            { label: capexNet >= 0 ? "Purchase of property, plant & equipment" : "Proceeds from disposal of fixed assets", amount: investing },
          ] },
          { title: "C. Cash flows from Financing Activities", total: financing, rows: [
            { label: "Capital introduced / (withdrawn)", amount: dEquity },
            { label: "Loans raised / (repaid) — net", amount: dLoans },
          ] },
        ],
        netChange, checkDiff, balanced: Math.abs(checkDiff) < 0.5,
      });
    }

    if (type === "fundsFlow") {
      const wcOpen = r2(openAmt("cash") + openAmt("receivable") + openAmt("inventory") + openAmt("otherCA") - openAmt("payable") - openAmt("otherCL"));
      const wcClose = r2(closeAmt("cash") + closeAmt("receivable") + closeAmt("inventory") + closeAmt("otherCA") - closeAmt("payable") - closeAmt("otherCL"));
      const fundsOps = r2(netProfit + depreciation);
      const provided: Array<{ label: string; amount: number }> = [
        { label: "Funds from operations (net profit + depreciation)", amount: fundsOps },
      ];
      if (dEquity > 0) provided.push({ label: "Capital introduced", amount: dEquity });
      if (dLoans > 0) provided.push({ label: "Long-term borrowings raised", amount: dLoans });
      if (capexNet < 0) provided.push({ label: "Sale of fixed assets (net proceeds)", amount: r2(-capexNet) });
      const applied: Array<{ label: string; amount: number }> = [];
      if (capexNet > 0) applied.push({ label: "Purchase of fixed assets", amount: capexNet });
      if (dLoans < 0) applied.push({ label: "Repayment of long-term borrowings", amount: r2(-dLoans) });
      if (dEquity < 0) applied.push({ label: "Capital withdrawn", amount: r2(-dEquity) });
      const totalProvided = r2(provided.reduce((x, r) => x + r.amount, 0));
      const totalApplied = r2(applied.reduce((x, r) => x + r.amount, 0));
      const netChangeWC = r2(totalProvided - totalApplied);
      return NextResponse.json({
        from, to, mode, wcOpening: wcOpen, wcClosing: wcClose, netProfit, depreciation, fundsFromOps: fundsOps,
        currentAssetsOpen: r2(openAmt("cash") + openAmt("receivable") + openAmt("inventory") + openAmt("otherCA")),
        currentAssetsClose: r2(closeAmt("cash") + closeAmt("receivable") + closeAmt("inventory") + closeAmt("otherCA")),
        currentLiabOpen: r2(openAmt("payable") + openAmt("otherCL")),
        currentLiabClose: r2(closeAmt("payable") + closeAmt("otherCL")),
        provided, applied, totalProvided, totalApplied, netChangeWC,
        checkDiff: r2(wcOpen + netChangeWC - wcClose), balanced: Math.abs(r2(wcOpen + netChangeWC - wcClose)) < 0.5,
      });
    }

    // ----- Notes to the Accounts -----
    const tbl = (list: FinAccount[], amt: (a: FinAccount) => number) => ({
      head: ["Code", "Account", "Amount (Rs)"],
      rows: list.filter((a) => amt(a) !== 0).map((a) => [a.code, a.name, finMoney(amt(a))]),
      total: ["", "Total", finMoney(r2(list.reduce((x, a) => x + amt(a), 0)))],
    });
    const taxAccts = accs.filter((a) => a.type === "Liability" && /tax|withholding/.test(a.name.toLowerCase()));
    const notes = [
      { no: 1, title: "Reporting Period & Basis of Preparation",
        text: `These financial statements have been prepared under the historical cost convention and on the accrual basis of accounting, in accordance with the approved accounting standards as applicable in Pakistan. Figures are stated in Pakistani Rupees (Rs). The reporting period covered by these statements is ${from} to ${to}. Transactions in foreign currencies, if any, are translated at the rates prevailing on the transaction dates.` },
      { no: 2, title: "Cash and Bank Balances",
        text: "Cash and cash equivalents comprise cash in hand and balances with banks that are available on demand.",
        table: tbl(inB("cash"), (a) => a.balance) },
      { no: 3, title: "Trade Receivables",
        text: "Amounts receivable from customers in the ordinary course of business, stated at closing balances from the ledger.",
        table: tbl(inB("receivable"), (a) => a.balance) },
      { no: 4, title: "Inventories",
        text: "Stock-in-trade is valued at cost (purchase price) or net realisable value, whichever is lower, consistent with prior periods.",
        table: tbl(inB("inventory"), (a) => a.balance) },
      { no: 5, title: "Property, Plant & Equipment",
        text: `Fixed assets are stated at cost less accumulated depreciation. Depreciation is charged on the reducing-balance / straight-line basis at rates appropriate to each asset class. Depreciation charged to profit for the period amounts to Rs ${finMoney(depreciation)}.`,
        table: tbl(inB("fixed"), (a) => a.balance) },
      { no: 6, title: "Trade and Other Payables",
        text: "Creditors and accrued liabilities arising in the ordinary course of business.",
        table: tbl([...inB("payable"), ...inB("otherCL")], (a) => -a.balance) },
      { no: 7, title: "Borrowings",
        text: "Loans and financing facilities arranged with banks / financial institutions, stated at closing balances.",
        table: tbl(inB("loan"), (a) => -a.balance) },
      { no: 8, title: "Capital and Reserves",
        text: `Capital introduced / (withdrawn) during the period: Rs ${finMoney(dEquity)}. Retained earnings represent the accumulated profit for the period, computed in Note 9.`,
        table: tbl(inB("equity"), (a) => -a.balance) },
      { no: 9, title: "Revenue, Expenses and Profit for the Period",
        table: { head: ["Particulars", "Amount (Rs)"], rows: [
          ["Revenue / income for the period", finMoney(totalIncome)],
          ["Expenses for the period", `(${finMoney(totalExpense)})`],
          ["Net profit / (loss) for the period", finMoney(netProfit)],
        ] } },
      { no: 10, title: "Taxation",
        text: taxAccts.length
          ? "Tax-related payable balances per the ledger at the period end are as follows. Sales tax, advance tax and withholding obligations are discharged through the normal assessment/return process."
          : "No specific tax payable accounts were identified in the chart of accounts for this period. Tax obligations, where applicable, are recognised through the relevant payable accounts and settled under the Income Tax Ordinance, 2001 and the Sales Tax Act, 1990.",
        ...(taxAccts.length ? { table: tbl(taxAccts, (a) => -a.balance) } : {}) },
      { no: 11, title: "General",
        text: "Previous period figures have been re-arranged, wherever necessary, for comparative presentation. Amounts are rounded to the nearest rupee; minor casting differences may arise from rounding. This system-generated statement should be read together with the Trial Balance, Balance Sheet and Profit & Loss Statement for the same period." },
    ];
    return NextResponse.json({ from, to, mode, netProfit, totalIncome, totalExpense, openingCash, closingCash, notes });
  }

  /* ---------- Party Ledger with drill-down (customer / vendor) ----------
     Chronological statement with running balance. Each invoice row carries its
     lines + FIFO settlement allocations; each receipt/payment row carries its
     voucher lines + the invoices it settled (FIFO). Pending cheques are shown
     but excluded from balances. FIFO is computed over full history up to `to`
     so per-invoice settled/remaining figures are exact. */
  if (type === "partyLedger") {
    const partyId = Number(url.searchParams.get("partyId"));
    if (!partyId) return NextResponse.json({ error: "partyId is required" }, { status: 400 });
    const prow = (await db.select().from(parties).where(and(eq(parties.id, partyId), partyScope)).limit(1))[0];
    if (!prow) return NextResponse.json({ error: "Party not found" }, { status: 404 });
    const isCust = prow.type !== "vendor";
    const invTypes = isCust ? ["SINV", "POS"] : ["PINV"];
    const retTypes = isCust ? ["SRET"] : ["PRET"];
    const allDocs = await db.select().from(documents)
      .where(and(docScope, eq(documents.partyId, partyId), sql`${documents.docType} in (${sql.join([...invTypes, ...retTypes].map((t) => sql`${t}`), sql`,`)}) and ${documents.date} <= ${to} and ${documents.status} != 'Cancelled'`))
      .orderBy(documents.date, documents.id);
    const allVch = await db.select().from(vouchers)
      .where(and(voucherScope, eq(vouchers.partyId, partyId), lte(vouchers.date, to), sql`${vouchers.status} != 'Cancelled'`))
      .orderBy(vouchers.date, vouchers.id);

    // --- FIFO allocation over full history ---
    type Inv = { docId: number; docType: string; docNo: string; date: string; total: number; remaining: number; paidAmount: number; status: string; fbrStatus: string; allocations: Array<{ voucherId: number; voucherNo: string; voucherType: string; date: string; amount: number; chequeStatus: string | null; excluded: boolean }> };
    const invoices: Inv[] = [];
    const invById = new Map<number, Inv>();
    const vchAlloc = new Map<number, Array<{ docId: number; docNo: string; docType: string; date: string; amount: number }>>();
    const r2 = (n: number) => Math.round(n * 100) / 100;
    const consume = createFifoConsumer(invoices);
    type Ev = { date: string; seq: number; source: number; kind: "invoice" | "return" | "voucher"; doc?: (typeof allDocs)[number]; vch?: (typeof allVch)[number] };
    const events: Ev[] = [];
    for (const d of allDocs) events.push({ date: String(d.date).slice(0, 10), seq: d.id, source:0, kind: invTypes.includes(d.docType) ? "invoice" : "return", doc: d });
    for (const v of allVch) { if (voucherFlow(v)) events.push({ date: String(v.date).slice(0, 10), seq: v.id, source:1, kind: "voucher", vch: v }); }
    events.sort((a, b2) => a.date.localeCompare(b2.date) || a.source-b2.source || a.seq - b2.seq);
    for (const ev of events) {
      if (ev.kind === "invoice" && ev.doc) {
        const inv: Inv = {
          docId: ev.doc.id, docType: ev.doc.docType, docNo: ev.doc.docNo, date: String(ev.doc.date).slice(0, 10),
          total: num(ev.doc.grandTotal), remaining: num(ev.doc.grandTotal), paidAmount: num(ev.doc.paidAmount),
          status: ev.doc.status, fbrStatus: ev.doc.fbrStatus, allocations: [],
        };
        invoices.push(inv); invById.set(inv.docId, inv);
      } else if (ev.kind === "return" && ev.doc) {
        const amt = num(ev.doc.grandTotal);
        const linked = ev.doc.linkedInvoiceId ? invById.get(ev.doc.linkedInvoiceId) : undefined;
        if (linked && linked.remaining > 0) {
          const take = r2(Math.min(amt, linked.remaining));
          linked.remaining = r2(linked.remaining - take);
          const rest = r2(amt - take);
          if (rest > 0) consume(rest, () => {});
        } else consume(amt, () => {});
      } else if (ev.kind === "voucher" && ev.vch) {
        const v = ev.vch;
        if (!countsTowardSettlement(v)) continue; // pending/bounced cheques never allocate
        const eff = settlementEffect({ ...v, chequeStatus: null, status: "Posted" }, prow.type);
        const amt = settlementAmount(v);
        // eff +1 = normal receipt/payment settling dues (FIFO-consume); -1 = refund back, never allocates
        if (eff !== 1 || amt <= 0) continue;
        const list: Array<{ docId: number; docNo: string; docType: string; date: string; amount: number }> = [];
        vchAlloc.set(v.id, list);
        consume(amt, (inv, take) => {
          inv.allocations.push({ voucherId: v.id, voucherNo: v.voucherNo, voucherType: v.voucherType, date: String(v.date).slice(0, 10), amount: take, chequeStatus: v.chequeStatus ?? null, excluded: false });
          list.push({ docId: inv.docId, docNo: inv.docNo, docType: inv.docType, date: inv.date, amount: take });
        });
      }
    }

    // --- Lines for invoices in range + voucher lines for vouchers in range ---
    const inDocs = allDocs.filter((d) => String(d.date).slice(0, 10) >= from);
    const inVch = allVch.filter((v) => String(v.date).slice(0, 10) >= from && voucherFlow(v));
    const docLinesMap = new Map<number, Array<{ description: string | null; qty: string; unit: string | null; rate: string; discountPct: string; amount: string }>>();
    if (inDocs.length) {
      const dl = await db.select({ documentId: documentLines.documentId, description: documentLines.description, qty: documentLines.qty, unit: documentLines.unit, rate: documentLines.rate, discountPct: documentLines.discountPct, amount: documentLines.amount })
        .from(documentLines).innerJoin(documents,eq(documentLines.documentId,documents.id))
        .where(and(docScope,eq(documents.partyId,partyId),inArray(documents.docType,[...invTypes,...retTypes]),gte(documents.date,from),lte(documents.date,to),sql`${documents.status} != 'Cancelled'`)).orderBy(documentLines.id);
      for (const l of dl) {
        const arr = docLinesMap.get(l.documentId) ?? [];
        arr.push({ description: l.description, qty: String(l.qty), unit: l.unit, rate: String(l.rate), discountPct: String(l.discountPct ?? 0), amount: String(l.amount) });
        docLinesMap.set(l.documentId, arr);
      }
    }
    const vlMap = new Map<number, Array<{ accountCode: string; accountTitle: string; debit: number; credit: number; narration: string | null }>>();
    if (inVch.length) {
      const accts = await db.select({ id: accounts.id, code: accounts.code, title: accounts.name }).from(accounts).where(accountScope);
      const amap = new Map(accts.map((a) => [a.id, a]));
      const vl = await db.select({ voucherId:voucherLines.voucherId,accountId:voucherLines.accountId,debit:voucherLines.debit,credit:voucherLines.credit,narration:voucherLines.narration })
        .from(voucherLines).innerJoin(vouchers,eq(voucherLines.voucherId,vouchers.id))
        .where(and(voucherScope,eq(vouchers.partyId,partyId),gte(vouchers.date,from),lte(vouchers.date,to),sql`${vouchers.status} != 'Cancelled'`,sql`(${settlementFlowSql}) is not null`)).orderBy(voucherLines.id);
      for (const l of vl) {
        const a = l.accountId ? amap.get(l.accountId) : undefined;
        const arr = vlMap.get(l.voucherId) ?? [];
        arr.push({ accountCode: a?.code ?? "—", accountTitle: a?.title ?? "—", debit: num(l.debit), credit: num(l.credit), narration: l.narration });
        vlMap.set(l.voucherId, arr);
      }
    }

    // --- Opening balance (effects before `from`) ---
    const opening0 = num(prow.openingBalance);
    let opening = opening0;
    for (const ev of events) {
      if (ev.date >= from) break;
      if (ev.kind === "invoice" && ev.doc) opening = r2(opening + num(ev.doc.grandTotal));
      else if (ev.kind === "return" && ev.doc) opening = r2(opening - num(ev.doc.grandTotal));
      else if (ev.kind === "voucher" && ev.vch) {
        if (!countsTowardSettlement(ev.vch)) continue;
        const eff = settlementEffect({ ...ev.vch, chequeStatus: null, status: "Posted" }, prow.type);
        opening = r2(opening - eff * settlementAmount(ev.vch));
      }
    }

    // --- Build entries in range with running balance ---
    type Entry = Record<string, unknown>;
    const entries: Entry[] = [];
    let totDr = 0, totCr = 0;
    for (const ev of events) {
      if (ev.date < from) continue;
      if (ev.kind === "invoice" && ev.doc) {
        const amt = num(ev.doc.grandTotal);
        const debit = isCust ? amt : 0, credit = isCust ? 0 : amt;
        totDr = r2(totDr + debit); totCr = r2(totCr + credit);
        const inv = invById.get(ev.doc.id);
        entries.push({
          date: ev.date, ref: ev.doc.docNo, kind: "invoice", docType: ev.doc.docType, docId: ev.doc.id,
          label: isCust ? (ev.doc.docType === "POS" ? "Cash Sale (POS)" : "Sales Invoice") : "Purchase Invoice",
          debit, credit, excluded: false, chequeStatus: null, status: ev.doc.status, fbrStatus: ev.doc.fbrStatus,
          paymentMode: ev.doc.paymentMode, paidAmount: num(ev.doc.paidAmount),
          lines: docLinesMap.get(ev.doc.id) ?? [],
          settledAmount: inv ? r2(inv.total - inv.remaining) : 0, remaining: inv ? inv.remaining : amt,
          allocations: inv ? inv.allocations : [],
        });
      } else if (ev.kind === "return" && ev.doc) {
        const amt = num(ev.doc.grandTotal);
        const debit = isCust ? 0 : amt, credit = isCust ? amt : 0;
        totDr = r2(totDr + debit); totCr = r2(totCr + credit);
        entries.push({
          date: ev.date, ref: ev.doc.docNo, kind: "return", docType: ev.doc.docType, docId: ev.doc.id,
          label: isCust ? "Sales Return" : "Purchase Return",
          debit, credit, excluded: false, chequeStatus: null, status: ev.doc.status, fbrStatus: ev.doc.fbrStatus,
          paymentMode: ev.doc.paymentMode, paidAmount: num(ev.doc.paidAmount),
          linkedInvoiceId: ev.doc.linkedInvoiceId,
          lines: docLinesMap.get(ev.doc.id) ?? [], settledAmount: 0, remaining: 0, allocations: [],
        });
      } else if (ev.kind === "voucher" && ev.vch) {
        const v = ev.vch;
        const amt = settlementAmount(v);
        const excluded = !countsTowardSettlement(v);
        const eff = settlementEffect({ ...v, chequeStatus: null, status: "Posted" }, prow.type);
        const signed = -eff * amt; // + raises tracked balance
        const debit = isCust ? (signed > 0 ? signed : 0) : (signed < 0 ? -signed : 0);
        const credit = isCust ? (signed < 0 ? -signed : 0) : (signed > 0 ? signed : 0);
        totDr = r2(totDr + (amt > 0 ? debit : 0)); totCr = r2(totCr + (amt > 0 ? credit : 0));
        const flow = voucherFlow(v);
        const label = v.kind === "refund" ? (flow === "in" ? "Refund Received" : "Refund Paid") : flow === "in" ? "Receipt" : "Payment";
        entries.push({
          date: ev.date, ref: v.voucherNo, kind: "voucher", docType: v.voucherType, voucherId: v.id, voucherType: v.voucherType,
          label: `${label}${v.chequeNo ? ` · Chq ${v.chequeNo}` : ""}`,
          debit: amt > 0 ? debit : 0, credit: amt > 0 ? credit : 0, excluded, chequeStatus: v.chequeStatus ?? null,
          chequeNo: v.chequeNo, chequeDate: v.chequeDate ? String(v.chequeDate).slice(0, 10) : null,
          paymentMode: v.paymentMode, narration: v.narration, voucherKind: v.kind,
          lines: vlMap.get(v.id) ?? [], allocations: vchAlloc.get(v.id) ?? [],
        });
      }
    }
    // Running balance: customer receivable moves +Dr/-Cr; vendor payable moves -Dr/+Cr (stored as negative receivable)
    let run = opening;
    for (const e of entries) {
      if (!e.excluded) run = r2(run + (isCust ? 1 : -1) * (Number(e.debit) - Number(e.credit)));
      e.balance = run;
    }
    return NextResponse.json({
      party: { id: prow.id, name: prow.name, nameUrdu: prow.nameUrdu ?? null, type: prow.type, phone: prow.phone, mobile: prow.mobile, city: prow.city, area: prow.area, ntn: prow.ntn, strn: prow.strn, creditLimit: num(prow.creditLimit), active: prow.active },
      isCustomer: isCust, from, to, openingBalance: opening, closingBalance: run,
      totalDebit: totDr, totalCredit: totCr, entries,
    });
  }

  /* ---------- Item Ledger: chronological stock movements with running balance ---------- */
  if (type === "itemLedger") {
    const itemId = Number(url.searchParams.get("itemId"));
    if (!itemId) return NextResponse.json({ error: "itemId is required" }, { status: 400 });
    const whFilter = url.searchParams.get("warehouseId") ? Number(url.searchParams.get("warehouseId")) : null;
    const it = (await db.select().from(items).where(and(eq(items.id, itemId), itemScope)).limit(1))[0];
    if (!it) return NextResponse.json({ error: "Item not found" }, { status: 404 });
    const r2 = (n: number) => Math.round(n * 100) / 100;
    const isLoss = (m: typeof stockLedger.$inferSelect) => m.docType === "SRET" && (m.returnCondition === "damaged" || m.returnCondition === "broken");
    const effQty = (m: typeof stockLedger.$inferSelect) => (isLoss(m) ? 0 : num(m.qtyIn) - num(m.qtyOut));
    const effVal = (m: typeof stockLedger.$inferSelect) => (isLoss(m) ? 0 : r2(num(m.qtyIn) * num(m.rate) - num(m.qtyOut) * num(m.rate)));
    const itemMoveScope = and(stockScope, eq(stockLedger.itemId, itemId), lte(stockLedger.date, to), whFilter ? eq(stockLedger.warehouseId,whFilter) : undefined);
    const lossClause = sql`${stockLedger.docType}='SRET' and ${stockLedger.returnCondition} in ('damaged','broken')`;
    const [moves,openingAgg] = await Promise.all([
      db.select().from(stockLedger).where(and(itemMoveScope,gte(stockLedger.date,from))).orderBy(stockLedger.date,stockLedger.id),
      db.select({ qty: sql<string>`coalesce(sum(case when ${lossClause} then 0 else ${stockLedger.qtyIn}-${stockLedger.qtyOut} end),0)`,
        value: sql<string>`coalesce(sum(case when ${lossClause} then 0 else floor((${stockLedger.qtyIn}-${stockLedger.qtyOut})*${stockLedger.rate}*100+0.5)/100 end),0)` })
        .from(stockLedger).where(and(itemMoveScope,sql`${stockLedger.date} < ${from}`)),
    ]);
    // Opening (saleable) balance before `from`. With a warehouse filter, opening physical stock follows the item's default warehouse.
    const initialQty = !whFilter || it.warehouseId === whFilter ? num(it.openingStock) : 0;
    const openingQty = r2(initialQty + num(openingAgg[0]?.qty));
    const openingValue = r2(r2(initialQty * num(it.costPrice)) + num(openingAgg[0]?.value));
    const whRows = await db.select({ id: warehouses.id, name: warehouses.name }).from(warehouses)
      .where(scopedWhere(su, warehouses.companyId, warehouses.branchId, { branchOperational: true }));
    const whMap = new Map(whRows.map((w) => [w.id, w.name]));
    // Scope both joined masters and the move range; no giant array of historic
    // document/party IDs, no metadata lookup for movements before the report.
    const docRows = await db.selectDistinct({ id: documents.id, docNo: documents.docNo, partyName: parties.name })
      .from(stockLedger).innerJoin(documents,and(eq(stockLedger.documentId,documents.id),docScope))
      .leftJoin(parties,and(eq(documents.partyId,parties.id),partyScope))
      .where(and(stockScope,eq(stockLedger.itemId,itemId),gte(stockLedger.date,from),lte(stockLedger.date,to),whFilter ? eq(stockLedger.warehouseId,whFilter) : undefined));
    const docMap = new Map(docRows.map((d) => [d.id, d]));
    let balQty = openingQty, balVal = openingValue, totIn = 0, totOut = 0;
    const rows = [];
    for (const m of moves) {
      const dstr = String(m.date).slice(0, 10);
      if (dstr < from) continue;
      const loss = isLoss(m);
      balQty = r2(balQty + effQty(m));
      balVal = r2(balVal + effVal(m));
      if (!loss) { totIn = r2(totIn + num(m.qtyIn)); totOut = r2(totOut + num(m.qtyOut)); }
      const doc = m.documentId ? docMap.get(m.documentId) : undefined;
      rows.push({
        id: m.id, date: dstr, docType: m.docType, docNo: doc?.docNo ?? "—", documentId: m.documentId,
        partyName: doc?.partyName ?? "—",
        warehouse: m.warehouseId ? whMap.get(m.warehouseId) ?? "—" : "—",
        narration: m.narration, returnCondition: m.returnCondition, isLossReturn: loss,
        qtyIn: num(m.qtyIn), qtyOut: num(m.qtyOut), rate: num(m.rate),
        valueIn: r2(num(m.qtyIn) * num(m.rate)), valueOut: r2(num(m.qtyOut) * num(m.rate)),
        balanceQty: balQty, balanceValue: balVal,
      });
    }
    return NextResponse.json({
      item: { id: it.id, code: it.code, name: it.name, nameUrdu: it.nameUrdu ?? null, unit: it.unit, category: it.category, brand: it.brand, costPrice: num(it.costPrice), salePrice: num(it.salePrice), reorderLevel: num(it.reorderLevel) },
      from, to, warehouseId: whFilter,
      openingQty, openingValue, totalIn: totIn, totalOut: totOut, closingQty: balQty, closingValue: balVal,
      rows,
    });
  }

  /* ---------- Stock Status: current position, valuation, alerts ---------- */
  if (type === "stockStatus") {
    const whFilter = url.searchParams.get("warehouseId") ? Number(url.searchParams.get("warehouseId")) : null;
    const category = url.searchParams.get("category") ?? "";
    const statusFilter = url.searchParams.get("status") ?? "all";
    const r2 = (n: number) => Math.round(n * 100) / 100;
    const whScope = scopedWhere(su, warehouses.companyId, warehouses.branchId, { branchOperational: true });
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - 30);
    const [allItems, moves, whRows] = await Promise.all([
      db.select().from(items).where(and(itemScope, category ? eq(items.category, category) : undefined)).orderBy(items.name, items.id),
      db.select({
        itemId: stockLedger.itemId, warehouseId: stockLedger.warehouseId,
        qty: sql<string>`coalesce(sum(case when ${stockLedger.docType}='SRET' and ${stockLedger.returnCondition} in ('damaged','broken') then 0 else ${stockLedger.qtyIn}-${stockLedger.qtyOut} end),0)`,
        sold: sql<string>`coalesce(sum(case when ${stockLedger.docType} in ('SINV','POS','SO') then ${stockLedger.qtyOut} else 0 end),0)`,
        recent: sql<string>`coalesce(sum(case when ${stockLedger.docType} in ('SINV','POS','SO') and ${stockLedger.date} >= ${cutoff.toISOString().slice(0,10)} then ${stockLedger.qtyOut} else 0 end),0)`,
        lastMovement: sql<string | null>`max(${stockLedger.date})::text`,
        lastPurchase: sql<string | null>`(max(${stockLedger.date}) filter (where ${stockLedger.docType}='PINV' and ${stockLedger.qtyIn}>0))::text`,
        lastSale: sql<string | null>`(max(${stockLedger.date}) filter (where ${stockLedger.docType} in ('SINV','POS') and ${stockLedger.qtyOut}>0))::text`,
      }).from(stockLedger).where(stockScope).groupBy(stockLedger.itemId, stockLedger.warehouseId),
      db.select({ id: warehouses.id, name: warehouses.name }).from(warehouses).where(whScope),
    ]);
    const whMap = new Map(whRows.map((w) => [w.id, w.name]));
    type Agg = { byWh: Record<number, number>; sold30: number; soldTotal: number; lastPurchase: string | null; lastSale: string | null; lastMovement: string | null };
    const emptyAgg = (): Agg => ({ byWh: {}, sold30: 0, soldTotal: 0, lastPurchase: null, lastSale: null, lastMovement: null });
    const agg = new Map<number, Agg>();
    for (const m of moves) {
      if (!m.itemId) continue;
      const a = agg.get(m.itemId) ?? emptyAgg();
      agg.set(m.itemId, a);
      if (m.lastMovement && (!a.lastMovement || m.lastMovement > a.lastMovement)) a.lastMovement = m.lastMovement;
      if (m.lastPurchase && (!a.lastPurchase || m.lastPurchase > a.lastPurchase)) a.lastPurchase = m.lastPurchase;
      if (m.lastSale && (!a.lastSale || m.lastSale > a.lastSale)) a.lastSale = m.lastSale;
      a.sold30 += num(m.recent);
      a.soldTotal += num(m.sold);
      const wh = m.warehouseId ?? 0;
      a.byWh[wh] = r2(num(m.qty));
    }
    const today = new Date(todayISO() + "T00:00:00Z").getTime();
    const rows = allItems
      .map((i) => {
        const a = agg.get(i.id) ?? emptyAgg();
        const byWh = { ...a.byWh };
        if (num(i.openingStock) !== 0) { const wh = i.warehouseId ?? 0; byWh[wh] = r2((byWh[wh] ?? 0) + num(i.openingStock)); }
        const stock = whFilter ? r2(byWh[whFilter] ?? 0) : r2(Object.values(byWh).reduce((sum, qty) => sum + qty, 0));
        const days = a.lastMovement ? Math.floor((today - new Date(a.lastMovement + "T00:00:00Z").getTime()) / 86400000) : null;
        const status = stock <= 0 ? "Out" : stock <= num(i.reorderLevel) ? "Low" : days !== null && days > 180 ? "Dead" : "OK";
        return {
          id: i.id, code: i.code, name: i.name, nameUrdu: i.nameUrdu ?? null, category: i.category, brand: i.brand, unit: i.unit,
          stock, reorderLevel: num(i.reorderLevel), costPrice: num(i.costPrice), salePrice: num(i.salePrice),
          valuation: r2(stock * num(i.costPrice)), saleValue: r2(stock * num(i.salePrice)),
          sold30: a.sold30, soldTotal: a.soldTotal,
          warehouses: Object.entries(byWh).filter(([, q]) => q !== 0).map(([id, q]) => ({ warehouse: id === "0" ? "Unspecified" : whMap.get(Number(id)) ?? "—", qty: q })),
          lastPurchase: a.lastPurchase, lastSale: a.lastSale, lastMovement: a.lastMovement, daysSinceMovement: days, status,
        };
      })
      .filter((r) => statusFilter === "all" || r.status === statusFilter);
    const summary = {
      totalItems: rows.length,
      inStock: rows.filter((r) => r.status === "OK").length,
      low: rows.filter((r) => r.status === "Low").length,
      out: rows.filter((r) => r.status === "Out").length,
      dead: rows.filter((r) => r.status === "Dead").length,
      valuation: r2(rows.reduce((a, r) => a + r.valuation, 0)),
      saleValue: r2(rows.reduce((a, r) => a + r.saleValue, 0)),
      totalQty: r2(rows.reduce((a, r) => a + r.stock, 0)),
    };
    return NextResponse.json({ rows, summary, warehouses: whRows });
  }

  /* ---------- General Ledger (one account, optional party subledger filter) ---------- */
  if (type === "generalLedger") {
    const accId = Number(url.searchParams.get("accountId"));
    const partyId = url.searchParams.get("partyId") ? Number(url.searchParams.get("partyId")) : null;
    const branchParam = user.role === "admin" ? (url.searchParams.get("branch") ?? "") : ""; // "all" = consolidated, numeric = specific branch
    const accRows = await db.select().from(accounts).where(and(eq(accounts.id, accId), accountScope)).limit(1);
    if (!accRows[0]) return NextResponse.json({ error: "Account not found" }, { status: 404 });
    const acc = accRows[0];
    const r2 = (n: number) => Math.round(n * 100) / 100;
    const branchConds = [];
    if (branchParam === "all") { if (su.companyId != null) branchConds.push(eq(vouchers.companyId, su.companyId)); }
    else if (branchParam) branchConds.push(eq(vouchers.branchId, Number(branchParam)));
    else if (voucherScope) branchConds.push(voucherScope);
    const partyCond = partyId ? sql`(${voucherLines.partyId} = ${partyId} or ${vouchers.partyId} = ${partyId})` : undefined;
    const baseConds = [eq(voucherLines.accountId, accId), eq(vouchers.status, "Posted"), ...branchConds, ...(partyCond ? [partyCond] : [])];
    const openingRows = await db
      .select({ dr: sql<string>`coalesce(sum(${voucherLines.debit}),0)`, cr: sql<string>`coalesce(sum(${voucherLines.credit}),0)` })
      .from(voucherLines).innerJoin(vouchers, eq(voucherLines.voucherId, vouchers.id))
      .where(and(...baseConds, sql`${vouchers.date} < ${from}`));
    const openingDr = num(acc.openingDebit) + num(openingRows[0]?.dr);
    const openingCr = num(acc.openingCredit) + num(openingRows[0]?.cr);
    const lines = await db
      .select({
        id: voucherLines.id, date: vouchers.date, voucherNo: vouchers.voucherNo, voucherType: vouchers.voucherType,
        narration: voucherLines.narration, vNarration: vouchers.narration, debit: voucherLines.debit, credit: voucherLines.credit,
        linePartyId: voucherLines.partyId, voucherPartyId: vouchers.partyId, paymentMode: vouchers.paymentMode,
      })
      .from(voucherLines).innerJoin(vouchers, eq(voucherLines.voucherId, vouchers.id))
      .where(and(...baseConds, gte(vouchers.date, from), lte(vouchers.date, to)))
      .orderBy(vouchers.date, voucherLines.id);
    const pIds = [...new Set(lines.map((l) => l.linePartyId ?? l.voucherPartyId).filter((x): x is number => !!x))];
    const ps = pIds.length ? await db.select({ id: parties.id, name: parties.name }).from(parties).where(inArray(parties.id, pIds)) : [];
    const pmap = new Map(ps.map((x) => [x.id, x.name]));
    let run = openingDr - openingCr;
    const ledger = lines.map((l) => {
      run = r2(run + num(l.debit) - num(l.credit));
      const pid = l.linePartyId ?? l.voucherPartyId;
      return { ...l, partyName: pid ? pmap.get(pid) ?? "—" : "—", balance: run };
    });
    let partyInfo: { id: number; name: string; type: string } | null = null;
    if (partyId) {
      const pr = (await db.select({ id: parties.id, name: parties.name, type: parties.type }).from(parties).where(and(eq(parties.id, partyId), partyScope)).limit(1))[0];
      partyInfo = pr ?? null;
    }
    return NextResponse.json({
      account: acc, party: partyInfo, from, to,
      openingBalance: r2(openingDr - openingCr),
      periodDr: r2(lines.reduce((a, l) => a + num(l.debit), 0)),
      periodCr: r2(lines.reduce((a, l) => a + num(l.credit), 0)),
      closingBalance: r2(run), ledger,
    });
  }

  /* ---------- Order fulfillment: SO→SINV / PO→PINV remaining quantities ---------- */
  if (type === "orderPending") {
    const kind = (url.searchParams.get("kind") ?? "SO").toUpperCase() === "PO" ? "PO" : "SO";
    const target = kind === "SO" ? "SINV" : "PINV";
    const r2 = (n: number) => Math.round(n * 100) / 100;
    const orders = await db.select().from(documents)
      .where(and(docScope, eq(documents.docType, kind), sql`${documents.status} != 'Cancelled'`))
      .orderBy(desc(documents.date), desc(documents.id)).limit(500);
    const orderIds = orders.map((o) => o.id);
    const olines = orderIds.length ? await db.select().from(documentLines).where(inArray(documentLines.documentId, orderIds)).orderBy(documentLines.id) : [];
    const lineIds = olines.map((l) => l.id);
    const delivered = new Map<number, number>();
    if (lineIds.length) {
      const tlines = await db.select({ sourceLineId: documentLines.sourceLineId, qty: documentLines.qty, documentId: documentLines.documentId })
        .from(documentLines).innerJoin(documents, eq(documentLines.documentId, documents.id))
        .where(and(inArray(documentLines.sourceLineId, lineIds), eq(documents.docType, target), sql`${documents.status} != 'Cancelled'`));
      for (const t of tlines) if (t.sourceLineId) delivered.set(t.sourceLineId, r2((delivered.get(t.sourceLineId) ?? 0) + num(t.qty)));
    }
    const pIds = [...new Set(orders.map((o) => o.partyId).filter((x): x is number => !!x))];
    const ps = pIds.length ? await db.select({ id: parties.id, name: parties.name }).from(parties).where(inArray(parties.id, pIds)) : [];
    const pmap = new Map(ps.map((x) => [x.id, x.name]));
    const byOrder = new Map<number, typeof olines>();
    for (const l of olines) { const arr = byOrder.get(l.documentId) ?? []; arr.push(l); byOrder.set(l.documentId, arr); }
    let totOrdered = 0, totDeliveredAmt = 0, totRemainingAmt = 0, complete = 0, partial = 0, pending = 0;
    const rows = orders.map((o) => {
      const ls = (byOrder.get(o.id) ?? []).map((l) => {
        const ordered = num(l.qty);
        const del = delivered.get(l.id) ?? 0;
        const remaining = r2(ordered - del);
        const orderedAmt = num(l.amount);
        const rate = ordered > 0 ? orderedAmt / ordered : num(l.rate);
        totOrdered = r2(totOrdered + orderedAmt);
        totDeliveredAmt = r2(totDeliveredAmt + r2(del * rate));
        totRemainingAmt = r2(totRemainingAmt + r2(Math.max(remaining, 0) * rate));
        return { lineId: l.id, itemId: l.itemId, description: l.description, qty: ordered, unit: l.unit, rate: num(l.rate), amount: orderedAmt, delivered: del, remaining, deliveredAmount: r2(del * rate), remainingAmount: r2(Math.max(remaining, 0) * rate) };
      });
      const anyDel = ls.some((x) => x.delivered > 0);
      const allDone = ls.length > 0 && ls.every((x) => x.remaining <= 0);
      const derived = allDone ? "Complete" : anyDel ? "Partially Delivered" : "Pending";
      if (derived === "Complete") complete++; else if (derived === "Partially Delivered") partial++; else pending++;
      return {
        id: o.id, docNo: o.docNo, date: String(o.date).slice(0, 10), status: o.status, derivedStatus: derived,
        partyId: o.partyId, partyName: o.partyId ? pmap.get(o.partyId) ?? "—" : "—",
        grandTotal: num(o.grandTotal), validUntil: o.validUntil ? String(o.validUntil).slice(0, 10) : null,
        lines: ls,
      };
    });
    return NextResponse.json({ kind, target, rows, summary: { orders: rows.length, complete, partial, pending, orderedValue: totOrdered, deliveredValue: totDeliveredAmt, remainingValue: totRemainingAmt } });
  }

  if (type === "sales" || type === "purchases") {
    const types = type === "sales" ? ["SINV", "POS", "SRET"] : ["PINV", "PRET"];
    const docs = await db.select().from(documents)
      .where(and(docScope, sql`${documents.docType} in (${sql.join(types.map((t) => sql`${t}`), sql`,`)}) and ${documents.date} >= ${from} and ${documents.date} <= ${to} and ${documents.status} != 'Cancelled'`))
      .orderBy(documents.date);
    const allP = await db.select().from(parties).where(partyScope);
    const pmap: Record<number, string> = {};
    for (const p of allP) pmap[p.id] = p.name;
    return NextResponse.json({ rows: docs.map((d) => ({ ...d, partyName: d.partyId ? pmap[d.partyId] ?? "#" + d.partyId : "—" })) });
  }

  /* ---------- Item-wise Stock Movement Matrix (period based) ----------
     Columns: Opening, Purchase, Purchase Return, Purchase Value, Sales, Sales Return,
     Sales Value, Adjustment Qty/Value, Balance Qty, Balance Value.
     Damaged/Broken sales returns are tracked separately and do NOT enter saleable stock. */
  if (type === "stock") {
    const itemId = url.searchParams.get("itemId");
    const openingCut = url.searchParams.get("openingCut"); // movements before `from`
    const moveScope = and(stockScope, itemId ? eq(stockLedger.itemId, Number(itemId)) : undefined);
    const [all, periodMoves, openingMoves] = await Promise.all([
      db.select().from(items).where(and(itemScope, itemId ? eq(items.id, Number(itemId)) : undefined)).orderBy(items.category, items.id),
      db.select({ itemId: stockLedger.itemId, docType: stockLedger.docType, returnCondition: stockLedger.returnCondition,
        qty: sql<string>`coalesce(sum(${stockLedger.qtyIn}-${stockLedger.qtyOut}),0)` }).from(stockLedger)
        .where(and(moveScope, gte(stockLedger.date, from), lte(stockLedger.date, to)))
        .groupBy(stockLedger.itemId, stockLedger.docType, stockLedger.returnCondition),
      openingCut ? db.select({ itemId: stockLedger.itemId,
        qty: sql<string>`coalesce(sum(case when ${stockLedger.docType}='SRET' and ${stockLedger.returnCondition} in ('damaged','broken') then 0 else ${stockLedger.qtyIn}-${stockLedger.qtyOut} end),0)` }).from(stockLedger)
        .where(and(moveScope, sql`${stockLedger.date} < ${openingCut}`)).groupBy(stockLedger.itemId) : Promise.resolve([]),
    ]);
    const byItem = new Map<number, typeof periodMoves>();
    for (const m of periodMoves) if (m.itemId) {
      const group = byItem.get(m.itemId) ?? [];
      group.push(m);
      byItem.set(m.itemId, group);
    }

    const openingMap: Record<number, number> = {};
    for (const i of all) openingMap[i.id] = num(i.openingStock);
    for (const m of openingMoves) if (m.itemId) openingMap[m.itemId] = (openingMap[m.itemId] ?? 0) + num(m.qty);

    const rows = all
      .map((i) => {
        const mv = byItem.get(i.id) ?? [];
        const qtyOf = (types: string[]) => mv.filter((m) => types.includes(m.docType)).reduce((a, m) => a + num(m.qty), 0);
        const cost = num(i.costPrice);

        const purchase = qtyOf(["PINV"]);
        const purchaseReturn = Math.abs(qtyOf(["PRET"]));
        const sales = Math.abs(qtyOf(["SINV", "POS"]));
        const salesReturnNormal = mv.filter((m) => m.docType === "SRET" && m.returnCondition === "normal").reduce((a, m) => a + num(m.qty), 0);
        const salesReturnDamaged = mv.filter((m) => m.docType === "SRET" && m.returnCondition === "damaged").reduce((a, m) => a + num(m.qty), 0);
        const salesReturnBroken = mv.filter((m) => m.docType === "SRET" && m.returnCondition === "broken").reduce((a, m) => a + num(m.qty), 0);
        const adjustment = qtyOf(["ADJ"]);

        const opening = Math.round((openingMap[i.id] ?? 0) * 100) / 100;
        const balanceQty = Math.round((opening + purchase - purchaseReturn - sales + salesReturnNormal + adjustment) * 100) / 100;

        return {
          id: i.id, code: i.code, name: i.name, category: i.category, unit: i.unit,
          openingStock: opening, openingValue: Math.round(opening * cost * 100) / 100,
          purchase, purchaseValue: Math.round(purchase * cost * 100) / 100,
          purchaseReturn, purchaseReturnValue: Math.round(purchaseReturn * cost * 100) / 100,
          sales, salesValue: Math.round(sales * num(i.salePrice) * 100) / 100,
          salesReturn: salesReturnNormal, salesReturnValue: Math.round(salesReturnNormal * num(i.salePrice) * 100) / 100,
          adjustment, adjustmentValue: Math.round(adjustment * cost * 100) / 100,
          damagedQty: salesReturnDamaged, brokenQty: salesReturnBroken,
          damagedBrokenQty: Math.round((salesReturnDamaged + salesReturnBroken) * 100) / 100,
          damagedBrokenValue: Math.round((salesReturnDamaged + salesReturnBroken) * cost * 100) / 100,
          balanceQty, balanceValue: Math.round(balanceQty * cost * 100) / 100,
        };
      });

    return NextResponse.json({ rows, from, to });
  }

  /* ---------- Return Invoices of one item (damaged / broken / normal drill-down) ---------- */
  if (type === "item-returns") {
    const itId = Number(url.searchParams.get("itemId"));
    const moves = await db.select().from(stockLedger)
      .where(and(stockScope, eq(stockLedger.itemId, itId), gte(stockLedger.date, from), lte(stockLedger.date, to), inArray(stockLedger.docType, ["SRET", "PRET"])));
    const docIds = [...new Set(moves.map((m) => m.documentId).filter((x): x is number => !!x))];
    const docs = docIds.length ? await db.select().from(documents).where(and(docScope, inArray(documents.id, docIds))) : [];
    const allP = await db.select().from(parties).where(partyScope);
    const out = moves.map((m) => {
      const d = docs.find((x) => x.id === m.documentId);
      const cond = m.returnCondition ?? "normal";
      return {
        id: m.id, date: m.date, docType: m.docType, docNo: d?.docNo ?? "—",
        party: d?.partyId ? allP.find((p) => p.id === d.partyId)?.name ?? "—" : "—",
        qty: num(m.qtyIn) - num(m.qtyOut), rate: num(m.rate),
        value: Math.round(Math.abs(num(m.qtyIn) - num(m.qtyOut)) * num(m.rate) * 100) / 100,
        condition: cond, status: d?.status ?? "—",
      };
    }).filter((r) => r.qty !== 0).sort((a, b) => String(b.date).localeCompare(String(a.date)));
    return NextResponse.json({ rows: out });
  }

  if (type === "cheques") {
    const rows = await db.select().from(vouchers)
      .where(and(voucherScope, sql`${vouchers.chequeStatus} is not null`))
      .orderBy(desc(vouchers.chequeDate), desc(vouchers.id)).limit(1000);
    const allP = await db.select().from(parties).where(partyScope);
    const pmap: Record<number, { name: string; type: string }> = {};
    for (const pp of allP) pmap[pp.id] = { name: pp.name, type: pp.type };
    const out = rows.map((v) => ({
      ...v,
      partyName: v.partyId ? pmap[v.partyId]?.name ?? "—" : "—",
      partyType: v.partyId ? pmap[v.partyId]?.type ?? "" : "",
      direction: v.flow === "out" ? "issued" : "received",
    }));
    return NextResponse.json({ rows: out });
  }

  if (type === "aging") {
    const customers = and(partyScope, eq(parties.type, "customer"));
    const sales = and(docScope, customers, inArray(documents.docType,["SINV","POS"]), sql`${documents.status} != 'Cancelled'`);
    const age = sql`cast(${todayISO()} as date) - ${documents.date}`;
    const [allP, balances, ageBuckets, lastInvoices, lastReceipts] = await Promise.all([
      db.select({ id: parties.id, name: parties.name, city: parties.city, phone: parties.phone, creditLimit: parties.creditLimit, openingBalance: parties.openingBalance }).from(parties).where(customers),
      loadPartyBalanceMap(db,docScope,voucherScope,customers),
      db.select({ id: parties.id,
        b0: sql<string>`coalesce(sum(${documents.grandTotal}) filter (where ${age} <= 30),0)`,
        b1: sql<string>`coalesce(sum(${documents.grandTotal}) filter (where ${age} > 30 and ${age} <= 60),0)`,
        b2: sql<string>`coalesce(sum(${documents.grandTotal}) filter (where ${age} > 60 and ${age} <= 90),0)`,
        b3: sql<string>`coalesce(sum(${documents.grandTotal}) filter (where ${age} > 90),0)`,
      }).from(documents).innerJoin(parties,eq(documents.partyId,parties.id)).where(sales).groupBy(parties.id),
      db.selectDistinctOn([parties.id], { id:parties.id, date: documents.date, amount: documents.grandTotal })
        .from(documents).innerJoin(parties,eq(documents.partyId,parties.id)).where(sales).orderBy(parties.id,desc(documents.date),documents.id),
      db.selectDistinctOn([parties.id], { id: parties.id, date: vouchers.date, amount: vouchers.totalCredit })
        .from(vouchers).innerJoin(parties,eq(vouchers.partyId,parties.id))
        .where(and(voucherScope,customers,settlementEligibleSql,sql`(${settlementFlowSql})='in'`)).orderBy(parties.id,desc(vouchers.date),vouchers.id),
    ]);
    const bucketMap = new Map(ageBuckets.map(b => [b.id,b]));
    const invoiceMap = new Map(lastInvoices.map(d => [d.id,d]));
    const receiptMap = new Map(lastReceipts.map(v => [v.id,v]));
    const rows = [];
    for (const p of allP) {
      const b = bucketMap.get(p.id), inv = invoiceMap.get(p.id), receipt = receiptMap.get(p.id);
      const buckets = { b0: num(b?.b0), b1: num(b?.b1), b2: num(b?.b2), b3: num(b?.b3) };
      const balance = balances.get(p.id) ?? emptyPartyBalance();
      const invoiced = num(p.openingBalance) + balance.invoiced - balance.returned;
      const outstanding = num(p.openingBalance) + balance.balance;
      if (Math.abs(outstanding) < 0.5 && invoiced < 0.5) continue;
      rows.push({ id: p.id, name: p.name, city: p.city, phone: p.phone, creditLimit: num(p.creditLimit), ...buckets, outstanding: Math.round(outstanding * 100) / 100, lastDate: inv?.date ?? "", lastAmt: num(inv?.amount), lastPayDate: receipt?.date ?? "", lastPayAmt: num(receipt?.amount) });
    }
    rows.sort((a, b) => b.outstanding - a.outstanding);
    return NextResponse.json({ rows });
  }

  if (type === "daily") {
    const mode = sql<string>`lower(coalesce(${documents.paymentMode}, 'credit'))`;
    const docs = await db.select({ date: documents.date, mode, total: sql<string>`coalesce(sum(${documents.grandTotal}),0)`, invoices: sql<number>`count(*)` })
      .from(documents).where(and(docScope, sql`${documents.docType} in ('SINV','POS') and ${documents.date} >= ${from} and ${documents.date} <= ${to} and ${documents.status} != 'Cancelled'`))
      .groupBy(documents.date, mode).orderBy(documents.date);
    const byDate: Record<string, { sales: number; invoices: number; cash: number; bank: number; card: number; online: number; credit: number; cheque: number }> = {};
    for (const d of docs) {
      const k = String(d.date).slice(0, 10);
      byDate[k] ??= { sales: 0, invoices: 0, cash: 0, bank: 0, card: 0, online: 0, credit: 0, cheque: 0 };
      byDate[k].sales += num(d.total);
      byDate[k].invoices += Number(d.invoices);
      const m = ["cash","bank","card","online","credit","cheque"].includes(d.mode) ? d.mode : "credit";
      (byDate[k] as Record<string, number>)[m] += num(d.total);
    }
    return NextResponse.json({ rows: Object.entries(byDate).map(([date, v]) => ({ date, ...v })).sort((a, b) => a.date.localeCompare(b.date)) });
  }

  /* ---------- Drill-down: which invoices / recoveries make up a day's figures ---------- */
  if (type === "daily-drill") {
    const day = url.searchParams.get("date") ?? to;
    const docs = await db.select().from(documents)
      .where(and(docScope, eq(documents.date, day), inArray(documents.docType, ["SINV", "POS", "SRET"])))
      .orderBy(documents.id);
    const vchs = await db.select().from(vouchers)
      .where(and(voucherScope, eq(vouchers.date, day), inArray(vouchers.voucherType, ["CRV", "BRV", "CPV", "BPV"])))
      .orderBy(vouchers.id);
    const allP = await db.select().from(parties).where(partyScope);
    const pname = (id: number | null) => (id ? allP.find((p) => p.id === id)?.name ?? "#" + id : "Walk-in");

    const sales = docs.map((d) => ({
      id: d.id, docNo: d.docNo, docType: d.docType, party: pname(d.partyId),
      subtotal: num(d.subtotal), salesTax: num(d.salesTax), furtherTax: num(d.furtherTax),
      grandTotal: num(d.grandTotal), paid: num(d.paidAmount), mode: d.paymentMode, status: d.status,
    }));
    const recovery = vchs.map((v) => {
      const cr = num(v.totalCredit), dr = num(v.totalDebit);
      return {
        id: v.id, voucherNo: v.voucherNo, voucherType: v.voucherType,
        party: pname(v.partyId), amount: cr > 0 ? cr : dr,
        direction: ["CRV", "BRV"].includes(v.voucherType) ? "Received" : "Paid",
        narration: v.narration ?? "", status: v.status,
      };
    });
    return NextResponse.json({
      date: day,
      totals: {
        sales: sales.filter((s) => s.docType !== "SRET").reduce((a, s) => a + s.grandTotal, 0),
        returns: sales.filter((s) => s.docType === "SRET").reduce((a, s) => a + s.grandTotal, 0),
        received: recovery.filter((r) => r.direction === "Received" && r.status !== "Cancelled").reduce((a, r) => a + r.amount, 0),
        paid: recovery.filter((r) => r.direction === "Paid" && r.status !== "Cancelled").reduce((a, r) => a + r.amount, 0),
      },
      sales, recovery,
    });
  }

  /* ---------- General Ledger of one account (drill-down from TB / P&L / BS) ---------- */
  if (type === "account-ledger") {
    const accId = Number(url.searchParams.get("accountId"));
    const accRows = await db.select().from(accounts).where(and(eq(accounts.id, accId), accountScope)).limit(1);
    if (!accRows[0]) return NextResponse.json({ error: "Account not found" }, { status: 404 });
    const acc = accRows[0];

    const openingRows = await db
      .select({ dr: sql<string>`coalesce(sum(${voucherLines.debit}),0)`, cr: sql<string>`coalesce(sum(${voucherLines.credit}),0)` })
      .from(voucherLines)
      .innerJoin(vouchers, eq(voucherLines.voucherId, vouchers.id))
      .where(and(eq(voucherLines.accountId, accId), voucherScope, eq(vouchers.status, "Posted"), sql`${vouchers.date} < ${from}`));
    const openingDr = num(acc.openingDebit) + num(openingRows[0]?.dr);
    const openingCr = num(acc.openingCredit) + num(openingRows[0]?.cr);

    const lines = await db
      .select({
        id: voucherLines.id, date: vouchers.date, voucherNo: vouchers.voucherNo,
        voucherType: vouchers.voucherType, narration: voucherLines.narration,
        vNarration: vouchers.narration, debit: voucherLines.debit, credit: voucherLines.credit,
        status: vouchers.status,
      })
      .from(voucherLines)
      .innerJoin(vouchers, eq(voucherLines.voucherId, vouchers.id))
      .where(and(eq(voucherLines.accountId, accId), voucherScope, eq(vouchers.status, "Posted"), gte(vouchers.date, from), lte(vouchers.date, to)))
      .orderBy(vouchers.date, voucherLines.id);

    let run = openingDr - openingCr;
    const ledger = lines.map((l) => {
      run += num(l.debit) - num(l.credit);
      return { ...l, balance: Math.round(run * 100) / 100 };
    });

    return NextResponse.json({
      account: acc, from, to,
      openingDr: Math.round(openingDr * 100) / 100, openingCr: Math.round(openingCr * 100) / 100,
      openingBalance: Math.round((openingDr - openingCr) * 100) / 100,
      periodDr: Math.round(lines.reduce((a, l) => a + num(l.debit), 0) * 100) / 100,
      periodCr: Math.round(lines.reduce((a, l) => a + num(l.credit), 0) * 100) / 100,
      closingBalance: Math.round(run * 100) / 100,
      ledger,
    });
  }

  if (type === "commission") {
    const smScope = scopedWhere(su, salesmen.companyId, salesmen.branchId, { allowCompanyWide: true });
    const sms = await db.select().from(salesmen).where(smScope);
    const docs = await db.select().from(documents).where(and(docScope, sql`${documents.docType} in ('SINV','POS') and ${documents.date} >= ${from} and ${documents.date} <= ${to} and ${documents.status} != 'Cancelled'`));
    const rows = sms.map((s) => {
      const mine = docs.filter((d) => d.salesmanId === s.id);
      const volume = mine.reduce((a, d) => a + num(d.grandTotal), 0);
      const earned = (volume * num(s.commissionRate)) / 100;
      return { id: s.id, name: s.name, area: s.area, rate: num(s.commissionRate), invoices: mine.length, volume: Math.round(volume), earned: Math.round(earned * 100) / 100, paid: 0, outstanding: Math.round(earned * 100) / 100 };
    });
    return NextResponse.json({ rows });
  }

  // Master commission ledger sub-report displaying invoice-by-invoice, item-by-item commission shares
  if (type === "commission-ledger") {
    const salesmanId = Number(url.searchParams.get("salesmanId"));
    const smScope = scopedWhere(su, salesmen.companyId, salesmen.branchId, { allowCompanyWide: true });
    const salesRep = await db.select().from(salesmen).where(and(eq(salesmen.id, salesmanId), smScope)).limit(1);
    if (!salesRep[0]) return NextResponse.json({ error: "Salesman not found" }, { status: 404 });
    const s = salesRep[0];

    const docs = await db.select().from(documents).where(and(docScope, sql`doc_type in ('SINV','POS') and salesman_id = ${salesmanId} and date >= ${from} and date <= ${to} and status != 'Cancelled'`));
    const docIds = docs.map((d) => d.id);
    
    if (!docIds.length) {
      return NextResponse.json({ salesman: s, lines: [] });
    }

    const lines = await db.select().from(documentLines).where(inArray(documentLines.documentId, docIds));
    const allItems = await db.select().from(items).where(itemScope);
    const allParties = await db.select().from(parties).where(partyScope);

    const reportLines = [];
    for (const l of lines) {
      const d = docs.find((x) => x.id === l.documentId)!;
      const client = allParties.find((p) => p.id === d.partyId)?.name ?? "Walk-in Customer";
      const product = allItems.find((i) => i.id === l.itemId);
      const itemDesc = product ? `${product.code} — ${product.name}` : l.description ?? "General Item";
      
      const lineTotal = num(l.amount);
      const lineComm = (lineTotal * num(s.commissionRate)) / 100;

      reportLines.push({
        id: l.id,
        docNo: d.docNo,
        docType: d.docType,
        date: d.date,
        client,
        itemDesc,
        qty: num(l.qty),
        rate: num(l.rate),
        amount: lineTotal,
        commissionRate: num(s.commissionRate),
        commissionAmount: Math.round(lineComm * 100) / 100,
      });
    }

    return NextResponse.json({ salesman: s, lines: reportLines.sort((a,b) => String(b.date).localeCompare(String(a.date))) });
  }

  /* ---------- Online orders: revenue, cost & profit per order ---------- */
  if (type === "online-orders") {
    const onl = await db.select({ id: parties.id, name: parties.name }).from(parties).where(and(partyScope, sql`lower(${parties.name}) like '%online%'`));
    const ids = onl.map((o) => o.id);
    if (!ids.length) return NextResponse.json({ rows: [], totals: { orders: 0, revenue: 0, cost: 0, profit: 0, tax: 0 } });

    const docs = await db.select().from(documents)
      .where(and(docScope, inArray(documents.partyId, ids), gte(documents.date, from), lte(documents.date, to), sql`${documents.docType} in ('SINV','POS')`, sql`${documents.status} != 'Cancelled'`))
      .orderBy(documents.date);
    const docIds = docs.map((d) => d.id);
    const lines = docIds.length ? await db.select().from(documentLines).where(inArray(documentLines.documentId, docIds)) : [];
    const allItems = await db.select().from(items).where(itemScope);

    let revenue = 0, cost = 0, tax = 0;
    const rows = docs.map((d) => {
      const ls = lines.filter((l) => l.documentId === d.id);
      const rev = ls.reduce((a, l) => a + num(l.amount), 0);
      const cst = ls.reduce((a, l) => {
        const it = allItems.find((i) => i.id === l.itemId);
        return a + (it ? num(it.costPrice) * num(l.qty) : 0);
      }, 0);
      revenue += rev; cost += cst; tax += num(d.salesTax) + num(d.furtherTax);
      return {
        id: d.id, docNo: d.docNo, date: d.date, party: onl.find((o) => o.id === d.partyId)?.name ?? "Online",
        items: ls.length, revenue: Math.round(rev * 100) / 100, cost: Math.round(cst * 100) / 100,
        profit: Math.round((rev - cst) * 100) / 100,
        salesTax: num(d.salesTax), furtherTax: num(d.furtherTax),
        grandTotal: num(d.grandTotal), mode: d.paymentMode, status: d.status,
      };
    });

    return NextResponse.json({
      rows,
      totals: {
        orders: rows.length,
        revenue: Math.round(revenue * 100) / 100,
        cost: Math.round(cost * 100) / 100,
        profit: Math.round((revenue - cost) * 100) / 100,
        tax: Math.round(tax * 100) / 100,
      },
    });
  }

  if (type === "top-items") {
    const amount = sql<string>`coalesce(sum(${documentLines.amount}),0)`;
    const totals = await db.select({ itemId: items.id, code: items.code, name: items.name, category: items.category,
      qty: sql<string>`coalesce(sum(${documentLines.qty}),0)`, amount })
      .from(documentLines).innerJoin(documents, eq(documentLines.documentId, documents.id)).innerJoin(items, eq(documentLines.itemId, items.id))
      .where(and(docScope,itemScope,inArray(documents.docType,["SINV","POS"]),sql`${documents.status} != 'Cancelled'`,
        url.searchParams.has("from") ? gte(documents.date,from) : undefined, url.searchParams.has("to") ? lte(documents.date,to) : undefined))
      .groupBy(items.id,items.code,items.name,items.category).orderBy(desc(amount),items.id).limit(20);
    const rows = totals.map(r => ({ ...r, qty: num(r.qty), amount: num(r.amount) }));
    return NextResponse.json({ rows });
  }

  return NextResponse.json({ error: "Unknown report type" }, { status: 400 });
}

export const GET = tenantRoute(handleGET);
