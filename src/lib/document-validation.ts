/** An auto-added invoice row starts with qty=1; quantity alone is not a line. */
export function hasDocumentLineIdentity(line: { itemId?: unknown; description?: unknown } | null | undefined): boolean {
  if (!line) return false;
  const id = Number(line.itemId);
  return (Number.isSafeInteger(id) && id > 0) ||
    (typeof line.description === "string" && line.description.trim().length > 0);
}

/** Empty form values mean Auto, not an instruction to disable configured withholding. */
export function defaultAitSection(header: unknown, configured: unknown): string {
  const sections = ["goods", "services", "contract", "none"];
  if (typeof header === "string" && sections.includes(header)) return header;
  if (typeof configured === "string" && sections.includes(configured)) return configured;
  return "goods";
}

type StockItem = { id: number; code: string; warehouseId: number | null; openingStock: string | number | null };
type StockMove = { itemId: number | null; warehouseId: number | null; qtyIn: string | number | null; qtyOut: string | number | null; docType: string; returnCondition: string | null };

/** Match stock-status report: track saleable quantities for every warehouse, including unspecified. */
export function negativeWarehouseStock(items: StockItem[], moves: StockMove[]) {
  const bins = new Map<number, Map<number | null, number>>();
  const add = (id: number, warehouse: number | null, qty: number) => {
    const b = bins.get(id) ?? new Map<number | null, number>();
    b.set(warehouse, (b.get(warehouse) ?? 0) + qty);
    bins.set(id, b);
  };
  for (const item of items) add(item.id, item.warehouseId, Number(item.openingStock ?? 0));
  for (const m of moves) {
    if (!m.itemId || (m.docType === "SRET" && ["damaged", "broken"].includes(m.returnCondition ?? ""))) continue;
    add(m.itemId, m.warehouseId, Number(m.qtyIn ?? 0) - Number(m.qtyOut ?? 0));
  }
  return items.flatMap(item => [...(bins.get(item.id) ?? [])]
    .filter(([, qty]) => qty < -0.001)
    .map(([warehouseId, qty]) => ({ itemId: item.id, code: item.code, warehouseId, qty })));
}

/** Stock-affecting documents must identify a real warehouse; service-only invoices don't move inventory. */
export function requiresStockWarehouse(docType: string, lines: Array<{itemId?: unknown; itemType?: string | null}>): boolean {
  return ["SINV", "POS", "PINV", "SRET", "PRET", "ADJ"].includes(docType) &&
    lines.some(l => Number(l.itemId) > 0 && l.itemType !== "services");
}
