import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { DbExecutor } from "../src/db";
import { csvRows, importRows, splitImportBatches } from "../src/lib/bulk-import";
import { LOOKUP_IMPORT_TEMPLATES, isLookupImportEntity, parseLookupImport } from "../src/lib/lookup-import";
import { insertLookupImport } from "../src/lib/lookup-import-db";
import { lookupTemplateRows, lookupTemplateXlsx } from "../src/lib/lookup-template";

test("all six lookup templates match the validated format and generate a real XLSX", async () => {
  for (const key of Object.keys(LOOKUP_IMPORT_TEMPLATES)) {
    assert.ok(isLookupImportEntity(key));
    const data = lookupTemplateRows(key);
    assert.throws(() => importRows(csvRows(data)), /No actual data/);
    const row = parseLookupImport(importRows("\uFEFF" + csvRows([...data, ["", '26"x14"', "سفید", "false", "20"]])))[0];
    assert.deepEqual(row.record, { name: '26"x14"', nameUrdu: "سفید", active: false, sortOrder: 20 });
    const xlsx = new Uint8Array(await lookupTemplateXlsx(key));
    assert.deepEqual([...xlsx.slice(0, 4)], [80, 75, 3, 4]);
    assert.ok(xlsx.length > 2000);
  }
  assert.equal(isLookupImportEntity("constructor"), false);
  assert.throws(() => parseLookupImport(importRows("wrong\nvalue")), /name column/);
  assert.throws(() => parseLookupImport(importRows("name,companyId\nA,2")), /Unexpected column/);
  const rows = parseLookupImport(importRows("name,nameUrdu,active,sortOrder\n,Not valid,true,0\nA,,maybe,0\nB,,true,-1\n"+ "X".repeat(81)+",,true,0\nGood,,yes,10"));
  assert.equal(rows.filter(r => !!r.error).length, 4);
  assert.equal(rows[4].record?.sortOrder, 10);
  const csv = csvRows([["name"], ...Array.from({length: 210},(_,i) => ["Name " + i])]);
  assert.deepEqual(splitImportBatches(csv, "colors").map(b=>importRows(b).rows.length), [100,100,10]);
});

test("lookup inserts are company-wide, respect existing values, reject invalid rows and are retry safe", async () => {
  const pg = new PGlite();
  try {
    const j = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")).entries;
    for (const e of j) await pg.exec(readFileSync("drizzle/" + e.tag + ".sql", "utf8"));
    await pg.exec("INSERT INTO companies(name) VALUES('One'),('Two')");
    const db = drizzle(pg);
    const input = parseLookupImport(importRows("name,nameUrdu,active,sortOrder\nWhite,سفید,false,9\n white ,Different,true,1\nBlue,,true,0\nBad,,oops,0"));
    for (const key of Object.keys(LOOKUP_IMPORT_TEMPLATES)) {
      assert.ok(isLookupImportEntity(key));
      const first = await db.transaction(tx => insertLookupImport(tx as unknown as DbExecutor, key, 1, input));
      assert.deepEqual([first.imported, first.duplicate, first.failed], [2,1,1]);
      const retry = await db.transaction(tx => insertLookupImport(tx as unknown as DbExecutor, key, 1, input));
      assert.deepEqual([retry.imported, retry.duplicate, retry.failed], [0,3,1]);
      const other = await db.transaction(tx => insertLookupImport(tx as unknown as DbExecutor, key, 2, input));
      assert.equal(other.imported, 2);
      const saved = (await pg.query<{ name: string; name_urdu: string; active: boolean; sort_order: number; branch_id: number|null }>("select name,name_urdu,active,sort_order,branch_id from " + key + " where company_id=1 and name='White'")).rows;
      assert.deepEqual(saved,[{name:"White",name_urdu:"سفید",active:false,sort_order:9,branch_id:null}]);
      assert.equal((await pg.query<{n:number}>("select count(*)::int n from "+key)).rows[0].n,4);
    }
  } finally { await pg.close(); }
});
