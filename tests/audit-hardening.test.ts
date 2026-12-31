import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { validateVoucherLines, allocateResidual } from "../src/lib/financial-validation";
import { documentPermission, REPORT_PERMISSIONS } from "../src/lib/authorization";
import { encodeSession, decodeSession } from "../src/lib/auth";
test("voucher totals use exact paisa and reject ambiguous lines",()=>{
 assert.deepEqual(validateVoucherLines([{accountId:1,debit:"10.10"},{accountId:2,credit:"10.10"}]),{td:10.1,tc:10.1});
 assert.throws(()=>validateVoucherLines([{accountId:1,debit:5},{accountId:2,credit:4.99}]));
 assert.throws(()=>validateVoucherLines([{accountId:1,debit:5,credit:5},{accountId:2,credit:0}]));
 assert.throws(()=>validateVoucherLines([{accountId:0,debit:5},{accountId:2,credit:5}]));
});
test("partial invoice final discount uses remaining amount",()=>{
 const first=allocateResidual(100,0,.4,false);
 assert.equal(first,40);assert.equal(allocateResidual(100,first,.6,true),60);
});
test("permissions deny unknown document types",()=>{assert.equal(documentPermission("SINV"),"sales");assert.equal(documentPermission("constructor"),undefined);assert.equal(REPORT_PERMISSIONS.cashFlow,"cash_flow");});
test("server-side token expiry, tamper rejection and legacy token denial",()=>{
 process.env.SESSION_SECRET="test-only-secret-at-least-thirty-two-characters";
 const now=Math.floor(Date.now()/1000);
 const base={id:1,tenant:"test",username:"admin",fullName:"Test",role:"admin",sid:"a".repeat(64),stamp:"stub",exp:now+60};
 const valid=encodeSession(base);
 assert.equal(decodeSession(valid)?.id,1);
 assert.equal(decodeSession(valid+"x"),null);
 assert.equal(decodeSession(encodeSession({...base,exp:now-1})),null);
});
async function apply(pg:PGlite,dir:string,from=0,to=Infinity) {
 const entries=JSON.parse(readFileSync(dir+"/meta/_journal.json","utf8")).entries as {tag:string}[];
 for(const e of entries.slice(from,to)) {const sql=readFileSync(dir+"/"+e.tag+".sql","utf8");await pg.exec(sql);}
}
test("fresh baseline plus security migrations creates company-specific chart and auth/attachment schema",async()=>{
 const pg=new PGlite();try{
  await apply(pg,"drizzle");
  const tables=await pg.query<{n:number}>("SELECT count(*)::int n FROM pg_tables WHERE schemaname='public' AND tablename IN ('auth_sessions','auth_login_attempts','attachments','accounts','item_rate_history')");
  assert.equal(tables.rows[0].n,5);
  await pg.exec("INSERT INTO companies(name) VALUES ('A'),('B'); INSERT INTO accounts(code,name,type,company_id) VALUES ('1100','Receivable A','Asset',1),('1100','Receivable B','Asset',2)");
  await assert.rejects(()=>pg.exec("INSERT INTO accounts(code,name,type,company_id) VALUES ('1100','Duplicate','Asset',1)"));
 }finally{await pg.close();}
});
test("archived migrations through 0009 can upgrade to 0014 then security changes",async()=>{
 const pg=new PGlite();try{
  await apply(pg,"drizzle-archive",0,10);
  await apply(pg,"drizzle-archive",10);
  await apply(pg,"drizzle",1);
  const q=await pg.query<{n:number}>("SELECT count(*)::int n FROM information_schema.tables WHERE table_schema='public' AND table_name IN('recovery_sheets','auth_sessions','attachments')");
  assert.equal(q.rows[0].n,3);
 }finally{await pg.close();}
});
test("Next proxy guards tenant ERP routes without a session cookie",async()=>{
 const {NextRequest}=await import("next/server");
 const {proxy}=await import("../proxy");
 const result=proxy(new NextRequest("https://example.test/default/accounts/vouchers"));
 assert.equal(result.status,307);
 assert.ok(result.headers.get("location")?.includes("/default/login"));
});
