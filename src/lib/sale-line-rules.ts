import { db, type DbExecutor } from "@/db";
import { items, stockLedger } from "@/db/schema";
import { and, eq, inArray, sql } from "drizzle-orm";
import { can } from "@/lib/auth";
import { num } from "@/lib/utils";
import { round2 } from "@/lib/posting";
import { requiresStockWarehouse } from "@/lib/document-validation";
import { isAdvanceSale, requestedStock, stockShortage, shortageMessage } from "@/lib/stock-shortage";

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
  const moves = await executor.select({ itemId: stockLedger.itemId,
    net: sql<string>`coalesce(sum(case when ${stockLedger.docType}='SRET' and ${stockLedger.returnCondition} in ('damaged','broken') then 0 else ${stockLedger.qtyIn}-${stockLedger.qtyOut} end),0)`
  }).from(stockLedger).where(and(...ledgerConds)).groupBy(stockLedger.itemId);
  for (const it of itemRows) map.set(it.id, 0);
  for (const m of moves) {
    if (!m.itemId || !map.has(m.itemId)) continue;
    map.set(m.itemId, round2(num(m.net)));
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
 *  - Sales/POS: shortage is advisory; purchase returns and stock-out adjustments
 *    retain the negative_stock (Edit) permission requirement.
 * ownDocId (edit): this document's existing lines are added back to the
 * available stock because its deduction is already in the ledger.
 */
export async function validateSaleLineRules(opts: {
  docType: string; lines: SaleLineLike[]; warehouseId: number | null; companyId: number | null;
  user: { id: number; username: string; role: string }; ownDocId?: number; stockWarnings?: string[];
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

  if (STOCK_OUT_SALES.includes(docType) && (!isAdvanceSale(docType) || opts.stockWarnings)) {
    const want = requestedStock(docType, lines);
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
      const shortage = stockShortage(have, need);
      if (shortage) {
        if (isAdvanceSale(docType)) {
          opts.stockWarnings?.push(shortageMessage(itemMap.get(iid)?.code ?? iid, shortage));
          continue;
        }
        if (await can(opts.user as never, "negative_stock", "edit",executor)) continue;
        const it = itemMap.get(iid);
        return `Qty دستیاب اسٹاک سے زیادہ ہے: ${it?.code ?? iid} — ${it?.name ?? ""} اسٹاک میں ${have} ہے، آپ نے ${need} درج کی۔ (اسٹاک سے زیادہ فروخت کے لیے negative_stock کا حق چاہیے — Settings → Permissions)`;
      }
    }
  }
  return null;
}
