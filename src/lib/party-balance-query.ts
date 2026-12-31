import { and, eq, sql, type SQL } from "drizzle-orm";
import { documents, parties, vouchers } from "@/db/schema";
import type { DbExecutor } from "@/db";
import { num } from "@/lib/utils";

export type PartyBalance = { invoiced: number; returned: number; settled: number; balance: number };
export const emptyPartyBalance = (): PartyBalance => ({ invoiced: 0, returned: 0, settled: 0, balance: 0 });
export const settlementFlowSql = sql`case when ${vouchers.flow} in ('in','out') then ${vouchers.flow} when ${vouchers.voucherType} in ('CRV','BRV') then 'in' when ${vouchers.voucherType} in ('CPV','BPV') then 'out' else null end`;
export const settlementEligibleSql = sql`(${vouchers.status} <> 'Cancelled' and (${vouchers.chequeStatus} is null or ${vouchers.chequeStatus} not in ('pending','bounced')) and (${settlementFlowSql}) is not null)`;

/** Set-based scoped totals, rather than materializing every historic transaction.
 * Mirrors posting.ts settlement rules: explicit money direction wins over
 * legacy voucher types; cancelled and pending/bounced cheques are excluded;
 * refunds reverse settlement. Cancelled invoices do not count. */
export async function loadPartyBalanceMap(
  executor: DbExecutor,
  documentScope: SQL | undefined,
  voucherScope: SQL | undefined,
  partyScope: SQL | undefined,
): Promise<Map<number, PartyBalance>> {
  const isInvoice = sql`((${parties.type} = 'customer' and ${documents.docType} in ('SINV','POS')) or (${parties.type} = 'vendor' and ${documents.docType} = 'PINV'))`;
  const isReturn = sql`((${parties.type} = 'customer' and ${documents.docType} = 'SRET') or (${parties.type} = 'vendor' and ${documents.docType} = 'PRET'))`;
  const [dTotals, vTotals] = await Promise.all([
    executor.select({
      partyId: parties.id,
      invoiced: sql<string>`coalesce(sum(case when ${isInvoice} then ${documents.grandTotal} else 0 end),0)`,
      returned: sql<string>`coalesce(sum(case when ${isReturn} then ${documents.grandTotal} else 0 end),0)`,
    }).from(documents).innerJoin(parties, eq(documents.partyId, parties.id))
      .where(and(documentScope, partyScope, sql`${documents.status} <> 'Cancelled'`, sql`(${isInvoice} or ${isReturn})`))
      .groupBy(parties.id),
    executor.select({
      partyId: parties.id,
      settled: sql<string>`coalesce(sum(case
        when ${parties.type} = 'customer' and (${settlementFlowSql}) = 'in' then ${vouchers.totalCredit}
        when ${parties.type} = 'customer' and (${settlementFlowSql}) = 'out' then -${vouchers.totalDebit}
        when ${parties.type} = 'vendor' and (${settlementFlowSql}) = 'in' then -${vouchers.totalCredit}
        when ${parties.type} = 'vendor' and (${settlementFlowSql}) = 'out' then ${vouchers.totalDebit}
        else 0 end),0)`,
    }).from(vouchers).innerJoin(parties, eq(vouchers.partyId, parties.id))
      .where(and(voucherScope, partyScope, settlementEligibleSql))
      .groupBy(parties.id),
  ]);
  const out = new Map<number, PartyBalance>();
  for (const d of dTotals) {
    const invoiced = num(d.invoiced), returned = num(d.returned);
    out.set(d.partyId, { invoiced, returned, settled: 0, balance: invoiced - returned });
  }
  for (const v of vTotals) {
    const current = out.get(v.partyId) ?? emptyPartyBalance();
    current.settled = num(v.settled);
    current.balance = current.invoiced - current.returned - current.settled;
    out.set(v.partyId, current);
  }
  return out;
}
