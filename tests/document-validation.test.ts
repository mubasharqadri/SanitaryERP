import test from "node:test";
import assert from "node:assert/strict";
import { defaultAitSection, hasDocumentLineIdentity, negativeWarehouseStock, requiresStockWarehouse } from "../src/lib/document-validation";

test("automatic blank invoice row is never a valid document line", () => {
  const input = [{itemId: 1, description: "Item", qty: 1, rate: 6800}, {itemId: null, description: "", qty: 1, rate: 0}];
  assert.equal(input.filter(hasDocumentLineIdentity).length, 1);
  assert.equal(hasDocumentLineIdentity({itemId: null, description: "  "}), false);
  assert.equal(hasDocumentLineIdentity({itemId: null, description: "A service"}), true);
});

test("unset invoice header inherits configured AIT; explicit none is preserved", async () => {
  process.env.DATABASE_URL ??= "postgresql://user:password@127.0.0.1:5432/test";
  const {computeTotals} = await import("../src/lib/posting");
  const section = defaultAitSection("", "goods");
  const opts = {defaultAitSection:section, enableAit:true, buyerFiler:"filer", buyerRegistered:true, defaultSalesTaxRate:18, aitGoodsFiler:4.5};
  const r = computeTotals([{qty:1, rate:6800}], opts);
  assert.equal(r.grandTotal,8024);
  assert.equal(r.aitAmount,306);
  assert.equal(r.netPayable,7718);
  assert.equal(computeTotals([{qty:1,rate:6800}], {...opts,defaultAitSection:defaultAitSection("none","goods")}).aitAmount,0);
});

test("warehouse stock catches negative unspecified balance despite positive item total", () => {
  const items=[{id:1, code:"SAN-002",warehouseId:1,openingStock:40}];
  const moves=[{itemId:1,warehouseId:null,qtyIn:0,qtyOut:1,docType:"SINV",returnCondition:null}, {itemId:1,warehouseId:null,qtyIn:1,qtyOut:0,docType:"SRET",returnCondition:"damaged"}];
  assert.deepEqual(negativeWarehouseStock(items,moves),[{itemId:1,code:"SAN-002",warehouseId:null,qty:-1}]);
});

test("warehouse required for stock movements including POS but not services or orders", () => {
  for (const type of ["SINV","POS","PINV","SRET","PRET","ADJ"]) {
    assert.equal(requiresStockWarehouse(type,[{itemId:1,itemType:"goods"}]),true);
    assert.equal(requiresStockWarehouse(type,[{itemId:1,itemType:"services"}]),false);
  }
  assert.equal(requiresStockWarehouse("SO",[{itemId:1}]),false);
});
