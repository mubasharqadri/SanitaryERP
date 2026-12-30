"use client";
import { useMemo, useState } from "react";
import { api, useApi, PageHead, Btn, inputCls, Table, Badge, Modal, money } from "@/components/erp";

type Sheet = { id: number; salesmanId: number | null; salesmanName: string; date: string; area: string | null; city: string | null; targetAmount: string; collectedAmount: string; promiseCount: number; entryCount: number };
type Sum = { salesmanId: number; name: string; target: number; collected: number; pct: number; sheets: number; promises: number; entries: number };
type Pt = { date: string; collected: number };

export default function RecoveryReportPage() {
  const today = new Date().toISOString().slice(0, 10);
  const monthStart = today.slice(0, 7) + "-01";
  const [salesmanId, setSalesmanId] = useState("");
  const [from, setFrom] = useState(monthStart);
  const [to, setTo] = useState(today);
  const { data: smData } = useApi<{ rows: Array<{ id: number; name: string }> }>("/api/admin?entity=salesmen");
  const { data, loading } = useApi<{ sheets: Sheet[]; summary: Sum[]; series: Pt[] }>(
    `/api/recovery?view=report&from=${from}&to=${to}${salesmanId ? `&salesmanId=${salesmanId}` : ""}`);
  const [detail, setDetail] = useState<{ sheet: Sheet; entries: Array<{ id: number; partyName: string; collectedAmount: string; promiseDate: string | null; promiseAmount: string | null; voucherNo: string | null }> } | null>(null);

  const sheets = data?.sheets ?? [];
  const summary = useMemo(() => data?.summary ?? [], [data]);
  const series = data?.series ?? [];
  const totals = useMemo(() => summary.reduce((a, s) => ({ target: a.target + s.target, collected: a.collected + s.collected, promises: a.promises + s.promises, sheets: a.sheets + s.sheets }), { target: 0, collected: 0, promises: 0, sheets: 0 }), [summary]);
  const maxPt = Math.max(1, ...series.map((p) => p.collected));

  async function openSheet(sh: Sheet) {
    try {
      const det = await api<{ sheet: Sheet; entries: Array<{ id: number; partyName: string; collectedAmount: string; promiseDate: string | null; promiseAmount: string | null; voucherNo: string | null }> }>(`/api/recovery?view=sheet&id=${sh.id}`);
      setDetail({ sheet: { ...det.sheet, salesmanName: sh.salesmanName }, entries: det.entries });
    } catch { /* ignore */ }
  }

  return (
    <div>
      <PageHead title="🎯 Recovery Report" sub="Salesman کا Target بمقابلہ وصولی — تاریخچہ اور گراف"
        actions={<><select value={salesmanId} onChange={(e) => setSalesmanId(e.target.value)} className={inputCls} style={{ width: "auto" }}>
          <option value="">تمام Salesmen</option>
          {(smData?.rows ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <input type="date" className={inputCls} value={from} onChange={(e) => setFrom(e.target.value)} style={{ width: "auto" }} />
        <input type="date" className={inputCls} value={to} onChange={(e) => setTo(e.target.value)} style={{ width: "auto" }} />
        <Btn tone="ghost" onClick={() => window.print()}>🖨️ Print</Btn></>} />

      <div className="mb-3 grid gap-2 sm:grid-cols-4">
        <div className="rounded-xl border bg-white p-3 shadow-sm"><div className="text-xs text-slate-500">🎯 کل Target (تفویض شدہ بقایا)</div><div className="text-lg font-extrabold text-indigo-700">Rs {money(totals.target)}</div></div>
        <div className="rounded-xl border bg-emerald-200 bg-emerald-50 p-3"><div className="text-xs text-emerald-700">💰 کل وصولی (Recovered)</div><div className="text-lg font-extrabold text-emerald-800">Rs {money(totals.collected)}</div></div>
        <div className="rounded-xl border bg-white p-3 shadow-sm"><div className="text-xs text-slate-500">🤝 وعدے (Promises)</div><div className="text-lg font-extrabold">{totals.promises}</div></div>
        <div className="rounded-xl border bg-white p-3 shadow-sm"><div className="text-xs text-slate-500">📋 Sheets (دن)</div><div className="text-lg font-extrabold">{totals.sheets}</div></div>
      </div>

      {series.length > 0 && (
        <div className="mb-4 rounded-2xl border bg-white p-4 shadow-sm">
          <div className="mb-2 text-sm font-bold">📈 روزانہ وصولی (گراف)</div>
          <div className="flex h-44 items-end gap-1 overflow-x-auto border-b pb-0">
            {series.map((p) => (
              <div key={p.date} className="flex min-w-[26px] flex-1 flex-col items-center justify-end" title={`${p.date} — Rs ${money(p.collected)}`}>
                <div className="text-[9px] font-bold text-emerald-700">{p.collected >= maxPt * 0.35 ? money(p.collected) : ""}</div>
                <div className="w-full rounded-t bg-emerald-500" style={{ height: `${Math.max(2, Math.round((p.collected / maxPt) * 120))}px` }} />
              </div>
            ))}
          </div>
          <div className="flex gap-1 overflow-x-auto pt-1">
            {series.map((p) => <div key={p.date} className="min-w-[26px] flex-1 text-center text-[9px] text-slate-400">{p.date.slice(5)}</div>)}
          </div>
        </div>
      )}

      {loading ? <div className="text-slate-500">Loading…</div> : (
        <>
          <Table head={["Salesman", "Target", "Recovered", "％", "Sheets", "وقوعات (Entries)", "Promises"]}>
            {summary.filter((s) => s.sheets > 0 || salesmanId).map((s) => (
              <tr key={s.salesmanId}>
                <td className="px-3 py-2 font-medium">{s.name}</td>
                <td className="px-3 py-2 text-right">{money(s.target)}</td>
                <td className="px-3 py-2 text-right font-bold text-emerald-700">{money(s.collected)}</td>
                <td className="px-3 py-2 text-right"><Badge tone={s.pct >= 80 ? "green" : s.pct >= 40 ? "amber" : "red"}>{s.pct}%</Badge></td>
                <td className="px-3 py-2 text-right">{s.sheets}</td>
                <td className="px-3 py-2 text-right">{s.entries}</td>
                <td className="px-3 py-2 text-right">{s.promises}</td>
              </tr>
            ))}
            {summary.filter((s) => s.sheets > 0).length === 0 && <tr><td colSpan={7} className="px-3 py-6 text-center text-slate-400">اس مدت میں کوئی recovery sheet نہیں</td></tr>}
          </Table>

          <h3 className="mb-2 mt-5 font-bold">📋 Sheets — تاریخچہ (کسی sheet پر کلک کریں تفصیل کے لیے)</h3>
          <div className="print-area"><Table head={["Date", "Salesman", "Area / City", "Target", "Collected", "Promises", "Entries"]}>
            {sheets.map((sh) => (
              <tr key={sh.id} className="cursor-pointer hover:bg-slate-50" onClick={() => openSheet(sh)}>
                <td className="px-3 py-2 font-mono text-xs">{String(sh.date).slice(0, 10)}</td>
                <td className="px-3 py-2 font-medium">{sh.salesmanName}</td>
                <td className="px-3 py-2 text-xs">{[sh.area, sh.city].filter(Boolean).join(", ") || "—"}</td>
                <td className="px-3 py-2 text-right">{money(sh.targetAmount)}</td>
                <td className="px-3 py-2 text-right font-bold text-emerald-700">{money(sh.collectedAmount)}</td>
                <td className="px-3 py-2 text-right">{sh.promiseCount}</td>
                <td className="px-3 py-2 text-right">{sh.entryCount}</td>
              </tr>
            ))}
            {sheets.length === 0 && <tr><td colSpan={7} className="px-3 py-6 text-center text-slate-400">—</td></tr>}
          </Table></div>
        </>
      )}

      {detail && (
        <Modal title={`💼 Recovery Sheet #${detail.sheet.id} — ${detail.sheet.salesmanName} · ${String(detail.sheet.date).slice(0, 10)}`} onClose={() => setDetail(null)}>
          <Table head={["Customer", "Collected", "وعدہ", "Receipt"]}>
            {detail.entries.map((e) => (
              <tr key={e.id}>
                <td className="px-3 py-2 font-medium">{e.partyName}</td>
                <td className="px-3 py-2 text-right font-bold">{Number(e.collectedAmount) > 0 ? money(e.collectedAmount) : "—"}</td>
                <td className="px-3 py-2 text-xs">{e.promiseDate ? `${String(e.promiseDate).slice(0, 10)}${e.promiseAmount ? ` · ${money(e.promiseAmount)}` : ""}` : "—"}</td>
                <td className="px-3 py-2 font-mono text-xs">{e.voucherNo ?? "—"}</td>
              </tr>
            ))}
          </Table>
          <div className="mt-3 flex justify-between font-bold"><span>کل وصولی:</span><span className="text-emerald-700">Rs {money(detail.sheet.collectedAmount)}</span></div>
        </Modal>
      )}
    </div>
  );
}
