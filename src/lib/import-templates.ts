import { LOOKUP_IMPORT_TEMPLATES, LOOKUP_IMPORT_HEADERS } from "./lookup-import";
import { importDecimal, importOpeningStock, validateImportDate, isFinancialImport, type ImportInspection, type ImportDataRow } from "./bulk-import";

export const TEMPLATES: Record<string, { headers: string[]; sample: string[] }> = {
  item: {
    headers: ["warehouseCode","code", "barcode", "name", "category", "brand", "model", "unit", "size", "color", "design", "origin", "costPrice", "salePrice", "reorderLevel", "openingStock", "hsCode", "taxClass", "taxRate", "featured", "active", "pictures", "documents"],
    sample: ["WH-01","SAN-100", "100100", "Commode Deluxe Pro", "Sanitary Ware", "PakCeram", "OP-300", "PCS", '26"x14"', "White", "Modern", "Local", "15000", "19500", "5", "20", "6910.1000", "standard", "18", "true", "true", "/uploads/a.jpg,/uploads/b.jpg", ""],
  },
  salesman: {
    headers: ["name", "phone", "area", "commissionRate", "active", "pictures", "documents"],
    sample: ["EXAMPLE_SALESMAN", "03XX-XXXXXXX", "Gujranwala", "2.5", "true", "/uploads/face.jpg,/uploads/cnic-front.jpg,/uploads/cnic-back.jpg", "/uploads/resume.pdf"],
  },
  customer: {
    headers: ["name", "cnic", "ntn", "strn", "phone", "mobile", "email", "area", "city", "province", "filerStatus", "salesTaxRegistered", "openingBalance", "creditLimit", "pictures", "documents"],
    sample: ["EXAMPLE_CUSTOMER", "XXXXX-XXXXXXX-X", "XXXXXXX-X", "STRN_FORMAT", "0XX-XXXXXXX", "03XX-XXXXXXX", "name@example.invalid", "Model Town", "Gujranwala", "Punjab", "filer", "true", "50000", "400000", "/uploads/contact.jpg", "/uploads/ntn.pdf"],
  },
  vendor: {
    headers: ["name", "cnic", "ntn", "strn", "phone", "mobile", "email", "area", "city", "province", "filerStatus", "salesTaxRegistered", "openingBalance", "creditLimit", "pictures", "documents"],
    sample: ["EXAMPLE_VENDOR", "", "XXXXXXX-X", "STRN_FORMAT", "0XX-XXXXXXX", "03XX-XXXXXXX", "vendor@example.invalid", "SITE", "Karachi", "Sindh", "filer", "true", "0", "1000000", "", ""],
  },
  account: {
    headers: ["code", "name", "type", "openingDebit", "openingCredit", "prevYearDebit", "prevYearCredit", "active"],
    sample: ["5700", "Marketing Expense", "Expense", "0", "0", "0", "0", "true"],
  },
  voucher: {
    headers: ["externalRef","voucherNo","voucherType", "date", "narration", "accountCode", "debit", "credit", "linePartyName", "linePartyType", "analyticalDistribution"],
    sample: ["EXAMPLE-JV-01","JV-2026-01-0001","JV", "2026-01-15", "Being office rent", "5400", "50000", "0", "", "", "Showroom: 100%"],
  },
  receipt: {
    headers:["externalRef","sourceVoucherNo","date","partyName","kind","method","amount","earlyDiscount","discount","chequeNo","chequeDate","narration","promiseDate","promiseAmount","promiseNote"],
    sample:["EXAMPLE-RCPT-01","CRV-2026-01-0001","2026-01-15","EXAMPLE_CUSTOMER","receipt","cash","5000","0","100","","","Old system receipt","","",""],
  },
  payment: {
    headers:["externalRef","sourceVoucherNo","date","partyName","kind","method","amount","earlyDiscount","discount","chequeNo","chequeDate","narration","promiseDate","promiseAmount","promiseNote"],
    sample:["EXAMPLE-PAY-01","CPV-2026-01-0001","2026-01-15","EXAMPLE_VENDOR","payment","cash","7500","0","100","","","Old system payment","","",""],
  },
  sinv: {
    headers: ["externalRef", "docType", "date", "partyName", "itemCode", "qty", "rate", "discountPct", "salesTaxRate", "aitSection", "buyerFilerStatus", "paymentMode", "paidAmount", "transportCharges", "laborCharges", "documents"],
    sample: ["EXAMPLE-01", "SINV", "2026-01-20", "EXAMPLE_CUSTOMER", "SAN-001", "5", "18500", "0", "18", "goods", "filer", "credit", "0", "1500", "500", ""],
  },
  sret: {
    headers: ["externalRef", "docType", "date", "partyName", "itemCode", "qty", "rate", "returnCondition", "linkedDocNo", "paymentMode", "documents"],
    sample: ["EXAMPLE-01", "SRET", "2026-01-25", "EXAMPLE_CUSTOMER", "SAN-001", "2", "18500", "damaged", "INV-2026-01-0001", "credit", ""],
  },
  pinv: {
    headers: ["externalRef", "docType", "date", "partyName", "itemCode", "qty", "rate", "discountPct", "salesTaxRate", "aitSection", "paymentMode", "paidAmount", "documents"],
    sample: ["EXAMPLE-01", "PINV", "2026-01-05", "EXAMPLE_VENDOR", "SAN-001", "50", "14500", "0", "18", "goods", "credit", "0", ""],
  },
  pret: {
    headers: ["externalRef", "docType", "date", "partyName", "itemCode", "qty", "rate", "returnCondition", "linkedDocNo", "paymentMode", "documents"],
    sample: ["EXAMPLE-01", "PRET", "2026-01-08", "EXAMPLE_VENDOR", "SAN-001", "3", "14500", "broken", "PINV-2026-01-0001", "credit", ""],
  },
  so: {
    headers: ["externalRef", "docType", "date", "partyName", "itemCode", "qty", "rate", "discountPct", "salesTaxRate", "documents"],
    sample: ["EXAMPLE-01", "SO", "2026-01-10", "EXAMPLE_CUSTOMER", "TIL-001", "200", "2890", "2", "18", ""],
  },
  po: {
    headers: ["externalRef", "docType", "date", "partyName", "itemCode", "qty", "rate", "discountPct", "salesTaxRate", "documents"],
    sample: ["EXAMPLE-01", "PO", "2026-01-04", "EXAMPLE_VENDOR", "BRS-001", "100", "1150", "0", "18", ""],
  },
  quot: {
    headers: ["externalRef", "docType", "date", "partyName", "itemCode", "qty", "rate", "discountPct", "validUntil", "documents"],
    sample: ["EXAMPLE-01", "QUOT", "2026-01-03", "EXAMPLE_CUSTOMER", "BRS-003", "4", "22800", "5", "2026-02-28", ""],
  },
  adj: {
    headers: ["externalRef", "docType", "date", "partyName", "itemCode", "qty", "rate", "notes", "documents"],
    sample: ["EXAMPLE-01", "ADJ", "2026-01-30", "", "ACC-001", "10", "320", "Physical count adjustment", ""],
  },
};

