import { validateReferences } from "@/lib/write-validation";
import { allocateResidual } from "@/lib/financial-validation";
import { tenantRoute } from "@/lib/tenant";
import { permitted, forbidden, documentPermission, allowedDocumentTypes } from "@/lib/authorization";
import { NextResponse } from "next/server";
import { db, type DbExecutor } from "@/db";
import { documents, documentLines, items, parties, stockLedger, vouchers, voucherLines } from "@/db/schema";
import { eq, and, desc, inArray, sql } from "drizzle-orm";
import { can } from "@/lib/auth";
import { requireTenantUser } from "@/lib/tenant";
import { ensureSeed } from "@/lib/seed";
import { num, todayISO } from "@/lib/utils";
import { nextDocNo, computeTotals, postStock, postFinancialVoucher, deleteDocumentCascade, audit, round2, syncPurchaseRates } from "@/lib/posting";
import { getTaxSettings, aitRateFor, computeInvoiceTax, validateNTN, validateSTRN, type AitSection, type FilerStatus } from "@/lib/tax";
import { getFbrSettings } from "@/lib/fbr";
import { claimImportPosting, completeImportPosting, importPostingErrorResponse, getImportPosting } from "@/lib/import-posting";
import { defaultAitSection, hasDocumentLineIdentity, requiresStockWarehouse } from "@/lib/document-validation";
import { syncDocument } from "@/app/[tenant]/api/fbr/route";
import { scopedWhere, resolveWriteScope, type ScopedUser } from "@/lib/scope";

const STOCK_DIR: Record<string, "in" | "out" | "none"> = {
  QUOT: "none", SO: "none", SINV: "out", POS: "out", PO: "none", PINV: "in", SRET: "in", PRET: "out", ADJ: "in",
};
const SALES_SIDE = ["QUOT", "SO", "SINV", "POS", "SRET"];
const FBR_TYPES = ["SINV", "POS", "SRET"];

/** Turn a failed save transaction into a JSON error the UI can display.
 *  Without this, Next returns an HTML 500 page and the client can only
 *  show the generic "Request failed (500)". Business-rule throws from
 *  posting (missing system accounts, unsupported types, ...) are
 *  client-actionable, so they map to 400; anything else stays 500 but
 *  still as JSON with the real message. */
function documentSaveError(e: unknown) {
  const msg = e instanceof Error ? e.message : "Save failed";
  console.error("documents save failed:", e instanceof Error ? e.name : "UnknownError");
  const status = /missing required|unsupported|not supported|does not exist|invalid|required|duplicate|violates/i.test(msg) ? 400 : 500;
  return NextResponse.json({ error: status===400 && !/failed query|params:|select .* from|insert into/i.test(msg) ? msg : "Document save failed. Reload and try again or contact the administrator." }, { status });
}

export const dynamic = "force-dynamic";

/* Remaining returnable qty/amount per item against a linked invoice:
   invoiced qty minus qty on existing non-cancelled returns of the same type. */
async function getReturnRemaining(linkedInvoiceId: number, retType: string, excludeDocId?: number, executor:DbExecutor=db) {
  const invLines = await executor.select().from(documentLines).where(eq(documentLines.documentId, linkedInvoiceId));
  const retConds = [eq(documents.linkedInvoiceId, linkedInvoiceId), eq(documents.docType, retType), sql`${documents.status} != 'Cancelled'`];
  if (excludeDocId) retConds.push(sql`${documents.id} != ${excludeDocId}`);
  const retDocs = await executor.select({ id: documents.id }).from(documents).where(and(...retConds));
  const returned = new Map<number, { qty: number; amount: number }>();
  if (retDocs.length) {
    const rls = await executor.select().from(documentLines).where(inArray(documentLines.documentId, retDocs.map((r) => r.id)));
    for (const l of rls) {
      if (!l.itemId) continue;
      const cur = returned.get(l.itemId) ?? { qty: 0, amount: 0 };
      cur.qty = round2(cur.qty + num(l.qty));
      cur.amount = round2(cur.amount + num(l.amount));
      returned.set(l.itemId, cur);
    }
  }
  const remaining = new Map<number, { qty: number; amount: number; rate: number; description: string | null }>();
  for (const l of invLines) {
    if (!l.itemId) continue;
    const cur = remaining.get(l.itemId) ?? { qty: 0, amount: 0, rate: num(l.rate), description: l.description };
    cur.qty = round2(cur.qty + num(l.qty));
    cur.amount = round2(cur.amount + num(l.amount));
    remaining.set(l.itemId, cur);
  }
  for (const [iid, ret] of returned) {
    const cur = remaining.get(iid);
    if (cur) { cur.qty = round2(cur.qty - ret.qty); cur.amount = round2(cur.amount - ret.amount); }
  }
  // Fully-returned items drop out entirely (UI must not offer them again)
  for (const [iid, v] of remaining) if (v.qty <= 0.001) remaining.delete(iid);
  return remaining;
}

async function validateReturnCaps(docType: string, linkedInvoiceId: number | null, partyId: number | null,
  lines: Array<{ itemId?: number | null; qty: number; amount: number }>, excludeDocId?: number, executor:DbExecutor=db): Promise<string | null> {
  if (!linkedInvoiceId || (docType !== "SRET" && docType !== "PRET")) return null;
  const inv = (await executor.select({ partyId: documents.partyId, docNo: documents.docNo }).from(documents).where(eq(documents.id, linkedInvoiceId)).limit(1))[0];
  if (inv && partyId && inv.partyId && inv.partyId !== partyId)
    return `Linked invoice ${inv.docNo} belongs to a different party — a ${docType} must reference an invoice of the selected ${docType === "SRET" ? "customer" : "vendor"}.`;
  const remaining = await getReturnRemaining(linkedInvoiceId, docType, excludeDocId,executor);
  const sumByItem = new Map<number, { qty: number; amount: number }>();
  for (const l of lines) {
    if (!l.itemId) return "Linked return: har line پر invoice سے item منتخب کریں (Link to Invoice).";
    const cur = sumByItem.get(l.itemId) ?? { qty: 0, amount: 0 };
    cur.qty = round2(cur.qty + num(l.qty));
    cur.amount = round2(cur.amount + num(l.amount));
    sumByItem.set(l.itemId, cur);
  }
  for (const [iid, need] of sumByItem) {
    const rem = remaining.get(iid);
    if (!rem) return "ایک item جو اس invoice پر نہیں ہے یا مکمل return ہو چکا ہے — return نہیں بن سکتا۔";
    if (need.qty > rem.qty + 0.001) return `Return qty زیادہ ہے: ${rem.description ?? ("Item #" + iid)} — بقایا returnable qty ${rem.qty} ہے، آپ نے ${need.qty} درج کی۔`;
    if (need.amount > rem.amount + 0.01) return `Return amount زیادہ ہے: ${rem.description ?? ("Item #" + iid)} — بقایا returnable amount Rs ${rem.amount} ہے، آپ نے Rs ${need.amount} درج کیا۔`;
  }
  return null;
}


const SALE_RATE_DOCS = ["QUOT", "SO", "SINV", "POS"];
const STOCK_OUT_SALES = ["SINV", "POS", "PRET", "ADJ"];

type SaleLineLike = { itemId?: number | null; qty: number; rate: number; amount?: number; itemType?: string; adjDirection?: string };

/** Saleable stock per item (optionally in one warehouse): ledger movements
 *  (damaged/broken returns excluded, mirroring stockMap) plus opening stock
 *  attributed to the item's home warehouse. */
