"use client";
import { Fragment, useMemo, useState } from "react";
import { useApi, PageHead, Table, money, Btn, Badge, LetterheadPrintWrapper, SearchInput, withTenantFileName, useTenantPath } from "@/components/erp";

type OLine = {
  lineId: number; itemId: number | null; description: string | null;
  qty: number; unit: string | null; rate: number; amount: number;
  delivered: number; remaining: number; deliveredAmount: number; remainingAmount: number;
};
type ORow = {
  id: number; docNo: string; date: string; status: string; derivedStatus: string;
  partyId: number | null; partyName: string; grandTotal: number; validUntil: string | null;
  lines: OLine[];
};
type Resp = {
  kind: string; target: string; rows: ORow[];
  summary: { orders: number; complete: number; partial: number; pending: number; orderedValue: number; deliveredValue: number; remainingValue: number };
};

const statusTone = (s: string): "green" | "amber" | "blue" | "slate" =>
  s === "Complete" ? "green" : s === "Partially Delivered" ? "amber" : "blue";

function Bar({ done, total }: { done: number; total: number }) {
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  return (
    <div className="flex items-center gap-2">
      <div className="h-2 w-24 overflow-hidden rounded-full bg-slate-200">
        <div className={`h-full rounded-full ${pct >= 100 ? "bg-emerald-500" : pct > 0 ? "bg-amber-500" : "bg-slate-300"}`} style={{ width: `${pct}%` }} />
      </div>
      <span className="text-[11px] font-semibold text-slate-600">{pct}%</span>
    </div>
  );
}

