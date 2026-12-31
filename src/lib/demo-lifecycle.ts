import { db, getCurrentTenantSlug, isDbExecutorBound, runDbExecutorContext, type DbExecutor } from "@/db";
import { NextResponse } from "next/server";
import { eq, sql } from "drizzle-orm";
import * as s from "@/db/schema";
import { verifyLoginPassword, type SessionUser } from "@/lib/auth";

export const DEMO_LOCK = "erp-demo-lifecycle";
export const DEMO_CONFIRMATION = (slug:string)=>"RESET DEMO "+slug;
export type DemoMode = "demo"|"live"|"unmanaged";
export class DemoResetError extends Error { constructor(message:string,readonly status=400){super(message);} }

/** Absence of a marker means legacy or unmanaged business data, never eligible. */
export async function lifecycleState(executor:DbExecutor=db) {
  try {return (await executor.select().from(s.tenantLifecycle).where(eq(s.tenantLifecycle.id,1)).limit(1))[0]??null;}
  catch(e){
    // Older live installations can still be read; the reset endpoint always fails closed.
    const cause=(e as {cause?:{code?:string};code?:string})?.cause;
    if(cause?.code==="42P01"||(e as {code?:string})?.code==="42P01")return null;
    throw e;
  }
}
export async function tenantDemoMode(slug=getCurrentTenantSlug(),executor:DbExecutor=db):Promise<DemoMode> {
  const row=await lifecycleState(executor);
  if (!row) return "unmanaged";
  if (row.tenantSlug!==slug) throw new DemoResetError("Tenant database identity mismatch",409);
  return row.mode as DemoMode;
}

/** Existing requests that began in demo mode drain before the exclusive reset.
 * New mutations arriving while resetting observe the changed lifecycle after lock acquisition
 * and must retry with a fresh session. Nested handlers share the transaction.
 */
export async function guardDemoMutation(slug:string,callback:()=>Promise<Response>):Promise<Response> {
  if(isDbExecutorBound())return callback();
  const mode=await tenantDemoMode(slug);
  if(mode!=="demo")return callback();
  return db.transaction(async tx=>{
    await tx.execute(sql`select pg_advisory_xact_lock_shared(hashtext(${DEMO_LOCK}))`);
    if(await tenantDemoMode(slug,tx)!=="demo")return NextResponse.json({error:"Demo mode has ended. Sign in again before entering live data."},{status:409});
    return runDbExecutorContext(tx,callback);
  });
}

export type DemoCounts={documents:number;vouchers:number;items:number;parties:number;salesmen:number;attachments:number;stockMoves:number;paymentPromises:number;recoveries:number;imports:number};
export async function demoCounts(tx:DbExecutor=db):Promise<DemoCounts>{
  const result=await tx.execute(sql`SELECT
    (SELECT count(*)::int FROM documents) AS documents,
    (SELECT count(*)::int FROM vouchers) AS vouchers,
    (SELECT count(*)::int FROM items) AS items,
    (SELECT count(*)::int FROM parties) AS parties,
    (SELECT count(*)::int FROM salesmen) AS salesmen,
    (SELECT count(*)::int FROM attachments) AS attachments,
    (SELECT count(*)::int FROM stock_ledger) AS "stockMoves",
    (SELECT count(*)::int FROM payment_promises) AS "paymentPromises",
    (SELECT count(*)::int FROM recovery_entries) AS recoveries,
    (SELECT count(*)::int FROM import_references) AS imports`);
  return result.rows[0] as DemoCounts;
}
export type CleanupObject={id:string;storageKey:string;storageBackend:string};
type ResetRequest={slug:string;user:SessionUser;password:string;confirmation:string;backupAcknowledged:boolean};
export function canActivateDemo(mode:DemoMode,user:Pick<SessionUser,"role">){return mode==="demo"&&user.role==="admin";}

/** One way, whole-demo-tenant only. No CASCADE, no drop, no user/permission or chart deletion.
 * All operational tables and financial sequences clear in a single PostgreSQL transaction,
 * account opening and prior-year balances become zero, and all old sessions are revoked.
 */
