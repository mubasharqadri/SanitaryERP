"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { useApi, PageHead, Btn, Card, Field, inputCls, Table, Badge, SearchInput, money, useToast, withTenantFileName, useTenantPath } from "@/components/erp";

type Row = {
  id: number; code: string; name: string; nameUrdu: string | null; category: string; brand: string | null; unit: string;
  stock: number; reorderLevel: number; costPrice: number; salePrice: number; valuation: number; saleValue: number;
  sold30: number; soldTotal: number; warehouses: Array<{ warehouse: string; qty: number }>;
  lastPurchase: string | null; lastSale: string | null; lastMovement: string | null; daysSinceMovement: number | null;
  status: "OK" | "Low" | "Out" | "Dead";
};
type Data = {
  rows: Row[];
  summary: { totalItems: number; inStock: number; low: number; out: number; dead: number; valuation: number; saleValue: number; totalQty: number };
  warehouses: Array<{ id: number; name: string }>;
};

const STATUS_META: Record<string, { label: string; tone: "green" | "amber" | "red" | "slate"; en: string }> = {
  OK: { label: "✓ ٹھیک ہے", tone: "green", en: "In Stock" },
  Low: { label: "⚠️ کم اسٹاک", tone: "amber", en: "Low Stock" },
  Out: { label: "🔴 ختم", tone: "red", en: "Out of Stock" },
  Dead: { label: "💤 Dead", tone: "slate", en: "Dead (180+ days)" },
};

