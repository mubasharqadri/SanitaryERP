"use client";
import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { isLookupImportEntity } from "@/lib/lookup-import";
import { useApi, PageHead, Card, Btn, inputCls, useToast, useTenantSlug } from "@/components/erp";
import { splitImportBatches, csvRows, isFinancialImport, MAX_IMPORT_FILE_BYTES } from "@/lib/bulk-import";

type Rights = { canUpload: boolean; canDownload: boolean; canUploadLookups: boolean; isAdmin: boolean; entities: string[] };

const LABELS: Record<string, string> = {
  item: "📦 Items / Product Catalog",
  brands: "🏷️ Brands",
  categories: "🗂️ Categories",
  colors: "🎨 Colors",
  sizes: "📏 Sizes",
  designs: "🔶 Designs",
  units: "📐 Units of Measure",
  salesman: "🧑‍💼 Salesmen (with pictures)",
  customer: "👥 Customers",
  vendor: "🏭 Vendors",
  account: "🗂️ Chart of Accounts",
  voucher: "📒 Vouchers (JV/BRV/BPV/CRV/CPV)",
  receipt: "💵 Customer Receipts / Refunds",
  payment: "💸 Vendor Payments / Refunds",
  sinv: "🧮 Sales Invoices",
  sret: "↩️ Sales Returns (with condition)",
  pinv: "📥 Purchase Invoices",
  pret: "↩️ Purchase Returns (with condition)",
  so: "🧾 Sales Orders",
  po: "📑 Purchase Orders",
  quot: "📝 Quotations",
  adj: "🔧 Adjustment Invoices",
};

export default function DataUploadPage() {
  return <Suspense fallback={<div className="p-8 text-center text-slate-500">Loading bulk transfer…</div>}><DataUploadForm /></Suspense>;
}

