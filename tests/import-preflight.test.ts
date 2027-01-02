import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { DbExecutor } from "../src/db";
import { csvRows, decodeImportFile, importRows, inspectImportRows, importDecimal, importOpeningStock } from "../src/lib/bulk-import";
import { prepareImport, mergeBatchOutcomes, reportSafeCell } from "../src/lib/import-preflight";
import { isLookupImportEntity, LOOKUP_IMPORT_TEMPLATES, parseLookupImport } from "../src/lib/lookup-import";
import { insertLookupImport } from "../src/lib/lookup-import-db";

test("Excel TSV called CSV supports correctly escaped inch marks, semicolon, BOM and Unicode", async () => {
  const text = 'exampleRow\tname\tnameUrdu\tactive\tsortOrder\r\nEXAMPLE\tSample\tنمونہ\tTRUE\t10\r\n\t"Top 24"""\t"Top 24"""\ttrue\t48\r\n\t"32"""\t۳۲ انچ\ttrue\t66\r\n\tGalaxy\tگلیکسی\ttrue\t1';
  const p = prepareImport(text,"categories");
  assert.equal(p.input.delimiter, "\t");
  assert.equal(p.input.rows.length, 3);
  assert.equal(p.input.examples.length, 1);
  assert.equal(p.input.get(p.input.rows[0],"name"),'Top 24"');
  assert.equal(p.input.get(p.input.rows[1],"name"),'32"');
  assert.equal(p.input.get(p.input.rows[1],"nameUrdu"),"۳۲ انچ");
  assert.equal(p.plan.failures.size, 0);
  assert.deepEqual(importRows(p.plan.batches[0].csv).rows.map(r=>r.cells),p.input.rows.map(r=>r.cells));
  const utf16 = new Blob([Buffer.from("\uFEFF"+text,"utf16le")]);
  assert.equal(await decodeImportFile(utf16),text);
  assert.equal(await decodeImportFile(new Blob(["\uFEFF"+text])),text);
  await assert.rejects(()=>decodeImportFile(new Blob([new Uint8Array([255,127,254])])),/encoding/);
  const semi = prepareImport("sep=;\r\nname;nameUrdu;active;sortOrder\r\n\"A;B\";اردو;yes;4","brands");
  assert.equal(semi.input.get(semi.input.rows[0],"name"),"A;B");
  assert.equal(semi.input.rows[0].rowNo,3);
});

test("all six masters report each source row, preserve quotes, ignore template rows, isolate malformed records", async () => {
  const text = 'exampleRow\tname\tnameUrdu\tactive\tsortOrder\r\nEXAMPLE\tSample\t\ttrue\t1\r\n\t"26""x14"""\tاردو\ttrue\t2\r\n\tBad"quote\t\ttrue\t3\r\n\tTooFew\t\ttrue\r\n\tBlue\t\ttrue\t4\r\n\r\n\t blue \t\ttrue\t5\r\n\tBad status\t\tmaybe\t6';
  for (const entity of Object.keys(LOOKUP_IMPORT_TEMPLATES)) {
    const p = prepareImport(text,entity);
    assert.deepEqual([...p.plan.failures.keys()],[4,5,9]);
    assert.equal(p.outcomes[2].status,"example");
    assert.match(p.outcomes[4].message,/Line 4, column 2/);
    assert.match(p.outcomes[5].message,/expected 5/);
    assert.match(p.outcomes[8].message,/source row 6/);
    assert.deepEqual(p.plan.batches[0].originalRows,[3,6,8]);
    assert.equal(importRows(p.plan.batches[0].csv).rows[0].cells[1],'26"x14"');
  }
  const ambiguous=inspectImportRows('name,active\nGood,true\n"unclosed\nother,true');
  assert.equal(ambiguous.rows[1].rowNo,3);
  assert.equal(ambiguous.rows[1].endRow,4);
  assert.match(ambiguous.rows[1].error!,/Unclosed/);
});