for (const [entity, template] of Object.entries(LOOKUP_IMPORT_TEMPLATES)) {
  TEMPLATES[entity] = { headers: [...LOOKUP_IMPORT_HEADERS], sample: [...template.sample] };
}
for(const entity of ["sinv","sret","pinv","pret","so","po","quot","adj"]){
  TEMPLATES[entity].headers.push("warehouseCode","itemType","aitRate","notes");
  TEMPLATES[entity].sample.push("WH-01","goods","","");
  if(entity==="adj"){TEMPLATES[entity].headers.pop();TEMPLATES[entity].sample.pop();TEMPLATES[entity].headers.push("adjDirection");TEMPLATES[entity].sample.push("in");}
}

/** The same header contract is used for client preflight and server POST.
 * Allow case differences and ordinary whitespace in template labels only;
 * reject extra columns (especially scope/IDs) and duplicates. */
export function validateImportHeaders(input: ImportInspection, entity: string): ImportInspection {
  const template = TEMPLATES[entity];
  if (!Object.hasOwn(TEMPLATES, entity) || !template) throw new Error("Unknown data type.");
  const normalize = (s: string) => s.replace(/\s+/g, "").toLowerCase();
  const allowed = new Map(["exampleRow", ...template.headers].map(h => [normalize(h), h]));
  const unknown = input.headers.filter(h => !allowed.has(normalize(h)));
  if (unknown.length) throw new Error("Unexpected column(s): " + unknown.join(", ") + ". Select the correct data type and download its template.");
  const headers = input.headers.map(h => allowed.get(normalize(h))!);
  if (new Set(headers).size !== headers.length) throw new Error("The file contains repeated column headings.");
  const required = entity === "item" || entity === "account" ? ["code"]
    : entity === "salesman" || entity === "customer" || entity === "vendor" || !template.headers.includes("externalRef") ? ["name"]
    : entity === "voucher" ? ["externalRef", "date", "accountCode", "debit", "credit"]
    : entity === "receipt" || entity === "payment" ? ["externalRef", "date", "partyName", "amount"]
    : entity === "adj" ? ["externalRef", "date", "itemCode", "qty", "rate"]
    : ["externalRef", "date", "partyName", "itemCode", "qty", "rate"];
  const missing = required.filter(h => !headers.includes(h));
  if (missing.length) throw new Error("Missing required column(s): " + missing.join(", ") + ". Download the correct template.");
  const index = new Map(headers.map((h, i) => [h, i]));
  const get = (r: { cells: string[] }, column: string) => (r.cells[index.get(column) ?? -1] ?? "").trim();
  // Treat renamed/case-adjusted example markers exactly like the generated template.
  const examples = [...input.examples];
  const rows = input.rows.filter(r => {
    if (!r.error && get(r, "exampleRow").toUpperCase() === "EXAMPLE") { examples.push(r); return false; }
    return true;
  });
  if (!rows.length) throw new Error("No actual data rows. Leave EXAMPLE sample rows marked.");
  return { ...input, headers, get, rows, examples };
}