async function availableStockByItem(itemIds: number[], warehouseId: number | null, companyId: number | null, executor:DbExecutor=db) {
  const map = new Map<number, number>();
  if (!itemIds.length) return map;
  const itemRows = await executor.select({ id: items.id, openingStock: items.openingStock, warehouseId: items.warehouseId })
    .from(items).where(inArray(items.id, itemIds));
  const ledgerConds = [inArray(stockLedger.itemId, itemIds)];
  if (companyId != null) ledgerConds.push(eq(stockLedger.companyId, companyId));
  if (warehouseId != null) ledgerConds.push(eq(stockLedger.warehouseId, warehouseId));
  const moves = await executor.select().from(stockLedger).where(and(...ledgerConds));
  for (const it of itemRows) map.set(it.id, 0);
  for (const m of moves) {
    if (!m.itemId || !map.has(m.itemId)) continue;
    const isLoss = m.docType === "SRET" && (m.returnCondition === "damaged" || m.returnCondition === "broken");
    map.set(m.itemId, round2((map.get(m.itemId) ?? 0) + (isLoss ? 0 : num(m.qtyIn) - num(m.qtyOut))));
  }
  for (const it of itemRows) {
    const attributed = warehouseId == null || it.warehouseId === warehouseId;
    if (attributed) map.set(it.id, round2((map.get(it.id) ?? 0) + num(it.openingStock)));
  }
  return map;
}

/**
 * Sales-document guards:
 *  - QUOT / SO / SINV / POS: the effective sale rate (after line discount)
 *    must not fall below the item's purchase (cost) rate.
 *  - Sales, purchase returns and stock-out adjustments: quantity must not exceed saleable stock in the document
 *    warehouse unless the user holds the negative_stock (Edit) right.
 * ownDocId (edit): this document's existing lines are added back to the
 * available stock because its deduction is already in the ledger.
 */
async function validateSaleLineRules(opts: {
  docType: string; lines: SaleLineLike[]; warehouseId: number | null; companyId: number | null;
  user: { id: number; username: string; role: string }; ownDocId?: number;
}, executor:DbExecutor=db): Promise<string | null> {
  const { docType, lines } = opts;
  if (requiresStockWarehouse(docType, lines) && (!opts.warehouseId || !Number.isSafeInteger(opts.warehouseId) || opts.warehouseId < 1)) return "Warehouse required for stock movement. Select the actual warehouse before posting.";
  const itemIds = [...new Set(lines.map((l) => l.itemId).filter((x): x is number => !!x))];
  if (!itemIds.length) return null;
  const itemRows = await executor.select({ id: items.id, code: items.code, name: items.name, costPrice: items.costPrice })
    .from(items).where(inArray(items.id, itemIds));
  const itemMap = new Map(itemRows.map((r) => [r.id, r]));

  if (SALE_RATE_DOCS.includes(docType)) {
    for (const l of lines) {
      if (!l.itemId || !(num(l.qty) > 0)) continue;
      const it = itemMap.get(l.itemId);
      if (!it) continue;
      const cost = num(it.costPrice);
      if (cost <= 0) continue;
      const effRate = l.amount != null ? round2(num(l.amount) / num(l.qty)) : round2(num(l.rate));
      if (effRate < cost - 0.005) {
        return `Sale rate خرچ (Purchase Rate) سے کم نہیں ہو سکتا: ${it.code} — ${it.name} کی purchase rate Rs ${cost} ہے، آپ نے Rs ${effRate} درج کی۔`;
      }
    }
  }

  if (STOCK_OUT_SALES.includes(docType)) {
    const want = new Map<number, number>();
    for (const l of lines) {
      if (!l.itemId || l.itemType === "services" || !(num(l.qty) > 0) || (docType === "ADJ" && l.adjDirection !== "out")) continue;
      want.set(l.itemId, round2((want.get(l.itemId) ?? 0) + num(l.qty)));
    }
    if (!want.size) return null;
    const avail = await availableStockByItem([...want.keys()], opts.warehouseId, opts.companyId,executor);
    if (opts.ownDocId) {
      const own = await executor.select({ itemId: stockLedger.itemId, qtyOut: stockLedger.qtyOut })
        .from(stockLedger).where(and(eq(stockLedger.documentId, opts.ownDocId), eq(stockLedger.warehouseId, opts.warehouseId!)));
      for (const o of own) {
        if (o.itemId) avail.set(o.itemId, round2((avail.get(o.itemId) ?? 0) + num(o.qtyOut)));
      }
    }
    for (const [iid, need] of want) {
      const have = avail.get(iid) ?? 0;
      if (need > have + 0.001) {
        if (await can(opts.user as never, "negative_stock", "edit",executor)) continue;
        const it = itemMap.get(iid);
        return `Qty دستیاب اسٹاک سے زیادہ ہے: ${it?.code ?? iid} — ${it?.name ?? ""} اسٹاک میں ${have} ہے، آپ نے ${need} درج کی۔ (اسٹاک سے زیادہ فروخت کے لیے negative_stock کا حق چاہیے — Settings → Permissions)`;
      }
    }
  }
  return null;
}

async function handleGET(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  await ensureSeed();
  const url = new URL(req.url);
  const docType = url.searchParams.get("type") ?? "";
  const allowedTypes = await allowedDocumentTypes(user);
  if (!allowedTypes.length) return forbidden();
  const id = url.searchParams.get("id");
  const partyId = url.searchParams.get("partyId");
  const scope = scopedWhere(user as ScopedUser, documents.companyId, documents.branchId, { branchOperational: true });
  if (url.searchParams.get("returnsFor")) {
    const invId = Number(url.searchParams.get("returnsFor"));
    const inv = (await db.select().from(documents).where(and(eq(documents.id, invId), scope)).limit(1))[0];
    if (!inv) return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
    if (!allowedTypes.includes(inv.docType)) return forbidden();
    const retType = inv.docType === "PINV" ? "PRET" : "SRET";
    const remaining = await getReturnRemaining(invId, retType);
    return NextResponse.json({
      invoiceId: invId, docNo: inv.docNo, docType: inv.docType, retType,
      remaining: [...remaining.entries()].map(([itemId, v]) => ({ itemId, ...v })),
    });
  }
  if (url.searchParams.get("itemHistory")) {
    const itemId = Number(url.searchParams.get("itemId"));
    const histPartyId = url.searchParams.get("partyId") ? Number(url.searchParams.get("partyId")) : null;
    if (!itemId) return NextResponse.json({ error: "itemId is required" }, { status: 400 });
    const rows = await db.select({
      docType: documents.docType, docNo: documents.docNo, date: documents.date, partyId: documents.partyId,
      qty: documentLines.qty, rate: documentLines.rate, discountPct: documentLines.discountPct,
      discountAmt: documentLines.discountAmt, amount: documentLines.amount, unit: documentLines.unit,
    }).from(documentLines)
      .innerJoin(documents, eq(documentLines.documentId, documents.id))
      .where(and(eq(documentLines.itemId, itemId), scope, sql`${documents.status} != 'Cancelled'`, inArray(documents.docType, allowedTypes.filter(t => ["SINV","POS","PINV"].includes(t)))))
      .orderBy(desc(documents.date), desc(documents.id)).limit(80);
    const partyScope = scopedWhere(user as ScopedUser, parties.companyId, parties.branchId, { allowCompanyWide: true });
    const ps = await db.select({ id: parties.id, name: parties.name }).from(parties).where(partyScope);
    const pmap: Record<number, string> = {};
    for (const x of ps) pmap[x.id] = x.name;
    const mapRow = (r: (typeof rows)[number]) => ({
      date: String(r.date).slice(0, 10), docNo: r.docNo, docType: r.docType,
      qty: num(r.qty), rate: num(r.rate), discountPct: num(r.discountPct),
      discountAmt: num(r.discountAmt), amount: num(r.amount), unit: r.unit,
      partyId: r.partyId, partyName: r.partyId ? pmap[r.partyId] ?? "—" : "—",
    });
    const purchases = rows.filter((r) => r.docType === "PINV").slice(0, 5).map(mapRow);
    const partyPurchases = histPartyId ? rows.filter((r) => r.docType === "PINV" && r.partyId === histPartyId).slice(0, 5).map(mapRow) : [];
    const partySales = histPartyId ? rows.filter((r) => (r.docType === "SINV" || r.docType === "POS") && r.partyId === histPartyId).slice(0, 5).map(mapRow) : [];
    return NextResponse.json({ purchases, partyPurchases, partySales });
  }
  if (id) {
    const d = await db.select().from(documents).where(and(eq(documents.id, Number(id)), scope));
    if (!d[0]) return NextResponse.json({ error: "Not found" }, { status: 404 });
    if (!allowedTypes.includes(d[0].docType)) return forbidden();
    const lines = await db.select().from(documentLines).where(eq(documentLines.documentId, Number(id)));
    // Delivery progress for orders converted (possibly partially) into invoices
    let delivery: { lines: Array<{ lineId: number; description: string | null; ordered: number; delivered: number; remaining: number }>; invoices: Array<{ id: number; docNo: string; docType: string; date: string; grandTotal: string }> } | undefined;
    if (["SO", "PO", "QUOT"].includes(d[0].docType)) {
      const conv = await db.select().from(documents).where(and(eq(documents.convertedFromId, Number(id)), sql`${documents.status} != 'Cancelled'`)).orderBy(documents.date, documents.id);
      if (conv.length) {
        const cl = await db.select().from(documentLines).where(inArray(documentLines.documentId, conv.map((c) => c.id)));
        const deliveredMap: Record<number, number> = {};
        for (const l of cl) if (l.sourceLineId) deliveredMap[l.sourceLineId] = (deliveredMap[l.sourceLineId] ?? 0) + num(l.qty);
        delivery = {
          lines: lines.map((l) => {
            const delivered = deliveredMap[l.id] ?? 0;
            return { lineId: l.id, description: l.description, ordered: num(l.qty), delivered, remaining: Math.max(0, Math.round((num(l.qty) - delivered) * 1000) / 1000) };
          }),
          invoices: conv.map((c) => ({ id: c.id, docNo: c.docNo, docType: c.docType, date: String(c.date).slice(0, 10), grandTotal: c.grandTotal })),
        };
      }
    }
    return NextResponse.json({ document: d[0], lines, ...(delivery ? { delivery } : {}) });
  }
  const conds = [inArray(documents.docType, allowedTypes)];
  if (scope) conds.push(scope);
  if (docType) {
    if (docType.includes(",")) conds.push(inArray(documents.docType, docType.split(",")));
    else conds.push(eq(documents.docType, docType));
  }
  if (partyId) conds.push(eq(documents.partyId, Number(partyId)));
  const rows = await db.select().from(documents).where(conds.length ? and(...conds) : undefined).orderBy(desc(documents.date), desc(documents.id)).limit(300);
  return NextResponse.json({ documents: rows });
}