test("source line numbers survive blank lines, multiline quoted values and multiple batches",()=>{
  const lines=[["exampleRow","name","nameUrdu","active","sortOrder"],["EXAMPLE","Sample","","true","0"]];
  for(let i=0;i<205;i++)lines.push(["","Name "+i,"","true",String(i)]);
  let text=csvRows(lines).replace("Name 20,,true,20","Name 20,,true,20\n\n");
  const prepared=prepareImport(text,"categories");
  assert.deepEqual(prepared.plan.batches.map(b=>b.originalRows.length),[100,100,5]);
  const second=prepared.plan.batches[1];
  assert.equal(second.sourceByRow[2],105);
  const end=mergeBatchOutcomes(prepared.outcomes,second,[{rowNos:[2],status:"imported",localNo:"75"}, {rowNos:[3],status:"duplicate",message:"Existing master preserved"}]);
  assert.equal(end[105].status,"imported");
  assert.equal(end[106].status,"duplicate");
  assert.equal(end[107].status,"unknown");
  const multi=prepareImport('externalRef,date,accountCode,debit,credit,narration\nV1,2027-01-01,1001,10,0,"A\nB"\nV1,2027-01-01,4000,0,10,"A\nB"\n\nV2,2027-01-01,1001,20,0,z\nV2,2027-01-01,4000,0,20,z',"voucher");
  assert.deepEqual(multi.plan.batches[0].originalRows,[2,4,7,8]);
  assert.deepEqual(Object.values(multi.plan.batches[0].sourceByRow),[2,4,7,8]);
});

test("financial preflight never allows partial posting; isolates a known invalid transaction",()=>{
  const base="externalRef,date,accountCode,debit,credit\nA,2027-01-01,1001,10,0\nA,2027-01-01,4000,0,10\n";
  const malformed=prepareImport(base+'B,2027-01-01,1001,10\nB,2027-01-01,4000,0,10',"voucher");
  assert.equal(malformed.plan.financialBlocked,true);
  assert.equal(malformed.plan.batches.length,0);
  assert.equal(malformed.outcomes[2].status,"blocked");
  assert.equal(malformed.outcomes[4].status,"failed");
  const noRef=prepareImport(base+",2027-01-01,1001,2,0","voucher");
  assert.equal(noRef.plan.financialBlocked,true);
  const unbalanced=prepareImport(base+"B,2027-01-01,1001,2,0\nB,2027-01-01,4000,0,1","voucher");
  assert.deepEqual(unbalanced.plan.batches[0].originalRows,[2,3]);
  assert.match(unbalanced.outcomes[4].message,/match exactly/);
  assert.equal(unbalanced.outcomes[5].status,"failed");
  const receipt=prepareImport("externalRef,date,partyName,amount\nA,2027-01-01,P,10\nB,2027-01-01,P,12\nB,2027-01-01,P,13","receipt");
  assert.deepEqual(receipt.plan.batches[0].originalRows,[2]);
  assert.equal(receipt.outcomes[3].status,"failed");
  assert.equal(receipt.outcomes[4].status,"failed");
});

test("wrong templates and unsafe cell values get actionable validation",()=>{
  assert.throws(()=>prepareImport("name,nameUrdu,active\nA,,true","item"),/Unexpected column|Missing required/);
  assert.throws(()=>prepareImport("name,NAME\nA,B","brands"),/unique|repeated/);
  const p=prepareImport("code,name,costPrice,active\nA,Good,10,yes\nB,Wrong,abc,true\nC,Wrong,10,maybe","item");
  assert.deepEqual(p.plan.batches[0].originalRows,[2]);
  assert.match(p.outcomes[3].message,/costPrice/);
  assert.match(p.outcomes[4].message,/active/);
  assert.equal(reportSafeCell("  =1+1"),"'  =1+1");
  assert.equal(reportSafeCell('Top 24"'),'Top 24"');
});

