import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { runTenantContext, type DbExecutor } from "../src/db";
import { provisionTenant } from "../src/lib/seed";
import { activateTenantFromDemo, demoCounts, tenantDemoMode, DemoResetError } from "../src/lib/demo-lifecycle";
import { verifyLoginPassword } from "../src/lib/auth";

async function migrate(pg:PGlite){
  const journal=JSON.parse(readFileSync("drizzle/meta/_journal.json","utf8")).entries;
  for(const e of journal) await pg.exec(readFileSync("drizzle/"+e.tag+".sql","utf8"));
}

test("full fresh demo provision, reject unsafe activation, preserve basic data, reset operational postings once only",async()=>{
  process.env.SEED_DEMO_DATA="true";
  process.env.SEED_DEMO_TENANTS="qa-demo";
  process.env["TENANT_QA_DEMO_SEED_ADMIN_PASSWORD"]="QA-demo-only-admin-123";
  process.env["TENANT_QA_DEMO_SEED_CASHIER_PASSWORD"]="QA-demo-only-cashier-456";
  process.env["TENANT_QA_DEMO_NAME"]="QA Demo Company";
  const pg=new PGlite();try{
    await migrate(pg);const executor=drizzle(pg) as unknown as DbExecutor;
    await runTenantContext("qa-demo",async()=>{
      assert.equal(await provisionTenant(true,executor),true);
      assert.equal(await tenantDemoMode("qa-demo",executor),"demo");
      const before=await demoCounts(executor);
      assert.ok(before.documents>10 && before.items>0 && before.vouchers>10);
      const usersBefore=(await pg.query<{id:number;username:string;password_hash:string}>("SELECT id,username,password_hash FROM users ORDER BY id")).rows;
      const ids=await pg.query<{n:number}>("SELECT count(*)::int n FROM accounts");
      const permissions=await pg.query<{n:number}>("SELECT count(*)::int n FROM permissions");
      const actor={id:usersBefore.find(u=>u.username==="admin")!.id,username:"admin",fullName:"Administrator",role:"admin",tenant:"qa-demo"};
      const input={slug:"qa-demo",user:actor,password:"QA-demo-only-admin-123",confirmation:"RESET DEMO qa-demo",backupAcknowledged:true};
      await assert.rejects(()=>activateTenantFromDemo({...input,backupAcknowledged:false},executor),/Backup/);
      await assert.rejects(()=>activateTenantFromDemo({...input,confirmation:"RESET DEMO other"},executor),/confirmation/);
      await assert.rejects(()=>activateTenantFromDemo({...input,user:{...actor,role:"cashier"}},executor),e=>e instanceof DemoResetError&&e.status===403);
      await assert.rejects(()=>activateTenantFromDemo({...input,password:"wrong password"},executor),/verification failed/);
      await assert.rejects(()=>activateTenantFromDemo({...input,slug:"other",user:{...actor,tenant:"other"},confirmation:"RESET DEMO other"},executor),/not a newly enrolled demo/);
      assert.deepEqual(await demoCounts(executor),before);
      // Unexpected future dependencies must fail closed: no partial cleanup.
      await pg.exec("CREATE TABLE demo_fk_guard(id integer REFERENCES documents(id));");
      await assert.rejects(()=>activateTenantFromDemo(input,executor));
      assert.deepEqual(await demoCounts(executor),before);
      assert.equal(await tenantDemoMode("qa-demo",executor),"demo");
      await pg.exec("DROP TABLE demo_fk_guard");
      const result=await activateTenantFromDemo(input,executor);
      assert.deepEqual(result.removed,before);
      assert.equal(await tenantDemoMode("qa-demo",executor),"live");
      const after=await demoCounts(executor);
      assert.deepEqual(after,{documents:0,vouchers:0,items:0,parties:1,salesmen:0,attachments:0,stockMoves:0,paymentPromises:0,recoveries:0,imports:0});
      assert.deepEqual((await pg.query("SELECT id,username,password_hash FROM users ORDER BY id")).rows,usersBefore);
      assert.ok(await verifyLoginPassword(input.password,usersBefore.find(u=>u.username==="admin")!.password_hash));
      assert.equal((await pg.query<{n:number}>("SELECT count(*)::int n FROM accounts")).rows[0].n,ids.rows[0].n);
      assert.equal((await pg.query<{n:number}>("SELECT count(*)::int n FROM permissions")).rows[0].n,permissions.rows[0].n);
      assert.equal((await pg.query<{n:number}>("SELECT count(*)::int n FROM accounts WHERE opening_debit<>0 OR opening_credit<>0 OR prev_year_debit<>0 OR prev_year_credit<>0")).rows[0].n,0);
      assert.equal((await pg.query<{n:number}>("SELECT count(*)::int n FROM sequences")).rows[0].n,0);
      assert.equal((await pg.query<{n:number}>("SELECT count(*)::int n FROM fbr_settings WHERE auto_sync OR is_active OR api_token IS NOT NULL")).rows[0].n,0);
      assert.equal((await pg.query<{n:number}>("SELECT count(*)::int n FROM audit_log WHERE action='activate-live'")).rows[0].n,1);
      assert.equal(await provisionTenant(true,executor),false);
      await assert.rejects(()=>activateTenantFromDemo(input,executor),/already live/);
      assert.equal((await demoCounts(executor)).documents,0);
    });
  }finally{await pg.close();}
});

test("legacy tenant without lifecycle marker is never eligible for destructive activation",async()=>{
  const pg=new PGlite();try{
    await migrate(pg);const executor=drizzle(pg) as unknown as DbExecutor;
    await pg.exec("INSERT INTO companies(name) VALUES('Existing customer'); INSERT INTO users(username,password_hash,full_name,role,company_id) VALUES('admin','legacy','Admin','admin',1)");
    await runTenantContext("legacy",async()=>{
      assert.equal(await tenantDemoMode("legacy",executor),"unmanaged");
      await assert.rejects(()=>activateTenantFromDemo({slug:"legacy",user:{id:1,username:"admin",fullName:"Admin",role:"admin",tenant:"legacy"},password:"legacy password",confirmation:"RESET DEMO legacy",backupAcknowledged:true},executor),/not a newly enrolled demo/);
      assert.equal((await pg.query<{n:number}>("SELECT count(*)::int n FROM companies")).rows[0].n,1);
    });
  }finally{await pg.close();}
});
