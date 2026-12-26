import test from "node:test";
import assert from "node:assert/strict";

test("settlement rules: receipts, payments, refunds and pending cheques", async () => {
  process.env.DATABASE_URL ??= "postgresql://user:password@127.0.0.1:5432/test";
  const { voucherFlow, countsTowardSettlement, settlementEffect, settlementAmount } = await import("../src/lib/posting");

  // Legacy types derive direction
  assert.equal(voucherFlow({ voucherType: "CRV" }), "in");
  assert.equal(voucherFlow({ voucherType: "BPV" }), "out");
  assert.equal(voucherFlow({ voucherType: "JV" }), null);
  // Explicit flow wins (refunds reuse CRV/CPV types)
  assert.equal(voucherFlow({ voucherType: "CPV", flow: "out", kind: "refund" } as never), "out");

  const custReceipt = { voucherType: "BRV", flow: "in", totalCredit: "5000", totalDebit: "5000" };
  assert.equal(countsTowardSettlement(custReceipt), true);
  assert.equal(settlementEffect(custReceipt, "customer"), 1);
  assert.equal(settlementAmount(custReceipt), 5000);

  // Pending cheque: visible in ledger, excluded from settlement
  const pending = { ...custReceipt, chequeStatus: "pending" };
  assert.equal(countsTowardSettlement(pending), false);
  assert.equal(settlementEffect(pending, "customer"), 0);
  // Cleared cheque settles; bounced never does
  assert.equal(settlementEffect({ ...custReceipt, chequeStatus: "cleared" }, "customer"), 1);
  assert.equal(countsTowardSettlement({ ...custReceipt, chequeStatus: "bounced" }), false);
  // Cancelled never counts
  assert.equal(countsTowardSettlement({ ...custReceipt, status: "Cancelled" }), false);

  // Refund to customer (CPV, flow out) increases customer outstanding
  assert.equal(settlementEffect({ voucherType: "CPV", flow: "out", kind: "refund", totalDebit: "2000", totalCredit: "2000" }, "customer"), -1);
  // Vendor payment reduces payable; refund from vendor (CRV flow in) increases it
  assert.equal(settlementEffect({ voucherType: "CPV", flow: "out", totalDebit: "7000" }, "vendor"), 1);
  assert.equal(settlementEffect({ voucherType: "CRV", flow: "in", totalCredit: "3000" }, "vendor"), -1);
  assert.equal(settlementAmount({ voucherType: "CPV", flow: "out", totalDebit: "7000", totalCredit: "9999" }), 7000);
});