async function handlePOST(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  const body = await req.json();

  // Convert action: QUOT->SINV, SO->SINV, PO->PINV — full or PARTIAL.
  // Partial conversion ({lines:[{sourceLineId, qty}]}) lets one order feed
  // many invoices (split shipments / staged deliveries): quantities are
  // validated against the remaining balance of every order line, taxes and
  // discounts scale proportionally, and the order stays open
  // ("Partially Delivered"/"Partially Received") until nothing remains.
  if (body.action === "convert") {
    const srcId = Number(body.id);
    const target = String(body.target);
    const viewScope = scopedWhere(user as ScopedUser, documents.companyId, documents.branchId, { branchOperational: true });
    const src = await db.select().from(documents).where(and(eq(documents.id, srcId), viewScope));
    if (!src[0]) return NextResponse.json({ error: "Source not found in your selected company/branch" }, { status: 404 });
    if (!(await permitted(user, documentPermission(src[0].docType), "edit")) || !(await permitted(user, documentPermission(target), "create"))) return forbidden();
    if (!({QUOT: ["SINV", "SO"], SO: ["SINV"], PO: ["PINV"]} as Record<string,string[]>)[src[0].docType]?.includes(target)) return NextResponse.json({error: "Invalid conversion type"}, {status:400});
    if (src[0].status === "Cancelled") return NextResponse.json({ error: `Cancelled order ${src[0].docNo} cannot be converted` }, { status: 400 });
    const writeScope = await resolveWriteScope(user as ScopedUser, src[0].companyId, src[0].branchId);
    const srcLines = await db.select().from(documentLines).where(eq(documentLines.documentId, srcId));

    // Already-delivered qty per order line (from earlier partial invoices)
    const convDocs = await db.select({ id: documents.id, docNo: documents.docNo, discount:documents.discountLumpsum, tax:documents.incomeTax }).from(documents)
      .where(and(eq(documents.convertedFromId, srcId), sql`${documents.status} != 'Cancelled'`));
    const deliveredMap: Record<number, number> = {};
    if (convDocs.length) {
      const cl = await db.select().from(documentLines).where(inArray(documentLines.documentId, convDocs.map((d) => d.id)));
      for (const l of cl) if (l.sourceLineId) deliveredMap[l.sourceLineId] = (deliveredMap[l.sourceLineId] ?? 0) + num(l.qty);
    }
    const remainingOf = (l: typeof srcLines[number]) => Math.max(0, Math.round((num(l.qty) - (deliveredMap[l.id] ?? 0)) * 1000) / 1000);

    type Sel = { src: typeof srcLines[number]; qty: number; scale: number };
    const selected: Sel[] = [];
    if (Array.isArray(body.lines) && body.lines.length) {
      const byId = new Map(srcLines.map((l) => [l.id, l]));
      const seen=new Set<number>();
      for (const raw of body.lines as Array<{ sourceLineId?: number; qty?: number }>) {
        const sl = byId.get(Number(raw.sourceLineId));
        if (!sl) return NextResponse.json({ error: `Order line ${raw.sourceLineId} does not belong to ${src[0].docNo}` }, { status: 400 });
        if (seen.has(sl.id)) return NextResponse.json({error:"Duplicate source line"}, {status:400});
        seen.add(sl.id);
        const q = Math.round(num(raw.qty)*1000)/1000;
        if (q <= 0) continue;
        if (q > remainingOf(sl) + 0.001) return NextResponse.json({ error: `Qty for "${sl.description ?? sl.itemId}" exceeds remaining ${remainingOf(sl)} on ${src[0].docNo}` }, { status: 400 });
        selected.push({ src: sl, qty: q, scale: num(sl.qty) > 0 ? q / num(sl.qty) : 0 });
      }
      if (!selected.length) return NextResponse.json({ error: "At least one line with qty > 0 is required" }, { status: 400 });
    } else {
      if (Object.keys(deliveredMap).length) {
        return NextResponse.json({ error: `Partial delivery already exists for ${src[0].docNo} — please convert with remaining quantities` }, { status: 400 });
      }
      for (const l of srcLines) if (num(l.qty) > 0) selected.push({ src: l, qty: num(l.qty), scale: 1 });
    }
    const selQty = new Map(selected.map((x) => [x.src.id, x.qty]));
    const completesAll = srcLines.every((l) => (deliveredMap[l.id] ?? 0) + (selQty.get(l.id) ?? 0) >= num(l.qty) - 0.001);

    // Recompute this shipment's totals (line taxes/discounts scale linearly with qty)
    let subtotal = 0, salesTaxT = 0, furtherTaxT = 0, aitT = 0;
    const built = selected.map((x) => {
      const l = x.src;
      const b = {
        discountAmt: round2(num(l.discountAmt) * x.scale),
        amount: round2(num(l.amount) * x.scale),
        salesTax: round2(num(l.salesTax) * x.scale),
        furtherTax: round2(num(l.furtherTax) * x.scale),
        aitAmount: round2(num(l.aitAmount) * x.scale),
      };
      subtotal += b.amount; salesTaxT += b.salesTax; furtherTaxT += b.furtherTax; aitT += b.aitAmount;
      return b;
    });
    const convErr = await validateSaleLineRules({
      docType: target,
      lines: selected.map((x, i) => ({ itemId: x.src.itemId, qty: x.qty, rate: num(x.src.rate), amount: built[i].amount, itemType: x.src.itemType ?? undefined })),
      warehouseId: src[0].warehouseId, companyId: writeScope.companyId, user,
    });
    if (convErr) return NextResponse.json({ error: convErr }, { status: 400 });

    const srcSub = num(src[0].subtotal);
    const ratio = srcSub > 0 ? subtotal / srcSub : 0;
    const discountLumpsumNew = allocateResidual(num(src[0].discountLumpsum), round2(convDocs.reduce((n,d)=>n+num(d.discount),0)),ratio,completesAll);
    const transportNew = completesAll ? num(src[0].transportCharges) : 0;
    const laborNew = completesAll ? num(src[0].laborCharges) : 0;
    const grand = round2(subtotal - (subtotal * num(src[0].discountPct)) / 100 - discountLumpsumNew + round2(salesTaxT) + round2(furtherTaxT) + transportNew + laborNew);
    const shipNo = convDocs.length + 1;

    const date = todayISO();
    let newDoc: typeof documents.$inferSelect;
    try {
      newDoc = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('erp-stock'), ${writeScope.companyId})`);
      // Lock source order and check current child IDs before posting (reject a concurrent edit/conversion).
      const locked=(await tx.select({updatedAt:documents.updatedAt,status:documents.status}).from(documents).where(eq(documents.id,srcId)).for("update").limit(1))[0];
      const current=await tx.select({id:documents.id}).from(documents).where(and(eq(documents.convertedFromId, srcId),sql`${documents.status} != 'Cancelled'`));
      if(!locked || locked.status!==src[0].status || locked.updatedAt.getTime()!==src[0].updatedAt.getTime() || current.length!==convDocs.length || current.some(c=>!convDocs.some(d=>d.id===c.id))) throw new Error("Order changed. Reload it before converting.");
      const recheck=await validateSaleLineRules({docType:target,lines:selected.map((x,i)=>({itemId:x.src.itemId,qty:x.qty,rate:num(x.src.rate),amount:built[i].amount,itemType:x.src.itemType??undefined})),warehouseId:src[0].warehouseId,companyId:writeScope.companyId,user},tx);
      if(recheck) throw new Error(recheck);
      const docNo = await nextDocNo(target, date, tx);
      const dRows = await tx.insert(documents).values({
        docType: target, docNo, date,
        partyId: src[0].partyId, warehouseId: src[0].warehouseId, salesmanId: src[0].salesmanId,
        currencyId: src[0].currencyId, exchangeRate: src[0].exchangeRate,
        subtotal: String(round2(subtotal)), discountPct: src[0].discountPct, discountLumpsum: String(discountLumpsumNew),
        salesTax: String(round2(salesTaxT)), salesTaxRate: src[0].salesTaxRate,
        furtherTax: String(round2(furtherTaxT)), furtherTaxRate: src[0].furtherTaxRate,
        incomeTax: String(allocateResidual(num(src[0].incomeTax),round2(convDocs.reduce((n,d)=>n+num(d.tax),0)),ratio,completesAll)), aitRate: src[0].aitRate, aitAmount: String(round2(aitT)),
        aitSection: src[0].aitSection, buyerFilerStatus: src[0].buyerFilerStatus,
        transportCharges: String(transportNew), laborCharges: String(laborNew),
        grandTotal: String(grand), paidAmount: "0", paymentMode: "credit",
        status: target === "SO" || target === "PO" ? "Open" : "Posted",
        fbrStatus: "not_synced",
        convertedFromId: srcId, companyId: writeScope.companyId, branchId: writeScope.branchId, createdBy: user.id,
        notes: `Converted from ${src[0].docType} ${src[0].docNo}${completesAll ? "" : ` — partial shipment ${shipNo}`}`,
      }).returning();
      const createdDoc = dRows[0];
      const plines = [];
      for (let i = 0; i < selected.length; i++) {
        const x = selected[i]; const l = x.src; const b = built[i];
        await tx.insert(documentLines).values({
          documentId: createdDoc.id, itemId: l.itemId, description: l.description, qty: String(x.qty),
          unit: l.unit, rate: l.rate, discountPct: l.discountPct, discountAmt: String(b.discountAmt), amount: String(b.amount),
          salesTax: String(b.salesTax), furtherTax: String(b.furtherTax), aitAmount: String(b.aitAmount),
          salesTaxRate: l.salesTaxRate, furtherTaxRate: l.furtherTaxRate, aitRate: l.aitRate, aitSection: l.aitSection,
          itemType: l.itemType, taxExempt: l.taxExempt,
          returnCondition: l.returnCondition ?? "normal", sourceLineId: l.id,
        });
        plines.push({ itemId: l.itemId, qty: x.qty, rate: num(l.rate), itemType:l.itemType ?? undefined, returnCondition: l.returnCondition ?? "normal" });
      }
      const dir = STOCK_DIR[target] ?? "none";
      await postStock(createdDoc.id, target, date, createdDoc.warehouseId, plines, dir, `${target} ${docNo}`, writeScope.companyId, writeScope.branchId, tx);
      if (target === "PINV") await syncPurchaseRates(tx, writeScope.companyId, writeScope.branchId, selected.map((x) => x.src.itemId ?? 0), user);
      await postFinancialVoucher({
        docId: createdDoc.id, docType: target, docNo, date, partyId: createdDoc.partyId,
        grandTotal: grand, paidAmount: 0, paymentMode: "credit",
        salesTax: round2(salesTaxT), furtherTax: round2(furtherTaxT), aitAmount: round2(aitT),
        createdBy: user.id, companyId: writeScope.companyId, branchId: writeScope.branchId, currencyId: createdDoc.currencyId,
      }, tx);
      const newSrcStatus = completesAll ? "Invoiced" : target === "PINV" ? "Partially Received" : "Partially Delivered";
      await tx.update(documents).set({ status: newSrcStatus, updatedAt:new Date() }).where(eq(documents.id, srcId));
      await audit(user.id, user.username, "create", "documents", String(createdDoc.id), { convertedFrom: srcId, target, partial: !completesAll, shipNo }, tx);
      return createdDoc;
      });
    } catch (e) {
      return documentSaveError(e);
    }
    return NextResponse.json({ document: newDoc, partial: !completesAll });
  }

  if (body.action === "status") {
    const sVal = String(body.status);
    const docId = Number(body.id);
    const statusScope = scopedWhere(user as ScopedUser, documents.companyId, documents.branchId, { branchOperational: true });
    const docRows = await db.select().from(documents).where(and(eq(documents.id, docId), statusScope)).limit(1);
    if (!docRows[0]) return NextResponse.json({ error: "Document not found in your selected company/branch" }, { status: 404 });
    if (!(await permitted(user, documentPermission(docRows[0].docType), "edit"))) return forbidden();
    if (sVal === "Cancelled" && docRows[0].fbrStatus === "synced") {
      return NextResponse.json({ error: "Synced FBR invoices cannot be cancelled. Issue a Sales Return instead." }, { status: 400 });
    }
    try {
      await db.transaction(async (tx) => {
      if(docRows[0].companyId) await tx.execute(sql`select pg_advisory_xact_lock(hashtext('erp-stock'), ${docRows[0].companyId})`);
      if (sVal === "Cancelled") {
        await tx.delete(stockLedger).where(eq(stockLedger.documentId, docId));
        await tx.update(vouchers).set({ status: "Cancelled", narration: sql`concat('CANCELLED - ', narration)` }).where(eq(vouchers.documentId, docId));
      }
      await tx.update(documents).set({ status: sVal }).where(and(eq(documents.id, docId), statusScope));
      if (docRows[0].docType === "PINV") {
        const pLines = await tx.select({ itemId: documentLines.itemId }).from(documentLines).where(eq(documentLines.documentId, docId));
        await syncPurchaseRates(tx, docRows[0].companyId, docRows[0].branchId, pLines.map((r) => r.itemId ?? 0), user);
      }
      await audit(user.id, user.username, "update-status", "documents", String(docId), { status: sVal }, tx);
      });
    } catch (e) {
      return documentSaveError(e);
    }
    return NextResponse.json({ ok: true });
  }

  // ---------- Create document (PK tax computed server-side) ----------
  const h = body.header ?? {};
  const docType = String(h.docType || body.docType);
  if (!(await permitted(user, documentPermission(docType), "create"))) return forbidden();
  const date = String(h.date || todayISO());
  let writeScope;
  try { writeScope = await resolveWriteScope(user as ScopedUser, h.companyId ? Number(h.companyId) : undefined, h.branchId ? Number(h.branchId) : undefined); }
  catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : "Invalid company/branch scope" }, { status: 400 }); }
  const rawLines = (body.lines ?? []) as Array<{ itemId?: number | null; description?: string; qty: number; unit?: string; rate: number; discountPct?: number; returnCondition?: string; itemType?: string; taxExempt?: boolean; salesTaxRate?: number | string; furtherTaxRate?: number | string; aitSection?: string; aitRate?: number | string; adjDirection?: string }>;
  if (!Array.isArray(rawLines)||!rawLines.length||rawLines.length>1000) return NextResponse.json({error:"Add 1–1000 line items"},{status:400});
  if(rawLines.some(l=>!hasDocumentLineIdentity(l))) return NextResponse.json({error:"Every document line requires an item or description"},{status:400});
  if(rawLines.some(l=>!l||!Number.isFinite(Number(l.qty))||Number(l.qty)<=0||!Number.isFinite(Number(l.rate))||Number(l.rate)<0||Number(l.discountPct??0)<0||Number(l.discountPct??0)>100)) return NextResponse.json({error:"Invalid quantity, rate, or discount"},{status:400});

  const partyId = docType === "ADJ" ? null : (h.partyId ? Number(h.partyId) : null);
  try { await validateReferences(writeScope,{partyIds:[partyId],itemIds:rawLines.map(l=>l.itemId),warehouseIds:[h.warehouseId],salesmanIds:[h.salesmanId]}); }
  catch(e) { return NextResponse.json({error:e instanceof Error?e.message:"Invalid references"},{status:400}); }
  const pRows = partyId ? await db.select().from(parties).where(eq(parties.id, partyId)).limit(1) : [];
  const party = pRows[0] ?? null;

  // Validate the return's linked invoice so users get a clear message, not a 500
  const linkedInvoiceId = h.linkedInvoiceId ? Number(h.linkedInvoiceId) : null;
  if (linkedInvoiceId) {
    const linkedScope = scopedWhere(user as ScopedUser, documents.companyId, documents.branchId, { branchOperational: true });
    const li = await db.select({ id: documents.id, docType: documents.docType }).from(documents).where(and(eq(documents.id, linkedInvoiceId), linkedScope)).limit(1);
    if (!li[0]) return NextResponse.json({ error: `Linked invoice #${linkedInvoiceId} does not exist. Clear the "Link to Invoice" field or pick a valid one.` }, { status: 400 });
    const allowed = (docType === "SRET" && ["SINV", "POS"].includes(li[0].docType)) || (docType === "PRET" && li[0].docType === "PINV");
    if (!allowed) return NextResponse.json({ error: `A ${docType} can only be linked to ${docType === "SRET" ? "a Sales Invoice (SINV/POS)" : "a Purchase Invoice (PINV)"}.` }, { status: 400 });
  }

  const tax = await getTaxSettings();
  const fbr = await getFbrSettings(writeScope.companyId);

  // ---- LINE-LEVEL PK tax: each line carries its own type & rates (goods vs services) ----
  const normLines = rawLines.map((l) => ({
    ...l,
    itemType: (l as { itemType?: string }).itemType === "services" ? "services" : "goods",
    // Stock adjustments are internal corrections: no party, no sales tax, no AIT.
    // Direction is per line ('in' adds stock, 'out' reduces it); qty stays positive.
    taxExempt: docType === "ADJ" || h.taxExempt === true || (l as { taxExempt?: boolean }).taxExempt === true,
    aitSection: docType === "ADJ" ? "none" : l.aitSection,
    aitRate: docType === "ADJ" ? undefined : l.aitRate,
    adjDirection: l.adjDirection === "out" ? "out" : "in",
    discountPct: docType === "ADJ" ? 0 : l.discountPct,
  }));

  if (docType === "ADJ") {
    if (normLines.some((l) => !l.itemId)) return NextResponse.json({ error: "Stock adjustment: select an item on every line." }, { status: 400 });
    if (normLines.some((l) => !(num(l.qty) > 0))) return NextResponse.json({ error: "Stock adjustment: every line needs a quantity above zero — pick Stock In or Stock Out for the direction." }, { status: 400 });
  }

  if (tax.strictValidation && SALES_SIDE.includes(docType) && normLines.some((l) => !l.taxExempt && num(l.qty) * num(l.rate) > 0)) {
    if (!validateNTN(fbr.ntn)) return NextResponse.json({ error: "Strict tax mode: seller NTN is invalid. Fix it in Settings → FBR before posting taxable invoices." }, { status: 400 });
    if (!validateSTRN(fbr.strn)) return NextResponse.json({ error: "Strict tax mode: seller STRN is invalid. Fix it in Settings → FBR before posting taxable invoices." }, { status: 400 });
  }

  const globalRate = h.salesTaxRate !== undefined && h.salesTaxRate !== "" ? num(h.salesTaxRate) : num(tax.salesTaxRate);
  const filer = ((h.buyerFilerStatus ?? party?.filerStatus ?? "non_filer") as FilerStatus);
  const first = computeTotals(normLines, {
    discountPct: docType === "ADJ" ? 0 : h.discountPct, discountLumpsum: docType === "ADJ" ? 0 : h.discountLumpsum,
    defaultSalesTaxRate: globalRate,
    buyerRegistered: !!party?.salesTaxRegistered,
    chargeFurtherTax: tax.enableFurtherTax && (h.chargeFurtherTax ?? true) && SALES_SIDE.includes(docType),
    furtherTaxRate: num(tax.furtherTaxRate),
    enableAit: tax.enableAit,
    defaultAitSection: defaultAitSection(h.aitSection, tax.defaultAitSection),
    buyerFiler: filer,
    aitGoodsFiler: tax.aitGoodsFiler, aitGoodsLate: tax.aitGoodsLate, aitGoodsNon: tax.aitGoodsNon,
    aitServicesFiler: tax.aitServicesFiler, aitServicesLate: tax.aitServicesLate, aitServicesNon: tax.aitServicesNon,
    aitContractFiler: tax.aitContractFiler, aitContractLate: tax.aitContractLate, aitContractNon: tax.aitContractNon,
    transport: docType === "ADJ" ? 0 : h.transportCharges, labor: docType === "ADJ" ? 0 : h.laborCharges,
    allowNegativeGrand: docType === "ADJ",
  });
  const lines = first.lines;
  const salesTax = first.salesTax;
  const furtherTax = first.furtherTax;
  const grandTotal = first.grandTotal;
  const aitAmount = first.aitAmount;
  const netPayable = first.netPayable;
  const aitSection = (lines.some((l) => l.aitSection !== "none") ? (lines.find((l) => l.aitSection !== "none")!.aitSection) : "none") as AitSection;
  const aitRate = first.subtotal ? round2((aitAmount / first.subtotal) * 100) : 0;

  const capErr = await validateReturnCaps(docType, linkedInvoiceId, partyId, lines);
  if (capErr) return NextResponse.json({ error: capErr }, { status: 400 });

  const saleErr = await validateSaleLineRules({ docType, lines, warehouseId: h.warehouseId ? Number(h.warehouseId) : null, companyId: writeScope.companyId, user });
  if (saleErr) return NextResponse.json({ error: saleErr }, { status: 400 });

  let doc: typeof documents.$inferSelect;
  try {
    doc = await db.transaction(async (tx) => {
    const importId=await claimImportPosting(tx,docType.toLowerCase(),writeScope,user.id);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('erp-stock'), ${writeScope.companyId})`);
    const checkReturn=await validateReturnCaps(docType,linkedInvoiceId,partyId,lines,undefined,tx);
    const checkStock=await validateSaleLineRules({docType,lines,warehouseId:h.warehouseId?Number(h.warehouseId):null,companyId:writeScope.companyId,user},tx);
    if(checkReturn||checkStock) throw new Error(checkReturn||checkStock||"Invalid stock");
    const docNo = await nextDocNo(docType, date, tx);
    const dRows = await tx.insert(documents).values({
      docType, docNo, date,
      partyId,
      warehouseId: h.warehouseId ? Number(h.warehouseId) : null,
      salesmanId: docType === "ADJ" ? null : (h.salesmanId ? Number(h.salesmanId) : null),
      currencyId: h.currencyId ? Number(h.currencyId) : null,
      exchangeRate: String(h.exchangeRate ?? 1),
      subtotal: String(first.subtotal), discountPct: String(docType === "ADJ" ? 0 : (h.discountPct ?? 0)),
      discountLumpsum: String(docType === "ADJ" ? 0 : (h.discountLumpsum ?? 0)),
      salesTax: String(salesTax), salesTaxRate: String(docType === "ADJ" ? 0 : globalRate),
      furtherTax: String(furtherTax),
      furtherTaxRate: String(furtherTax > 0 ? num(tax.furtherTaxRate) : 0),
      incomeTax: String(aitAmount),
      aitRate: String(aitRate), aitAmount: String(aitAmount),
      aitSection, buyerFilerStatus: filer,
      transportCharges: String(docType === "ADJ" ? 0 : (h.transportCharges ?? 0)), laborCharges: String(docType === "ADJ" ? 0 : (h.laborCharges ?? 0)),
      grandTotal: String(grandTotal), paidAmount: String(docType === "ADJ" ? 0 : (h.paidAmount ?? 0)),
      paymentMode: h.paymentMode || "credit",
      status: h.status || (docType === "SO" || docType === "PO" ? "Open" : "Posted"),
      fbrStatus: FBR_TYPES.includes(docType) ? "not_synced" : "not_required",
      validUntil: h.validUntil || null, notes: h.notes || null,
      documents: h.documents || null,
      biltyNo: h.biltyNo || null, biltyDate: h.biltyDate || null,
      driverName: h.driverName || null, driverPhone: h.driverPhone || null,
      linkedInvoiceId,
      walkinName: h.walkinName || null, walkinContact: h.walkinContact || null,
      walkinPhone: h.walkinPhone || null, walkinAddress: h.walkinAddress || null, walkinCity: h.walkinCity || null,
      companyId: writeScope.companyId, branchId: writeScope.branchId, createdBy: user.id,
    }).returning();
    const createdDoc = dRows[0];
    const missingNames=[...new Set(lines.filter(l=>l.itemId&&!l.description).map(l=>Number(l.itemId)))];
    const names=missingNames.length?await tx.select({id:items.id,name:items.name}).from(items).where(inArray(items.id,missingNames)):[];
    const nameMap=new Map(names.map(x=>[x.id,x.name]));
    await tx.insert(documentLines).values(lines.map((l,idx)=>{
      const rawL=rawLines[idx];
      const desc=l.description||(l.itemId?nameMap.get(Number(l.itemId)):"")||"";
      return {
        documentId: createdDoc.id, itemId: l.itemId ? Number(l.itemId) : null,
        description: desc || null, qty: String(l.qty), unit: l.unit || "PCS",
        rate: String(l.rate), discountPct: String(l.discountPct ?? 0),
        discountAmt: String(l.discountAmt), amount: String(l.amount),
        adjDirection: l.adjDirection === "out" ? "out" : "in",
        returnCondition: rawL?.returnCondition || "normal",
        itemType: l.itemType, salesTaxRate: String(l.salesTaxRate), salesTax: String(l.salesTax),
        furtherTaxRate: String(l.furtherTaxRate), furtherTax: String(l.furtherTax),
        taxExempt: l.taxExempt,
        aitSection: l.aitSection, aitRate: String(l.aitRate), aitAmount: String(l.aitAmount),
      };
    }));
    const dir = STOCK_DIR[docType] ?? "none";
    await postStock(createdDoc.id, docType, date, createdDoc.warehouseId, lines.map((l, idx) => ({ itemId: l.itemId ? Number(l.itemId) : null, qty: num(l.qty), rate: num(l.rate), itemType:l.itemType, returnCondition: rawLines[idx]?.returnCondition || "normal", adjDirection: l.adjDirection === "out" ? "out" : "in" })), dir, `${docType} ${docNo}`, writeScope.companyId, writeScope.branchId, tx);
    if (docType === "PINV") await syncPurchaseRates(tx, writeScope.companyId, writeScope.branchId, lines.map((l) => l.itemId ? Number(l.itemId) : 0), user);
    await postFinancialVoucher({
      docId: createdDoc.id, docType, docNo, date, partyId: createdDoc.partyId,
      grandTotal, paidAmount: num(h.paidAmount), paymentMode: createdDoc.paymentMode,
      salesTax, furtherTax, aitAmount,
      createdBy: user.id, companyId: writeScope.companyId, branchId: writeScope.branchId, currencyId: createdDoc.currencyId,
    }, tx);
    await audit(user.id, user.username, "create", "documents", String(createdDoc.id), { docType, docNo, grandTotal, salesTax, furtherTax, ait: aitAmount }, tx);
    await completeImportPosting(tx,importId,docNo);
    return createdDoc;
    });
  } catch (e) {
    return importPostingErrorResponse(e) ?? documentSaveError(e);
  }

  // Auto-sync to FBR
  let fbrResult: unknown = null;
  if (!getImportPosting() && FBR_TYPES.includes(docType) && fbr.autoSync) {
    try {
      fbrResult = await syncDocument(doc.id, user);
    } catch (e) {
      fbrResult = { ok: false, errors: [e instanceof Error ? e.message : "FBR auto-sync failed"] };
    }
    const refreshed = await db.select().from(documents).where(eq(documents.id, doc.id)).limit(1);
    if (refreshed[0]) return NextResponse.json({ document: refreshed[0], netPayable, fbr: fbrResult });
  }
  return NextResponse.json({ document: doc, netPayable, fbr: fbrResult });
}

async function handlePUT(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  await ensureSeed();
  const body = await req.json();
  const url = new URL(req.url);
  const id = Number(body.id ?? url.searchParams.get("id"));

  const docRows = await db.select().from(documents).where(eq(documents.id, id)).limit(1);
  const oldDoc = docRows[0];
  if (!oldDoc) return NextResponse.json({ error: "Document not found" }, { status: 404 });
  const editScope = scopedWhere(user as ScopedUser, documents.companyId, documents.branchId, { branchOperational: true });
  const scopedOld = await db.select({ id: documents.id }).from(documents).where(and(eq(documents.id, id), editScope)).limit(1);
  if (!scopedOld[0]) return NextResponse.json({ error: "Document not found in your selected company/branch" }, { status: 404 });
  if (!(await permitted(user, documentPermission(oldDoc.docType), "edit"))) return forbidden();
  const writeScope = { companyId: oldDoc.companyId ?? (user as ScopedUser).companyId!, branchId: oldDoc.branchId ?? (user as ScopedUser).branchId! };
  if (oldDoc.fbrStatus === "synced") {
    return NextResponse.json({ error: "FBR-synced invoice cannot be edited (fiscal record). Issue a Sales Return instead." }, { status: 400 });
  }

  // Handle Cancel action via PUT
  if (body.action === "cancel") {
    await db.transaction(async (tx) => {
      if(oldDoc.companyId) await tx.execute(sql`select pg_advisory_xact_lock(hashtext('erp-stock'), ${oldDoc.companyId})`);
      await tx.delete(stockLedger).where(eq(stockLedger.documentId, id));
      await tx.update(vouchers).set({ status: "Cancelled", narration: sql`concat('CANCELLED - ', narration)` }).where(eq(vouchers.documentId, id));
      await tx.update(documents).set({ status: "Cancelled" }).where(and(eq(documents.id, id), editScope));
      await audit(user.id, user.username, "cancel", "documents", String(id), {}, tx);
    });
    return NextResponse.json({ ok: true });
  }

  if (oldDoc.convertedFromId || (await db.select({id:documents.id}).from(documents).where(and(eq(documents.convertedFromId,id),sql`${documents.status} != 'Cancelled'`)).limit(1))[0]) return NextResponse.json({error:"Converted documents must be corrected through cancellation or return."},{status:409});

  // Normal Edit:
  const h = body.header ?? {};
  const docType = oldDoc.docType;
  const date = String(h.date || oldDoc.date || todayISO());
  const rawLines = (body.lines ?? []) as Array<{ itemId?: number | null; description?: string; qty: number; unit?: string; rate: number; discountPct?: number; returnCondition?: string; itemType?: string; taxExempt?: boolean; salesTaxRate?: number | string; furtherTaxRate?: number | string; aitSection?: string; aitRate?: number | string; adjDirection?: string }>;
  if (!Array.isArray(rawLines)||!rawLines.length||rawLines.length>1000) return NextResponse.json({error:"Add 1–1000 line items"},{status:400});
  if(rawLines.some(l=>!hasDocumentLineIdentity(l))) return NextResponse.json({error:"Every document line requires an item or description"},{status:400});
  if(rawLines.some(l=>!l||!Number.isFinite(Number(l.qty))||Number(l.qty)<=0||!Number.isFinite(Number(l.rate))||Number(l.rate)<0||Number(l.discountPct??0)<0||Number(l.discountPct??0)>100)) return NextResponse.json({error:"Invalid quantity, rate, or discount"},{status:400});

  const partyId = docType === "ADJ" ? null : (h.partyId ? Number(h.partyId) : null);
  try { await validateReferences(writeScope,{partyIds:[partyId],itemIds:rawLines.map(l=>l.itemId),warehouseIds:[h.warehouseId],salesmanIds:[h.salesmanId]}); }
  catch(e) { return NextResponse.json({error:e instanceof Error?e.message:"Invalid references"},{status:400}); }
  const pRows = partyId ? await db.select().from(parties).where(eq(parties.id, partyId)).limit(1) : [];
  const party = pRows[0] ?? null;

  const linkedInvoiceId = h.linkedInvoiceId ? Number(h.linkedInvoiceId) : null;
  if (linkedInvoiceId) {
    const linkedScope = scopedWhere(user as ScopedUser, documents.companyId, documents.branchId, { branchOperational: true });
    const li = await db.select({ id: documents.id, docType: documents.docType }).from(documents).where(and(eq(documents.id, linkedInvoiceId), linkedScope)).limit(1);
    if (!li[0]) return NextResponse.json({ error: `Linked invoice #${linkedInvoiceId} does not exist.` }, { status: 400 });
  }

  const tax = await getTaxSettings();
  const fbr = await getFbrSettings(writeScope.companyId);

  // ---- LINE-LEVEL PK tax (each line may be goods or services with its own rates) ----
  const normLines = rawLines.map((l) => ({
    ...l,
    itemType: (l as { itemType?: string }).itemType === "services" ? "services" : "goods",
    // Stock adjustments are internal corrections: no party, no sales tax, no AIT.
    // Direction is per line ('in' adds stock, 'out' reduces it); qty stays positive.
    taxExempt: docType === "ADJ" || h.taxExempt === true || (l as { taxExempt?: boolean }).taxExempt === true,
    aitSection: docType === "ADJ" ? "none" : l.aitSection,
    aitRate: docType === "ADJ" ? undefined : l.aitRate,
    adjDirection: l.adjDirection === "out" ? "out" : "in",
    discountPct: docType === "ADJ" ? 0 : l.discountPct,
  }));

  if (docType === "ADJ") {
    if (normLines.some((l) => !l.itemId)) return NextResponse.json({ error: "Stock adjustment: select an item on every line." }, { status: 400 });
    if (normLines.some((l) => !(num(l.qty) > 0))) return NextResponse.json({ error: "Stock adjustment: every line needs a quantity above zero — pick Stock In or Stock Out for the direction." }, { status: 400 });
  }

  if (tax.strictValidation && SALES_SIDE.includes(docType) && normLines.some((l) => !l.taxExempt && num(l.qty) * num(l.rate) > 0)) {
    if (!validateNTN(fbr.ntn)) return NextResponse.json({ error: "Strict tax mode: seller NTN is invalid." }, { status: 400 });
    if (!validateSTRN(fbr.strn)) return NextResponse.json({ error: "Strict tax mode: seller STRN is invalid." }, { status: 400 });
  }

  const globalRate = h.salesTaxRate !== undefined && h.salesTaxRate !== "" ? num(h.salesTaxRate) : num(tax.salesTaxRate);
  const filer = ((h.buyerFilerStatus ?? party?.filerStatus ?? "non_filer") as FilerStatus);
  const first = computeTotals(normLines, {
    discountPct: docType === "ADJ" ? 0 : h.discountPct, discountLumpsum: docType === "ADJ" ? 0 : h.discountLumpsum,
    defaultSalesTaxRate: globalRate,
    buyerRegistered: !!party?.salesTaxRegistered,
    chargeFurtherTax: tax.enableFurtherTax && (h.chargeFurtherTax ?? true) && SALES_SIDE.includes(docType),
    furtherTaxRate: num(tax.furtherTaxRate),
    enableAit: tax.enableAit,
    defaultAitSection: defaultAitSection(h.aitSection, tax.defaultAitSection),
    buyerFiler: filer,
    aitGoodsFiler: tax.aitGoodsFiler, aitGoodsLate: tax.aitGoodsLate, aitGoodsNon: tax.aitGoodsNon,
    aitServicesFiler: tax.aitServicesFiler, aitServicesLate: tax.aitServicesLate, aitServicesNon: tax.aitServicesNon,
    aitContractFiler: tax.aitContractFiler, aitContractLate: tax.aitContractLate, aitContractNon: tax.aitContractNon,
    transport: docType === "ADJ" ? 0 : h.transportCharges, labor: docType === "ADJ" ? 0 : h.laborCharges,
    allowNegativeGrand: docType === "ADJ",
  });
  const lines = first.lines;
  const salesTax = first.salesTax;
  const furtherTax = first.furtherTax;
  const grandTotal = first.grandTotal;
  const aitAmount = first.aitAmount;
  const aitSection = (lines.some((l) => l.aitSection !== "none") ? (lines.find((l) => l.aitSection !== "none")!.aitSection) : "none") as AitSection;
  const aitRate = first.subtotal ? round2((aitAmount / first.subtotal) * 100) : 0;

  const capErr = await validateReturnCaps(docType, linkedInvoiceId, partyId, lines, id);
  if (capErr) return NextResponse.json({ error: capErr }, { status: 400 });

  const saleErr = await validateSaleLineRules({ docType, lines, warehouseId: h.warehouseId ? Number(h.warehouseId) : null, companyId: writeScope.companyId, user, ownDocId: id });
  if (saleErr) return NextResponse.json({ error: saleErr }, { status: 400 });

  const prevPinVItems = docType === "PINV"
    ? (await db.select({ itemId: documentLines.itemId }).from(documentLines).where(eq(documentLines.documentId, id))).map((r) => r.itemId ?? 0)
    : [];

  try {
    await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('erp-stock'), ${writeScope.companyId})`);
    const current=(await tx.select({updatedAt:documents.updatedAt}).from(documents).where(eq(documents.id,id)).for("update").limit(1))[0];
    if(!current || current.updatedAt.getTime()!==oldDoc.updatedAt.getTime()) throw new Error("Document changed. Reload before saving.");
    const checkReturn=await validateReturnCaps(docType,linkedInvoiceId,partyId,lines,id,tx);
    const checkStock=await validateSaleLineRules({docType,lines,warehouseId:h.warehouseId?Number(h.warehouseId):null,companyId:writeScope.companyId,user,ownDocId:id},tx);
    if(checkReturn||checkStock) throw new Error(checkReturn||checkStock||"Invalid stock");
    // Revert/Delete old lines, stock ledger & vouchers
    await tx.delete(stockLedger).where(eq(stockLedger.documentId, id));
    const oldVchs = await tx.select().from(vouchers).where(eq(vouchers.documentId, id));
    for (const v of oldVchs) {
      await tx.delete(voucherLines).where(eq(voucherLines.voucherId, v.id));
      await tx.delete(vouchers).where(eq(vouchers.id, v.id));
    }
    await tx.delete(documentLines).where(eq(documentLines.documentId, id));

    // Update document
    await tx.update(documents).set({
      date,
      partyId,
      warehouseId: h.warehouseId ? Number(h.warehouseId) : null,
      salesmanId: docType === "ADJ" ? null : (h.salesmanId ? Number(h.salesmanId) : null),
      currencyId: h.currencyId ? Number(h.currencyId) : null,
      exchangeRate: String(h.exchangeRate ?? 1),
      subtotal: String(first.subtotal), discountPct: String(docType === "ADJ" ? 0 : (h.discountPct ?? 0)),
      discountLumpsum: String(docType === "ADJ" ? 0 : (h.discountLumpsum ?? 0)),
      salesTax: String(salesTax), salesTaxRate: String(docType === "ADJ" ? 0 : globalRate),
      furtherTax: String(furtherTax),
      furtherTaxRate: String(furtherTax > 0 ? num(tax.furtherTaxRate) : 0),
      incomeTax: String(aitAmount),
      aitRate: String(aitRate), aitAmount: String(aitAmount),
      aitSection, buyerFilerStatus: filer,
      transportCharges: String(docType === "ADJ" ? 0 : (h.transportCharges ?? 0)), laborCharges: String(docType === "ADJ" ? 0 : (h.laborCharges ?? 0)),
      grandTotal: String(grandTotal), paidAmount: String(docType === "ADJ" ? 0 : (h.paidAmount ?? 0)),
      paymentMode: h.paymentMode || "credit",
      status: h.status || oldDoc.status,
      validUntil: h.validUntil || null, notes: h.notes || null,
      documents: h.documents || null,
      biltyNo: h.biltyNo || null, biltyDate: h.biltyDate || null,
      driverName: h.driverName || null, driverPhone: h.driverPhone || null,
      linkedInvoiceId,
      walkinName: h.walkinName !== undefined ? (h.walkinName || null) : oldDoc.walkinName,
      walkinContact: h.walkinContact !== undefined ? (h.walkinContact || null) : oldDoc.walkinContact,
      walkinPhone: h.walkinPhone !== undefined ? (h.walkinPhone || null) : oldDoc.walkinPhone,
      walkinAddress: h.walkinAddress !== undefined ? (h.walkinAddress || null) : oldDoc.walkinAddress,
      walkinCity: h.walkinCity !== undefined ? (h.walkinCity || null) : oldDoc.walkinCity,
      companyId: writeScope.companyId, branchId: writeScope.branchId, updatedAt: new Date(),
    }).where(eq(documents.id, id));

    // Insert new lines
    for (let idx = 0; idx < lines.length; idx++) {
      const l = lines[idx];
      const rawL = rawLines[idx];
      let desc = l.description || "";
      if (l.itemId) {
        const it = await tx.select().from(items).where(eq(items.id, Number(l.itemId))).limit(1);
        if (it[0] && !desc) desc = it[0].name;
      }
      await tx.insert(documentLines).values({
        documentId: id, itemId: l.itemId ? Number(l.itemId) : null,
        description: desc || null, qty: String(l.qty), unit: l.unit || "PCS",
        rate: String(l.rate), discountPct: String(l.discountPct ?? 0),
        discountAmt: String(l.discountAmt), amount: String(l.amount),
        adjDirection: l.adjDirection === "out" ? "out" : "in",
        returnCondition: rawL?.returnCondition || "normal",
        itemType: l.itemType, salesTaxRate: String(l.salesTaxRate), salesTax: String(l.salesTax),
        furtherTaxRate: String(l.furtherTaxRate), furtherTax: String(l.furtherTax),
        taxExempt: l.taxExempt,
        aitSection: l.aitSection, aitRate: String(l.aitRate), aitAmount: String(l.aitAmount),
      });
    }

    // Re-post stock ledger + financial vouchers
    const dir = STOCK_DIR[docType] ?? "none";
    await postStock(id, docType, date, h.warehouseId ? Number(h.warehouseId) : null, lines.map((l, idx) => ({ itemId: l.itemId ? Number(l.itemId) : null, qty: num(l.qty), rate: num(l.rate), itemType:l.itemType, returnCondition: rawLines[idx]?.returnCondition || "normal", adjDirection: l.adjDirection === "out" ? "out" : "in" })), dir, `${docType} ${oldDoc.docNo}`, writeScope.companyId, writeScope.branchId, tx);
    if (docType === "PINV") await syncPurchaseRates(tx, writeScope.companyId, writeScope.branchId, [...prevPinVItems, ...lines.map((l) => l.itemId ? Number(l.itemId) : 0)], user);
    await postFinancialVoucher({
      docId: id, docType, docNo: oldDoc.docNo, date, partyId,
      grandTotal, paidAmount: num(h.paidAmount), paymentMode: h.paymentMode || "credit",
      salesTax, furtherTax, aitAmount,
      createdBy: user.id, companyId: writeScope.companyId, branchId: writeScope.branchId, currencyId: oldDoc.currencyId,
    }, tx);

    await audit(user.id, user.username, "update", "documents", String(id), { docNo: oldDoc.docNo }, tx);
    });
  } catch (e) {
    return documentSaveError(e);
  }
  return NextResponse.json({ ok: true, grandTotal, netPayable:first.netPayable });
}

async function handleDELETE(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  const url = new URL(req.url);
  const id = Number(url.searchParams.get("id"));
  const deleteScope = scopedWhere(user as ScopedUser, documents.companyId, documents.branchId, { branchOperational: true });
  const rows = await db.select().from(documents).where(and(eq(documents.id, id), deleteScope)).limit(1);
  if (!rows[0]) return NextResponse.json({ error: "Document not found in your selected company/branch" }, { status: 404 });
  if (!(await permitted(user, documentPermission(rows[0].docType), "del"))) return forbidden();
  if (rows[0]?.fbrStatus === "synced") {
    return NextResponse.json({ error: "FBR-synced invoice cannot be deleted (fiscal record). Issue a Sales Return (credit note) instead." }, { status: 400 });
  }
  const delItemIds = rows[0].docType === "PINV"
    ? (await db.select({ itemId: documentLines.itemId }).from(documentLines).where(eq(documentLines.documentId, id))).map((r) => r.itemId ?? 0)
    : [];
  try {
    await db.transaction(async (tx) => {
    if(rows[0].companyId) await tx.execute(sql`select pg_advisory_xact_lock(hashtext('erp-stock'), ${rows[0].companyId})`);
    await deleteDocumentCascade(id, tx);
    if (delItemIds.length) await syncPurchaseRates(tx, rows[0].companyId, rows[0].branchId, delItemIds, user);
    await audit(user.id, user.username, "delete", "documents", String(id), {}, tx);
    });
  } catch (e) {
    return documentSaveError(e);
  }
  return NextResponse.json({ ok: true });
}

export const GET = tenantRoute(handleGET);
export const POST = tenantRoute(handlePOST);
export const PUT = tenantRoute(handlePUT);
export const DELETE = tenantRoute(handleDELETE);
