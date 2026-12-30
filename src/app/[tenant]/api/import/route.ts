import { POST as saveDocument } from "@/app/[tenant]/api/documents/route";
import { permitted, forbidden, documentPermission } from "@/lib/authorization";
import { tenantRoute } from "@/lib/tenant";
import { NextResponse } from "next/server";
import { db, type DbExecutor } from "@/db";
import { items, parties, documents, accounts, permissions, salesmen } from "@/db/schema";
import { eq, and } from "drizzle-orm";
import { can } from "@/lib/auth";
import { requireTenantUser } from "@/lib/tenant";
import { ensureSeed } from "@/lib/seed";
import { num, todayISO } from "@/lib/utils";
import { audit } from "@/lib/posting";
import { resolveWriteScope, scopedWhere, type ScopedUser } from "@/lib/scope";

/* =====================================================================
   Bulk Data Transfer — CSV import + downloadable templates
   Entities: item | salesman | customer | vendor | account | voucher |
             sinv | sret | pinv | pret | so | po | quot | adj
   Rights are enforced per user through permissions.can_upload / can_download.
   ===================================================================== */

export const TEMPLATES: Record<string, { headers: string[]; sample: string[] }> = {
  item: {
    headers: ["code", "barcode", "name", "category", "brand", "model", "unit", "size", "color", "design", "origin", "costPrice", "salePrice", "reorderLevel", "openingStock", "hsCode", "taxClass", "taxRate", "featured", "active", "pictures", "documents"],
    sample: ["SAN-100", "100100", "Commode Deluxe Pro", "Sanitary Ware", "PakCeram", "OP-300", "PCS", '26"x14"', "White", "Modern", "Local", "15000", "19500", "5", "20", "6910.1000", "standard", "18", "true", "true", "/uploads/a.jpg,/uploads/b.jpg", ""],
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
    headers: ["voucherType", "date", "narration", "accountCode", "debit", "credit", "linePartyName", "analyticalDistribution"],
    sample: ["JV", "2026-01-15", "Being office rent", "5400", "50000", "0", "", "Showroom: 100%"],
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

function csvEscape(v: unknown) {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function handleGET(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  await ensureSeed();
  const url = new URL(req.url);
  const entity = url.searchParams.get("entity") ?? "item";

  if (url.searchParams.get("action") === "rights") {
    const [up, down] = await Promise.all([can(user, "data_upload", "create"), can(user, "data_upload", "view")]);
    return NextResponse.json({
      canUpload: user.role === "admin" ? true : up,
      canDownload: user.role === "admin" ? true : down,
      isAdmin: user.role === "admin",
      entities: Object.keys(TEMPLATES),
    });
  }

  if (url.searchParams.get("action") === "template") {
    if (user.role !== "admin" && !(await can(user, "data_upload", "view"))) {
      return NextResponse.json({ error: "You do not have download permission" }, { status: 403 });
    }
    const t = TEMPLATES[entity] ?? TEMPLATES.item;
    const csv = [["exampleRow", ...t.headers].join(","), ["EXAMPLE", ...t.sample].map(csvEscape).join(",")].join("\n");
    return new NextResponse(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="template_${entity}.csv"`,
      },
    });
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}

async function partyIdByName(name: string, type: string, user: ScopedUser, executor: DbExecutor = db): Promise<number | null> {
  if (!name) return null;
  const scope = scopedWhere(user, parties.companyId, parties.branchId, { allowCompanyWide: true });
  const rows = await executor.select().from(parties)
    .where(and(eq(parties.name, name.trim()), eq(parties.type, type), scope));
  return rows[0]?.id ?? null;
}
async function itemIdByCode(code: string, user: ScopedUser, executor: DbExecutor = db): Promise<number | null> {
  if (!code) return null;
  const scope = scopedWhere(user, items.companyId, items.branchId, { allowCompanyWide: true });
  const rows = await executor.select().from(items).where(and(eq(items.code, code.trim()), scope));
  return rows[0]?.id ?? null;
}
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let cur: string[] = [], val = "", inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"' && text[i + 1] === '"') { val += '"'; i++; }
      else if (c === '"') inQ = false;
      else val += c;
    } else if (c === '"') inQ = true;
    else if (c === ",") { cur.push(val); val = ""; }
    else if (c === "\n") { cur.push(val); rows.push(cur); cur = []; val = ""; }
    else if (c !== "\r") val += c;
  }
  if (val.length || cur.length) { cur.push(val); rows.push(cur); }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

const PARTY_OF: Record<string, string> = {
  SINV: "customer", POS: "customer", SRET: "customer", QUOT: "customer", SO: "customer",
  PINV: "vendor", PRET: "vendor", PO: "vendor", ADJ: "customer",
};

async function handlePOST(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  if (user.role !== "admin" && !(await can(user, "data_upload", "create"))) {
    return NextResponse.json({ error: "You do not have upload permission. Ask an admin to grant it under Permissions." }, { status: 403 });
  }
  await ensureSeed();
  let writeScope;
  try {
    writeScope = await resolveWriteScope(user as ScopedUser);
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Invalid company/branch scope" }, { status: 400 });
  }
  const scopedUser = user as ScopedUser;

  const form = await req.formData();
  const entity = String(form.get("entity") ?? "item");
  const file = form.get("file") as unknown as File | null;
  if (!file) return NextResponse.json({ error: "Choose a CSV file first" }, { status: 400 });
  if (["item","salesman","customer","vendor","account","voucher"].includes(entity) && !(await permitted(user,({item:"items",salesman:"salesmen",customer:"customers",vendor:"vendors",account:"chart",voucher:"vouchers"} as Record<string,string>)[entity],"create")))return forbidden();
  if (!TEMPLATES[entity]) return NextResponse.json({ error: `Unknown entity "${entity}"` }, { status: 400 });

  const text = await file.text();
  const parsed = parseCsv(text);
  if (parsed.length < 2) return NextResponse.json({ error: "File has no data rows" }, { status: 400 });
  const headers = parsed[0].map((h) => h.trim());
  const exampleCol=headers.indexOf("exampleRow");
  const dataRows = parsed.slice(1).filter(r=>exampleCol<0||r[exampleCol]?.trim().toUpperCase()!=="EXAMPLE");
  if(!dataRows.length)return NextResponse.json({error:"No actual data rows. Leave the sample marker in the example row, add real rows below it."},{status:400});

  // Guard: catch rows whose column count differs from the header (usually an
  // unquoted multi-value field such as pictures/documents containing commas).
  const expectedCols = headers.length;
  const malformed = dataRows.filter((r) => r.length !== expectedCols).length;
  if (malformed) {
    return NextResponse.json({
      error: `${malformed} of ${dataRows.length} row(s) have ${expectedCols} columns expected but a different count was found. Wrap fields that contain commas in double quotes — e.g. "/uploads/a.jpg,/uploads/b.jpg". Nothing was imported.`,
    }, { status: 400 });
  }

  const col = (r: string[], name: string) => {
    const i = headers.indexOf(name);
    return i >= 0 ? (r[i] ?? "").trim() : "";
  };

  const errors: string[] = [];
  let ok = 0;

  /* ---------------------------- Master data ---------------------------- */
  if (["item", "salesman", "customer", "vendor", "account"].includes(entity)) {
    for (let n = 0; n < dataRows.length; n++) {
      const r = dataRows[n];
      const rowNo = n + 2;
      try {
        if (entity === "item") {
          const code = col(r, "code");
          if (!code) throw new Error("code required");
          const itemScope = scopedWhere(scopedUser, items.companyId, items.branchId, { allowCompanyWide: true });
          const exists = await db.select().from(items).where(and(eq(items.code, code), itemScope)).limit(1);
          const vals = {
            code, barcode: col(r, "barcode") || null, name: col(r, "name") || code,
            category: col(r, "category") || "General", brand: col(r, "brand") || null,
            model: col(r, "model") || null, unit: col(r, "unit") || "PCS",
            size: col(r, "size") || null, color: col(r, "color") || null,
            design: col(r, "design") || null, origin: col(r, "origin") === "Imported" ? "Imported" : "Local",
            costPrice: String(num(col(r, "costPrice"))), salePrice: String(num(col(r, "salePrice"))),
            reorderLevel: String(num(col(r, "reorderLevel"))), openingStock: String(num(col(r, "openingStock"))),
            hsCode: col(r, "hsCode") || null, taxClass: col(r, "taxClass") || "standard",
            taxRate: String(num(col(r, "taxRate")) || 18),
            featured: /^(true|1|yes)$/i.test(col(r, "featured")),
            pictures: col(r, "pictures") || null, documents: col(r, "documents") || null,
            active: !/^(false|0|no)$/i.test(col(r, "active")),
          };
          if (exists[0]) await db.update(items).set(vals).where(and(eq(items.id, exists[0].id), itemScope));
          else await db.insert(items).values({ ...vals, companyId: writeScope.companyId, branchId: writeScope.branchId });
        } else if (entity === "salesman") {
          await db.insert(salesmen).values({
            name: col(r, "name") || "Unnamed", phone: col(r, "phone") || null,
            area: col(r, "area") || null, commissionRate: String(num(col(r, "commissionRate"))),
            active: !/^(false|0|no)$/i.test(col(r, "active")),
            pictures: col(r, "pictures") || null, documents: col(r, "documents") || null,
            companyId: writeScope.companyId, branchId: writeScope.branchId,
          } as never);
        } else if (entity === "customer" || entity === "vendor") {
          await db.insert(parties).values({
            type: entity, name: col(r, "name") || "Unnamed",
            cnic: col(r, "cnic") || null, ntn: col(r, "ntn") || null, strn: col(r, "strn") || null,
            phone: col(r, "phone") || null, mobile: col(r, "mobile") || null, email: col(r, "email") || null,
            area: col(r, "area") || null, city: col(r, "city") || null, province: col(r, "province") || null,
            filerStatus: col(r, "filerStatus") || "filer",
            salesTaxRegistered: /^(true|1|yes)$/i.test(col(r, "salesTaxRegistered")),
            openingBalance: String(num(col(r, "openingBalance"))),
            creditLimit: String(num(col(r, "creditLimit"))),
            contactPic: col(r, "pictures") || null, documents: col(r, "documents") || null,
            companyId: writeScope.companyId, branchId: writeScope.branchId,
          });
        } else {
          await db.insert(accounts).values({
            code: col(r, "code"), name: col(r, "name") || col(r, "code"),
            type: col(r, "type") || "Expense",
            openingDebit: String(num(col(r, "openingDebit"))),
            openingCredit: String(num(col(r, "openingCredit"))),
            prevYearDebit: String(num(col(r, "prevYearDebit"))),
            prevYearCredit: String(num(col(r, "prevYearCredit"))),
            active: !/^(false|0|no)$/i.test(col(r, "active")),
            companyId: writeScope.companyId, branchId: writeScope.branchId,
          });
        }
        ok++;
      } catch (e) {
        errors.push(`Row ${rowNo}: ${e instanceof Error ? e.message : "failed"}`);
      }
    }
    await audit(user.id, user.username, "import", entity, "bulk", { rows: ok, failed: errors.length });
    return NextResponse.json({ ok: true, imported: ok, failed: errors.length, errors: errors.slice(0, 15) });
  }

  /* --------------------------- Document import --------------------------- */
  const docType = entity.toUpperCase();
  if (!(await permitted(user,documentPermission(docType),"create"))) return forbidden();
  const groups = new Map<string, string[][]>();
  for (let n = 0; n < dataRows.length; n++) {
    const r = dataRows[n];
    const key = `${col(r,"externalRef") || `${col(r,"date")}|${col(r,"partyName")}`}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(r);
  }

  for (const [, rows] of groups) {
    const first = rows[0];
    const rowNo = dataRows.indexOf(first) + 2;
    try {
      const date=col(first,"date") || todayISO();
      const party=await partyIdByName(col(first,"partyName"),PARTY_OF[docType]??"customer",scopedUser,db);
      const lines=[];
      for (const r of rows) {
        const itemId=await itemIdByCode(col(r,"itemCode"),scopedUser,db);
        if(!itemId) throw new Error("Item not found: "+col(r,"itemCode"));
        lines.push({itemId,qty:Number(col(r,"qty")),rate:Number(col(r,"rate")),discountPct:Number(col(r,"discountPct")||0),
          salesTaxRate:col(r,"salesTaxRate") ? Number(col(r,"salesTaxRate")) : undefined,aitSection:col(r,"aitSection")||undefined,
          returnCondition:col(r,"returnCondition")||"normal",adjDirection:col(r,"adjDirection")||"in"});
      }
      let linkedInvoiceId:number|undefined;
      if(col(first,"linkedDocNo")){
        const i=(await db.select({id:documents.id}).from(documents).where(and(eq(documents.docNo,col(first,"linkedDocNo")),eq(documents.companyId,writeScope.companyId),eq(documents.branchId,writeScope.branchId))).limit(1))[0];
        if(!i)throw new Error("Linked invoice not found");
        linkedInvoiceId=i.id;
      }
      const header={docType,date,partyId:party,companyId:writeScope.companyId,branchId:writeScope.branchId,linkedInvoiceId,
        paymentMode:col(first,"paymentMode")||"credit",paidAmount:Number(col(first,"paidAmount")||0),transportCharges:Number(col(first,"transportCharges")||0),laborCharges:Number(col(first,"laborCharges")||0),
        salesTaxRate:col(first,"salesTaxRate")?Number(col(first,"salesTaxRate")):undefined,buyerFilerStatus:col(first,"buyerFilerStatus")||undefined,validUntil:col(first,"validUntil")||null,notes:col(first,"notes")||"Imported from CSV",documents:col(first,"documents")||null};
      const response=await saveDocument(new Request(req.url,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({header,lines})}),ctx);
      if(!response.ok){const info=await response.json().catch(()=>({}));throw new Error(info.error||"Document rejected");}

      ok++;
    } catch (e) {
      errors.push(`Row ${rowNo}: ${e instanceof Error ? e.message : "failed"}`);
    }
  }

  await audit(user.id, user.username, "import", `documents:${docType}`, "bulk", { docs: ok, failed: errors.length });
  return NextResponse.json({ ok: true, imported: ok, failed: errors.length, errors: errors.slice(0, 15) });
}

async function handlePUT(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  if (user.role !== "admin") return NextResponse.json({ error: "Admin only" }, { status: 403 });
  const body = await req.json();
  const { userId, menuKey, canUpload, canDownload } = body;
  const existing = await db.select().from(permissions).where(and(eq(permissions.userId, Number(userId)), eq(permissions.menuKey, String(menuKey))));
  const patch = { canUpload: !!canUpload, canDownload: !!canDownload };
  if (existing[0]) await db.update(permissions).set(patch).where(eq(permissions.id, existing[0].id));
  else await db.insert(permissions).values({ userId: Number(userId), menuKey: String(menuKey), canView: true, canCreate: !!canUpload, canEdit: false, canDelete: false, canPrint: false, canExport: !!canDownload, ...patch });
  await audit(user.id, user.username, "update", "permissions", `${userId}:${menuKey}`, patch);
  return NextResponse.json({ ok: true });
}

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const GET = tenantRoute(handleGET);
export const POST = tenantRoute(handlePOST);
export const PUT = tenantRoute(handlePUT);
