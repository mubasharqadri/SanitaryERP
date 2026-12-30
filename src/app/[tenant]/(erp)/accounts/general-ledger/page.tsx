"use client";
import { useEffect, useState } from "react";
import { useApi, PageHead, Table, money, Btn, inputCls, LetterheadPrintWrapper, SearchSelect, type SearchOption, withTenantFileName } from "@/components/erp";

type AccOpt = { id: number; code: string; name: string; type: string };
type PartyOpt = { id: number; name: string; nameUrdu?: string | null; type: string };
type BranchOpt = { id: number; name: string; isHeadOffice?: boolean };

type GLRow = {
  id: number; date: string; voucherNo: string; voucherType: string;
  narration: string | null; vNarration: string | null;
  debit: string; credit: string; partyName: string; balance: number;
};
type GL = {
  account: AccOpt & { openingDebit?: string; openingCredit?: string };
  party: { id: number; name: string; type: string } | null;
  from: string; to: string;
  openingBalance: number; periodDr: number; periodCr: number; closingBalance: number;
  ledger: GLRow[];
};

/** Positive = Debit balance, negative = Credit balance */
function balLabel(n: number) {
  if (!n) return "—";
  return n > 0 ? `${money(n)} Dr` : `${money(-n)} Cr`;
}
function balCell(n: number) {
  if (!n) return "—";
  return n > 0 ? `${money(n)} Dr` : `${money(-n)} Cr`;
}

const today = new Date().toISOString().slice(0, 10);
const monthStart = today.slice(0, 8) + "01";