const masterLengths: Record<string, Record<string, number>> = {
  item: { code: 40, barcode: 60, name: 200, category: 80, brand: 80, model: 80, unit: 20, size: 60, color: 60, design: 80, hsCode: 20, warehouseCode: 20 },
  salesman: { name: 120, phone: 40, area: 120 },
  customer: { name: 160, cnic: 30, ntn: 40, strn: 40, phone: 40, mobile: 40, email: 120, area: 120, city: 80, province: 40 },
  vendor: { name: 160, cnic: 30, ntn: 40, strn: 40, phone: 40, mobile: 40, email: 120, area: 120, city: 80, province: 40 },
  account: { code: 30, name: 160 },
};
export function masterImportRowError(input: ImportInspection, row: ImportDataRow, entity: string): string | undefined {
  if (row.error) return row.error;
  if (!Object.hasOwn(masterLengths, entity)) return undefined;
  const get = (key: string) => input.get(row, key);
  const required = entity === "item" || entity === "account" ? "code" : "name";
  if (!get(required)) return required + " is required";
  for (const [field, max] of Object.entries(masterLengths[entity])) {
    const value = get(field);
    if (Array.from(value).length > max) return field + " must contain at most " + max + " characters";
    if (/[\u0000-\u001f\u007f]/.test(value)) return field + " must not contain control characters";
  }
  for (const field of ["active", "featured", "salesTaxRegistered"]) {
    const value = get(field);
    if (value && !/^(true|false|yes|no|1|0)$/i.test(value)) return field + " must be true/false, yes/no or 1/0";
  }
  const options: Record<string, string[]> = {
    origin: ["Local", "Imported"], taxClass: ["standard", "reduced", "zero", "exempt"],
    type: ["Asset", "Liability", "Equity", "Income", "Expense"], filerStatus: ["filer", "late_filer", "non_filer"],
  };
  for (const [field, values] of Object.entries(options)) if (get(field) && !values.includes(get(field))) return field + " must be one of: " + values.join(", ");
  const amounts: Record<string, string[]> = {
    item: ["costPrice", "salePrice", "reorderLevel", "openingStock", "taxRate"],
    salesman: ["commissionRate"], customer: ["openingBalance", "creditLimit"], vendor: ["openingBalance", "creditLimit"],
    account: ["openingDebit", "openingCredit", "prevYearDebit", "prevYearCredit"],
  };
  try {
    for (const key of amounts[entity]) {
      if (entity === "item" && key === "openingStock") importOpeningStock(get(key));
      else importDecimal(get(key), key, { optional: true, scale: key === "taxRate" || key === "commissionRate" ? 3 : 2, max: key === "taxRate" ? 100 : key === "commissionRate" ? 99999.999 : undefined });
    }
  } catch (e) { return e instanceof Error ? e.message : "Invalid numeric field"; }
  return undefined;
}

/** Local field checks for financial records. Database account/party/warehouse
 * references and actual posting authorization are still checked by the API. */
export function financialImportRowError(input: ImportInspection, row: ImportDataRow, entity: string): string | undefined {
  if (row.error) return row.error;
  if (!isFinancialImport(entity)) return undefined;
  const get = (key: string) => input.get(row, key);
  try {
    validateImportDate(get("date"));
    if (entity === "voucher") {
      if (!get("accountCode")) throw new Error("accountCode is required");
      const d = importDecimal(get("debit"), "debit", { optional: true });
      const c = importDecimal(get("credit"), "credit", { optional: true });
      if ((d === 0) === (c === 0)) throw new Error("Enter exactly one positive debit or credit on each voucher line");
    } else if (entity === "receipt" || entity === "payment") {
      if (!get("partyName")) throw new Error("partyName is required");
      importDecimal(get("amount"), "amount", { positive: true });
      for (const key of ["discount", "earlyDiscount", "promiseAmount"]) importDecimal(get(key), key, { optional: true });
      if (get("chequeDate")) validateImportDate(get("chequeDate"), "Cheque date");
      if (get("promiseDate")) validateImportDate(get("promiseDate"), "Promise date");
    } else {
      if (!get("itemCode")) throw new Error("itemCode is required");
      if (entity !== "adj" && !get("partyName")) throw new Error("partyName is required");
      importDecimal(get("qty"), "qty", { positive: true });
      importDecimal(get("rate"), "rate");
      for (const key of ["discountPct", "salesTaxRate", "aitRate"])
        importDecimal(get(key), key, { optional: true, scale: 3, max: 100 });
      for (const key of ["paidAmount", "transportCharges", "laborCharges"])
        importDecimal(get(key), key, { optional: true });
      if (get("validUntil")) validateImportDate(get("validUntil"), "Valid until");
      if (get("docType") && get("docType").toUpperCase() !== entity.toUpperCase()) throw new Error("docType does not match the chosen import type");
    }
  } catch (e) { return e instanceof Error ? e.message : "Invalid financial row"; }
  return undefined;
}