export default function StockStatusPage() {
  const tp = useTenantPath();
  const [warehouseId, setWarehouseId] = useState("");
  const [category, setCategory] = useState("");
  const [status, setStatus] = useState("all");
  const [q, setQ] = useState("");
  const { msg: _m, toast } = useToast();
  void _m;

  const qs = `type=stockStatus${warehouseId ? `&warehouseId=${warehouseId}` : ""}${category ? `&category=${encodeURIComponent(category)}` : ""}${status !== "all" ? `&status=${status}` : ""}`;
  const { data, loading } = useApi<Data>(`/api/reports?${qs}`);
  const { data: catData } = useApi<{ items: Array<{ category: string }> }>("/api/items");

  const rows = useMemo(() => data?.rows ?? [], [data]);
  const categories = useMemo(() => [...new Set((catData?.items ?? []).map((i) => i.category))].sort(), [catData]);
  const visible = useMemo(() => rows.filter((r) => !q || `${r.code} ${r.name} ${r.nameUrdu ?? ""} ${r.brand ?? ""}`.toLowerCase().includes(q.trim().toLowerCase())), [rows, q]);
  const s = data?.summary;

  function exportExcel() {
    const esc = (v: unknown) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;");
    const rws = visible.map((r, i) => `<tr><td>${i + 1}</td><td>${esc(r.code)}</td><td>${esc(r.name)}</td><td>${esc(r.nameUrdu ?? "")}</td><td>${esc(r.category)}</td><td>${r.stock}</td><td>${esc(r.unit)}</td><td>${r.reorderLevel}</td><td>${esc(r.status)}</td><td>${r.costPrice}</td><td>${r.valuation}</td><td>${r.salePrice}</td><td>${esc(r.lastPurchase ?? "—")}</td><td>${esc(r.lastSale ?? "—")}</td><td>${r.daysSinceMovement ?? "—"}</td><td>${esc(r.warehouses.map((w) => `${w.warehouse}: ${w.qty}`).join(" | "))}</td></tr>`).join("");
    const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40"><head><meta charset="utf-8"/><style>table { border-collapse: collapse; width: 100%; } th, td { border: 1px solid #cbd5e1; padding: 6px; font-family: Arial, sans-serif; } th { background: #eef2ff; }</style></head><body>
      <h2>Stock Status Report</h2>
      <p>Total Valuation (cost): ${s?.valuation ?? 0} &nbsp;|&nbsp; Sale Value: ${s?.saleValue ?? 0} &nbsp;|&nbsp; Items: ${s?.totalItems ?? 0} &nbsp;|&nbsp; Low: ${s?.low ?? 0} &nbsp;|&nbsp; Out: ${s?.out ?? 0} &nbsp;|&nbsp; Dead: ${s?.dead ?? 0}</p>
      <table><thead><tr><th>#</th><th>Code</th><th>Item</th><th>Item (اردو)</th><th>Category</th><th>Stock</th><th>Unit</th><th>Reorder</th><th>Status</th><th>Cost</th><th>Valuation</th><th>Sale Price</th><th>Last Purchase</th><th>Last Sale</th><th>Days Since Move</th><th>Warehouses</th></tr></thead>
      <tbody>${rws}</tbody></table></body></html>`;
    const blob = new Blob(["\ufeff" + html], { type: "application/vnd.ms-excel" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = withTenantFileName(`stock_status_${new Date().toISOString().slice(0, 10)}.xls`);
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  const chip = (key: string, label: string, count?: number) => (
    <button key={key} type="button" onClick={() => setStatus(key)}
      className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-bold ${status === key ? "border-indigo-600 bg-indigo-600 text-white" : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"}`}>
      {label}{count !== undefined ? ` (${count})` : ""}
    </button>
  );

  return (
    <div>
      <PageHead
        title="📊 Stock Status — موجودہ اسٹاک کی صورتحال"
        sub="ہر آئٹم کا موجودہ اسٹاک، مالیت (valuation)، آخری خرید/فروخت اور alerts — Low/Out/Dead اسٹاک فوراً پہچانیں"
        actions={<><Btn tone="ghost" small onClick={() => window.print()}>🖨 Print</Btn><Btn tone="ghost" small onClick={exportExcel}>⬇️ Excel</Btn><Link href={tp("/inventory/item-ledger")}><Btn tone="ghost" small>📦 Item Ledger</Btn></Link></>}
      />
      {toast}

      {s && (
        <div className="mb-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-6 print:hidden">
          <button type="button" onClick={() => setStatus("all")}><Card><div className="text-[11px] font-semibold uppercase text-slate-500">کل آئٹمز</div><div className="mt-1 text-xl font-bold">{s.totalItems}</div></Card></button>
          <button type="button" onClick={() => setStatus("OK")}><Card><div className="text-[11px] font-semibold uppercase text-slate-500">✓ In Stock</div><div className="mt-1 text-xl font-bold text-emerald-700">{s.inStock}</div></Card></button>
          <button type="button" onClick={() => setStatus("Low")}><Card><div className="text-[11px] font-semibold uppercase text-slate-500">⚠️ Low Stock</div><div className="mt-1 text-xl font-bold text-amber-600">{s.low}</div></Card></button>
          <button type="button" onClick={() => setStatus("Out")}><Card><div className="text-[11px] font-semibold uppercase text-slate-500">🔴 Out of Stock</div><div className="mt-1 text-xl font-bold text-rose-600">{s.out}</div></Card></button>
          <button type="button" onClick={() => setStatus("Dead")}><Card><div className="text-[11px] font-semibold uppercase text-slate-500">💤 Dead Stock</div><div className="mt-1 text-xl font-bold text-slate-600">{s.dead}</div></Card></button>
          <Card><div className="text-[11px] font-semibold uppercase text-slate-500">اسٹاک ویلیو (Cost)</div><div className="mt-1 text-xl font-bold text-indigo-700">{money(s.valuation)}</div><div className="text-[11px] text-slate-500">Sale value: {money(s.saleValue)}</div></Card>
        </div>
      )}

      <Card>
        <div className="flex flex-wrap items-end gap-3 print:hidden">
          <div className="min-w-[220px] flex-1"><Field label="Search"><SearchInput value={q} onChange={setQ} placeholder="Code / نام / اردو نام / برانڈ…" /></Field></div>
          <Field label="Warehouse">
            <select className={inputCls} value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
              <option value="">تمام Warehouses</option>
              {(data?.warehouses ?? []).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </select>
          </Field>
          <Field label="Category">
            <select className={inputCls} value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">تمام Categories</option>
              {categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </Field>
          <div className="flex flex-wrap gap-1 pb-0.5">
            {chip("all", "تمام", s?.totalItems)}
            {chip("OK", "✓ In Stock", s?.inStock)}
            {chip("Low", "⚠️ Low", s?.low)}
            {chip("Out", "🔴 Out", s?.out)}
            {chip("Dead", "💤 Dead", s?.dead)}
          </div>
        </div>
      </Card>

      <div className="mt-4 print:hidden">
        {loading ? <div className="text-slate-500">اسٹاک لوڈ ہو رہا ہے…</div> : (
          <Table head={["آئٹم", "Category", "Stock", "Reorder", "Status", "Cost", "Valuation", "آخری خرید", "آخری فروخت", "آخری حرکت", "Warehouses", ""]}>
            {visible.map((r) => {
              const meta = STATUS_META[r.status];
              return (
                <tr key={r.id} className="hover:bg-indigo-50/40">
                  <td className="px-3 py-2">
                    <div className="font-semibold">{r.code} — {r.name}</div>
                    {r.nameUrdu && <div className="text-[11px] text-slate-500">{r.nameUrdu}</div>}
                    {r.brand && <div className="text-[11px] text-slate-400">{r.brand}</div>}
                  </td>
                  <td className="px-3 py-2 text-xs">{r.category}</td>
                  <td className="px-3 py-2 text-right">
                    <Badge tone={r.status === "Out" ? "red" : r.status === "Low" ? "amber" : r.status === "Dead" ? "slate" : "green"}>{r.stock}</Badge>
                    <span className="ml-1 text-[11px] text-slate-400">{r.unit}</span>
                    {r.sold30 > 0 && <div className="text-[10px] text-slate-400">30 دن میں فروخت: {r.sold30}</div>}
                  </td>
                  <td className="px-3 py-2 text-right text-xs">{r.reorderLevel}</td>
                  <td className="px-3 py-2 whitespace-nowrap"><Badge tone={meta.tone}>{meta.label} · {meta.en}</Badge></td>
                  <td className="px-3 py-2 text-right">{money(r.costPrice)}</td>
                  <td className="px-3 py-2 text-right font-semibold">{money(r.valuation)}</td>
                  <td className="px-3 py-2 whitespace-nowrap text-xs">{r.lastPurchase ?? "—"}</td>
                  <td className="px-3 py-2 whitespace-nowrap text-xs">{r.lastSale ?? "—"}</td>
                  <td className="px-3 py-2 whitespace-nowrap text-xs">{r.lastMovement ? `${r.lastMovement}${r.daysSinceMovement !== null ? ` (${r.daysSinceMovement} دن)` : ""}` : "—"}</td>
                  <td className="px-3 py-2 text-[11px] text-slate-500">{r.warehouses.map((w) => `${w.warehouse}: ${w.qty}`).join(" · ") || "—"}</td>
                  <td className="px-3 py-2 whitespace-nowrap"><Link href={`${tp("/inventory/item-ledger")}?itemId=${r.id}`} className="text-xs font-semibold text-indigo-600 hover:underline">📦 Ledger</Link></td>
                </tr>
              );
            })}
            {visible.length === 0 && <tr><td colSpan={12} className="px-3 py-8 text-center text-slate-400">کوئی آئٹم نہیں ملا — filters تبدیل کریں</td></tr>}
          </Table>
        )}
        <p className="mt-2 text-[11px] text-slate-400">ℹ️ Status: <b>Low</b> = reorder level سے کم یا برابر · <b>Out</b> = صفر/منفی · <b>Dead</b> = 180 دن سے کوئی حرکت نہیں · Valuation = Stock × Cost Price۔ اوپر دیے filter cards پر کلک کرنے سے متعلقہ فہرست فلٹر ہو جاتی ہے۔</p>
      </div>

      {/* Printable */}
      <div className="print-area hidden print:block">
        <h1 className="text-center text-lg font-bold">Stock Status Report</h1>
        <p className="mb-3 text-center text-xs">Total Valuation: {money(s?.valuation ?? 0)} · Sale Value: {money(s?.saleValue ?? 0)} · Items: {s?.totalItems ?? 0} · Low: {s?.low ?? 0} · Out: {s?.out ?? 0} · Dead: {s?.dead ?? 0}</p>
        <table className="w-full border-collapse text-[12px]">
          <thead><tr>
            <th className="border border-slate-500 px-2 py-1 text-left">Code</th><th className="border border-slate-500 px-2 py-1 text-left">Item</th>
            <th className="border border-slate-500 px-2 py-1 text-left">Category</th><th className="border border-slate-500 px-2 py-1 text-right">Stock</th>
            <th className="border border-slate-500 px-2 py-1 text-center">Status</th><th className="border border-slate-500 px-2 py-1 text-right">Cost</th>
            <th className="border border-slate-500 px-2 py-1 text-right">Valuation</th><th className="border border-slate-500 px-2 py-1 text-center">Last Purchase</th>
            <th className="border border-slate-500 px-2 py-1 text-center">Last Sale</th>
          </tr></thead>
          <tbody>
            {visible.map((r) => (
              <tr key={r.id}>
                <td className="border border-slate-500 px-2 py-1 font-mono">{r.code}</td>
                <td className="border border-slate-500 px-2 py-1">{r.name}{r.nameUrdu ? ` · ${r.nameUrdu}` : ""}</td>
                <td className="border border-slate-500 px-2 py-1">{r.category}</td>
                <td className="border border-slate-500 px-2 py-1 text-right">{r.stock} {r.unit}</td>
                <td className="border border-slate-500 px-2 py-1 text-center">{STATUS_META[r.status].en}</td>
                <td className="border border-slate-500 px-2 py-1 text-right">{money(r.costPrice)}</td>
                <td className="border border-slate-500 px-2 py-1 text-right">{money(r.valuation)}</td>
                <td className="border border-slate-500 px-2 py-1 text-center">{r.lastPurchase ?? "—"}</td>
                <td className="border border-slate-500 px-2 py-1 text-center">{r.lastSale ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
