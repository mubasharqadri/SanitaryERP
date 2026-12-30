"use client";
import { useState } from "react";
import { Btn, inputCls, withTenantFileName } from "@/components/erp";

export type FinMode = "branch" | "consolidated";

/** Period state for the financial-statement reports (Cash Flow / Funds Flow / Notes). */
export function useFinPeriod() {
  const today = new Date().toISOString().slice(0, 10);
  const yearStart = `${today.slice(0, 4)}-01-01`;
  const [from, setFrom] = useState(yearStart);
  const [to, setTo] = useState(today);
  const [applied, setApplied] = useState({ from: yearStart, to: today });
  const [mode, setMode] = useState<FinMode>("branch");
  return { from, to, setFrom, setTo, applied, setApplied, mode, setMode };
}

export function FinToolbar({ p }: { p: ReturnType<typeof useFinPeriod> }) {
  return (
    <div className="no-print mb-4 flex flex-wrap items-end gap-3 rounded-xl border bg-white p-4 shadow-sm">
      <div>
        <span className="mb-1 block text-xs font-semibold text-slate-500">From</span>
        <input type="date" className={inputCls} style={{ width: "auto" }} value={p.from} onChange={(e) => p.setFrom(e.target.value)} />
      </div>
      <div>
        <span className="mb-1 block text-xs font-semibold text-slate-500">To</span>
        <input type="date" className={inputCls} style={{ width: "auto" }} value={p.to} onChange={(e) => p.setTo(e.target.value)} />
      </div>
      <div>
        <span className="mb-1 block text-xs font-semibold text-slate-500">برانچ موڈ / Branch Mode</span>
        <div className="flex gap-1">
          {([["branch", "🏢 Branch"], ["consolidated", "🌐 Consolidated"]] as const).map(([k, label]) => (
            <button key={k} type="button" onClick={() => p.setMode(k)}
              className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-bold ${p.mode === k ? "border-indigo-600 bg-indigo-600 text-white" : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"}`}>{label}</button>
          ))}
        </div>
      </div>
      <Btn small onClick={() => p.setApplied({ from: p.from, to: p.to })}>Apply</Btn>
    </div>
  );
}

export function modeLabel(mode: FinMode) {
  return mode === "consolidated" ? "Consolidated (All Branches)" : "Branch";
}

/** Excel export from a rendered block's HTML (same pattern as TB/BS/P&L). */
export function excelFromInner(id: string, title: string, filename: string) {
  const el = document.getElementById(id);
  if (!el) return;
  const html = `<html><head><meta charset="utf-8"/><style>table{border-collapse:collapse}th,td{border:1px solid #cbd5e1;padding:5px;font-family:Arial}</style></head><body><h2>${title}</h2>${el.innerHTML}</body></html>`;
  const url = URL.createObjectURL(new Blob([html], { type: "application/vnd.ms-excel" }));
  const a = document.createElement("a");
  a.href = url; a.download = withTenantFileName(filename);
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
}
