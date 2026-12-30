"use client";
import { useState } from "react";
import { useApi, PageHead, money, Btn, LetterheadPrintWrapper, withTenantFileName } from "@/components/erp";
import { PeriodBar, LedgerModal, usePeriod } from "../trial/page";

type Acc = { id: number; code: string; name: string; type: string; periodDr: number; periodCr: number; prevYearDebit: string; prevYearCredit: string };

export default function PLPage() {
  const { from, to, setFrom, setTo } = usePeriod();
  const [showPrev, setShowPrev] = useState(true);
  const [showZero, setShowZero] = useState(true);
  const [mode, setMode] = useState<"branch" | "consolidated" | "comparative">("branch");
  const { data, loading, reload } = useApi<{ accounts: Acc[]; branches?: Array<{ id: number; name: string }>; byBranch?: Record<number, Record<number, { dr: number; cr: number }>> }>(`/api/accounts?from=${from}&to=${to}&mode=${mode}`);
  const branches = data?.branches ?? [];
  const byBranch = data?.byBranch ?? {};
  const comparative = mode === "comparative" && branches.length > 0;
  const bVal = (a: Acc, bid: number, kind: "inc" | "exp") => { const v = byBranch[a.id]?.[bid]; if (!v) return 0; return kind === "inc" ? v.cr - v.dr : v.dr - v.cr; };
  const bTotal = (list: Acc[], bid: number, kind: "inc" | "exp") => list.reduce((x, a) => x + bVal(a, bid, kind), 0);
  const modeLabel = mode === "consolidated" ? "Consolidated (All Branches)" : mode === "comparative" ? "Comparative (Branch-wise)" : "Branch";
  const [ledgerAcc, setLedgerAcc] = useState<number | null>(null);

  const acc = data?.accounts ?? [];
  const isZeroPL = (a: Acc) => Math.abs(a.periodDr - a.periodCr) < 0.005 && (!showPrev || Math.abs(Number(a.prevYearDebit) - Number(a.prevYearCredit)) < 0.005);
  const income = acc.filter((a) => a.type === "Income" && (showZero || !isZeroPL(a)));
  const expense = acc.filter((a) => a.type === "Expense" && (showZero || !isZeroPL(a)));
  const tInc = income.reduce((a, r) => a + (r.periodCr - r.periodDr), 0);
  const pInc = income.reduce((a, r) => a + (Number(r.prevYearCredit) - Number(r.prevYearDebit)), 0);
  const tExp = expense.reduce((a, r) => a + (r.periodDr - r.periodCr), 0);
  const pExp = expense.reduce((a, r) => a + (Number(r.prevYearDebit) - Number(r.prevYearCredit)), 0);
  const net = tInc - tExp, netP = pInc - pExp;
  const bNet = (bid: number) => bTotal(income, bid, "inc") - bTotal(expense, bid, "exp");
  const span = (showPrev ? 3 : 2) + (comparative ? branches.length : 0);

  function excel() {
    const el = document.getElementById("pl-inner");
    if (!el) return;
    const html = `<html><head><meta charset="utf-8"/><style>table{border-collapse:collapse}th,td{border:1px solid #cbd5e1;padding:5px;font-family:Arial}</style></head><body><h2>Profit &amp; Loss (${from} to ${to})</h2>${el.innerHTML}</body></html>`;
    const url = URL.createObjectURL(new Blob([html], { type: "application/vnd.ms-excel" }));
    const a = document.createElement("a");
    a.href = url; a.download = withTenantFileName(`profit_loss_${from}_${to}.xls`);
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
  }

  const Row = ({ a, kind }: { a: Acc; kind: "inc" | "exp" }) => (
    <tr className="border-b border-slate-100 text-[12px]">
      <td className="px-5 py-1.5">{a.code} — {a.name}</td>
      <td className="px-3 py-1.5 text-right">{money(kind === "inc" ? a.periodCr - a.periodDr : a.periodDr - a.periodCr)}</td>
      {comparative && branches.map((b) => (
        <td key={b.id} className="px-3 py-1.5 text-right text-slate-600">{bVal(a, b.id, kind) ? money(bVal(a, b.id, kind)) : "—"}</td>
      ))}
      {showPrev && <td className="px-3 py-1.5 text-right">{money(kind === "inc" ? Number(a.prevYearCredit) - Number(a.prevYearDebit) : Number(a.prevYearDebit) - Number(a.prevYearCredit))}</td>}
      <td className="no-print"><button className="text-xs font-bold text-indigo-600 hover:underline" onClick={() => setLedgerAcc(a.id)}>Ledger</button></td>
    </tr>
  );
  const bcCells = (list: Acc[], kind: "inc" | "exp") => comparative ? branches.map((b) => <td key={b.id} className="px-3 py-2 text-right">{money(bTotal(list, b.id, kind))}</td>) : null;

  return (
    <div>
      <PageHead title="📈 Profit & Loss" sub="Period statement with account-level ledger drill-down"
        actions={<><Btn tone="ghost" onClick={excel}>📊 Excel</Btn><Btn tone="ghost" onClick={() => window.print()}>🖨️ A4 / PDF</Btn></>} />

      <PeriodBar from={from} to={to} setFrom={setFrom} setTo={setTo} showPrev={showPrev} setShowPrev={setShowPrev} onApply={reload}
        extra={<label className="flex items-center gap-1.5 pb-2 text-[11px] font-semibold text-slate-600">
          <input type="checkbox" checked={showZero} onChange={(e) => setShowZero(e.target.checked)} className="h-4 w-4" />
          0 بیلنس اکاؤنٹس دکھائیں (Show zero-balance accounts)
        </label>} />
      <div className="no-print mb-3 flex items-center gap-1">
        <span className="mr-1 text-[11px] font-semibold text-slate-500">برانچ موڈ:</span>
        {([["branch", "🏢 Branch"], ["consolidated", "🌐 Consolidated"], ["comparative", "📊 Comparative"]] as const).map(([k, label]) => (
          <button key={k} type="button" onClick={() => setMode(k)} className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-bold ${mode === k ? "border-indigo-600 bg-indigo-600 text-white" : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"}`}>{label}</button>
        ))}
      </div>

      {loading ? <div className="text-slate-500">Loading…</div> : (
        <div className="print-area">
          <LetterheadPrintWrapper title={`Profit & Loss — ${modeLabel} (${from} to ${to})`} layout="A4">
            <div id="pl-inner">
              <table className="w-full border-collapse text-sm">
                <thead><tr className="border-b-2 border-slate-900 bg-slate-50 text-left font-bold">
                  <th className="px-3 py-2">Particulars</th><th className="px-3 py-2 text-right">Current Period</th>
                  {comparative && branches.map((b) => <th key={b.id} className="px-3 py-2 text-right">{b.name}</th>)}
                  {showPrev && <th className="px-3 py-2 text-right">Previous Year</th>}<th className="no-print" />
                </tr></thead>
                <tbody>
                  <tr className="border-y bg-slate-50 font-extrabold text-emerald-800"><td className="px-3 py-2" colSpan={span + 1}>1. REVENUE / INCOME</td></tr>
                  {income.map((a) => <Row key={a.id} a={a} kind="inc" />)}
                  <tr className="border-y border-emerald-200 bg-emerald-50/60 font-bold"><td className="px-3 py-2 uppercase">Total Revenue (A)</td>
                    <td className="px-3 py-2 text-right">{money(tInc)}</td>{bcCells(income, "inc")}{showPrev && <td className="px-3 py-2 text-right">{money(pInc)}</td>}<td className="no-print" /></tr>

                  <tr className="border-y bg-slate-50 font-extrabold text-rose-800"><td className="px-3 py-2" colSpan={span + 1}>2. OPERATING EXPENSES</td></tr>
                  {expense.map((a) => <Row key={a.id} a={a} kind="exp" />)}
                  <tr className="border-y border-rose-200 bg-rose-50/60 font-bold"><td className="px-3 py-2 uppercase">Total Expenses (B)</td>
                    <td className="px-3 py-2 text-right">{money(tExp)}</td>{bcCells(expense, "exp")}{showPrev && <td className="px-3 py-2 text-right">{money(pExp)}</td>}<td className="no-print" /></tr>

                  <tr className={`border-y-2 border-slate-900 text-lg font-extrabold ${net >= 0 ? "bg-emerald-100 text-emerald-900" : "bg-rose-100 text-rose-900"}`}>
                    <td className="px-3 py-2.5">NET PROFIT / (LOSS) (A − B)</td>
                    <td className="px-3 py-2.5 text-right">{money(net)}</td>
                    {comparative && branches.map((b) => <td key={b.id} className="px-3 py-2.5 text-right">{money(bNet(b.id))}</td>)}
                    {showPrev && <td className="px-3 py-2.5 text-right">{money(netP)}</td>}<td className="no-print" />
                  </tr>
                </tbody>
              </table>
            </div>
          </LetterheadPrintWrapper>
        </div>
      )}
      <LedgerModal accountId={ledgerAcc} onClose={() => setLedgerAcc(null)} />
    </div>
  );
}
