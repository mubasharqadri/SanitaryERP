import { POST as saveDocument } from "@/app/[tenant]/api/documents/route";
import { POST as savePayment } from "@/app/[tenant]/api/payments/route";
import { POST as saveVoucher } from "@/app/[tenant]/api/vouchers/route";
import { importFingerprint, runImportPosting } from "@/lib/import-posting";
import { csvRows, inspectImportRows, decodeImportFile, assessImportRows, isFinancialImport, importDecimal, importOpeningStock, validateImportDate, MAX_IMPORT_FILE_BYTES, MAX_IMPORT_GROUPS, MAX_IMPORT_ROWS } from "@/lib/bulk-import";
import { isLookupImportEntity, parseLookupImport } from "@/lib/lookup-import";
import { TEMPLATES, validateImportHeaders, masterImportRowError, financialImportRowError } from "@/lib/import-templates";
import { masterImportError } from "@/lib/import-errors";
import { insertLookupImport } from "@/lib/lookup-import-db";
import { lookupTemplateXlsx } from "@/lib/lookup-template";
import { validateVoucherLines } from "@/lib/financial-validation";
import { can } from "@/lib/auth";
import { permitted, forbidden, documentPermission } from "@/lib/authorization";
import { tenantRoute } from "@/lib/tenant";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { items, parties, documents, accounts, permissions, salesmen, warehouses, importReferences } from "@/db/schema";
import { eq, and, inArray } from "drizzle-orm";
import { requireTenantUser } from "@/lib/tenant";
import { ensureSeed } from "@/lib/seed";
import { num } from "@/lib/utils";
import { audit } from "@/lib/posting";
import { resolveWriteScope, scopedWhere, type ScopedUser } from "@/lib/scope";

/* =====================================================================
   Bulk Data Transfer — CSV import + downloadable templates
   Entities: item | salesman | customer | vendor | account | voucher |
             sinv | sret | pinv | pret | so | po | quot | adj
   Rights are enforced per user through permissions.can_upload / can_download.
   ===================================================================== */

