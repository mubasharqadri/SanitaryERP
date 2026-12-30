"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useApi, PageHead, Btn, Card, Field, inputCls, Table, Badge, SearchSelect, money, useToast, type SearchOption, withTenantFileName, useTenantPath } from "@/components/erp";

type Row = {
  id: number; date: string; docType: string; docNo: string; documentId: number | null; partyName: string;
  warehouse: string; narration: string | null; returnCondition: string; isLossReturn: boolean;
  qtyIn: number; qtyOut: number; rate: number; valueIn: number; valueOut: number; balanceQty: number; balanceValue: number;
};
type Data = {
  item: { id: number; code: string; name: string; nameUrdu: string | null; unit: string; category: string; brand: string | null; costPrice: number; salePrice: number; reorderLevel: number };
  openingQty: number; openingValue: number; totalIn: number; totalOut: number; closingQty: number; closingValue: number;
  rows: Row[];
};

const DOC_ROUTE: Record<string, string> = {
  SINV: "/inventory/sales", PINV: "/inventory/purchases", SRET: "/inventory/returns", PRET: "/inventory/returns", POS: "/pos",
  QUOT: "/inventory/quotations", SO: "/inventory/sales-orders", PO: "/inventory/purchase-orders", ADJ: "/inventory/stock-adjustments",
};
const DOC_LABEL: Record<string, string> = { PINV: "Purchase", SINV: "Sale", POS: "POS Sale", SRET: "Sales Return", PRET: "Purchase Return", ADJ: "Adjustment", SO: "Sales Order", PO: "Purchase Order" };
const DOC_TONE: Record<string, "green" | "blue" | "amber" | "red" | "slate"> = { PINV: "green", SINV: "blue", POS: "blue", SRET: "amber", PRET: "amber", ADJ: "slate" };

