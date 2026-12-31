import { tenantRoute } from "@/lib/tenant";
import { permitted, forbidden } from "@/lib/authorization";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { documents, items, parties, stockLedger, vouchers } from "@/db/schema";
import { eq, gte, lte, sql, and } from "drizzle-orm";
import { requireTenantUser } from "@/lib/tenant";
import { ensureSeed } from "@/lib/seed";
import { num, todayISO } from "@/lib/utils";
import { scopedWhere, type ScopedUser } from "@/lib/scope";
import { loadPartyBalanceMap } from "@/lib/party-balance-query";

export const dynamic = "force-dynamic";

async function handleGET(_req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  if (!(await permitted(user, "dashboard"))) return forbidden();
  await ensureSeed();
  const today = todayISO();
  const monthStart = today.slice(0, 7) + "-01";
  const sevenDays = Array.from({ length: 7 }, (_, i) => new Date(Date.parse(today + "T00:00:00Z") - (6 - i) * 86_400_000).toISOString().slice(0, 10));
  const su = user as ScopedUser;
  const dScope = scopedWhere(su, documents.companyId, documents.branchId, { branchOperational: true });
  const vScope = scopedWhere(su, vouchers.companyId, vouchers.branchId, { branchOperational: true });
  const pScope = scopedWhere(su, parties.companyId, parties.branchId, { allowCompanyWide: true });
  const iScope = scopedWhere(su, items.companyId, items.branchId, { allowCompanyWide: true });
  const stockScope = scopedWhere(su, stockLedger.companyId, stockLedger.branchId, { branchOperational: true });
  const sales = sql`${documents.docType} in ('SINV','POS')`;
  const purchase = sql`${documents.docType} = 'PINV'`;
  const activeDoc = sql`${documents.status} <> 'Cancelled'`;
  const month = gte(documents.date, monthStart);
  const stockTotals = db.select({
    itemId: stockLedger.itemId,
    net: sql<string>`coalesce(sum(case when ${stockLedger.docType}='SRET' and ${stockLedger.returnCondition} in ('damaged','broken') then 0 else ${stockLedger.qtyIn}-${stockLedger.qtyOut} end),0)`.as("net"),
  }).from(stockLedger).where(stockScope).groupBy(stockLedger.itemId).as("stock_totals");
  const stockExpr = sql`${items.openingStock} + coalesce(${stockTotals.net},0)`;

  // Reduce history to SQL aggregates and fetch independent panels concurrently.
  // No full invoice/voucher/stock histories are transferred to the serverless function.
  const [docTotals, voucherTotals, countItems, recentDocs, partyRows, balances, alarmRows, trendRows, modes, fbrRows] = await Promise.all([
    db.select({
      today: sql<string>`coalesce(sum(${documents.grandTotal}) filter (where ${sales} and ${documents.date}=${today}),0)`,
      month: sql<string>`coalesce(sum(${documents.grandTotal}) filter (where ${sales} and ${month}),0)`,
      purchases: sql<string>`coalesce(sum(${documents.grandTotal}) filter (where ${purchase} and ${month}),0)`,
      outputTax: sql<string>`coalesce(sum(${documents.salesTax}) filter (where ${sales} and ${month}),0)`,
      inputTax: sql<string>`coalesce(sum(${documents.salesTax}) filter (where ${purchase} and ${month}),0)`,
      furtherTax: sql<string>`coalesce(sum(${documents.furtherTax}) filter (where ${sales} and ${month}),0)`,
    }).from(documents).where(and(dScope, activeDoc, month, sql`${documents.docType} in ('SINV','POS','PINV')`)),
    db.select({
      received: sql<string>`coalesce(sum(${vouchers.totalCredit}) filter (where ${vouchers.voucherType} in ('CRV','BRV')),0)`,
      paid: sql<string>`coalesce(sum(${vouchers.totalDebit}) filter (where ${vouchers.voucherType} in ('CPV','BPV')),0)`,
    }).from(vouchers).where(and(vScope, gte(vouchers.date, monthStart), sql`${vouchers.status} <> 'Cancelled'`,
      sql`(${vouchers.chequeStatus} is null or ${vouchers.chequeStatus} = 'cleared')`)),
    db.select({ c: sql<number>`count(*)` }).from(items).where(iScope),
    db.select().from(documents).where(dScope).orderBy(sql`${documents.id} desc`).limit(8),
    db.select({ id: parties.id, type: parties.type, openingBalance: parties.openingBalance }).from(parties).where(pScope),
    loadPartyBalanceMap(db, dScope, vScope, pScope),
    db.select({ id: items.id, code: items.code, name: items.name, reorderLevel: items.reorderLevel, stock: sql<string>`${stockExpr}` })
      .from(items).leftJoin(stockTotals, eq(stockTotals.itemId, items.id))
      .where(and(iScope, sql`${stockExpr} <= ${items.reorderLevel}`)).orderBy(items.id).limit(10),
    db.select({ date: documents.date, total: sql<string>`coalesce(sum(${documents.grandTotal}),0)` }).from(documents)
      .where(and(dScope, activeDoc, sales, gte(documents.date, sevenDays[0]), lte(documents.date, today))).groupBy(documents.date),
    db.select({ m: documents.paymentMode, t: sql<string>`coalesce(sum(${documents.grandTotal}),0)` }).from(documents)
      .where(and(dScope, activeDoc, sales, month)).groupBy(documents.paymentMode),
    db.select({
      pending: sql<number>`count(*) filter (where ${documents.docType} in ('SINV','POS','SRET') and ${documents.fbrStatus} in ('not_synced','failed','queued'))`,
      synced: sql<number>`count(*) filter (where ${documents.fbrStatus} = 'synced')`,
    }).from(documents).where(dScope),
  ]);

  let receivables = 0, payables = 0, countCust = 0, countVend = 0;
  for (const p of partyRows) {
    const balance = num(p.openingBalance) + (balances.get(p.id)?.balance ?? 0);
    if (p.type === "customer") { countCust++; receivables += balance; }
    else if (p.type === "vendor") { countVend++; payables += balance; }
  }
  const alarms = alarmRows.map(it => ({ ...it, stock: Math.round(num(it.stock) * 100) / 100, reorderLevel: num(it.reorderLevel) }));
  const trendMap = new Map(trendRows.map(row => [row.date, num(row.total)]));
  const trend = sevenDays.map(date => ({ date: date.slice(5), total: trendMap.get(date) ?? 0 }));
  const d = docTotals[0], v = voucherTotals[0], fbr = fbrRows[0];
  const outputTax = num(d?.outputTax), inputTax = num(d?.inputTax);

  return NextResponse.json({
    salesToday: num(d?.today), salesMonth: num(d?.month),
    purchMonth: num(d?.purchases), recvMonth: num(v?.received), payMonth: num(v?.paid),
    receivables: Math.round(receivables), payables: Math.round(payables),
    countItems: Number(countItems[0]?.c ?? 0), countCust, countVend,
    recentDocs, alarms, trend, modes,
    taxMonth: { outputTax, inputTax, furtherTax: num(d?.furtherTax), netPayable: outputTax - inputTax },
    fbr: { pending: Number(fbr?.pending ?? 0), synced: Number(fbr?.synced ?? 0) },
  });
}

export const GET = tenantRoute(handleGET);