export default function GeneralLedgerPage() {
  const [accountId, setAccountId] = useState("");
  const [partySel, setPartySel] = useState(""); // "type:id" or "" = all parties
  const [branchSel, setBranchSel] = useState("session"); // session | all | <branchId>
  const [from, setFrom] = useState(monthStart);
  const [to, setTo] = useState(today);
  const [applied, setApplied] = useState({ from: monthStart, to: today });

  const { data: accData } = useApi<{ accounts: AccOpt[] }>("/api/accounts");
  const { data: partyData } = useApi<{ parties: PartyOpt[] }>("/api/parties");
  const { data: compData } = useApi<{ branches?: BranchOpt[] }>("/api/accounts?mode=comparative");

  // Deep-link preselect: ?accountId=12&partyId=3 (partyId matched across types)
  useEffect(() => {
    const t = setTimeout(() => {
    const q = new URLSearchParams(window.location.search);
    const a = q.get("accountId");
    if (a) setAccountId(a);
    const p = q.get("partyId");
    const f = q.get("from"); const t = q.get("to");
    if (f && t) { setFrom(f); setTo(t); setApplied({ from: f, to: t }); }
    if (p && partyData) {
      const hit = partyData.parties.find((x) => String(x.id) === p);
      if (hit) setPartySel(`${hit.type}:${hit.id}`);
    }
    }, 0);
    return () => clearTimeout(t);
  }, [partyData]);

  const accountOptions: SearchOption[] = (accData?.accounts ?? []).map((a) => ({
    value: a.id,
    label: `${a.code} — ${a.name} (${a.type})`,
    keywords: `${a.code} ${a.name} ${a.type}`,
  }));
  const partyOptions: SearchOption[] = (partyData?.parties ?? []).map((p) => ({
    value: `${p.type}:${p.id}`,
    label: `${p.name}${p.nameUrdu ? ` — ${p.nameUrdu}` : ""} (${p.type === "vendor" ? "Vendor" : "Customer"})`,
    keywords: `${p.name} ${p.nameUrdu ?? ""}`,
  }));
  const branches = compData?.branches ?? [];
  const partyId = partySel ? partySel.split(":")[1] : "";

  const glUrl = accountId
    ? `/api/reports?type=generalLedger&accountId=${accountId}&from=${applied.from}&to=${applied.to}` +
      (partyId ? `&partyId=${partyId}` : "") +
      (branchSel === "all" ? "&branch=all" : branchSel !== "session" ? `&branch=${branchSel}` : "")
    : null;
  const { data, loading } = useApi<GL>(glUrl);

  function excel() {
    const el = document.getElementById("gl-inner");
    if (!el || !data) return;
    const html = `<html><head><meta charset="utf-8"/><style>table{border-collapse:collapse}th,td{border:1px solid #cbd5e1;padding:5px;font-family:Arial}</style></head><body><h2>General Ledger — ${data.account.code} ${data.account.name}</h2>${el.innerHTML}</body></html>`;
    const url = URL.createObjectURL(new Blob([html], { type: "application/vnd.ms-excel" }));
    const a = document.createElement("a");
    a.href = url; a.download = withTenantFileName(`general_ledger_${data.account.code}.xls`);
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
  }

  const branchLabel = branchSel === "all" ? "All Branches (Consolidated)" : branchSel === "session" ? "Session Branch" : branches.find((b) => String(b.id) === branchSel)?.name ?? "Branch";
  const title = data
    ? `General Ledger — ${data.account.code} ${data.account.name}${data.party ? ` (${data.party.name} — ${data.party.type})` : ""} · ${branchLabel} · ${applied.from} to ${applied.to}`
    : "General Ledger";

  return (
    <div>
      <PageHead title="📒 General Ledger" sub="ہر اکاؤنٹ / پارٹی کا تفصیلی کھاتہ — تمام برانچز، منتخب برانچ یا consolidated"
        actions={<>
          <Btn tone="ghost" onClick={excel} disabled={!data}>📊 Excel</Btn>
          <Btn onClick={() => window.print()} disabled={!data}>🖨️ Print A4 / PDF</Btn>
        </>} />

      {/* ---------- Filters ---------- */}
      <div className="no-print mb-4 flex flex-wrap items-end gap-3 rounded-xl border bg-white p-4 shadow-sm">
        <div className="min-w-[300px] flex-1">
          <span className="mb-1 block text-xs font-semibold text-slate-500">اکاؤنٹ / Account *</span>
          <SearchSelect value={accountId} onChange={(v) => setAccountId(String(v))} options={accountOptions}
            placeholder="🔍 اکاؤنٹ منتخب کریں — code / نام لکھیں…" searchPlaceholder="Code / name / type…" />
        </div>
        <div className="min-w-[260px] flex-1">
          <span className="mb-1 block text-xs font-semibold text-slate-500">پارٹی فلٹر / Party (اختیاری)</span>
          <SearchSelect value={partySel} onChange={(v) => setPartySel(String(v))} options={partyOptions}
            placeholder="— تمام پارٹیز (All parties) —" searchPlaceholder="نام یا اردو نام…" />
        </div>
        <div>
          <span className="mb-1 block text-xs font-semibold text-slate-500">برانچ / Branch</span>
          <select className={inputCls} style={{ width: "auto" }} value={branchSel} onChange={(e) => setBranchSel(e.target.value)}>
            <option value="session">🏢 میری برانچ (Session)</option>
            <option value="all">🌐 تمام برانچز — Consolidated</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}{b.isHeadOffice ? " (HO)" : ""}</option>)}
          </select>
        </div>
        <div><span className="mb-1 block text-xs font-semibold text-slate-500">From</span>
          <input type="date" className={inputCls} style={{ width: "auto" }} value={from} onChange={(e) => setFrom(e.target.value)} /></div>
        <div><span className="mb-1 block text-xs font-semibold text-slate-500">To</span>
          <input type="date" className={inputCls} style={{ width: "auto" }} value={to} onChange={(e) => setTo(e.target.value)} /></div>
        <Btn small onClick={() => setApplied({ from, to })}>Apply</Btn>
      </div>

      {!accountId ? (
        <div className="rounded-2xl border border-dashed bg-white p-10 text-center text-slate-500">
          <div className="text-4xl">📒</div>
          <div className="mt-2 font-semibold text-slate-700">پہلے اکاؤنٹ منتخب کریں</div>
          <div className="text-xs">اوپر سرچ سے اکاؤنٹ چنیں — چاہیں تو پارٹی یا برانچ فلٹر بھی لگائیں۔</div>
        </div>
      ) : loading || !data ? (
        <div className="text-slate-500">Loading ledger…</div>
      ) : (
        <>
          {/* ---------- Summary cards ---------- */}
          <div className="no-print mb-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
            {([
              ["Opening Balance (شروع بیلنس)", balLabel(data.openingBalance), "text-slate-800"],
              ["Total Debit (کل ڈیبٹ)", money(data.periodDr), "text-emerald-700"],
              ["Total Credit (کل کریڈٹ)", money(data.periodCr), "text-rose-700"],
              ["Closing Balance (آخری بیلنس)", balLabel(data.closingBalance), data.closingBalance >= 0 ? "text-indigo-800" : "text-amber-800"],
            ] as const).map(([label, val, cls]) => (
              <div key={label} className="rounded-xl border bg-white p-3 shadow-sm">
                <div className="text-[11px] font-semibold text-slate-500">{label}</div>
                <div className={`mt-0.5 text-lg font-extrabold ${cls}`}>{val}</div>
              </div>
            ))}
          </div>

          <div className="rounded-xl border bg-white p-2 text-[11px] text-slate-500">
            اکاؤنٹ: <b className="text-slate-800">{data.account.code} — {data.account.name}</b> ({data.account.type})
            {data.party && <> · پارٹی سب-لیجر: <b className="text-slate-800">{data.party.name}</b> ({data.party.type})</>}
            {" "}· برانچ: <b className="text-slate-800">{branchLabel}</b> · مدت: <b className="text-slate-800">{applied.from} تا {applied.to}</b>
          </div>

          <div className="print-area">
            <LetterheadPrintWrapper title={title} layout="A4">
              <div id="gl-inner">
                <Table head={["Date", "Voucher", "Party", "Narration", "Debit", "Credit", "Balance"]}>
                  <tr className="border-b bg-slate-50 font-bold text-slate-700">
                    <td className="px-2 py-1.5" colSpan={4}>Opening Balance (Brought Forward)</td>
                    <td className="px-2 py-1.5 text-right">—</td>
                    <td className="px-2 py-1.5 text-right">—</td>
                    <td className="px-2 py-1.5 text-right font-extrabold">{balCell(data.openingBalance)}</td>
                  </tr>
                  {data.ledger.map((l) => (
                    <tr key={l.id} className="text-[12px]">
                      <td className="whitespace-nowrap px-2 py-1.5">{String(l.date).slice(0, 10)}</td>
                      <td className="whitespace-nowrap px-2 py-1.5 font-mono text-[11px]">{l.voucherType} · {l.voucherNo}</td>
                      <td className="px-2 py-1.5">{l.partyName}</td>
                      <td className="px-2 py-1.5 text-slate-600">{l.narration || l.vNarration || "—"}</td>
                      <td className="px-2 py-1.5 text-right">{Number(l.debit) ? money(Number(l.debit)) : "—"}</td>
                      <td className="px-2 py-1.5 text-right">{Number(l.credit) ? money(Number(l.credit)) : "—"}</td>
                      <td className="px-2 py-1.5 text-right font-semibold">{balCell(l.balance)}</td>
                    </tr>
                  ))}
                  {data.ledger.length === 0 && (
                    <tr><td className="px-2 py-6 text-center text-slate-400" colSpan={7}>اس مدت میں کوئی اندراج نہیں — No entries in this period</td></tr>
                  )}
                  <tr className="border-t-2 border-slate-900 bg-slate-100 font-extrabold">
                    <td className="px-2 py-2 uppercase" colSpan={4}>Closing Balance</td>
                    <td className="px-2 py-2 text-right">{money(data.periodDr)}</td>
                    <td className="px-2 py-2 text-right">{money(data.periodCr)}</td>
                    <td className="px-2 py-2 text-right">{balCell(data.closingBalance)}</td>
                  </tr>
                </Table>
              </div>
            </LetterheadPrintWrapper>
          </div>
        </>
      )}
    </div>
  );
}
