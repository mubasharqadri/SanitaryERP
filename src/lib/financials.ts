/* Classification of ledger accounts into financial-statement buckets,
   shared by the Cash Flow Statement, the Statement of Changes in
   Financial Position (funds flow) and the Notes to the Accounts.
   Classification is by account type + name keywords — the chart of
   accounts is structured as Asset / Liability / Equity / Income /
   Expense, so this partition is exhaustive: every account lands in
   exactly one bucket, which keeps the statements internally consistent
   (opening + movements = closing, cash flow reconciles to the rupee). */

export type FinBucket =
  | "cash" | "fixed" | "receivable" | "inventory" | "otherCA"
  | "payable" | "loan" | "otherCL" | "equity" | "income" | "expense";

export function finBucket(a: { name: string; type: string }): FinBucket {
  const n = a.name.toLowerCase();
  if (a.type === "Income") return "income";
  if (a.type === "Expense") return "expense";
  if (a.type === "Equity") return "equity";
  if (a.type === "Asset") {
    if (/overdraft/.test(n)) return "loan";
    if (/\b(cash|bank)\b/.test(n)) return "cash";
    if (/fixed|plant|machinery|equipment|\bvehicle\b|furniture|computer|fixture|generator|building|property|\bgodown\b/.test(n)) return "fixed";
    if (/receiv|debtor|customer/.test(n)) return "receivable";
    if (/stock|inventor|work[- ]in[- ]progress|goods in transit/.test(n)) return "inventory";
    return "otherCA";
  }
  // Liability
  if (/loan|borrow|overdraft|mortgage|lease|finance facility/.test(n)) return "loan";
  if (/payab|creditor|supplier|vendor/.test(n)) return "payable";
  return "otherCL";
}

/** Depreciation / amortisation expense accounts (non-cash charges). */
export function isDepreciationAccount(a: { name: string; type: string }) {
  return a.type === "Expense" && /depre|amort/.test(a.name.toLowerCase());
}

export type FinAccount = {
  id: number; code: string; name: string; type: string;
  openingBalance: number; // Dr positive
  periodDr: number; periodCr: number;
  balance: number; // closing, Dr positive
};

/** Statement amount for a bucket: assets at Dr balance, liabilities/equity at Cr balance. */
export function stmtAmount(a: FinAccount, which: "opening" | "closing") {
  const v = which === "opening" ? a.openingBalance : a.balance;
  return a.type === "Asset" ? v : -v;
}
