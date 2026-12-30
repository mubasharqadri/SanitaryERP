import { db } from "@/db";
import { accounts, items, parties, warehouses, salesmen } from "@/db/schema";
import { and, eq, inArray, or, isNull, sql } from "drizzle-orm";
export type WriteScope={ companyId:number; branchId:number };
export async function validateReferences(scope:WriteScope, input:{accountIds?:unknown[];itemIds?:unknown[];partyIds?:unknown[];warehouseIds?:unknown[];salesmanIds?:unknown[]}) {
 const group=[["account",input.accountIds,accounts],["item",input.itemIds,items],["party",input.partyIds,parties],["warehouse",input.warehouseIds,warehouses],["salesman",input.salesmanIds,salesmen]] as const;
 for(const [label,raw,table] of group){
   const vals=(raw??[]).filter(x=>x!==undefined&&x!==null&&x!=="");
   if(vals.some(x=>!Number.isSafeInteger(Number(x))||Number(x)<=0)) throw new Error("Invalid "+label+" reference");
   const ids=[...new Set(vals.map(Number))];if(!ids.length)continue;
   const branch=label==="warehouse"?eq(table.branchId,scope.branchId):or(eq(table.branchId,scope.branchId),isNull(table.branchId),sql`${table.branchId} in (select id from branches where company_id=${scope.companyId} and is_head_office=true)`);
   const result=await db.select({id:table.id}).from(table).where(and(eq(table.companyId,scope.companyId),inArray(table.id,ids),branch,eq(table.active,true)));
   if(result.length!==ids.length) throw new Error("Selected "+label+" is unavailable in this company/branch");
 }
}
