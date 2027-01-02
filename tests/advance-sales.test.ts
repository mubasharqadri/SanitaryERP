import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import type { DbExecutor } from "../src/db";
import { validateSaleLineRules } from "../src/lib/sale-line-rules";
import { postStock, postFinancialVoucher } from "../src/lib/posting";
import { isAdvanceSale, requestedStock, stockShortage } from "../src/lib/stock-shortage";

test("shortages use signed projected balances, aggregate repeats, omit services and stock-in adjustments", () => {
  assert.equal(isAdvanceSale("SINV"), true);
  assert.equal(isAdvanceSale("POS"), true);
  for (const type of ["PRET","ADJ","PINV","SRET","SO"]) assert.equal(isAdvanceSale(type), false);
  assert.deepEqual([...requestedStock("SINV", [{itemId:1,qty:2},{itemId:1,qty:3},{itemId:1,qty:8,itemType:"services"}])], [[1,5]]);
  assert.deepEqual([...requestedStock("ADJ", [{itemId:1,qty:3,adjDirection:"in"},{itemId:1,qty:2,adjDirection:"out"}])], [[1,2]]);
  assert.deepEqual(stockShortage(-3,2), {available:-3,requested:2,balance:-5});
  assert.equal(stockShortage(5,5), null);
  assert.equal(stockShortage(5,4), null);
});

test("advance sales by ordinary staff keep ledger negative until purchase; other permissions and voucher balance preserved", async () => {
  const pg = new PGlite();
  try {
    const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json","utf8")).entries;
    for (const entry of journal) await pg.exec(readFileSync("drizzle/"+entry.tag+".sql","utf8"));
    await pg.exec(`
      INSERT INTO companies(name) VALUES('QA Company');
      INSERT INTO branches(company_id,code,name) VALUES(1,'HO','QA Branch');
      INSERT INTO users(username,password_hash,full_name,role,company_id,branch_id) VALUES('qa','dummy','QA Clerk','cashier',1,1);
      INSERT INTO warehouses(company_id,branch_id,code,name) VALUES(1,1,'WH1','QA Warehouse'),(1,1,'WH2','Other Warehouse');
      INSERT INTO items(code,name,company_id,branch_id,warehouse_id,opening_stock,cost_price) VALUES('QA-1','QA item',1,1,2,15,10),('QA-2','QA in-stock item',1,1,1,20,10);
      INSERT INTO accounts(company_id,code,name,type) VALUES (1,'1100','Receivable','Asset'),(1,'2001','Payable','Liability'),(1,'4000','Sales','Income'),(1,'5000','Purchase','Expense'),(1,'1001','Cash','Asset'),(1,'1002','Bank','Asset');
    `);
    const database = drizzle(pg);
    const executor = database as unknown as DbExecutor;
    const user = {id:1,username:"qa",role:"cashier"};
    const base = {warehouseId:1,companyId:1,user};
    const goods = [{itemId:1,qty:2,rate:20},{itemId:1,qty:3,rate:20}];
    const warnings: string[] = [];
    assert.equal(await validateSaleLineRules({...base,docType:"SINV",lines:goods,stockWarnings:warnings},executor), null);
    assert.equal(warnings.length,1);
    assert.match(warnings[0],/Available 0.*Sale 5.*Balance -5/);
    assert.match((await validateSaleLineRules({...base,docType:"PRET",lines:goods},executor))!,/negative_stock/);
    assert.match((await validateSaleLineRules({...base,docType:"ADJ",lines:[{...goods[0],adjDirection:"out"}]},executor))!,/negative_stock/);
    assert.equal(await validateSaleLineRules({...base,docType:"ADJ",lines:[{...goods[0],adjDirection:"in"}]},executor),null);
    assert.match((await validateSaleLineRules({...base,docType:"SINV",warehouseId:null,lines:goods},executor))!,/Warehouse required/);
    assert.match((await validateSaleLineRules({...base,docType:"SINV",lines:[{itemId:1,qty:1,rate:1}]},executor))!,/Purchase Rate/);
    const svcWarnings:string[]=[];
    assert.equal(await validateSaleLineRules({...base,docType:"SINV",warehouseId:null,lines:[{itemId:1,qty:2,rate:20,itemType:"services"}],stockWarnings:svcWarnings},executor),null);
    assert.deepEqual(svcWarnings,[]);
    const date="2027-01-02";
    async function post(docType:string, qty:number, direction:"in"|"out", docNo:string) {
      return database.transaction(async tx => {
        const id=(await tx.execute<{id:number}>(sql`insert into documents(doc_type,doc_no,date,company_id,branch_id,warehouse_id,grand_total) values(${docType},${docNo},${date},1,1,1,${qty*20}) returning id`)).rows[0].id;
        const t=tx as unknown as DbExecutor;
        await postStock(id,docType,date,1,[{itemId:1,qty,rate:20}],direction,docNo,1,1,t);
        await postFinancialVoucher({docId:id,docType,docNo,date,partyId:null,grandTotal:qty*20,paidAmount:0,paymentMode:"credit",salesTax:0,createdBy:1,companyId:1,branchId:1,currencyId:null},t);
        return id;
      });
    }
    const balance=async()=>Number((await pg.query<{qty:string}>(`select coalesce(sum(qty_in-qty_out),0)::text as qty from stock_ledger where item_id=1 and warehouse_id=1 and not (doc_type='SRET' and return_condition in ('damaged','broken'))`)).rows[0].qty);
    const saleId=await post("SINV",5,"out","QA-SALE");
    assert.equal(await balance(),-5);
    const editWarnings:string[]=[];
    assert.equal(await validateSaleLineRules({...base,docType:"SINV",lines:goods,ownDocId:saleId,stockWarnings:editWarnings},executor),null);
    assert.match(editWarnings[0],/Available 0.*Balance -5/);
    const movedWarnings:string[]=[];
    assert.equal(await validateSaleLineRules({...base,warehouseId:2,docType:"SINV",lines:goods,ownDocId:saleId,stockWarnings:movedWarnings},executor),null);
    assert.deepEqual(movedWarnings,[]);
    const posWarnings:string[]=[];
    assert.equal(await validateSaleLineRules({...base,docType:"POS",lines:[{itemId:1,qty:2,rate:20}],stockWarnings:posWarnings},executor),null);
    assert.match(posWarnings[0],/Available -5.*Balance -7/);
    await post("POS",2,"out","QA-POS");
    assert.equal(await balance(),-7);
    await post("PINV",10,"in","QA-PURCHASE");
    assert.equal(await balance(),3);
    const normal:string[]=[];
    assert.equal(await validateSaleLineRules({...base,docType:"SINV",lines:[{itemId:1,qty:3,rate:20}],stockWarnings:normal},executor),null);
    assert.deepEqual(normal,[]);
    assert.deepEqual((await pg.query<{n:number}>(`select count(*)::int n from (select voucher_id from voucher_lines group by voucher_id having sum(debit)<>sum(credit)) q`)).rows,[{n:0}]);
    assert.equal((await pg.query<{n:number}>("select count(*)::int n from vouchers")).rows[0].n,3);
  } finally { await pg.close(); }
});