async function transferRights(user:{id:number;role:string}) {
  if(user.role==="admin")return {canUpload:true,canDownload:true};
  const p=(await db.select({up:permissions.canUpload,down:permissions.canDownload}).from(permissions).where(and(eq(permissions.userId,user.id),eq(permissions.menuKey,"data_upload"))).limit(1))[0];
  return {canUpload:!!p?.up,canDownload:!!p?.down};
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
    const rights=await transferRights(user);
    return NextResponse.json({
      ...rights,
      isAdmin: user.role === "admin",
      canUploadLookups: rights.canUpload && await permitted(user, "items", "edit"),
      entities: Object.keys(TEMPLATES),
    });
  }

  if (url.searchParams.get("action") === "template") {
    if (!(await transferRights(user)).canDownload) {
      return NextResponse.json({ error: "You do not have download permission" }, { status: 403 });
    }
    if(!Object.hasOwn(TEMPLATES,entity))return NextResponse.json({error:"Unknown import entity"},{status:400});
    if (url.searchParams.get("format") === "xlsx" && isLookupImportEntity(entity)) {
      return new NextResponse(await lookupTemplateXlsx(entity), {
        headers: {
          "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": `attachment; filename="template_${entity}.xlsx"`,
        },
      });
    }
    const t=TEMPLATES[entity];
    const examples=[["EXAMPLE",...t.sample]];
    if(entity==="voucher"){const debit=[...t.sample];debit[t.headers.indexOf("accountCode")]="1001";debit[t.headers.indexOf("debit")]="0";debit[t.headers.indexOf("credit")]="50000";examples.push(["EXAMPLE",...debit]);}
    const csv=csvRows([["exampleRow",...t.headers],...examples]);
    return new NextResponse(isLookupImportEntity(entity) ? "\uFEFF" + csv : csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="template_${entity}.csv"`,
      },
    });
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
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
  if (!(await transferRights(user)).canUpload) {
    return NextResponse.json({ error: "You do not have upload permission. Ask an admin to grant it under Permissions." }, { status: 403 });
  }
  await ensureSeed();
  let writeScope;
  try {
    writeScope = await resolveWriteScope(user as ScopedUser);
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Invalid company/branch scope" }, { status: 400 });
  }
  const scopedUser = {...user,companyId:writeScope.companyId,branchId:writeScope.branchId,allBranches:false} as ScopedUser;

  const declared=Number(req.headers.get("content-length")??0);
  if(declared>MAX_IMPORT_FILE_BYTES+65536)return NextResponse.json({error:"Import chunk exceeds 2 MiB. Split the CSV into batches."},{status:413});
  const form = await req.formData().catch(()=>null);
  if(!form)return NextResponse.json({error:"Invalid multipart upload"},{status:400});
  const entity = String(form.get("entity") ?? "item");
  const file = form.get("file") as unknown as File | null;
  if (!(file instanceof File)) return NextResponse.json({ error: "Choose a CSV file first" }, { status: 400 });
  if(file.size>MAX_IMPORT_FILE_BYTES)return NextResponse.json({error:"Import chunk exceeds 2 MiB. Split the CSV into batches."},{status:413});
  if(!/\.(csv|tsv|txt)$/i.test(file.name))return NextResponse.json({error:"Save your Excel workbook as CSV UTF-8 or Unicode Text (TSV) before uploading."},{status:400});
  if (["item","salesman","customer","vendor","account","voucher"].includes(entity) && !(await permitted(user,({item:"items",salesman:"salesmen",customer:"customers",vendor:"vendors",account:"chart",voucher:"vouchers"} as Record<string,string>)[entity],"create")))return forbidden();
  if (!Object.hasOwn(TEMPLATES,entity)) return NextResponse.json({ error: `Unknown entity "${entity}"` }, { status: 400 });

  if (isLookupImportEntity(entity) && !(await permitted(user, "items", "edit"))) return forbidden();
  let input:ReturnType<typeof inspectImportRows>;
  try{input=validateImportHeaders(inspectImportRows(await decodeImportFile(file)),entity);if(input.rows.length>MAX_IMPORT_ROWS)throw new Error("Too many rows in one chunk; use the bulk upload screen to batch the file.");}
  catch(e){return NextResponse.json({error:e instanceof Error?e.message:"Invalid CSV"},{status:400});}
  if (isLookupImportEntity(entity)) {
    let rows: ReturnType<typeof parseLookupImport>;
    try { rows = parseLookupImport(input); }
    catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : "Invalid template" }, { status: 400 }); }
    const result = await db.transaction(async tx => {
      const result = await insertLookupImport(tx, entity, writeScope.companyId, rows);
      await audit(user.id, user.username, "import", entity, "bulk", {
        companyId: writeScope.companyId, imported: result.imported, duplicate: result.duplicate, failed: result.failed,
      }, tx);
      return result;
    });
    return NextResponse.json({ ok: true, ...result, results: result.results.map(row => ({ ...row, rowNos: [Number(row.sourceNo)] })) });
  }
  const dataRows=input.rows.map(r=>r.cells);
  const col=(r:string[],name:string)=>input.get({cells:r},name);

  const errors: string[] = [];
  type ResultRow = { externalRef: string; sourceNo?: string; localNo?: string; rowNos: number[]; status: "imported" | "duplicate" | "failed" | "blocked"; message?: string };
  const results: ResultRow[] = [];
  const masterDecimal=(r:string[],name:string, scale=2)=>importDecimal(col(r,name),name,{scale,optional:true});
  const masterWarehouses=entity==="item"?await db.select({id:warehouses.id,code:warehouses.code}).from(warehouses).where(and(eq(warehouses.companyId,writeScope.companyId),eq(warehouses.branchId,writeScope.branchId),eq(warehouses.active,true))):[];
  let ok = 0;

  /* ---------------------------- Master data ---------------------------- */
  if (["item", "salesman", "customer", "vendor", "account"].includes(entity)) {
    for (let n = 0; n < dataRows.length; n++) {
      const r = dataRows[n];
      const rowNo = input.rows[n].rowNo;
      const label = col(r, "code") || col(r, "name") || "(missing reference)";
      let successMessage: string | undefined;
      try {
        const validation = input.rows[n].error || masterImportRowError(input, input.rows[n], entity);
        if (validation) throw new Error(validation);
        await db.transaction(async tx => {
          if (entity === "item") {
            const code = col(r, "code");
            if (!code) throw new Error("code required");
            const opening=importOpeningStock(col(r,"openingStock"));const whCode=col(r,"warehouseCode");const home=whCode?masterWarehouses.find(w=>w.code===whCode):masterWarehouses.length===1?masterWarehouses[0]:undefined;
            if(whCode&&!home)throw new Error("Warehouse not found in current branch");
            const itemScope = scopedWhere(scopedUser, items.companyId, items.branchId, { allowCompanyWide: true });
            const exists = await tx.select().from(items).where(and(eq(items.code, code), itemScope)).limit(1);
            const vals = {
              code, barcode: col(r, "barcode") || null, name: col(r, "name") || code,
              category: col(r, "category") || "General", brand: col(r, "brand") || null,
              model: col(r, "model") || null, unit: col(r, "unit") || "PCS",
              size: col(r, "size") || null, color: col(r, "color") || null,
              design: col(r, "design") || null, origin: col(r, "origin") === "Imported" ? "Imported" : "Local",
              costPrice: String(masterDecimal(r,"costPrice")), salePrice: String(masterDecimal(r,"salePrice")),
              reorderLevel: String(masterDecimal(r,"reorderLevel")), openingStock: String(opening),
              hsCode: col(r, "hsCode") || null, taxClass: col(r, "taxClass") || "standard",
              taxRate: String(col(r,"taxRate")===""?18:importDecimal(col(r,"taxRate"),"Tax rate",{scale:3,max:100})),
              featured: /^(true|1|yes)$/i.test(col(r, "featured")),
              pictures: col(r, "pictures") || null, documents: col(r, "documents") || null,
              active: !/^(false|0|no)$/i.test(col(r, "active")),
            };
            if (exists[0]) {
              if(!(await can(user,"items","edit",tx)))throw new Error("Updating an existing item requires Edit permission");
              // Opening quantities belong to the original warehouse; never reset or relocate historical stock via master import.
              if(col(r,"openingStock")&&opening!==num(exists[0].openingStock))throw new Error("Existing opening stock cannot be changed by bulk import; use Stock Adjustment");
              if(whCode&&home?.id!==exists[0].warehouseId)throw new Error("Existing warehouse cannot be changed by bulk import; review stock first");
              const {openingStock:ignoredOpening,...updates}=vals;void ignoredOpening;
              await tx.update(items).set(updates).where(and(eq(items.id, exists[0].id), itemScope));
              successMessage = "Existing item updated";
            } else {
              if(opening!==0&&!home)throw new Error("warehouseCode is required for nonzero opening stock (positive or negative)");
              await tx.insert(items).values({ ...vals, warehouseId:home?.id??null, companyId: writeScope.companyId, branchId: writeScope.branchId });
              if(opening<0)successMessage = `Negative opening stock ${opening} imported in warehouse ${home!.code}; replenishment required.`;
            }
          } else if (entity === "salesman") {
            await tx.insert(salesmen).values({
              name: col(r, "name") || (()=>{throw new Error("Salesman name required")})(), phone: col(r, "phone") || null,
              area: col(r, "area") || null, commissionRate: String(masterDecimal(r,"commissionRate",3)),
              active: !/^(false|0|no)$/i.test(col(r, "active")),
              pictures: col(r, "pictures") || null, documents: col(r, "documents") || null,
              companyId: writeScope.companyId, branchId: writeScope.branchId,
            } as never);
          } else if (entity === "customer" || entity === "vendor") {
            await tx.insert(parties).values({
              type: entity, name: col(r, "name") || (()=>{throw new Error("Party name required")})(),
              cnic: col(r, "cnic") || null, ntn: col(r, "ntn") || null, strn: col(r, "strn") || null,
              phone: col(r, "phone") || null, mobile: col(r, "mobile") || null, email: col(r, "email") || null,
              area: col(r, "area") || null, city: col(r, "city") || null, province: col(r, "province") || null,
              filerStatus: col(r, "filerStatus") || "filer",
              salesTaxRegistered: /^(true|1|yes)$/i.test(col(r, "salesTaxRegistered")),
              openingBalance: String(masterDecimal(r,"openingBalance")),
              creditLimit: String(masterDecimal(r,"creditLimit")),
              contactPic: col(r, "pictures") || null, documents: col(r, "documents") || null,
              companyId: writeScope.companyId, branchId: writeScope.branchId,
            });
          } else {
            await tx.insert(accounts).values({
              code: col(r, "code"), name: col(r, "name") || col(r, "code"),
              type: col(r, "type") || "Expense",
              openingDebit: String(masterDecimal(r,"openingDebit")),
              openingCredit: String(masterDecimal(r,"openingCredit")),
              prevYearDebit: String(masterDecimal(r,"prevYearDebit")),
              prevYearCredit: String(masterDecimal(r,"prevYearCredit")),
              active: !/^(false|0|no)$/i.test(col(r, "active")),
              companyId: writeScope.companyId, branchId: writeScope.branchId,
            });
          }
        });
        ok++;
        results.push({ externalRef: label, sourceNo: String(rowNo), rowNos: [rowNo], status: "imported", message: successMessage });
      } catch (e) {
        const safe = masterImportError(e,entity);
        errors.push(`Row ${rowNo}: ${safe}`);
        results.push({ externalRef: label, sourceNo: String(rowNo), rowNos: [rowNo], status: "failed", message: safe });
      }
    }
    await audit(user.id, user.username, "import", entity, "bulk", { rows: ok, failed: errors.length });
    return NextResponse.json({ ok: true, imported: ok, duplicate: 0, failed: errors.length, errors, results });
  }

  /* Each financial group is posted by the same transaction pipeline as interactive entry. */
  if (!isFinancialImport(entity))return NextResponse.json({error:"Unsupported import entity"},{status:400});
  const docType=entity.toUpperCase();
  const permission=entity==="voucher"?"vouchers":entity==="receipt"?"customer_receipts":entity==="payment"?"vendor_payments":documentPermission(docType);
  if(!(await permitted(user,permission,"create")))return forbidden();
  const fieldErrors = new Map<number, string>();
  for (const row of input.rows) { const error = financialImportRowError(input, row, entity); if (error) fieldErrors.set(row.rowNo, error); }
  const assessment = assessImportRows(input, entity, fieldErrors);
  if (assessment.financialBlocked) {
    return NextResponse.json({
      error: "No transaction was posted. Fix the malformed or unidentified rows before retrying; partial financial groups cannot be imported.",
      imported: 0, duplicate: 0, failed: assessment.failures.size,
      results: input.rows.map(row => ({
        externalRef: input.get(row, "externalRef"), rowNos: [row.rowNo],
        status: assessment.failures.has(row.rowNo) ? "failed" : "blocked",
        message: assessment.failures.get(row.rowNo) || "Not posted because another row may belong to this transaction.",
      })),
    }, { status: 400 });
  }
  const groups = new Map(assessment.groups.map(group => [input.get(group[0], "externalRef").toUpperCase(), group]));
  if (groups.size > MAX_IMPORT_GROUPS) return NextResponse.json({error:"Use the bulk upload screen to batch more than "+MAX_IMPORT_GROUPS+" transactions."},{status:400});
  const invalidGroups = new Map<string, number[]>();
  for (const row of input.rows) if (assessment.failures.has(row.rowNo)) {
    const ref = input.get(row, "externalRef").toUpperCase();
    const numbers = invalidGroups.get(ref) ?? []; numbers.push(row.rowNo); invalidGroups.set(ref, numbers);
  }
  for (const [externalRef, rowNos] of invalidGroups) {
    const message = assessment.failures.get(rowNos[0])!;
    errors.push("Reference " + externalRef + " (row " + rowNos.join(", ") + "): " + message);
    results.push({externalRef, rowNos, status:"failed", message});
  }
  const scopeParty=scopedWhere(scopedUser,parties.companyId,parties.branchId,{allowCompanyWide:true});
  const scopeItem=scopedWhere(scopedUser,items.companyId,items.branchId,{allowCompanyWide:true});
  const scopeWh=scopedWhere(scopedUser,warehouses.companyId,warehouses.branchId,{branchOperational:true});
  const lookupNames=[...new Set(input.rows.flatMap(r=>[input.get(r,"partyName"),input.get(r,"linePartyName")]).filter(Boolean))];
  const lookupItems=[...new Set(input.rows.map(r=>input.get(r,"itemCode")).filter(Boolean))];
  const lookupAccounts=[...new Set(input.rows.map(r=>input.get(r,"accountCode")).filter(Boolean))];
  const [partyRows,itemRows,accountRows,whRows]=await Promise.all([
    lookupNames.length?db.select({id:parties.id,name:parties.name,type:parties.type}).from(parties).where(and(scopeParty,eq(parties.active,true),inArray(parties.name,lookupNames))):Promise.resolve([]),
    lookupItems.length?db.select({id:items.id,code:items.code,name:items.name,unit:items.unit}).from(items).where(and(scopeItem,eq(items.active,true),inArray(items.code,lookupItems))):Promise.resolve([]),
    lookupAccounts.length?db.select({id:accounts.id,code:accounts.code}).from(accounts).where(and(eq(accounts.companyId,writeScope.companyId),eq(accounts.active,true),inArray(accounts.code,lookupAccounts))):Promise.resolve([]),
    db.select({id:warehouses.id,code:warehouses.code}).from(warehouses).where(and(scopeWh,eq(warehouses.active,true))),
  ]);
  function unique<T>(rows:T[],label:string):T {
    if(rows.length!==1)throw new Error(rows.length?"Ambiguous "+label+"; use a unique reference":label+" was not found");
    return rows[0];
  }
  const partyId=(name:string,type:string)=>unique(partyRows.filter(p=>p.name===name&&p.type===type),type+" "+name).id;
  const money=(r:string[],key:string,positive=false)=>importDecimal(col(r,key),key,{positive,optional:!positive});
  const rate=(r:string[],key:string)=>col(r,key)===""?undefined:importDecimal(col(r,key),key,{scale:3,max:100});
  let duplicate=0;
  for (const [externalRef, group] of groups) {
    const rows=group.map(r=>r.cells),first=rows[0],rowNos=group.map(r=>r.rowNo);
    const sourceNo=col(first,entity==="voucher"?"voucherNo":"sourceVoucherNo")||undefined;
    try {
      if(sourceNo&&sourceNo.length>120)throw new Error("Source voucher number is too long");
      const fingerprint=importFingerprint(rows.map(r=>Object.fromEntries(input.headers.filter(h=>h!=="exampleRow").sort().map(h=>[h,col(r,h)]))));
      const prior=(await db.select({fingerprint:importReferences.fingerprint,localNo:importReferences.localNo}).from(importReferences).where(and(eq(importReferences.companyId,writeScope.companyId),eq(importReferences.branchId,writeScope.branchId),eq(importReferences.entity,entity),eq(importReferences.externalRef,externalRef))).limit(1))[0];
      if(prior){
        if(prior.fingerprint!==fingerprint||!prior.localNo)throw new Error("External reference already exists with different data; review the original transaction.");
        duplicate++;results.push({externalRef,sourceNo,rowNos,localNo:prior.localNo,status:"duplicate",message:"Identical source transaction already posted"});continue;
      }
      const date=validateImportDate(col(first,"date"));
      let payload:unknown,handler=saveDocument;
      const same=(fields:string[])=>{for(const f of fields)if(rows.some(r=>col(r,f)!==col(first,f)))throw new Error("Inconsistent "+f+" within one externalRef");};
      if(entity==="voucher"){
        same(["voucherNo","voucherType","date","narration"]);
        const voucherType=col(first,"voucherType").toUpperCase()||"JV";
        if(!["JV","BRV","BPV","CRV","CPV","ADJ"].includes(voucherType))throw new Error("Unsupported manual voucher type; import invoices and settlements through their own templates");
        const lines=rows.map(r=>{
          const code=col(r,"accountCode");const accountId=unique(accountRows.filter(a=>a.code===code),"Account "+code).id;
          const name=col(r,"linePartyName"),type=col(r,"linePartyType");
          if(type&&!["customer","vendor"].includes(type))throw new Error("linePartyType must be customer or vendor");
          const pid=name?partyId(name,type==="vendor"?"vendor":"customer"):null;
          return {accountId,debit:money(r,"debit"),credit:money(r,"credit"),partyId:pid,analyticalDistribution:col(r,"analyticalDistribution")||null};
        });
        validateVoucherLines(lines);
        payload={header:{voucherType,date,narration:col(first,"narration")||"Imported from CSV",...writeScope},lines};
        handler=saveVoucher;
      } else if(entity==="receipt"||entity==="payment"){
        const type=entity==="receipt"?"customer":"vendor";
        const name=col(first,"partyName");if(!name)throw new Error("partyName required");
        const kind=col(first,"kind").toLowerCase()||entity;
        if(![entity,"refund"].includes(kind))throw new Error("Invalid receipt/payment kind");
        const method=col(first,"method").toLowerCase()||"cash";
        if(!["cash","bank","cheque"].includes(method))throw new Error("Invalid cash/bank/cheque method");
        const chequeNo=col(first,"chequeNo"),chequeDate=col(first,"chequeDate");
        if(method==="cheque"&&(!chequeNo||!chequeDate))throw new Error("Cheque number and date required");
        const promiseDate=col(first,"promiseDate");
        payload={partyId:partyId(name,type),kind,method,date,amount:money(first,"amount",true),earlyDiscount:money(first,"earlyDiscount"),discount:money(first,"discount"),chequeNo:chequeNo||undefined,chequeDate:chequeDate?validateImportDate(chequeDate,"Cheque date"):undefined,narration:col(first,"narration")||"Imported from CSV",promiseDate:promiseDate?validateImportDate(promiseDate,"Promise date"):undefined,promiseAmount:col(first,"promiseAmount")?money(first,"promiseAmount"):undefined,promiseNote:col(first,"promiseNote")||undefined};
        handler=savePayment;
      } else {
        same(["docType","date","partyName","warehouseCode","linkedDocNo","paymentMode","paidAmount","transportCharges","laborCharges","buyerFilerStatus","validUntil","notes","documents"]);
        if(col(first,"docType")&&col(first,"docType").toUpperCase()!==docType)throw new Error("docType does not match selected import type");
        const partyName=col(first,"partyName");
        if(docType!=="ADJ"&&!partyName)throw new Error("partyName required");
        const party=docType==="ADJ"?null:partyId(partyName,PARTY_OF[docType]??"customer");
        const lines=rows.map(r=>{
          const code=col(r,"itemCode");const item=unique(itemRows.filter(i=>i.code===code),"Item "+code);
          const itemType=col(r,"itemType")||"goods",aitSection=col(r,"aitSection"),returnCondition=col(r,"returnCondition")||"normal",adjDirection=col(r,"adjDirection")||"in";
          if(!["goods","services"].includes(itemType)||!["normal","damaged","broken"].includes(returnCondition)||!["in","out"].includes(adjDirection)|| (aitSection&&!["goods","services","contract","none"].includes(aitSection)))throw new Error("Invalid item type, return condition, AIT section or adjustment direction");
          return {itemId:item.id,description:item.name,unit:item.unit,qty:money(r,"qty",true),rate:importDecimal(col(r,"rate"),"rate"),discountPct:rate(r,"discountPct")??0,salesTaxRate:rate(r,"salesTaxRate"),aitSection:aitSection||undefined,aitRate:rate(r,"aitRate"),itemType,returnCondition,adjDirection};
        });
        const whCode=col(first,"warehouseCode");
        const needsWarehouse=lines.some(l=>l.itemType==="goods");
        const wh=whCode?unique(whRows.filter(w=>w.code===whCode),"Warehouse "+whCode).id:needsWarehouse&&whRows.length===1?whRows[0].id:null;
        if(needsWarehouse&&!wh)throw new Error("warehouseCode is required when multiple warehouses exist");
        let linkedInvoiceId:number|undefined;
        if(col(first,"linkedDocNo")){
          const linked=(await db.select({id:documents.id}).from(documents).where(and(eq(documents.docNo,col(first,"linkedDocNo")),eq(documents.companyId,writeScope.companyId),eq(documents.branchId,writeScope.branchId))).limit(1))[0];
          if(!linked)throw new Error("Linked invoice not found");linkedInvoiceId=linked.id;
        }
        const paymentMode=col(first,"paymentMode")||"credit";
        if(!["credit","cash","bank","card","online","cheque"].includes(paymentMode))throw new Error("Invalid payment mode");
        const validUntil=col(first,"validUntil");
        const header={docType,date,partyId:party,warehouseId:wh,...writeScope,linkedInvoiceId,paymentMode,paidAmount:money(first,"paidAmount"),transportCharges:money(first,"transportCharges"),laborCharges:money(first,"laborCharges"),buyerFilerStatus:col(first,"buyerFilerStatus")||undefined,validUntil:validUntil?validateImportDate(validUntil,"Valid until"):null,notes:col(first,"notes")||"Imported from CSV ("+externalRef+")",documents:col(first,"documents")||null};
        payload={header,lines};
      }
      const headers=new Headers(req.headers);headers.delete("content-length");headers.set("content-type","application/json");
      const response=await runImportPosting({...writeScope,entity,externalRef,fingerprint,sourceNo,userId:user.id},()=>handler(new Request(req.url,{method:"POST",headers,body:JSON.stringify(payload)}),ctx));
      const info=await response.json().catch(()=>({}));
      if(!response.ok){if(info.duplicate&&info.localNo){duplicate++;results.push({externalRef,sourceNo,rowNos,localNo:info.localNo,status:"duplicate",message:"Identical source transaction already posted"});continue;}throw new Error(info.error||"Transaction rejected");}
      const localNo=info.document?.docNo??info.voucher?.voucherNo;
      if(!localNo)throw new Error("Posting returned no local reference; check the import receipt before retrying.");
      ok++;results.push({externalRef,sourceNo,rowNos,localNo,status:"imported",message:[sourceNo&&sourceNo!==localNo?"Source number mapped to a unique ERP number":"", ...(Array.isArray(info.stockWarnings)?info.stockWarnings:[])].filter(Boolean).join("; ")||undefined});
    }catch(e){
      const msg=e instanceof Error?e.message:"Transaction failed";
      const safe=/failed query|params:|select .* from|insert into/i.test(msg)?"Transaction rejected; check values and configuration":msg;
      errors.push("Reference "+externalRef+" (row "+group[0].rowNo+"): "+safe);
      results.push({externalRef,sourceNo,rowNos,status:"failed",message:safe});
    }
  }
  await audit(user.id,user.username,"import","bulk-"+entity,"bulk",{imported:ok,duplicate,failed:errors.length,companyId:writeScope.companyId,branchId:writeScope.branchId});
  return NextResponse.json({ok:true,imported:ok,duplicate,failed:errors.length,errors,results});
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