function DataUploadForm() {
  const tenant = useTenantSlug();
  const { data: rights, loading } = useApi<Rights>("/api/import?action=rights");
  const search = useSearchParams();
  const [entity, setEntity] = useState(() => search.get("entity") || "item");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress,setProgress]=useState({completed:0,total:0});
  type ResultRow={externalRef:string;sourceNo?:string;localNo?:string;status:string;message?:string};
  type ImportResult={imported:number;duplicate:number;failed:number;errors:string[];results:ResultRow[]};
  const [result, setResult] = useState<ImportResult | null>(null);
  const { msg, setMsg, toast } = useToast();

  const selectedEntity = rights?.entities.includes(entity) ? entity : "item";

  const lookup = isLookupImportEntity(selectedEntity);
  const canUpload = rights?.canUpload && (!lookup || rights.canUploadLookups);

  async function doImport() {
    if (!file) return setMsg("!Choose a CSV file first");
    if(file.size>20*1024*1024)return setMsg("!Save your file in CSV chunks below 20 MiB.");
    setBusy(true); setResult(null);setProgress({completed:0,total:0});
    const total:ImportResult={imported:0,duplicate:0,failed:0,errors:[],results:[]};
    try {
      const batches=splitImportBatches(await file.text(),selectedEntity);
      if(batches.some(b=>new Blob([b]).size>MAX_IMPORT_FILE_BYTES))throw new Error("A transaction or batch exceeds 2 MiB; divide the source file into smaller files.");
      setProgress({completed:0,total:batches.length});
      for(let i=0;i<batches.length;i++){
        const fd=new FormData();fd.append("entity",selectedEntity);fd.append("file",new File([batches[i]],"batch-"+(i+1)+".csv",{type:"text/csv"}));
        const res=await fetch(`/${tenant}/api/import`,{method:"POST",body:fd});
        const d=await res.json();
        if(!res.ok)throw new Error("Batch "+(i+1)+": "+(d.error||"Import failed"));
        total.imported+=d.imported??0;total.duplicate+=d.duplicate??0;total.failed+=d.failed??0;
        total.errors.push(...(d.errors??[]).map((e:string)=>"Batch "+(i+1)+": "+e));
        total.results.push(...(d.results??[]).map((r:ResultRow)=>lookup?{...r,sourceNo:"Batch "+(i+1)+", row "+(r.sourceNo??"")}:r));
        setResult({...total,errors:[...total.errors],results:[...total.results]});setProgress({completed:i+1,total:batches.length});
      }
      setMsg(`Imported ${total.imported}, skipped ${total.duplicate} duplicate(s), ${total.failed} failed`);
      if(!total.failed)setFile(null);
    } catch (e) {
      setResult({...total});setMsg("!" + (e instanceof Error ? e.message : "Import failed") + (total.imported?" Previous successful batches are saved. Review the results before retrying. Identical financial external references and lookup names are safely skipped.":""));
    } finally { setBusy(false); }
  }
  function downloadResults(){
    if(!result)return;
    const safe=(v:unknown)=>{const s=String(v??"");return /^[=+@\-\t\r]/.test(s)?"'"+s:s;};
    const body=csvRows([lookup?["name","sourceRow","masterId","status","message"]:["externalRef","sourceNo","localNo","status","message"],...result.results.map(r=>[r.externalRef,r.sourceNo,r.localNo,r.status,r.message].map(safe))]);
    const url=URL.createObjectURL(new Blob(["\uFEFF"+body],{type:"text/csv;charset=utf-8"}));const a=document.createElement("a");a.href=url;a.download=selectedEntity+"-import-results.csv";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }

  if (loading || !rights) return <div className="p-8 text-center text-slate-500">Loading transfer rights…</div>;

  if (!rights.canUpload && !rights.canDownload) {
    return (
      <div>
        <PageHead title="📤 Bulk Data Transfer" sub="Import data from other software" />
        <Card>
          <div className="py-10 text-center">
            <div className="text-4xl">🔒</div>
            <h3 className="mt-3 font-bold">No transfer rights</h3>
            <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">
              Your account cannot upload or download bulk data. Ask an administrator to grant <b>Upload</b> / <b>Download</b> under
              <b> Settings → Permissions → Bulk Data Transfer Rights</b>.
            </p>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div>
      <PageHead title="📤 Bulk Data Transfer" sub="Migrate master data and transactions from any other software via CSV"
        actions={<>
          {rights.canDownload && <a href={`/${tenant}/api/import?action=template&entity=${selectedEntity}`} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">⬇️ Download Template</a>}
        </>} />

      <div className={`mb-4 rounded-xl border p-3 text-sm ${rights.canUpload ? "border-emerald-300 bg-emerald-50 text-emerald-800" : "border-amber-300 bg-amber-50 text-amber-800"}`}>
        {rights.isAdmin && <b>Administrator — </b>}
        Upload: <b>{rights.canUpload ? "allowed" : "blocked"}</b> · Download: <b>{rights.canDownload ? "allowed" : "blocked"}</b>
        {!rights.canUpload && " — you may download templates but not import."}
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card>
          <h3 className="mb-3 font-bold">1️⃣ Choose data type</h3>
          <select className={inputCls} disabled={busy} value={selectedEntity} onChange={(e) => { setEntity(e.target.value); setResult(null); setFile(null); setProgress({completed:0,total:0}); }}>
            {rights.entities.filter(k=>LABELS[k]).map((k) => <option key={k} value={k}>{LABELS[k]}</option>)}
          </select>
          {rights.canDownload && (
            <a href={`/${tenant}/api/import?action=template&entity=${selectedEntity}`} className="mt-3 block rounded-lg bg-indigo-600 py-2 text-center text-sm font-semibold text-white hover:bg-indigo-700">⬇️ Download {selectedEntity} CSV template</a>
          )}
          {rights.canDownload && lookup && <a href={`/${tenant}/api/import?action=template&entity=${selectedEntity}&format=xlsx`} className="mt-2 block rounded-lg border border-indigo-200 py-2 text-center text-sm font-semibold text-indigo-700 hover:bg-indigo-50">⬇️ Download Excel (.xlsx)</a>}
          {lookup && <div className="mt-3 rounded-lg border border-indigo-100 bg-indigo-50 p-3 text-xs text-indigo-900">
            <b>Company-wide master data</b><p className="mt-1">Name (required), Urdu name, active status and sort order. Existing names are skipped without changes, including case differences. Keep EXAMPLE rows marked. Save the Excel Data sheet as CSV UTF-8 before uploading.</p>
          </div>}
          <div className="mt-3 rounded-lg bg-slate-50 p-3 text-xs text-slate-600">
            <b>How it works</b>
            <ol className="mt-1 list-decimal space-y-0.5 pl-4">
              <li>Download the CSV template for the data type.</li>
              <li>Fill it from your old software export.</li>
              <li>Save as UTF-8 CSV in Excel and upload. Rows are validated and transactions posted as complete groups.</li>
            </ol>
            <p className="mt-2">Master item codes are updated only with Edit permission; attribute master imports skip existing names; other masters add new records. Financial imports are grouped by externalRef and posted with full stock and accounting effects. Retry identical references safely.</p>
          </div>
        </Card>

        <Card className="lg:col-span-2">
          <h3 className="mb-3 font-bold">2️⃣ Upload filled CSV</h3>
          {canUpload ? (
            <>
              <input key={selectedEntity} type="file" disabled={busy} accept=".csv,text/csv" onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                className="w-full rounded-lg border border-dashed border-slate-300 p-6 text-sm" />
              <div className="mt-3 flex items-center gap-3">
                <Btn tone="success" onClick={doImport} disabled={busy || !file}>{busy ? "Importing…" : `⬆️ Import ${selectedEntity} data`}</Btn>
                {file && <span className="text-xs text-slate-500">{file.name} · {(file.size / 1024).toFixed(1)} KB</span>}
              </div>
            </>
          ) : (
            <div className="rounded-lg bg-amber-50 p-6 text-center text-sm text-amber-800">{lookup && rights.canUpload ? "These company-wide masters require Items (Edit) permission as well as Bulk Upload." : "Upload is blocked for your account."}</div>
          )}

          {progress.total>0 && <div className="mt-3"><progress className="h-3 w-full" value={progress.completed} max={progress.total}/><p className="text-xs text-slate-500">{progress.completed} of {progress.total} batches completed</p></div>}
          {result && (
            <div className={`mt-4 rounded-xl p-3 text-sm ${result.failed ? "bg-amber-50 text-amber-900" : "bg-emerald-50 text-emerald-900"}`}>
              <b>{result.imported}</b> {isFinancialImport(selectedEntity)?"transaction(s)":"row(s)"} imported, <b>{result.duplicate}</b> already imported, <b>{result.failed}</b> rejected.
              {result.results.length>0 && <button onClick={downloadResults} className="ml-3 rounded border px-3 py-1 font-semibold">{lookup ? "Download row results" : "Download results and number mapping"}</button>}
              {result.errors.length > 0 && (
                <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs">
                  {result.errors.slice(0,25).map((e, i) => <li key={i}>{e}</li>)}
                </ul>
              )}
            </div>
          )}

          <div className="mt-5 border-t pt-3">
            <h4 className="mb-2 text-sm font-bold">Notes per type</h4>
            <div className="grid gap-2 text-xs text-slate-600 sm:grid-cols-2">
              <div className="rounded-lg bg-slate-50 p-2"><b>Items</b> — code, prices, opening stock, HS code, tax class and multiple picture URLs (comma separated).</div>
              <div className="rounded-lg bg-slate-50 p-2"><b>Brands, Categories, Colors, Sizes, Designs, Units</b> — Import before Items; match the master names in your item file. Existing masters are preserved.</div>
              <div className="rounded-lg bg-slate-50 p-2"><b>Salesmen</b> — pictures column accepts face photo, CNIC front/back, resume URLs.</div>
              <div className="rounded-lg bg-slate-50 p-2"><b>Transactions</b> — Use one unique externalRef per document; repeat it on its lines. Provide warehouseCode for goods. Repeated identical references are skipped.</div>
              <div className="rounded-lg bg-slate-50 p-2"><b>Vouchers</b> — include matching debit/credit lines with one externalRef. Unique valid voucher numbers are preserved, conflicts renumbered. Import invoices or receipts/payments separately to avoid duplicating their generated vouchers.</div>
            </div>
          </div>
        </Card>
      </div>
      {toast}
    </div>
  );
}
