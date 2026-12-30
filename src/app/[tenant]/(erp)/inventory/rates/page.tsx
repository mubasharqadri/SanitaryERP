"use client";
import { useMemo, useState } from "react";
import { api, useApi, PageHead, Btn, Table, Badge, Modal, SearchInput, SearchSelect, money, useToast, type SearchOption } from "@/components/erp";

type LkRow = { id: number; name: string; nameUrdu?: string | null; active: boolean };
type RateItem = {
  id: number; code: string; name: string; nameUrdu?: string | null;
  brand: string | null; category: string; color: string | null; size: string | null; design: string | null; unit: string;
  costPrice: number; salePrice: number; reorderLevel: number; stock: number; active: boolean; featured: boolean;
};
type HistRow = {
  id: number; field: string; oldRate: number; newRate: number; source: string;
  sourceDocNo: string | null; createdByName: string | null; createdAt: string;
};

const SOURCE_LABEL: Record<string, string> = {
  manual: "Manual (انفرادی)", bulk: "Bulk (بلک)", purchase: "Purchase Invoice", "item-edit": "Item Form",
};
const SOURCE_TONE: Record<string, "green" | "amber" | "blue" | "slate"> = {
  manual: "blue", bulk: "amber", purchase: "green", "item-edit": "slate",
};

