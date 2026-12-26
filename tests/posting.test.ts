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

test("stock adjustment totals are signed by per-line direction", async () => {
  process.env.DATABASE_URL ??= "postgresql://user:password@127.0.0.1:5432/test";
  const { computeTotals } = await import("../src/lib/posting");
  const base = { enableAit: false, defaultSalesTaxRate: 18 };
  const mixed = computeTotals(
    [
      { qty: 2, rate: 100, taxExempt: true, adjDirection: "in" },
      { qty: 1, rate: 150, taxExempt: true, adjDirection: "out" },
    ],
    { ...base, allowNegativeGrand: true },
  );
  assert.equal(mixed.subtotal, 50);
  assert.equal(mixed.grandTotal, 50);
  assert.equal(mixed.salesTax, 0);
  assert.equal(mixed.aitAmount, 0);
  assert.equal(mixed.lines[0].adjDirection, "in");
  assert.equal(mixed.lines[1].adjDirection, "out");
  assert.equal(mixed.lines[1].signedAmount, -150);

  const negative = computeTotals(
    [{ qty: 3, rate: 100, taxExempt: true, adjDirection: "out" }],
    { ...base, allowNegativeGrand: true },
  );
  assert.equal(negative.subtotal, -300);
  assert.equal(negative.grandTotal, -300);
  assert.equal(negative.netPayable, -300);
});

test("non-adjustment totals ignore adjDirection and still clamp at zero", async () => {
  process.env.DATABASE_URL ??= "postgresql://user:password@127.0.0.1:5432/test";
  const { computeTotals } = await import("../src/lib/posting");
  // Direction is only meaningful for ADJ notes; regular documents keep positive amounts.
  const unsigned = computeTotals(
    [{ qty: 3, rate: 100, taxExempt: true, adjDirection: "out" }],
    { enableAit: false, defaultSalesTaxRate: 18 },
  );
  assert.equal(unsigned.subtotal, 300);
  assert.equal(unsigned.grandTotal, 300);
  // ...and a lump-sum discount larger than the subtotal still clamps to zero.
  const clamped = computeTotals(
    [{ qty: 1, rate: 100, taxExempt: true }],
    { enableAit: false, defaultSalesTaxRate: 18, discountLumpsum: 150 },
  );
  assert.equal(clamped.grandTotal, 0);
});

test("quotations and orders post no financial voucher (non-financial documents)", async () => {
  process.env.DATABASE_URL ??= "postgresql://user:password@127.0.0.1:5432/test";
  const { postFinancialVoucher } = await import("../src/lib/posting");
  const explodingExecutor = {
    transaction: async () => { throw new Error("executor must not be used for non-financial documents"); },
  };
  for (const docType of ["QUOT", "SO", "PO"]) {
    await postFinancialVoucher(
      {
        docId: 1, docType, docNo: "TEST-1", date: "2026-12-26", partyId: 1,
        grandTotal: 1000, paidAmount: 0, paymentMode: "credit", salesTax: 0,
        createdBy: null, companyId: 1, branchId: 1, currencyId: null,
      },
      explodingExecutor as never,
    );
  }
});
