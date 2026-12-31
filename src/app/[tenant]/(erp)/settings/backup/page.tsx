"use client";
import { useState } from "react";
import { PageHead, Card, Btn, useTenantSlug, withTenantFileName, useApi, inputCls } from "@/components/erp";

type Lifecycle={mode:"demo"|"live"|"unmanaged";eligible:boolean;confirmation?:string;counts?:Record<string,number>;activatedAt?:string|null};
const COUNT_LABELS:Record<string,string>={documents:"Invoices, orders & returns",vouchers:"Vouchers incl. receipts/payments",items:"Items",parties:"Customers / suppliers",salesmen:"Salesmen",stockMoves:"Stock movements",paymentPromises:"Payment promises",recoveries:"Recovery entries",imports:"Import references",attachments:"Attachments"};
export default function BackupPage() {
  const tenant=useTenantSlug();
  const {data:lifecycle,loading}=useApi<Lifecycle>("/api/demo-lifecycle");
  const [busy,setBusy]=useState(false);
  const [working,setWorking]=useState(false);
  const [password,setPassword]=useState("");
  const [confirmation,setConfirmation]=useState("");
  const [backupAcknowledged,setBackupAcknowledged]=useState(false);
  const [notice,setNotice]=useState("");
  const [done,setDone]=useState(false);
  async function download() {
    setBusy(true);
    try {
      const res=await fetch(`/${tenant}/api/backup`);
      if(!res.ok)throw new Error("Business data export failed");
      const blob=await res.blob(),url=URL.createObjectURL(blob),a=document.createElement("a");
      a.href=url;a.download=withTenantFileName(`sanitary-erp-export-${new Date().toISOString().slice(0,10)}.json`);
      a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    }catch(e){setNotice(e instanceof Error?e.message:"Export failed");}
    finally{setBusy(false);}
  }
  async function activate() {
    if(!lifecycle?.eligible||confirmation!==lifecycle.confirmation||!backupAcknowledged||!password)return;
    setWorking(true);setNotice("");
    try{
      const res=await fetch(`/${tenant}/api/demo-lifecycle`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({password,confirmation,backupAcknowledged})});
      const result=await res.json();
      if(!res.ok)throw new Error(result.error||"Activation failed");
      setDone(true);setNotice(result.attachmentCleanupPending? `Live activation complete. ${result.attachmentCleanupPending} private files require storage cleanup by the service operator.`:"Live activation complete. Demo business records were removed; users and basic configuration were preserved.");
    }catch(e){setNotice(e instanceof Error?e.message:"Activation failed. Check tenant status before retrying.");}
    finally{setPassword("");setWorking(false);}
  }
  return <div>
    <PageHead title="💾 Backup & Go-Live Setup" sub="Export business data and activate an explicitly provisioned demo tenant"/>
    <Card>
      <div className="py-4 text-center">
        <div className="text-4xl">💾</div><h3 className="mt-3 text-lg font-bold">Business Data Export</h3>
        <p className="mx-auto mt-1 max-w-xl text-sm text-slate-500">Download the tenant&apos;s business records and settings as JSON. This excludes password hashes and secret storage credentials, so it is not a disaster-recovery database backup. Keep a provider backup before activating Live.</p>
        <div className="mt-4"><Btn onClick={download} disabled={busy||working}>{busy?"Preparing…":"⬇️ Download Business Export (JSON)"}</Btn></div>
      </div>
    </Card>
    <div className="mt-4">
      <Card>
        <h3 className="text-lg font-bold">🚀 Demo to Live</h3>
        {done?<div className="mt-3 rounded-lg border border-emerald-300 bg-emerald-50 p-4 text-emerald-900"><p>{notice}</p><p className="mt-2">All prior sessions have been revoked. Sign in with your existing user credentials and enter opening balances, items, customers and suppliers before creating transactions.</p><a className="mt-3 inline-block rounded bg-emerald-700 px-4 py-2 text-white" href={`/${tenant}/login`}>Sign in to Live ERP</a></div>:loading?<p className="mt-3">Checking tenant status…</p>:!lifecycle?.eligible?<div className="mt-3 rounded-lg bg-slate-50 p-4 text-sm">Status: <b>{lifecycle?.mode==="live"?"Live":lifecycle?.mode==="demo"?"Demo — administrator only":"Existing / unmanaged tenant"}</b>. Demo reset is not available. Existing databases are never inferred to be demo from their names or records.</div>:<>
          <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"><b>Demo mode — all business entries are trial data.</b> Activation irreversibly removes every trial record for this tenant, including records you entered while evaluating. It cannot be run again in Live mode.</div>
          <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">{Object.entries(lifecycle.counts??{}).map(([key,value])=><div key={key} className="rounded border bg-slate-50 p-3"><div className="text-sm text-slate-600">{COUNT_LABELS[key]??key}</div><b className="text-lg">{value}</b></div>)}</div>
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            <div className="rounded bg-rose-50 p-3 text-sm"><b className="text-rose-900">Removed / reset</b><p>Invoices, returns, quotations, orders, receipts, payments, cheques, vouchers, stock, imports, trial customers/vendors/items/salesmen, item-specific masters, recovery and rate history, demo files, dummy opening/prior-year balances, document numbering, and old sessions. FBR synchronization remains disabled until configured.</p></div>
            <div className="rounded bg-emerald-50 p-3 text-sm"><b className="text-emerald-900">Retained</b><p>Company and branches, warehouses, login users and passwords, roles, permissions, Chart of Accounts with zero balances, currencies, units, tax settings, city/area masters, letterhead text and standard Walk-in customer. Reupload live logos or profile photos after activation.</p></div>
          </div>
          <form className="mt-5 space-y-3" onSubmit={e=>{e.preventDefault();void activate();}}>
            <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={backupAcknowledged} disabled={working} onChange={e=>setBackupAcknowledged(e.target.checked)} /><span>I have saved a database backup or export and understand that every trial business record will be permanently removed.</span></label>
            <label className="block text-sm font-semibold">Type exactly <code>{lifecycle.confirmation}</code><input className={inputCls} value={confirmation} onChange={e=>setConfirmation(e.target.value)} disabled={working} autoComplete="off"/></label>
            <label className="block text-sm font-semibold">Administrator password<input className={inputCls} type="password" value={password} onChange={e=>setPassword(e.target.value)} disabled={working} autoComplete="current-password"/></label>
            <button className="rounded bg-rose-700 px-4 py-2 font-semibold text-white disabled:opacity-50" type="submit" disabled={working||busy||!backupAcknowledged||confirmation!==lifecycle.confirmation||!password}>{working?"Activating Live — please wait…":"Permanently Clear Demo & Activate Live"}</button>
          </form>
          {notice&&<p role="alert" className="mt-3 text-sm text-rose-800">{notice}</p>}
        </>}
      </Card>
    </div>
  </div>;
}
