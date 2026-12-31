import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { importReferences } from "@/db/schema";
import type { DbExecutor } from "@/db";
import { NextResponse } from "next/server";

export type ImportPosting = {companyId:number; branchId:number; entity:string; externalRef:string; fingerprint:string; sourceNo?:string; userId:number};
const context = new AsyncLocalStorage<ImportPosting>();
export const runImportPosting = <T>(value:ImportPosting, callback:()=>T):T => context.run(value,callback);
export const getImportPosting = () => context.getStore();
export const importFingerprint = (payload:unknown) => createHash("sha256").update(JSON.stringify(payload)).digest("hex");
export class ImportPostingError extends Error {
  constructor(message:string, public duplicate:boolean, public localNo:string|null = null) {super(message);}
}
export function importPostingErrorResponse(e:unknown) {
  if (!(e instanceof ImportPostingError)) return null;
  return NextResponse.json({error:e.message, duplicate:e.duplicate, localNo:e.localNo},{status:409});
}
/** Authenticated import context is server-only. A claim and the resulting journal/stock changes commit together. */
export async function claimImportPosting(tx:DbExecutor, entity:string, scope:{companyId:number;branchId:number}, userId:number):Promise<number|null> {
  const c=context.getStore();
  if(!c)return null;
  if(c.entity!==entity||c.companyId!==scope.companyId||c.branchId!==scope.branchId||c.userId!==userId) throw new ImportPostingError("Import scope mismatch",false);
  const values={companyId:c.companyId,branchId:c.branchId,entity:c.entity,externalRef:c.externalRef,fingerprint:c.fingerprint,sourceNo:c.sourceNo??null,userId:c.userId};
  const inserted=await tx.insert(importReferences).values(values).onConflictDoNothing({target:[importReferences.companyId,importReferences.branchId,importReferences.entity,importReferences.externalRef]}).returning({id:importReferences.id});
  if(inserted[0])return inserted[0].id;
  const found=(await tx.select().from(importReferences).where(and(eq(importReferences.companyId,c.companyId),eq(importReferences.branchId,c.branchId),eq(importReferences.entity,c.entity),eq(importReferences.externalRef,c.externalRef))).limit(1))[0];
  if(found?.fingerprint===c.fingerprint&&found.localNo)throw new ImportPostingError("Already imported",true,found.localNo);
  throw new ImportPostingError("External reference already exists with different data. Use the original reference only for the identical transaction.",false,found?.localNo??null);
}
export async function completeImportPosting(tx:DbExecutor,id:number|null,localNo:string) {
  if(id!==null) await tx.update(importReferences).set({localNo}).where(eq(importReferences.id,id));
}