test("tolerant direct API parser feeds all six DB lookup importers; valid rows insert, retry is safe and invalid is reported", async()=>{
  const pg=new PGlite();
  try {
    const j=JSON.parse(readFileSync("drizzle/meta/_journal.json","utf8")).entries;
    for(const e of j)await pg.exec(readFileSync("drizzle/"+e.tag+".sql","utf8"));
    await pg.exec("INSERT INTO companies(name) VALUES('QA')");
    const db=drizzle(pg);
    const inspection=inspectImportRows('exampleRow\tname\tnameUrdu\tactive\tsortOrder\nEXAMPLE\tSample\t\ttrue\t1\n\t"Top 24"""\t۲۴\ttrue\t1\n\tBroken\t\ttrue\n\t"32"""\t۳۲\ttrue\t2\n\t"32"""\t\tfalse\t3');
    for(const entity of Object.keys(LOOKUP_IMPORT_TEMPLATES)){
      assert.ok(isLookupImportEntity(entity));
      const rows=parseLookupImport(inspection);
      const result=await db.transaction(tx=>insertLookupImport(tx as unknown as DbExecutor,entity,1,rows));
      assert.deepEqual([result.imported,result.duplicate,result.failed],[2,1,1]);
      assert.deepEqual(result.results.map(r=>[r.sourceNo,r.status]),[["3","imported"],["4","failed"],["5","imported"],["6","duplicate"]]);
      const retry=await db.transaction(tx=>insertLookupImport(tx as unknown as DbExecutor,entity,1,rows));
      assert.deepEqual([retry.imported,retry.duplicate,retry.failed],[0,3,1]);
    }
  } finally { await pg.close(); }
});

test("database error feedback describes conflicts without exposing raw SQL or parameters",async()=>{
  const {masterImportError}=await import("../src/lib/import-errors");
  assert.match(masterImportError({cause:{code:"23505"},message:"Failed query: INSERT INTO private params: secret"},"account"),/unique code/);
  assert.doesNotMatch(masterImportError({message:"Failed query: INSERT INTO private params: secret"},"item"),/secret|INSERT INTO/);
});


test("signed item opening stock passes preview and keeps other fields nonnegative", () => {
  const p = prepareImport("code,name,warehouseCode,openingStock,costPrice,salePrice,reorderLevel\nA,Negative,WH1,-5.25,10,20,1\nB,Zero,WH1,0,10,20,1\nC,Positive,WH1,8,10,20,1\nD,Invalid quantity,WH1,-1.234,10,20,1\nE,Negative cost,WH1,-2,-10,20,1\nF,Negative sale,WH1,-2,10,-20,1\nG,Negative reorder,WH1,-2,10,20,-1\nH,Out of range,WH1,-1000000000000.00,10,20,1", "item");
  assert.deepEqual(p.plan.batches[0].originalRows, [2,3,4]);
  assert.match(p.outcomes[2].message, /Negative opening stock is allowed/);
  assert.deepEqual([...p.plan.failures.keys()], [5,6,7,8,9]);
  assert.match(p.outcomes[5].message, /openingStock/);
  assert.match(p.outcomes[6].message, /costPrice/);
  assert.match(p.outcomes[7].message, /salePrice/);
  assert.match(p.outcomes[8].message, /reorderLevel/);
  assert.match(p.outcomes[9].message, /out of range/);
  assert.equal(importOpeningStock("-999999999999.99"), -999999999999.99);
  assert.equal(importOpeningStock("-0.00"), 0);
  assert.equal(importOpeningStock(""), 0);
  assert.throws(() => importOpeningStock("-1e2"));
  for (const field of ["qty","debit","credit","amount","rate","taxRate"]) assert.throws(() => importDecimal("-1",field));
  assert.throws(() => importDecimal("-1","qty",{positive:true,allowNegative:true}));
  const invoice = prepareImport("externalRef,date,partyName,itemCode,qty,rate\nX,2027-01-02,QA,ITEM,-5,20","sinv");
  assert.match(invoice.outcomes[2].message,/qty/);
});
