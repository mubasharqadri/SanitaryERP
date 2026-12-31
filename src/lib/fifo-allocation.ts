/** Incremental FIFO consumer for a chronologically appended invoice list.
 * Settled entries are skipped permanently rather than rescanned for each
 * receipt. The caller can also reduce later invoices through linked returns. */
export function createFifoConsumer<T extends { remaining: number }>(invoices: T[]) {
  let cursor = 0;
  const round = (n: number) => Math.round(n * 100) / 100;
  return (amount: number, allocate: (invoice: T, amount: number) => void): number => {
    let left = round(amount);
    while (left > 0 && cursor < invoices.length) {
      const inv = invoices[cursor];
      if (inv.remaining <= 0) { cursor++; continue; }
      const take = round(Math.min(left, inv.remaining));
      if (take <= 0) break;
      inv.remaining = round(inv.remaining - take);
      left = round(left - take);
      allocate(inv, take);
      if (inv.remaining <= 0) cursor++;
    }
    return left;
  };
}
