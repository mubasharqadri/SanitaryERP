import { NextResponse } from "next/server";
import { can, type SessionUser } from "@/lib/auth";
export type Action = "view" | "create" | "edit" | "del";
export const DOCUMENT_PERMISSIONS = {
  QUOT: "quotations", SO: "sales_orders", SINV: "sales", PO: "purchase_orders",
  PINV: "purchases", SRET: "returns", PRET: "returns", POS: "pos", ADJ: "stock_adjustments",
} as const;
export const REPORT_PERMISSIONS: Record<string, string> = {
  cashFlow: "cash_flow", fundsFlow: "funds_flow", accountNotes: "account_notes",
  partyLedger: "party_ledger", itemLedger: "stock", stockStatus: "stock",
  generalLedger: "general_ledger", orderPending: "order_fulfilment",
  sales: "reports_sales", purchases: "reports_purchases", stock: "reports_stock",
  "item-returns": "reports_stock", cheques: "cheque_clearance", aging: "aging",
  daily: "daily", "daily-drill": "daily", "account-ledger": "general_ledger",
  commission: "commission", "commission-ledger": "commission",
  "online-orders": "reports_online", "top-items": "reports_sales",
};
export function documentPermission(type: string): string | undefined {
  return Object.hasOwn(DOCUMENT_PERMISSIONS, type) ? DOCUMENT_PERMISSIONS[type as keyof typeof DOCUMENT_PERMISSIONS] : undefined;
}
export function forbidden() { return NextResponse.json({ error: "You do not have permission for this operation." }, {status: 403}); }
export async function permitted(user: SessionUser, keys: string | readonly string[] | undefined, action: Action = "view"): Promise<boolean> {
  if (!keys) return false;
  const list = typeof keys === "string" ? [keys] : keys;
  for (const key of list) if (await can(user, key, action)) return true;
  return false;
}
export async function allowedDocumentTypes(user: SessionUser, action: Action = "view"): Promise<string[]> {
  const result: string[] = [];
  for (const [type, key] of Object.entries(DOCUMENT_PERMISSIONS)) if (await permitted(user, key, action)) result.push(type);
  return result;
}
