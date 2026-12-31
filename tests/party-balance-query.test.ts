import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { and, eq } from "drizzle-orm";
import { documents, parties, vouchers } from "../src/db/schema";
import type { DbExecutor } from "../src/db";
import { loadPartyBalanceMap } from "../src/lib/party-balance-query";
import { settlementAmount, settlementEffect } from "../src/lib/posting";

test("set-based party balances match posting rules, exclude cancelled and remain tenant/branch scoped", async () => {
  const pg = new PGlite();
  try {
    for (const name of ["0000_baseline.sql", "0001_audit_security_company_chart.sql", "0002_scoped_attachments.sql"]) await pg.exec(readFileSync(`drizzle/${name}`, "utf8"));
    await pg.exec(`
      INSERT INTO companies(name) VALUES ('Test A'),('Test B');
      INSERT INTO branches(company_id, code, name) VALUES (1,'B1','Main'),(1,'B2','Other'),(2,'B1','Outside');
      INSERT INTO parties(type,name,company_id,branch_id) VALUES ('customer','Customer',1,1),('vendor','Vendor',1,1),('customer','Other company',2,3);
      INSERT INTO documents(doc_type,doc_no,date,party_id,company_id,branch_id,grand_total,status) VALUES
        ('SINV','S1','2026-12-01',1,1,1,1000,'Posted'),('POS','S2','2026-12-01',1,1,1,50,'Posted'),
        ('SRET','S3','2026-12-02',1,1,1,100,'Posted'),('SINV','S4','2026-12-02',1,1,1,99999,'Cancelled'),
        ('SINV','S5','2026-12-02',1,1,2,99999,'Posted'),('PINV','P1','2026-12-01',2,1,1,2000,'Posted'),
        ('PRET','P2','2026-12-02',2,1,1,300,'Posted'),('SINV','S6','2026-12-02',3,2,3,99999,'Posted');
      INSERT INTO vouchers(voucher_type,voucher_no,date,party_id,company_id,branch_id,total_debit,total_credit,flow,cheque_status,status) VALUES
        ('CRV','V1','2026-12-03',1,1,1,200,200,null,null,'Posted'),
        ('BRV','V2','2026-12-03',1,1,1,100,100,'in','cleared','Posted'),
        ('BRV','V3','2026-12-03',1,1,1,900,900,'in','pending','Posted'),
        ('BRV','V4','2026-12-03',1,1,1,900,900,'in','bounced','Posted'),
        ('CPV','V5','2026-12-03',1,1,1,70,70,'out',null,'Posted'),
        ('JV','V6','2026-12-03',1,1,1,999,999,null,null,'Posted'),
        ('CRV','V7','2026-12-03',1,1,1,999,999,'in',null,'Cancelled'),
        ('CRV','V8','2026-12-03',1,1,2,999,999,'in',null,'Posted'),
        ('CPV','V9','2026-12-03',2,1,1,500,500,null,null,'Posted'),
        ('CRV','V10','2026-12-03',2,1,1,50,50,'in',null,'Posted');
    `);
    const local = drizzle(pg);
    const ds = and(eq(documents.companyId,1),eq(documents.branchId,1));
    const vs = and(eq(vouchers.companyId,1),eq(vouchers.branchId,1));
    const ps = and(eq(parties.companyId,1),eq(parties.branchId,1));
    const timing = performance.now();
    const out = await loadPartyBalanceMap(local as unknown as DbExecutor,ds,vs,ps);
    const elapsed = performance.now()-timing;
    assert.deepEqual(out.get(1), {invoiced:1050,returned:100,settled:230,balance:720});
    assert.deepEqual(out.get(2), {invoiced:2000,returned:300,settled:450,balance:1250});
    assert.equal(out.has(3),false);
    for (const [id,type] of [[1,"customer"],[2,"vendor"]] as const) {
      const rows=await local.select().from(vouchers).where(and(vs,eq(vouchers.partyId,id)));
      assert.equal(out.get(id)!.settled,rows.reduce((n,v)=>n+settlementEffect(v,type)*settlementAmount(v),0));
    }
    // 20k historic documents should yield one aggregated record, not 20k rows in Node.
    await pg.exec(`INSERT INTO documents(doc_type,doc_no,date,party_id,company_id,branch_id,grand_total) SELECT 'SINV','LOAD-'||g,'2026-12-04',1,1,1,1 FROM generate_series(1,20000) g`);
    const start = performance.now();
    const grouped = await loadPartyBalanceMap(local as unknown as DbExecutor,ds,vs,and(ps,eq(parties.id,1)));
    const groupMs = performance.now()-start;
    assert.equal(grouped.size,1);
    assert.equal(grouped.get(1)?.balance,20720);
    const rawCount = await pg.query<{count:number}>("SELECT count(*)::int AS count FROM documents WHERE party_id=1 AND company_id=1 AND branch_id=1");
    assert.equal(rawCount.rows[0].count,20004);
    console.log(`PGlite baseline: ${elapsed.toFixed(1)}ms; 20,004-document scoped aggregation: ${groupMs.toFixed(1)}ms (1 party summary).`);
  } finally { await pg.close(); }
});
