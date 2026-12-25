import test from "node:test";
import assert from "node:assert/strict";

test("line tax uses the line-level sales tax rate", async () => {
  process.env.DATABASE_URL ??= "postgresql://user:password@127.0.0.1:5432/test";
  const { computeLineTax } = await import("../src/lib/posting");
  const result = computeLineTax(
    { qty: 2, rate: 100, salesTaxRate: 8 },
    {
      defaultRate: 18,
      buyerRegistered: true,
      chargeFurtherTax: false,
      furtherRate: 4,
      enableAit: false,
      defaultAitSection: "goods",
      buyerFiler: "filer",
      aitGoodsFiler: 0,
      aitGoodsLate: 0,
      aitGoodsNon: 0,
      aitServicesFiler: 0,
      aitServicesLate: 0,
      aitServicesNon: 0,
      aitContractFiler: 0,
      aitContractLate: 0,
      aitContractNon: 0,
    },
  );
  assert.equal(result.salesTaxRate, 8);
  assert.equal(result.salesTax, 16);
});
