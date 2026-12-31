import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { csvRows, financialGroups, importRows, importDecimal, validateImportDate, splitImportBatches } from "../src/lib/bulk-import";
import { claimImportPosting, completeImportPosting, importFingerprint, runImportPosting, ImportPostingError } from "../src/lib/import-posting";
import type { DbExecutor } from "../src/db";

test("CSV handles BOM/quotes/commas and refuses malformed rows, duplicate headers and invalid dates",()=>{
  const c=importRows('\uFEFF'+csvRows([["externalRef","notes","exampleRow"],["A",'One, "two"\nthree',""],["X","example","EXAMPLE"]]));
  assert.equal(c.get(c.rows[0],"notes"),'One, "two"\nthree');
  assert.throws(()=>importRows("a,a\n1,2"),/unique/);
  assert.throws(()=>importRows('a,b\n1,"invalid'),/Unclosed/);
  assert.throws(()=>importRows("a,b\n1,2,3"),/columns/);
  assert.throws(()=>validateImportDate("2026-02-30"));
  assert.throws(()=>importDecimal("not a number","rate"));
  assert.equal(importDecimal("25.50","amount"),25.5);
});

test("financial grouping requires stable refs; chunks never split a voucher or combine same-day invoices",()=>{
  const lines=[["externalRef","date","partyName","accountCode","debit","credit"]];
  for(let i=1;i<=51;i++) {
    lines.push(["V"+i,"2026-01-01","Demo","1001","1","0"],["V"+i,"2026-01-01","Demo","4000","0","1"]);
  }
  const csv=csvRows(lines), batches=splitImportBatches(csv,"voucher");
  assert.equal(batches.length,3);
  for(const b of batches)for(const group of financialGroups(importRows(b),"voucher").values())assert.equal(group.length,2);
  assert.throws(()=>financialGroups(importRows("date,partyName\n2026-01-01,Demo"),"sinv"),/externalRef/);
  assert.throws(()=>financialGroups(importRows("externalRef,amount\nR1,100\nR1,101"),"receipt"),/exactly one/);
});

test("idempotency claim is transactional, retry safe and rejects changed data with same reference",async()=>{
  const pg=new PGlite();
  try {
    const j=JSON.parse(readFileSync("drizzle/meta/_journal.json","utf8")).entries;
    for(const e of j)await pg.exec(readFileSync("drizzle/"+e.tag+".sql","utf8"));
    await pg.exec("INSERT INTO companies(name) VALUES('Import test'); INSERT INTO branches(company_id,code,name) VALUES(1,'HO','Head Office'); INSERT INTO users(username,password_hash,full_name,company_id,branch_id) VALUES('import-test','dummy','Import tester',1,1)");
    const db=drizzle(pg),scope={companyId:1,branchId:1},ctx={...scope,entity:"voucher",externalRef:"LOCAL-1",fingerprint:importFingerprint({debit:23}),sourceNo:"JV-2026-01-0001",userId:1};
    await assert.rejects(()=>runImportPosting(ctx,()=>db.transaction(async tx=>{await claimImportPosting(tx as unknown as DbExecutor,"voucher",scope,1);throw Error("posting failed");})),/posting failed/);
    assert.equal((await pg.query<{n:number}>("SELECT count(*)::int AS n FROM import_references")).rows[0].n,0);
    await runImportPosting(ctx,()=>db.transaction(async tx=>{
      const id=await claimImportPosting(tx as unknown as DbExecutor,"voucher",scope,1);assert.ok(id);
      await completeImportPosting(tx as unknown as DbExecutor,id,"JV-2026-01-0002");
    }));
    await assert.rejects(()=>runImportPosting(ctx,()=>db.transaction(tx=>claimImportPosting(tx as unknown as DbExecutor,"voucher",scope,1))),e=>e instanceof ImportPostingError&&e.duplicate&&e.localNo==="JV-2026-01-0002");
    await assert.rejects(()=>runImportPosting({...ctx,fingerprint:importFingerprint({debit:77})},()=>db.transaction(tx=>claimImportPosting(tx as unknown as DbExecutor,"voucher",scope,1))),e=>e instanceof ImportPostingError&&!e.duplicate);
    assert.equal((await pg.query<{n:number}>("SELECT count(*)::int AS n FROM import_references")).rows[0].n,1);
  } finally { await pg.close(); }
});