export default function OrderFulfilmentPage() {
  const tp = useTenantPath();
  const [kind, setKind] = useState<"SO" | "PO">("SO");
  const [statusF, setStatusF] = useState("All");
  const [q, setQ] = useState("");
  const [openId, setOpenId] = useState<number | null>(null);
  const { data, loading } = useApi<Resp>(`/api/reports?type=orderPending&kind=${kind}`);

  const rows = useMemo(() => {
    let r = data?.rows ?? [];
    if (statusF !== "All") r = r.filter((x) => x.derivedStatus === statusF);
    if (q.trim()) {
      const needle = q.trim().toLowerCase();
      r = r.filter((x) => `${x.docNo} ${x.partyName}`.toLowerCase().includes(needle));
    }
    return r;
  }, [data, statusF, q]);

  const s = data?.summary;
  const targetLabel = kind === "SO" ? "Sales Invoices" : "Purchase Invoices";
  const orderHref = tp(kind === "SO" ? "/inventory/sales-orders" : "/inventory/purchase-orders");
  const createLabel = kind === "SO" ? "🧾 Invoice بنائیں (ایسے آرڈر سے)" : "🧾 Purchase Invoice بنائیں";

  function excel() {
    const el = document.getElementById("of-inner");
    if (!el) return;
    const html = `<html><head><meta charset="utf-8"/><style>table{border-collapse:collapse}th,td{border:1px solid #cbd5e1;padding:5px;font-family:Arial}</style></head><body><h2>Order Fulfilment — ${kind} → ${data?.target ?? ""}</h2>${el.innerHTML}</body></html>`;
    const url = URL.createObjectURL(new Blob([html], { type: "application/vnd.ms-excel" }));
    const a = document.createElement("a");
    a.href = url; a.download = withTenantFileName(`order_fulfilment_${kind}.xls`);
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
  }

  return (
    <div>
      <PageHead title="🚚 Order Fulfilment Report" sub="آرڈر کے باقی بمقابلہ مکمل آئٹمز / مقداریں / رقوم — Sales Orders → Invoices اور Purchase Orders → Purchase Invoices"
        actions={<>
          <Btn tone="ghost" onClick={excel} disabled={!data}>📊 Excel</Btn>
          <Btn onClick={() => window.print()} disabled={!data}>🖨️ Print A4 / PDF</Btn>
        </>} />

      <div className="no-print mb-4 flex flex-wrap items-end gap-3 rounded-xl border bg-white p-4 shadow-sm">
        <div>
          <span className="mb-1 block text-xs font-semibold text-slate-500">آرڈر کی قسم / Order Type</span>
          <div className="flex gap-1">
            <button type="button" onClick={() => { setKind("SO"); setOpenId(null); }}
              className={`rounded-lg border px-3 py-1.5 text-xs font-bold ${kind === "SO" ? "border-indigo-600 bg-indigo-600 text-white" : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"}`}>🧾 Sales Orders → Invoices</button>
            <button type="button" onClick={() => { setKind("PO"); setOpenId(null); }}
              className={`rounded-lg border px-3 py-1.5 text-xs font-bold ${kind === "PO" ? "border-indigo-600 bg-indigo-600 text-white" : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"}`}>📑 Purchase Orders → Purchase Invoices</button>
          </div>
        </div>
        <div>
          <span className="mb-1 block text-xs font-semibold text-slate-500">حالت / Status</span>
          <div className="flex gap-1">
            {["All", "Pending", "Partially Delivered", "Complete"].map((f) => (
              <button key={f} type="button" onClick={() => setStatusF(f)}
                className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-bold ${statusF === f ? "border-indigo-600 bg-indigo-600 text-white" : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"}`}>{f}</button>
            ))}
          </div>
        </div>
        <div className="min-w-[220px] flex-1">
          <span className="mb-1 block text-xs font-semibold text-slate-500">سرچ / Search</span>
          <SearchInput value={q} onChange={setQ} placeholder="Doc No / پارٹی کا نام…" />
        </div>
      </div>

      {s && (
        <div className="no-print mb-3 grid grid-cols-2 gap-3 lg:grid-cols-6">
          {([
            ["Total Orders (کل آرڈرز)", String(s.orders), "text-slate-800"],
            ["Complete (مکمل)", String(s.complete), "text-emerald-700"],
            ["Partial (جزوی)", String(s.partial), "text-amber-700"],
            ["Pending (باقی)", String(s.pending), "text-sky-700"],
            ["Ordered Value (آرڈر رقم)", money(s.orderedValue), "text-slate-800"],
            ["Remaining Value (بقیہ رقم)", money(s.remainingValue), "text-indigo-800"],
          ] as const).map(([label, val, cls]) => (
            <div key={label} className="rounded-xl border bg-white p-3 shadow-sm">
              <div className="text-[11px] font-semibold text-slate-500">{label}</div>
              <div className={`mt-0.5 text-lg font-extrabold ${cls}`}>{val}</div>
            </div>
          ))}
        </div>
      )}

      {loading ? <div className="text-slate-500">Loading…</div> : (
        <div className="print-area">
          <LetterheadPrintWrapper title={`Order Fulfilment — ${kind === "SO" ? "Sales Orders" : "Purchase Orders"} → ${targetLabel}`} layout="A4">
            <div id="of-inner">
              <Table head={["Doc No", "Date", "Party", "Status", "Fulfilled", "Order Value", "Delivered", "Remaining", ""]}>
                {rows.map((r) => {
                  const delAmt = r.lines.reduce((a, l) => a + l.deliveredAmount, 0);
                  const remAmt = r.lines.reduce((a, l) => a + l.remainingAmount, 0);
                  const open = openId === r.id;
                  return (
                    <Fragment key={r.id}>
                      <tr className="cursor-pointer text-[12px] hover:bg-slate-50" onClick={() => setOpenId(open ? null : r.id)}>
                        <td className="px-2 py-1.5 font-mono font-bold text-indigo-700">{r.docNo} {open ? "▾" : "▸"}</td>
                        <td className="whitespace-nowrap px-2 py-1.5">{r.date}</td>
                        <td className="px-2 py-1.5">{r.partyName}</td>
                        <td className="px-2 py-1.5"><Badge tone={statusTone(r.derivedStatus)}>{r.derivedStatus}</Badge></td>
                        <td className="px-2 py-1.5"><Bar done={delAmt} total={r.grandTotal} /></td>
                        <td className="px-2 py-1.5 text-right">{money(r.grandTotal)}</td>
                        <td className="px-2 py-1.5 text-right text-emerald-700">{money(delAmt)}</td>
                        <td className="px-2 py-1.5 text-right font-bold text-indigo-800">{money(remAmt)}</td>
                        <td className="no-print whitespace-nowrap px-2 py-1.5">
                          <a className="mr-2 text-xs font-semibold text-indigo-600 hover:underline" href={`${orderHref}?open=${r.id}`}>View Order</a>
                          {r.derivedStatus !== "Complete" && (
                            <a className="text-xs font-bold text-emerald-700 hover:underline" href={`${orderHref}?open=${r.id}&convert=1`}>{createLabel}</a>
                          )}
                        </td>
                      </tr>
                      {open && (
                        <tr className="bg-slate-50/70">
                          <td className="px-3 py-2" colSpan={9}>
                            <table className="w-full text-[11px]">
                              <thead>
                                <tr className="text-left text-slate-500">
                                  <th className="py-1 pr-2 font-semibold">Item</th>
                                  <th className="py-1 pr-2 text-right font-semibold">Ordered Qty</th>
                                  <th className="py-1 pr-2 text-right font-semibold">Delivered</th>
                                  <th className="py-1 pr-2 text-right font-semibold">Remaining</th>
                                  <th className="py-1 pr-2 text-right font-semibold">Rate</th>
                                  <th className="py-1 pr-2 text-right font-semibold">Ordered Amt</th>
                                  <th className="py-1 pr-2 text-right font-semibold">Delivered Amt</th>
                                  <th className="py-1 text-right font-semibold">Remaining Amt</th>
                                </tr>
                              </thead>
                              <tbody>
                                {r.lines.map((l) => (
                                  <tr key={l.lineId} className="border-t border-slate-200">
                                    <td className="py-1 pr-2">{l.description ?? `Item #${l.itemId ?? ""}`}</td>
                                    <td className="py-1 pr-2 text-right">{l.qty}{l.unit ? ` ${l.unit}` : ""}</td>
                                    <td className="py-1 pr-2 text-right text-emerald-700">{l.delivered}</td>
                                    <td className="py-1 pr-2 text-right font-bold text-indigo-800">{l.remaining}</td>
                                    <td className="py-1 pr-2 text-right">{money(l.rate)}</td>
                                    <td className="py-1 pr-2 text-right">{money(l.amount)}</td>
                                    <td className="py-1 pr-2 text-right text-emerald-700">{money(l.deliveredAmount)}</td>
                                    <td className="py-1 text-right font-bold text-indigo-800">{money(l.remainingAmount)}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
                {rows.length === 0 && (
                  <tr><td className="px-2 py-6 text-center text-slate-400" colSpan={9}>کوئی آرڈر نہیں ملا — No orders match this filter</td></tr>
                )}
              </Table>
              {s && (
                <div className="mt-3 rounded-xl bg-indigo-50 p-2.5 text-center text-xs font-bold text-indigo-900">
                  Delivered {money(s.deliveredValue)} of {money(s.orderedValue)} ordered · Remaining {money(s.remainingValue)} · {s.complete} complete / {s.partial} partial / {s.pending} pending
                </div>
              )}
            </div>
          </LetterheadPrintWrapper>
        </div>
      )}
    </div>
  );
}