export default function RateRevisionPage() {
  const [search, setSearch] = useState("");
  const [brandId, setBrandId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [colorId, setColorId] = useState("");
  const [unitId, setUnitId] = useState("");
  const [sizeId, setSizeId] = useState("");
  const [designId, setDesignId] = useState("");
  const [taxClass, setTaxClass] = useState("");
  const [reorderMin, setReorderMin] = useState("");
  const [activeOnly, setActiveOnly] = useState(true);
  const [drafts, setDrafts] = useState<Record<number, { sale?: string; cost?: string }>>({});
  const [saving, setSaving] = useState(false);
  const [bulkSale, setBulkSale] = useState(true);
  const [bulkCost, setBulkCost] = useState(false);
  const [bulkMode, setBulkMode] = useState<"percent" | "fixed">("percent");
  const [bulkValue, setBulkValue] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [histItem, setHistItem] = useState<RateItem | null>(null);
  const { msg, setMsg, toast } = useToast();

  const { data: lkData } = useApi<Record<string, LkRow[]>>("/api/lookups?type=all");
  const qs = useMemo(() => {
    const p = new URLSearchParams();
    if (search.trim()) p.set("search", search.trim());
    if (brandId) p.set("brandId", brandId);
    if (categoryId) p.set("categoryId", categoryId);
    if (colorId) p.set("colorId", colorId);
    if (unitId) p.set("unitId", unitId);
    if (sizeId) p.set("sizeId", sizeId);
    if (designId) p.set("designId", designId);
    if (taxClass) p.set("taxClass", taxClass);
    if (reorderMin) p.set("reorderMin", reorderMin);
    if (!activeOnly) p.set("active", "0");
    const s = p.toString();
    return s ? `?${s}` : "";
  }, [search, brandId, categoryId, colorId, unitId, sizeId, designId, taxClass, reorderMin, activeOnly]);
  const { data, loading, reload } = useApi<{ items: RateItem[] }>(`/api/item-rates${qs}`);
  const { data: histData, loading: histLoading } = useApi<{ item: { code: string; name: string }; history: HistRow[] }>(
    histItem ? `/api/item-rates?history=${histItem.id}` : null);

  const items = useMemo(() => data?.items ?? [], [data]);
  const dirtyIds = useMemo(() => Object.keys(drafts).map(Number).filter((id) =>
    drafts[id] && ((drafts[id].sale !== undefined && Number(drafts[id].sale) !== items.find((i) => i.id === id)?.salePrice) ||
      (drafts[id].cost !== undefined && Number(drafts[id].cost) !== items.find((i) => i.id === id)?.costPrice))), [drafts, items]);
  const hasInvalid = useMemo(() => dirtyIds.some((id) => {
    const it = items.find((i) => i.id === id);
    if (!it) return false;
    const sale = drafts[id].sale !== undefined ? Number(drafts[id].sale) : it.salePrice;
    const cost = drafts[id].cost !== undefined ? Number(drafts[id].cost) : it.costPrice;
    return sale < cost - 0.005 || sale < 0 || cost < 0;
  }), [dirtyIds, drafts, items]);

  const lkOpts = (key: string, allLabel: string): SearchOption[] => [
    { value: "", label: allLabel },
    ...((lkData?.[key] ?? []) as LkRow[]).map((r) => ({ value: r.id, label: `${r.name}${r.nameUrdu ? ` — ${r.nameUrdu}` : ""}`, keywords: `${r.name} ${r.nameUrdu ?? ""}` })),
  ];

  function draftVal(it: RateItem, field: "sale" | "cost") {
    const d = drafts[it.id];
    if (field === "sale") return d?.sale !== undefined ? d.sale : String(it.salePrice);
    return d?.cost !== undefined ? d.cost : String(it.costPrice);
  }
  function setDraft(it: RateItem, field: "sale" | "cost", v: string) {
    setDrafts((prev) => ({ ...prev, [it.id]: { ...prev[it.id], [field]: v } }));
  }

  async function saveDrafts() {
    if (!dirtyIds.length) return;
    if (hasInvalid) return setMsg("!Sale rate purchase rate سے کم نہیں ہو سکتی — سرخRows درست کریں");
    const updates = dirtyIds.map((id) => {
      const it = items.find((i) => i.id === id)!;
      const u: { id: number; salePrice?: number; costPrice?: number } = { id };
      if (drafts[id].sale !== undefined && Number(drafts[id].sale) !== it.salePrice) u.salePrice = Number(drafts[id].sale);
      if (drafts[id].cost !== undefined && Number(drafts[id].cost) !== it.costPrice) u.costPrice = Number(drafts[id].cost);
      return u;
    });
    setSaving(true);
    try {
      const r = await api<{ changed: number }>("/api/item-rates", { method: "POST", body: JSON.stringify({ action: "update", updates }) });
      setDrafts({});
      reload();
      setMsg(`Rates updated ✓ (${r.changed} item${r.changed === 1 ? "" : "s"}) — history میں درج ہو گیا`);
    } catch (e) {
      setMsg("!" + (e instanceof Error ? e.message : "Save failed"));
    } finally { setSaving(false); }
  }

  async function applyBulk() {
    const value = Number(bulkValue);
    if (!bulkSale && !bulkCost) return setMsg("!پہلے Sale یا Purchase میں سے کم از کم ایک منتخب کریں");
    if (!bulkValue || !Number.isFinite(value) || value === 0) return setMsg("!مقدار درج کریں (0 نہیں)");
    const targets = [bulkSale ? "sale" : null, bulkCost ? "cost" : null].filter(Boolean);
    const desc = bulkMode === "percent" ? `${value > 0 ? "+" : ""}${value}%` : `${value > 0 ? "+" : ""}Rs ${value}`;
    if (!window.confirm(`فلٹر سے ملنے والے تمام آئٹمز پر ${targets.join(" + ")} rate ${desc} لاگو کر دیں؟\n(Sale rate کو purchase سے کم نہیں جانے دیا جائے گا — خودکار clamp ہوگا، تاریخ محفوظ ہوگی)`)) return;
    setBulkBusy(true);
    try {
      const filter: Record<string, string> = {};
      if (search.trim()) filter.search = search.trim();
      if (brandId) filter.brandId = brandId;
      if (categoryId) filter.categoryId = categoryId;
      if (colorId) filter.colorId = colorId;
      if (unitId) filter.unitId = unitId;
      if (sizeId) filter.sizeId = sizeId;
      if (designId) filter.designId = designId;
      if (taxClass) filter.taxClass = taxClass;
      if (reorderMin) filter.reorderMin = reorderMin;
      if (!activeOnly) filter.active = "0";
      const r = await api<{ updated: number; adjusted: number; matched: number }>("/api/item-rates", {
        method: "POST", body: JSON.stringify({ action: "bulk", filter, targets, mode: bulkMode, value }),
      });
      setDrafts({});
      reload();
      setMsg(`Bulk اپ ڈیٹ مکمل ✓ — ${r.updated} item(s) بدلے، ${r.adjusted} میں sale = purchase پر clamp ہوا۔ History درج ہے۔`);
    } catch (e) {
      setMsg("!" + (e instanceof Error ? e.message : "Bulk update failed"));
    } finally { setBulkBusy(false); }
  }

  function reset() {
    setSearch(""); setBrandId(""); setCategoryId(""); setColorId(""); setUnitId(""); setSizeId(""); setDesignId("");
    setTaxClass(""); setReorderMin(""); setActiveOnly(true); setDrafts({});
  }

  return (
    <div>
      <PageHead title="💹 Rate Revision" sub="Sale اور Purchase rates بدلنا (انفرادی یا بلک)، فلٹرز، اور مکمل تبدیلی ہسٹری — Sale rate کبھی purchase rate سے کم نہیں ہو سکتی" />

      {/* ---------- Filters ---------- */}
      <div className="no-print mb-3 flex flex-wrap items-end gap-3 rounded-xl border bg-white p-4 shadow-sm">
        <div className="min-w-[200px] flex-1">
          <span className="mb-1 block text-xs font-semibold text-slate-500">سرچ / Search</span>
          <SearchInput value={search} onChange={setSearch} placeholder="Code / نام / برانڈ…" />
        </div>
        <div className="min-w-[170px]"><span className="mb-1 block text-xs font-semibold text-slate-500">Brand</span>
          <SearchSelect value={brandId} onChange={(v) => setBrandId(String(v))} options={lkOpts("brands", "— تمام برانڈز —")} /></div>
        <div className="min-w-[170px]"><span className="mb-1 block text-xs font-semibold text-slate-500">Category</span>
          <SearchSelect value={categoryId} onChange={(v) => setCategoryId(String(v))} options={lkOpts("categories", "— تمام —")} /></div>
        <div className="min-w-[150px]"><span className="mb-1 block text-xs font-semibold text-slate-500">Color</span>
          <SearchSelect value={colorId} onChange={(v) => setColorId(String(v))} options={lkOpts("colors", "— تمام —")} /></div>
        <div className="min-w-[150px]"><span className="mb-1 block text-xs font-semibold text-slate-500">Size</span>
          <SearchSelect value={sizeId} onChange={(v) => setSizeId(String(v))} options={lkOpts("sizes", "— تمام —")} /></div>
        <div className="min-w-[150px]"><span className="mb-1 block text-xs font-semibold text-slate-500">Design</span>
          <SearchSelect value={designId} onChange={(v) => setDesignId(String(v))} options={lkOpts("designs", "— تمام —")} /></div>
        <div className="min-w-[130px]"><span className="mb-1 block text-xs font-semibold text-slate-500">Unit</span>
          <SearchSelect value={unitId} onChange={(v) => setUnitId(String(v))} options={lkOpts("units", "— تمام —")} /></div>
        <div>
          <span className="mb-1 block text-xs font-semibold text-slate-500">Tax Type</span>
          <select className="rounded-lg border border-slate-300 px-2 py-1.5 text-[13px]" value={taxClass} onChange={(e) => setTaxClass(e.target.value)}>
            <option value="">— تمام —</option>
            <option value="standard">Standard</option>
            <option value="reduced">Reduced</option>
            <option value="zero">Zero-rated</option>
            <option value="exempt">Exempt</option>
          </select>
        </div>
        <div className="w-36">
          <span className="mb-1 block text-xs font-semibold text-slate-500">Reorder Level ≥</span>
          <SearchInput value={reorderMin} onChange={setReorderMin} placeholder="e.g. 50" />
        </div>
        <label className="flex items-center gap-1.5 pb-2 text-xs font-semibold text-slate-600">
          <input type="checkbox" checked={activeOnly} onChange={(e) => setActiveOnly(e.target.checked)} /> صرف فعال آئٹمز
        </label>
        <Btn tone="ghost" small onClick={reset}>↺ Reset</Btn>
      </div>

      {/* ---------- Bulk increase/decrease ---------- */}
      <div className="no-print mb-4 flex flex-wrap items-end gap-3 rounded-xl border border-amber-200 bg-amber-50/60 p-4">
        <div>
          <span className="mb-1 block text-xs font-bold text-amber-900">بلک اپ ڈیٹ / Bulk Update</span>
          <div className="flex gap-3 text-xs font-semibold text-slate-700">
            <label className="flex items-center gap-1"><input type="checkbox" checked={bulkSale} onChange={(e) => setBulkSale(e.target.checked)} /> Sale Rate</label>
            <label className="flex items-center gap-1"><input type="checkbox" checked={bulkCost} onChange={(e) => setBulkCost(e.target.checked)} /> Purchase Rate</label>
          </div>
        </div>
        <div>
          <span className="mb-1 block text-xs font-semibold text-slate-500">طریقہ / Mode</span>
          <div className="flex gap-1">
            <button type="button" onClick={() => setBulkMode("percent")} className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-bold ${bulkMode === "percent" ? "border-amber-600 bg-amber-600 text-white" : "border-slate-300 bg-white text-slate-600"}`}>٪ فیصد (% وُ)</button>
            <button type="button" onClick={() => setBulkMode("fixed")} className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-bold ${bulkMode === "fixed" ? "border-amber-600 bg-amber-600 text-white" : "border-slate-300 bg-white text-slate-600"}`}>Rs مقرر رقم (±)</button>
          </div>
        </div>
        <div className="w-36">
          <span className="mb-1 block text-xs font-semibold text-slate-500">{bulkMode === "percent" ? "فیصد (منفی = کمی)" : "رقم Rs (منفی = کمی)"}</span>
          <SearchInput value={bulkValue} onChange={setBulkValue} placeholder={bulkMode === "percent" ? "e.g. 10" : "e.g. 100"} />
        </div>
        <Btn tone="success" onClick={applyBulk} disabled={bulkBusy}>{bulkBusy ? "لاگو ہو رہا ہے…" : "⚡ فلٹر پر لاگو کریں (Apply)"}</Btn>
        <span className="pb-1 text-[11px] text-slate-500">اوپر والے فلٹرز سے ملنے والے <b>{items.length}</b> آئٹمز متاثر ہوں گے۔ منفی مقدار سے rates کم ہوں گی۔</span>
      </div>

      {/* ---------- Save bar ---------- */}
      <div className="no-print mb-2 flex items-center justify-between">
        <div className="text-xs font-semibold text-slate-600">{items.length} آئٹمز دکھ رہے ہیں {dirtyIds.length > 0 && <>· <span className="text-amber-700">{dirtyIds.length} تبدیلیاں زیر التوا</span></>}</div>
        <Btn onClick={saveDrafts} disabled={!dirtyIds.length || saving || hasInvalid}>{saving ? "Saving…" : `💾 تبدیلیاں محفوظ کریں${dirtyIds.length ? ` (${dirtyIds.length})` : ""}`}</Btn>
      </div>
      {hasInvalid && <div className="no-print mb-2 rounded-lg bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700">⚠️ کچھ Rows میں Sale rate purchase سے کم ہے — محفوظ نہیں ہوگا جب تک درست نہ کریں۔</div>}

      {loading ? <div className="text-slate-500">Loading items…</div> : (
        <Table head={["Code", "Item", "Brand / Category", "Color · Size · Design", "Unit", "Stock", "Reorder", "Purchase Rate", "Sale Rate", "History"]}>
          {items.map((it) => {
            const sale = Number(draftVal(it, "sale")), cost = Number(draftVal(it, "cost"));
            const invalid = sale < cost - 0.005;
            const dirty = dirtyIds.includes(it.id);
            return (
              <tr key={it.id} className={`text-[12px] ${invalid ? "bg-rose-50" : dirty ? "bg-amber-50/70" : ""}`}>
                <td className="whitespace-nowrap px-2 py-1.5 font-mono text-[11px]">{it.code}</td>
                <td className="px-2 py-1.5">{it.name}{it.nameUrdu ? <span className="text-slate-500"> — {it.nameUrdu}</span> : null}{!it.active ? <Badge tone="slate">Inactive</Badge> : null}</td>
                <td className="px-2 py-1.5 text-slate-600">{[it.brand, it.category].filter(Boolean).join(" · ") || "—"}</td>
                <td className="px-2 py-1.5 text-slate-600">{[it.color, it.size, it.design].filter(Boolean).join(" · ") || "—"}</td>
                <td className="px-2 py-1.5">{it.unit}</td>
                <td className={`px-2 py-1.5 text-right font-semibold ${it.stock <= 0 ? "text-rose-600" : it.stock <= it.reorderLevel ? "text-amber-700" : ""}`}>{it.stock}</td>
                <td className="px-2 py-1.5 text-right">{it.reorderLevel}</td>
                <td className="px-2 py-1.5 text-right">
                  <input type="number" min={0} step="0.01" value={draftVal(it, "cost")}
                    onChange={(e) => setDraft(it, "cost", e.target.value)}
                    className="w-24 rounded border border-slate-300 bg-white px-1.5 py-1 text-right text-[13px] font-semibold outline-none focus:border-indigo-500" />
                </td>
                <td className="px-2 py-1.5 text-right">
                  <input type="number" min={0} step="0.01" value={draftVal(it, "sale")}
                    onChange={(e) => setDraft(it, "sale", e.target.value)}
                    className={`w-24 rounded border px-1.5 py-1 text-right text-[13px] font-bold outline-none ${invalid ? "border-rose-500 bg-rose-50 text-rose-700 focus:border-rose-600" : "border-slate-300 bg-white focus:border-indigo-500"}`} />
                  {invalid && <div className="text-[10px] font-bold text-rose-600">خرچ سے کم!</div>}
                </td>
                <td className="no-print px-2 py-1.5">
                  <button className="text-xs font-bold text-indigo-600 hover:underline" onClick={() => setHistItem(it)}>🕘 History</button>
                </td>
              </tr>
            );
          })}
          {items.length === 0 && <tr><td className="px-2 py-6 text-center text-slate-400" colSpan={10}>فلٹر سے کوئی آئٹم نہیں ملا — No items match</td></tr>}
        </Table>
      )}

      {/* ---------- History modal ---------- */}
      {histItem && (
        <Modal title={`🕘 Rate History — ${histData?.item.code ?? histItem.code} ${histData?.item.name ?? histItem.name}`} onClose={() => setHistItem(null)} wide>
          {histLoading || !histData ? <div className="py-6 text-center text-slate-500">Loading history…</div> : histData.history.length === 0 ? (
            <div className="py-6 text-center text-slate-400">اس آئٹم کی rates کبھی نہیں بدلی گئیں — No rate changes recorded yet</div>
          ) : (
            <Table head={["Date", "Field", "Old Rate", "New Rate", "Source", "Document", "Changed By"]}>
              {histData.history.map((h) => (
                <tr key={h.id} className="text-[12px]">
                  <td className="whitespace-nowrap px-2 py-1.5">{String(h.createdAt).slice(0, 16).replace("T", " ")}</td>
                  <td className="px-2 py-1.5">{h.field === "sale_price" ? "Sale" : "Purchase"}</td>
                  <td className="px-2 py-1.5 text-right text-slate-500 line-through">{money(h.oldRate)}</td>
                  <td className="px-2 py-1.5 text-right font-bold">{money(h.newRate)}</td>
                  <td className="px-2 py-1.5"><Badge tone={SOURCE_TONE[h.source] ?? "slate"}>{SOURCE_LABEL[h.source] ?? h.source}</Badge></td>
                  <td className="px-2 py-1.5 font-mono text-[11px]">{h.sourceDocNo ?? "—"}</td>
                  <td className="px-2 py-1.5">{h.createdByName ?? "—"}</td>
                </tr>
              ))}
            </Table>
          )}
        </Modal>
      )}
      {toast}
    </div>
  );
}
