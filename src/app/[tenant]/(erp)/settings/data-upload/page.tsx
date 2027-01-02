"use client";
import { Suspense, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { isLookupImportEntity } from "@/lib/lookup-import";
import { useApi, PageHead, Card, Btn, inputCls, useToast, useTenantSlug } from "@/components/erp";
import { csvRows, decodeImportFile, importDelimiterLabel, isFinancialImport } from "@/lib/bulk-import";
import { prepareImport, mergeBatchOutcomes, sourceRowLabel, sourceRowReference, reportSafeCell, type PreparedImport, type RowOutcome, type ImportStatus, type ServerResult } from "@/lib/import-preflight";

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
  const [reading, setReading] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [fileError, setFileError] = useState("");
  const [progress,setProgress]=useState({completed:0,total:0});
  const [prepared, setPrepared] = useState<PreparedImport | null>(null);
  const [outcomes, setOutcomes] = useState<Record<number, RowOutcome>>({});
  const [transactions, setTransactions] = useState({ imported: 0, duplicate: 0, failed: 0 });
  const [filter, setFilter] = useState<"all" | ImportStatus>("all");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const { setMsg, toast } = useToast();

  const selectedEntity = rights?.entities.includes(entity) ? entity : "item";
  const lookup = isLookupImportEntity(selectedEntity);
  const canUpload = rights?.canUpload && (!lookup || rights.canUploadLookups);
  const financial = isFinancialImport(selectedEntity);
  const statuses: {status:ImportStatus; label:string; css:string}[] = [
    {status:"ready",label:"Ready",css:"bg-blue-100 text-blue-800"},
    {status:"imported",label:"Imported",css:"bg-emerald-100 text-emerald-800"},
    {status:"duplicate",label:"Duplicate / skipped",css:"bg-amber-100 text-amber-900"},
    {status:"failed",label:"Rejected",css:"bg-red-100 text-red-800"},
    {status:"blocked",label:"Not posted",css:"bg-slate-200 text-slate-700"},
    {status:"unknown",label:"Verify before retry",css:"bg-rose-100 text-rose-800"},
    {status:"example",label:"Example (ignored)",css:"bg-slate-100 text-slate-500"},
  ];
  const sourceRows = useMemo(() => prepared ? [...prepared.input.rows, ...prepared.input.examples].sort((a,b)=>a.rowNo-b.rowNo) : [], [prepared]);
  const counts = useMemo(() => {
    const c = { ready:0, imported:0, duplicate:0, failed:0, blocked:0, unknown:0, example:0 };
    for (const outcome of Object.values(outcomes)) c[outcome.status]++;
    return c;
  }, [outcomes]);
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return sourceRows.filter(row => {
      const outcome = outcomes[row.rowNo];
      return (filter === "all" || outcome?.status === filter) &&
        (!term || String(row.rowNo).includes(term) || row.cells.some(cell => cell.toLowerCase().includes(term)) || outcome?.message.toLowerCase().includes(term) || outcome?.localNo?.toLowerCase().includes(term));
    });
  }, [sourceRows, outcomes, filter, query]);
  const pageSize = 50, pageCount = Math.max(1, Math.ceil(filtered.length/pageSize)), visiblePage = Math.min(page,pageCount);
  const visibleRows = filtered.slice((visiblePage-1)*pageSize, visiblePage*pageSize);

  function clearSelection() {
    setFile(null); setPrepared(null); setOutcomes({}); setAttempted(false); setFileError("");
    setProgress({completed:0,total:0}); setTransactions({imported:0,duplicate:0,failed:0});
    setFilter("all"); setQuery(""); setPage(1);
  }
  async function validateFile(chosen: File | null) {
    clearSelection(); setFile(chosen);
    if (!chosen) return;
    if (!/\.(csv|tsv|txt)$/i.test(chosen.name)) { setFileError("Choose the Data sheet saved as CSV UTF-8 or Unicode Text (TSV), not an Excel workbook."); return; }
    if (chosen.size > 20*1024*1024) { setFileError("File exceeds 20 MiB. Divide it into smaller data files."); return; }
    setReading(true);
    try {
      const next = prepareImport(await decodeImportFile(chosen), selectedEntity);
      setPrepared(next); setOutcomes(next.outcomes);
      if (next.plan.financialBlocked) setFileError("Financial import blocked: a malformed or unidentified row could belong to another transaction. Fix all highlighted source rows first.");
    } catch (e) { setFileError(e instanceof Error ? e.message : "Could not read the selected file."); }
    finally { setReading(false); }
  }

  async function doImport() {
    if (!file || !prepared || !prepared.plan.batches.length || attempted || !canUpload) return;
    setBusy(true); setAttempted(true); setFileError(""); setFilter("all"); setPage(1);
    const batches=prepared.plan.batches;
    setProgress({completed:0,total:batches.length});
    let current={...outcomes};
    const totals={imported:0,duplicate:0,failed:0};
    let batchIndex=0;
    try {
      for (;batchIndex<batches.length;batchIndex++) {
        const batch=batches[batchIndex];
        const fd=new FormData();
        fd.append("entity",selectedEntity);
        fd.append("file",new File([batch.csv],"batch-"+(batchIndex+1)+".csv",{type:"text/csv"}));
        const res=await fetch(`/${tenant}/api/import`,{method:"POST",body:fd});
        const d=await res.json().catch(()=>null);
        if (d && Array.isArray(d.results)) current=mergeBatchOutcomes(current,batch,d.results as ServerResult[]);
        else current=mergeBatchOutcomes(current,batch,[]);
        setOutcomes({...current});
        if(!res.ok || !d) throw new Error("Batch "+(batchIndex+1)+": "+(d?.error||"Import response unavailable."));
        totals.imported+=d.imported??0; totals.duplicate+=d.duplicate??0; totals.failed+=d.failed??0;
        setTransactions({...totals}); setProgress({completed:batchIndex+1,total:batches.length});
        if(batch.originalRows.some(row=>current[row].status==="unknown")) throw new Error("The server did not provide a result for every source row. Check the register before retrying.");
      }
      const values = Object.values(current);
      setMsg(`Import complete: ${values.filter(x=>x.status==="imported").length} source rows imported, ${values.filter(x=>x.status==="duplicate").length} skipped, ${values.filter(x=>x.status==="failed").length} rejected.`);
    } catch (e) {
      // A lost response may have committed data. Never automatically retry it,
      // or label those rows failed without authoritative server results.
      for (const row of batches[batchIndex]?.originalRows??[]) if(current[row]?.status==="ready")current[row]={status:"unknown",message:"Request outcome not confirmed. Check the register before retrying."};
      for (const batch of batches.slice(batchIndex+1)) for (const row of batch.originalRows) if(current[row]?.status==="ready") current[row]={status:"blocked",message:"Not sent: import stopped at an earlier batch."};
      setOutcomes({...current});
      setFileError((e instanceof Error ? e.message : "Import failed")+" Earlier confirmed records remain saved. Download row results before retrying.");
    } finally { setBusy(false); }
  }
  function downloadResults() {
    if(!prepared)return;
    const header=["sourceRow","status","message","sourceNo","localNo",...prepared.input.headers,"extraFields"];
    const body=csvRows([header,...sourceRows.map(row=>{
      const outcome=outcomes[row.rowNo];
      return [sourceRowLabel(row),outcome?.status,outcome?.message,outcome?.sourceNo,outcome?.localNo,
        ...prepared.input.headers.map((_,i)=>row.cells[i]??""),row.cells.slice(prepared.input.headers.length).join(" | ")].map(reportSafeCell);
    })]);
    const url=URL.createObjectURL(new Blob(["\uFEFF"+body],{type:"text/csv;charset=utf-8"}));
    const a=document.createElement("a");a.href=url;a.download=selectedEntity+"-import-results.csv";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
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
      <PageHead title="📤 Bulk Data Transfer" sub="Validate spreadsheet files, review every row, then safely import master data or transactions"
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
          <select className={inputCls} disabled={busy || reading} value={selectedEntity} onChange={(e) => { setEntity(e.target.value); clearSelection(); }}>
            {rights.entities.filter(k=>LABELS[k]).map((k) => <option key={k} value={k}>{LABELS[k]}</option>)}
          </select>
          {rights.canDownload && (
            <a href={`/${tenant}/api/import?action=template&entity=${selectedEntity}`} className="mt-3 block rounded-lg bg-indigo-600 py-2 text-center text-sm font-semibold text-white hover:bg-indigo-700">⬇️ Download {selectedEntity} CSV template</a>
          )}
          {rights.canDownload && lookup && <a href={`/${tenant}/api/import?action=template&entity=${selectedEntity}&format=xlsx`} className="mt-2 block rounded-lg border border-indigo-200 py-2 text-center text-sm font-semibold text-indigo-700 hover:bg-indigo-50">⬇️ Download Excel (.xlsx)</a>}
          {lookup && <div className="mt-3 rounded-lg border border-indigo-100 bg-indigo-50 p-3 text-xs text-indigo-900">
            <b>Company-wide master data</b><p className="mt-1">Name (required), Urdu name, active status and sort order. Existing names are skipped without changes, including case differences. Keep EXAMPLE rows marked. CSV UTF-8, tab-separated Unicode Text, and semicolon-delimited CSV are accepted. Inch marks are preserved when properly quoted.</p>
          </div>}
          <div className="mt-3 rounded-lg bg-slate-50 p-3 text-xs text-slate-600">
            <b>How it works</b>
            <ol className="mt-1 list-decimal space-y-0.5 pl-4">
              <li>Download the CSV template for the data type.</li>
              <li>Fill it from your old software export.</li>
              <li>Save as CSV UTF-8 or Unicode Text. Select the file to preview each source row and its validation status.</li>
              <li>Import the ready rows. Unbalanced or invalid financial transactions are never posted partially.</li>
            </ol>
            <p className="mt-2">Master item codes are updated only with Edit permission; attribute master imports skip existing names; other masters add new records. Financial imports are grouped by externalRef and posted with full stock and accounting effects. Retry identical references safely.</p>
          </div>
        </Card>

        <Card className="lg:col-span-2">
          <h3 className="mb-3 font-bold">2️⃣ Select and validate file</h3>
          {canUpload ? (
            <>
              <label className="block text-xs font-semibold text-slate-600" htmlFor="import-file">CSV / TSV / Unicode Text</label>
              <input id="import-file" key={selectedEntity} type="file" disabled={busy || reading} accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain"
                onChange={(e)=>{ const selected=e.target.files?.[0]??null;e.target.value="";void validateFile(selected); }}
                className="mt-1 w-full rounded-lg border border-dashed border-slate-300 p-5 text-sm" />
              {file && <p className="mt-2 text-xs text-slate-500">{file.name} · {(file.size/1024).toFixed(1)} KB{prepared ? " · Detected: "+importDelimiterLabel(prepared.input.delimiter) : ""}</p>}
              {reading && <p role="status" className="mt-3 text-sm text-indigo-700">Validating source file…</p>}
            </>
          ) : (
            <div className="rounded-lg bg-amber-50 p-6 text-center text-sm text-amber-800">{lookup && rights.canUpload ? "These company-wide masters require Items (Edit) permission as well as Bulk Upload." : "Upload is blocked for your account."}</div>
          )}
          {fileError && <div role="alert" className="mt-3 whitespace-pre-wrap rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800"><b>Action needed:</b> {fileError}</div>}
          {prepared && (
            <div className="mt-4 space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                {statuses.filter(item=>counts[item.status]>0).map(item=><button key={item.status} onClick={()=>{setFilter(item.status);setPage(1);}} className={`rounded-full px-3 py-1 text-xs font-semibold ${item.css}`} aria-pressed={filter===item.status}>{item.label}: {counts[item.status].toLocaleString()}</button>)}
                <button className="rounded-full border px-3 py-1 text-xs font-semibold" onClick={()=>{setFilter("all");setPage(1);}}>All {sourceRows.length.toLocaleString()} rows</button>
              </div>
              <p className="text-xs text-slate-600">{attempted ? "Results refer to the original file's line numbers, including blank and example rows." : "Ready means local validation passed; database checks, duplicates and transaction authorization are verified on import. Nothing has been uploaded yet."}</p>
              {financial && attempted && <p className="rounded-lg bg-indigo-50 px-3 py-2 text-xs text-indigo-900">Confirmed transactions: {transactions.imported} posted · {transactions.duplicate} already imported · {transactions.failed} rejected by the server. The table below includes every source line.</p>}
              <div className="flex flex-wrap items-center gap-2">
                <Btn tone="success" onClick={doImport} disabled={busy||reading||attempted||!canUpload||!prepared.plan.batches.length}>{busy ? "Importing…" : attempted ? "Import finished / stopped" : `Import ${counts.ready.toLocaleString()} ready row(s)`}</Btn>
                <button type="button" onClick={downloadResults} className="rounded-lg border px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">⬇️ Download all row results (CSV)</button>
                {attempted && !busy && <span className="text-xs text-slate-500">Choose a corrected file to retry. Review confirmed records first.</span>}
              </div>
              {progress.total>0 && <div><progress className="h-3 w-full" value={progress.completed} max={progress.total}/><p className="text-xs text-slate-500">{progress.completed} of {progress.total} batches confirmed</p></div>}
              <div className="rounded-lg border border-slate-200">
                <div className="flex flex-wrap gap-2 border-b p-3">
                  <label className="sr-only" htmlFor="import-row-filter">Filter row status</label>
                  <select id="import-row-filter" className="rounded border p-2 text-xs" value={filter} onChange={e=>{setFilter(e.target.value as "all"|ImportStatus);setPage(1);}}>
                    <option value="all">All statuses</option>{statuses.map(item=><option key={item.status} value={item.status}>{item.label}</option>)}
                  </select>
                  <label className="sr-only" htmlFor="import-row-search">Search source rows</label>
                  <input id="import-row-search" placeholder="Search row no., name, code, or error" className="min-w-44 flex-1 rounded border p-2 text-xs" value={query} onChange={e=>{setQuery(e.target.value);setPage(1);}} />
                </div>
                <div className="overflow-x-auto">
                  <table className="min-w-full text-left text-xs">
                    <thead className="bg-slate-100"><tr>{["Source line(s)","Record / reference","Source values","Status","Explanation / ERP no."].map(h=><th key={h} scope="col" className="whitespace-nowrap p-2 font-semibold">{h}</th>)}</tr></thead>
                    <tbody>
                      {visibleRows.map(row=>{
                        const o=outcomes[row.rowNo];
                        const status=statuses.find(x=>x.status===o?.status);
                        const reference=sourceRowReference(prepared.input,row);
                        const values=prepared.input.headers.flatMap((h,i)=>h!=="exampleRow"&&row.cells[i]?.trim()?[h+": "+row.cells[i]]:[]).join(" · ");
                        return <tr key={row.rowNo} className="border-t align-top">
                          <td className="whitespace-nowrap p-2 font-mono">{sourceRowLabel(row)}</td>
                          <td className="max-w-40 break-words p-2 font-semibold">{reference}</td>
                          <td className="max-w-64 break-words p-2" title={values}>{values.length>220?values.slice(0,220)+"…":values||"—"}</td>
                          <td className="whitespace-nowrap p-2"><span className={"rounded px-2 py-1 font-semibold "+(status?.css??"")}>{status?.label??"Pending"}</span></td>
                          <td className="min-w-44 break-words p-2">{o?.message}{o?.localNo&&<div className="mt-1 font-semibold text-indigo-700">ERP: {o.localNo}</div>}{financial&&o?.sourceNo&&<div className="text-slate-500">Source: {o.sourceNo}</div>}</td>
                        </tr>;
                      })}
                      {visibleRows.length===0&&<tr><td colSpan={5} className="p-5 text-center text-slate-500">No rows match this filter.</td></tr>}
                    </tbody>
                  </table>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 border-t p-3 text-xs">
                  <span>Showing {filtered.length?((visiblePage-1)*pageSize+1):0}–{Math.min(visiblePage*pageSize,filtered.length)} of {filtered.length.toLocaleString()} source rows</span>
                  <div className="flex items-center gap-2">
                    <button type="button" className="rounded border px-2 py-1 disabled:opacity-40" disabled={visiblePage<=1} onClick={()=>setPage(visiblePage-1)}>Previous</button>
                    <span>Page {visiblePage} of {pageCount}</span>
                    <button type="button" className="rounded border px-2 py-1 disabled:opacity-40" disabled={visiblePage>=pageCount} onClick={()=>setPage(visiblePage+1)}>Next</button>
                  </div>
                </div>
              </div>
            </div>
          )}

          <div className="mt-5 border-t pt-3">
            <h4 className="mb-2 text-sm font-bold">Notes per type</h4>
            <div className="grid gap-2 text-xs text-slate-600 sm:grid-cols-2">
              <div className="rounded-lg bg-slate-50 p-2"><b>Items</b> — code, prices, opening stock (positive or negative, with warehouseCode for nonzero stock), HS code, tax class and multiple picture URLs (comma separated). Existing items retain their original opening stock and warehouse.</div>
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