function todayStr() { return new Date().toISOString().slice(0, 10); }
function yearStart() { const d = new Date(); return `${d.getFullYear()}-01-01`; }
function monthStart() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`; }
function daysAgo(n: number) { const d = new Date(); d.setDate(d.getDate() - n); return d.toISOString().slice(0, 10); }

export default function ItemLedgerPage() {
  const tp = useTenantPath();
  const { data: itemData } = useApi<{ items: Array<{ id: number; code: string; name: string; nameUrdu?: string | null; unit: string; stock: number }> }>("/api/items");
  const { data: whData } = useApi<{ rows: Array<{ id: number; name: string }> }>("/api/admin?entity=warehouses");
  const [itemId, setItemId] = useState("");
  const [warehouseId, setWarehouseId] = useState("");
  const [from, setFrom] = useState(yearStart());
  const [to, setTo] = useState(todayStr());
  const { msg: _msg, setMsg, toast } = useToast();
  void _msg; void setMsg;

  const preDone = useRef(false);
  useEffect(() => {
    if (preDone.current) return;
    preDone.current = true;
    const q = new URLSearchParams(window.location.search);
    const iid = q.get("itemId");
    if (iid) { const t = setTimeout(() => setItemId(iid), 0); return () => clearTimeout(t); }
  }, []);

  const qs = itemId ? `type=itemLedger&itemId=${itemId}&from=${from}&to=${to}${warehouseId ? `&warehouseId=${warehouseId}` : ""}` : null;
  const { data, loading } = useApi<Data>(qs ? `/api/reports?${qs}` : null);

  const itemOptions: SearchOption[] = (itemData?.items ?? []).map((i) => ({
    value: i.id,
    label: `${i.code} — ${i.name}${i.nameUrdu ? ` — ${i.nameUrdu}` : ""} (Stk: ${i.stock})`,
    keywords: `${i.code} ${i.name} ${i.nameUrdu ?? ""}`,
  }));

  const rows = useMemo(() => data?.rows ?? [], [data]);
  const byDoc = useMemo(() => {
    const m = new Map<string, { inn: number; out: number }>();
    for (const r of rows) {
      const cur = m.get(r.docType) ?? { inn: 0, out: 0 };
      if (!r.isLossReturn) { cur.inn += r.qtyIn; cur.out += r.qtyOut; }
      m.set(r.docType, cur);
    }
    return [...m.entries()];
  }, [rows]);

  function setRange(k: string) {
    if (k === "month") { setFrom(monthStart()); setTo(todayStr()); }
    else if (k === "30") { setFrom(daysAgo(30)); setTo(todayStr()); }
    else if (k === "year") { setFrom(yearStart()); setTo(todayStr()); }
    else if (k === "all") { setFrom("2000-01-01"); setTo(todayStr()); }
  }

  function exportExcel() {
    if (!data) return;
    const esc = (v: unknown) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;");
    const rws = rows.map((r, i) => `<tr><td>${i + 1}</td><td>${esc(r.date)}</td><td>${esc(r.docType)}</td><td>${esc(r.docNo)}</td><td>${esc(r.partyName)}</td><td>${esc(r.warehouse)}</td><td>${esc(r.narration ?? "")}${r.isLossReturn ? " (Damaged/Broken return — saleable stock میں شامل نہیں)" : ""}</td><td>${r.qtyIn || ""}</td><td>${r.qtyOut || ""}</td><td>${r.rate}</td><td>${r.balanceQty}</td><td>${r.balanceValue}</td></tr>`).join("");
    const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40"><head><meta charset="utf-8"/><style>table { border-collapse: collapse; width: 100%; } th, td { border: 1px solid #cbd5e1; padding: 6px; font-family: Arial, sans-serif; } th { background: #eef2ff; }</style></head><body>
      <h2>Item Ledger — ${esc(data.item.code)} ${esc(data.item.name)} ${esc(data.item.nameUrdu ?? "")}</h2>
      <p>Period: ${esc(from)} to ${esc(to)} &nbsp;|&nbsp; Opening: ${data.openingQty} (${money(data.openingValue)}) &nbsp;|&nbsp; Closing: ${data.closingQty} (${money(data.closingValue)})</p>
      <table><thead><tr><th>#</th><th>Date</th><th>Type</th><th>Doc No</th><th>Party</th><th>Warehouse</th><th>Narration</th><th>In</th><th>Out</th><th>Rate</th><th>Balance Qty</th><th>Balance Value</th></tr></thead>
      <tbody>${rws}</tbody></table></body></html>`;
    const blob = new Blob(["\ufeff" + html], { type: "application/vnd.ms-excel" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = withTenantFileName(`item_ledger_${data.item.code}_${from}_${to}.xls`);
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  return (
    <div>
      <PageHead
        title="📦 Item Ledger — آئٹم کی تفصیلی نقل و حرکت"
        sub="کسی بھی آئٹم کی ہر خرید، فروخت، ریٹرن اور ایڈجسٹمنٹ تاریخ کے ساتھ — running balance (مقدار اور مالیت) کے ساتھ"
        actions={<>{data && <><Btn tone="ghost" small onClick={() => window.print()}>🖨 Print</Btn><Btn tone="ghost" small onClick={exportExcel}>⬇️ Excel</Btn></>}<Link href={tp("/inventory/stock-status")}><Btn tone="ghost" small>📊 Stock Status</Btn></Link></>}
      />
      {toast}

      <Card>
        <div className="flex flex-wrap items-end gap-3 print:hidden">
          <div className="min-w-[300px] flex-1">
            <Field label="آئٹم منتخب کریں *">
              <SearchSelect value={itemId} onChange={(v) => setItemId(String(v))} options={itemOptions} placeholder="🔍 Code / نام / اردو نام…" searchPlaceholder="Type code or name…" />
            </Field>
          </div>
          <Field label="Warehouse">
            <select className={inputCls} value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
              <option value="">تمام Warehouses</option>
              {(whData?.rows ?? []).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </select>
          </Field>
          <Field label="From"><input type="date" className={inputCls} value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="To"><input type="date" className={inputCls} value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          <div className="flex gap-1 pb-0.5">
            {[["month", "یہ مہینہ"], ["30", "آخری 30 دن"], ["year", "یہ سال"], ["all", "تمام"]].map(([k, label]) => (
              <button key={k} type="button" onClick={() => setRange(k)} className="rounded-lg border border-slate-300 px-2 py-1.5 text-[11px] font-bold text-slate-600 hover:bg-slate-50">{label}</button>
            ))}
          </div>
        </div>
        {data && (
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-600 print:hidden">
            <span><b>{data.item.code} — {data.item.name}</b>{data.item.nameUrdu ? ` · ${data.item.nameUrdu}` : ""}</span>
            <span>Unit: <b>{data.item.unit}</b></span>
            <span>Cost: <b>{money(data.item.costPrice)}</b></span>
            <span>Sale: <b>{money(data.item.salePrice)}</b></span>
            <span>Reorder: <b>{data.item.reorderLevel}</b></span>
          </div>
        )}
      </Card>

      {!itemId ? (
        <div className="mt-4 rounded-2xl border border-dashed py-16 text-center text-slate-400">اوپر سے آئٹم منتخب کریں — اس کا مکمل stock ledger یہیں آ جائے گا۔</div>
      ) : loading || !data ? (
        <div className="mt-4 text-slate-500">Ledger لوڈ ہو رہا ہے…</div>
      ) : (
        <>
          <div className="mt-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-6 print:hidden">
            <Card><div className="text-[11px] font-semibold uppercase text-slate-500">Opening Qty</div><div className="mt-1 text-lg font-bold">{data.openingQty} <span className="text-xs font-normal text-slate-500">{data.item.unit}</span></div></Card>
            <Card><div className="text-[11px] font-semibold uppercase text-slate-500">Opening Value</div><div className="mt-1 text-lg font-bold">{money(data.openingValue)}</div></Card>
            <Card><div className="text-[11px] font-semibold uppercase text-slate-500">کل آمد (In)</div><div className="mt-1 text-lg font-bold text-emerald-700">+{data.totalIn}</div></Card>
            <Card><div className="text-[11px] font-semibold uppercase text-slate-500">کل اخراج (Out)</div><div className="mt-1 text-lg font-bold text-rose-600">−{data.totalOut}</div></Card>
            <Card><div className="text-[11px] font-semibold uppercase text-slate-500">Closing Qty</div><div className={`mt-1 text-lg font-bold ${data.closingQty <= 0 ? "text-rose-600" : ""}`}>{data.closingQty}</div></Card>
            <Card><div className="text-[11px] font-semibold uppercase text-slate-500">Closing Value</div><div className="mt-1 text-lg font-bold">{money(data.closingValue)}</div></Card>
          </div>

          {byDoc.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5 print:hidden">
              {byDoc.map(([t, v]) => (
                <span key={t} className="rounded-lg bg-slate-100 px-2 py-1 text-[11px] font-semibold text-slate-700">{DOC_LABEL[t] ?? t}: {v.inn > 0 ? `+${v.inn}` : ""}{v.inn > 0 && v.out > 0 ? " / " : ""}{v.out > 0 ? `−${v.out}` : ""}</span>
              ))}
            </div>
          )}

          <div className="mt-4 print:hidden">
            <Table head={["Date", "Document", "Party", "Warehouse", "Narration", "In", "Out", "Rate", "Balance Qty", "Balance Value"]}>
              <tr className="bg-slate-50 font-semibold">
                <td className="px-3 py-2" colSpan={5}>Opening Balance <span className="text-slate-400">(from {from})</span></td>
                <td className="px-3 py-2 text-right" colSpan={3} />
                <td className="px-3 py-2 text-right font-bold">{data.openingQty}</td>
                <td className="px-3 py-2 text-right font-bold">{money(data.openingValue)}</td>
              </tr>
              {rows.map((r) => (
                <tr key={r.id} className={`hover:bg-indigo-50/40 ${r.isLossReturn ? "bg-amber-50/60" : ""}`}>
                  <td className="px-3 py-2 whitespace-nowrap text-xs">{r.date}</td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    <Badge tone={DOC_TONE[r.docType] ?? "slate"}>{DOC_LABEL[r.docType] ?? r.docType}</Badge>{" "}
                    {r.documentId && DOC_ROUTE[r.docType] ? (
                      <Link href={`${tp(DOC_ROUTE[r.docType])}?open=${r.documentId}`} className="font-mono text-xs font-semibold text-indigo-700 hover:underline">{r.docNo}</Link>
                    ) : <span className="font-mono text-xs">{r.docNo}</span>}
                  </td>
                  <td className="px-3 py-2 text-xs">{r.partyName}</td>
                  <td className="px-3 py-2 text-xs">{r.warehouse}</td>
                  <td className="px-3 py-2 text-xs text-slate-500">
                    {r.narration ?? "—"}
                    {r.isLossReturn && <span className="ml-1 font-bold text-amber-700">⚠️ {r.returnCondition} return — saleable stock میں شامل نہیں</span>}
                  </td>
                  <td className="px-3 py-2 text-right font-semibold text-emerald-700">{r.qtyIn || "—"}</td>
                  <td className="px-3 py-2 text-right font-semibold text-rose-600">{r.qtyOut || "—"}</td>
                  <td className="px-3 py-2 text-right">{r.rate ? money(r.rate) : "—"}</td>
                  <td className={`px-3 py-2 text-right font-bold ${r.balanceQty < 0 ? "text-rose-600" : ""}`}>{r.balanceQty}</td>
                  <td className="px-3 py-2 text-right">{money(r.balanceValue)}</td>
                </tr>
              ))}
              {rows.length === 0 && <tr><td colSpan={10} className="px-3 py-8 text-center text-slate-400">اس مدت میں کوئی movement نہیں</td></tr>}
            </Table>
            <p className="mt-2 text-[11px] text-slate-400">ℹ️ Damaged/Broken sales returns اصل میں واپس آتی ہیں مگر saleable stock میں شامل نہیں ہوتیں — اسی لیے Balance میں ان کا اثر صفر دکھایا گیا ہے۔ کسی بھی Document نمبر پر کلک کرنے سے اصل Invoice کھل جائے گی۔</p>
          </div>

          {/* Printable */}
          <div className="print-area hidden print:block">
            <h1 className="text-center text-lg font-bold">Item Ledger — {data.item.code} {data.item.name}{data.item.nameUrdu ? ` · ${data.item.nameUrdu}` : ""}</h1>
            <p className="mb-3 text-center text-xs">Period: {from} to {to} · Opening: {data.openingQty} ({money(data.openingValue)}) · Closing: {data.closingQty} ({money(data.closingValue)})</p>
            <table className="w-full border-collapse text-[12px]">
              <thead><tr>
                <th className="border border-slate-500 px-2 py-1 text-left">Date</th><th className="border border-slate-500 px-2 py-1 text-left">Doc</th>
                <th className="border border-slate-500 px-2 py-1 text-left">Party</th><th className="border border-slate-500 px-2 py-1 text-right">In</th>
                <th className="border border-slate-500 px-2 py-1 text-right">Out</th><th className="border border-slate-500 px-2 py-1 text-right">Rate</th>
                <th className="border border-slate-500 px-2 py-1 text-right">Bal Qty</th><th className="border border-slate-500 px-2 py-1 text-right">Bal Value</th>
              </tr></thead>
              <tbody>
                <tr><td className="border border-slate-500 px-2 py-1" colSpan={3}>Opening Balance</td><td className="border border-slate-500 px-2 py-1" /><td className="border border-slate-500 px-2 py-1" /><td className="border border-slate-500 px-2 py-1" /><td className="border border-slate-500 px-2 py-1 text-right font-bold">{data.openingQty}</td><td className="border border-slate-500 px-2 py-1 text-right font-bold">{money(data.openingValue)}</td></tr>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="border border-slate-500 px-2 py-1">{r.date}</td>
                    <td className="border border-slate-500 px-2 py-1">{r.docType} {r.docNo}</td>
                    <td className="border border-slate-500 px-2 py-1">{r.partyName}</td>
                    <td className="border border-slate-500 px-2 py-1 text-right">{r.qtyIn || "—"}</td>
                    <td className="border border-slate-500 px-2 py-1 text-right">{r.qtyOut || "—"}</td>
                    <td className="border border-slate-500 px-2 py-1 text-right">{r.rate ? money(r.rate) : "—"}</td>
                    <td className="border border-slate-500 px-2 py-1 text-right font-bold">{r.balanceQty}</td>
                    <td className="border border-slate-500 px-2 py-1 text-right">{money(r.balanceValue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