export async function activateTenantFromDemo(input:ResetRequest,executor:DbExecutor=db) {
  if(input.user.role!=="admin"||input.user.tenant!==input.slug)throw new DemoResetError("Only the tenant administrator can activate.",403);
  if(input.confirmation!==DEMO_CONFIRMATION(input.slug)||!input.backupAcknowledged)throw new DemoResetError("Backup acknowledgement and exact tenant confirmation are required.");
  return executor.transaction(async tx=>{
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${DEMO_LOCK}))`);
    const row=(await tx.select().from(s.tenantLifecycle).where(eq(s.tenantLifecycle.id,1)).for("update").limit(1))[0];
    if(!row||row.mode!=="demo"||row.tenantSlug!==input.slug)throw new DemoResetError("Reset unavailable: this database is not a newly enrolled demo tenant or is already live.",409);
    const actor=(await tx.select({id:s.users.id,username:s.users.username,role:s.users.role,active:s.users.active,passwordHash:s.users.passwordHash}).from(s.users).where(eq(s.users.id,input.user.id)).for("update").limit(1))[0];
    if(!actor||actor.role!=="admin"||!actor.active||!(await verifyLoginPassword(input.password,actor.passwordHash)))throw new DemoResetError("Administrator password verification failed.",403);
    const before=await demoCounts(tx);
    const objects:CleanupObject[]=await tx.select({id:s.attachments.id,storageKey:s.attachments.storageKey,storageBackend:s.attachments.storageBackend}).from(s.attachments);
    // No CASCADE: unexpected FK from a future table stops reset and rolls everything back.
    await tx.execute(sql.raw(`TRUNCATE TABLE import_references, fbr_logs, recovery_entries, recovery_sheets, recovery_schedules, payment_promises, incentives, stock_ledger, item_rate_history, voucher_lines, vouchers, document_lines, documents, party_sites, items, parties, salesmen, brands, categories, colors, sizes, designs, attachments, sequences CONTINUE IDENTITY`));
    await tx.update(s.accounts).set({openingDebit:"0",openingCredit:"0",prevYearDebit:"0",prevYearCredit:"0",updatedAt:new Date()});
    await tx.update(s.accounts).set({name:"Bank Account"}).where(sql`${s.accounts.code}='1002' AND ${s.accounts.name}='Bank - Meezan A/C'`);
    // Keep master identity and customer-specific settings; strip only known sample contacts.
    const cleanupSql=`UPDATE companies SET address=CASE WHEN address='Main G.T. Road, Gujranwala, Pakistan' THEN NULL ELSE address END,phone=CASE WHEN phone='055-1234567' THEN NULL ELSE phone END,email=CASE WHEN email='info@alnoorsanitry.pk' THEN NULL ELSE email END,ntn=CASE WHEN ntn='1234567-8' THEN NULL ELSE ntn END,strn=CASE WHEN strn='3277876123456' THEN NULL ELSE strn END,documents=NULL,updated_at=now();
      UPDATE branches SET address=CASE WHEN address='Main G.T. Road, Gujranwala, Pakistan' THEN NULL ELSE address END,phone=CASE WHEN phone='055-1234567' THEN NULL ELSE phone END,updated_at=now();
      UPDATE warehouses SET name=CASE WHEN code='WH-01' AND name='Main Godown - Gujranwala' THEN 'Main Warehouse' ELSE name END,address=CASE WHEN address IN ('G.T. Road Godown #4','Main Showroom Basement') THEN NULL ELSE address END,updated_at=now();
      UPDATE letterheads AS l SET header_text=CASE WHEN l.header_text LIKE 'AWAMI ERP%' THEN c.name ELSE l.header_text END,header_image=NULL,footer_image=NULL FROM companies c WHERE c.id=l.company_id;
      UPDATE users SET picture=NULL;
      UPDATE fbr_settings AS f SET business_name=c.name,ntn=c.ntn,strn=c.strn,address=c.address,auto_sync=false,is_active=false,api_token=NULL,environment='sandbox',updated_at=now() FROM companies c WHERE c.id=f.company_id;
      UPDATE fbr_settings SET auto_sync=false,is_active=false,api_token=NULL,environment='sandbox',updated_at=now();
      DELETE FROM audit_log WHERE table_name IS NULL OR table_name NOT IN ('users','permissions','tenant_lifecycle');`;
    for(const statement of cleanupSql.split(';').map(x=>x.trim()).filter(Boolean))await tx.execute(sql.raw(statement));
    // Essential Walk-in customer for POS, one per active company head office; zero balances, no fake contact details.
    const heads=await tx.select({companyId:s.branches.companyId,branchId:s.branches.id}).from(s.branches).where(sql`${s.branches.isHeadOffice}=true AND ${s.branches.active}=true`);
    for(const h of heads)await tx.insert(s.parties).values({type:"customer",name:"Walk-in Customer",companyId:h.companyId,branchId:h.branchId,openingBalance:"0",creditLimit:"0"});
    await tx.delete(s.authSessions);
    await tx.delete(s.authLoginAttempts);
    const activatedAt=new Date();
    await tx.update(s.tenantLifecycle).set({mode:"live",activatedAt,activatedBy:actor.id,activationSummary:{removed:before,pendingObjects:objects}}).where(eq(s.tenantLifecycle.id,1));
    await tx.insert(s.auditLog).values({userId:actor.id,username:actor.username,action:"activate-live",tableName:"tenant_lifecycle",recordId:"1",payload:{removed:before,tenant:input.slug,activatedAt:activatedAt.toISOString()}});
    return {removed:before,objects,activatedAt};
  });
}
