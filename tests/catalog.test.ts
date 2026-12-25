import test from "node:test";
import assert from "node:assert/strict";
import { toPublicCatalogItem, type CatalogItemRow } from "../src/lib/catalog";

test("public catalog DTO excludes internal and tenant fields", () => {
  const item = {
    id: 1,
    code: "SAN-001",
    name: "Commode",
    category: "Sanitary Ware",
    brand: null,
    model: null,
    unit: "PCS",
    size: null,
    color: null,
    design: null,
    origin: "Local",
    featured: false,
    salePrice: "18500",
    active: true,
    hsCode: null,
    taxClass: "standard",
    taxRate: "18",
    costPrice: "14500",
    documents: "/uploads/private.pdf",
    companyId: 10,
    branchId: 20,
  } as CatalogItemRow;

  const result = toPublicCatalogItem(item, { stock: 5, sold30: 2, soldTotal: 8 });
  assert.equal(result.salePrice, "18500");
  assert.equal(result.stock, 5);
  assert.equal("costPrice" in result, false);
  assert.equal("documents" in result, false);
  assert.equal("companyId" in result, false);
  assert.equal("branchId" in result, false);
});
