/** Advance sales may create negative inventory, but never grant permission for other stock-out documents. */
export function isAdvanceSale(docType: string): boolean {
  return docType === "SINV" || docType === "POS";
}

export type StockQuantityLine = { itemId?: number | null; qty: number | string; itemType?: string | null; adjDirection?: string | null };

const roundQty = (qty: number) => Math.round(qty * 100) / 100;

/** Aggregate repeated items at ledger precision, excluding services and stock-in adjustments. */
export function requestedStock(docType: string, lines: StockQuantityLine[]): Map<number, number> {
  const requested = new Map<number, number>();
  for (const line of lines) {
    if (!line.itemId || line.itemType === "services" || !(Number(line.qty) > 0) ||
        (docType === "ADJ" && line.adjDirection !== "out")) continue;
    requested.set(line.itemId, roundQty((requested.get(line.itemId) ?? 0) + roundQty(Number(line.qty))));
  }
  return requested;
}

/** A negative projected balance is advisory for sales only. No absolute-value/clamping of stock. */
export function stockShortage(available: number, requested: number) {
  const balance = roundQty(available - requested);
  return balance < -0.001 ? { available: roundQty(available), requested: roundQty(requested), balance } : null;
}

export function shortageMessage(code: string | number, shortage: NonNullable<ReturnType<typeof stockShortage>>) {
  return `${code}: دستیاب اسٹاک / Available ${shortage.available}, مطلوبہ / Sale ${shortage.requested}, بعد از فروخت / Balance ${shortage.balance} — sale allowed; replenishment required.`;
}
