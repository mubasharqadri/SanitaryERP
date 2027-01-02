"use client";
import { useState } from "react";
import { api, useApi, PageHead, Btn, Field, inputCls, SearchInput, SearchSelect, type SearchOption, Table, Badge, Modal, money, useToast, MultiFileUploader, MultiImageUploader } from "@/components/erp";
import { UploadedImage } from "@/components/UploadedImage";

type Item = {
  id: number; code: string; barcode: string | null; name: string; nameUrdu?: string | null; category: string; brand: string | null;
  model: string | null; unit: string; size: string | null; color: string | null; design: string | null;
  brandId?: number | null; categoryId?: number | null; colorId?: number | null; unitId?: number | null; sizeId?: number | null; designId?: number | null;
  origin: string; featured: boolean; costPrice: string; salePrice: string; reorderLevel: string;
  openingStock: string; hsCode: string | null; taxClass: string; taxRate: string; documents: string | null; pictures: string | null;
  active: boolean; stock: number; sold30: number; soldTotal: number;
};
const EMPTY = { code: "", barcode: "", name: "", nameUrdu: "", category: "Sanitary Ware", brand: "", categoryId: "", brandId: "", model: "", unit: "PCS", unitId: "", size: "", sizeId: "", color: "", colorId: "", design: "", designId: "", origin: "Local", featured: false, costPrice: 0, salePrice: 0, reorderLevel: 5, openingStock: 0, hsCode: "", taxClass: "standard", taxRate: 18, documents: "", pictures: "", warehouseId: "", active: true };

type LkRow = { id: number; name: string; nameUrdu?: string | null; active: boolean };

const TAX_LABEL: Record<string, string> = { standard: "Standard", reduced: "Reduced", zero: "Zero-rated", exempt: "Exempt" };

export default function ItemsPage() {
  const { data, loading, reload } = useApi<{ items: Item[]; categories: string[] }>("/api/items");
  const { data: whData } = useApi<{ rows: Array<{ id: number; name: string }> }>("/api/admin?entity=warehouses");
  const { data: lkData, reload: reloadLk } = useApi<Record<string, LkRow[]>>("/api/lookups?type=all");
  const lkOpts = (key: string): SearchOption[] => (lkData?.[key] ?? [])
    .filter((r) => r.active)
    .map((r) => ({ value: r.id, label: `${r.name}${r.nameUrdu ? ` — ${r.nameUrdu}` : ""}`, keywords: `${r.name} ${r.nameUrdu ?? ""}` }));
  const lkIdByName = (key: string, name?: string | null) => {
    if (!name) return "";
    const hit = (lkData?.[key] ?? []).find((r) => r.name.trim().toLowerCase() === name.trim().toLowerCase());
    return hit ? String(hit.id) : "";
  };
  async function createLookup(type: string, name: string, idKey: string, textKey: string) {
    try {
      const r = await api<{ row: { id: number; name: string } }>("/api/lookups", { method: "POST", body: JSON.stringify({ type, name }) });
      reloadLk();
      set(idKey, String(r.row.id)); set(textKey, r.row.name);
      setMsg(`"${r.row.name}" نیا بن گیا ✓`);
    } catch (e) { setMsg("!" + (e instanceof Error ? e.message : "Lookup create failed")); }
  }
  function pickLookup(idKey: string, textKey: string, opts: SearchOption[]) {
    return (v: string) => {
      set(idKey, v);
      const hit = opts.find((o) => String(o.value) === String(v));
      if (hit) set(textKey, hit.label.split(" — ")[0]);
    };
  }
  const [q, setQ] = useState("");
  const [show, setShow] = useState(false);
  const [edit, setEdit] = useState<Item | null>(null);
  const [viewItem, setViewItem] = useState<Item | null>(null);
  const [form, setForm] = useState<Record<string, unknown>>({ ...EMPTY });
  const { msg, setMsg, toast } = useToast();
  const set = (k: string, v: unknown) => setForm((f) => ({ ...f, [k]: v }));

  const list = (data?.items ?? []).filter((i) => !q || (i.name + (i.nameUrdu ?? "") + i.code + (i.brand ?? "") + (i.color ?? "") + (i.hsCode ?? "")).toLowerCase().includes(q.toLowerCase()));

  const [lastId, setLastId] = useState<number | null>(null);
  const [navQ, setNavQ] = useState("");
  function openItem(i: Item) {
    setEdit(i); setLastId(i.id);
    setForm({ code: i.code, barcode: i.barcode ?? "", name: i.name, nameUrdu: i.nameUrdu ?? "", category: i.category, brand: i.brand ?? "", categoryId: i.categoryId ? String(i.categoryId) : lkIdByName("categories", i.category), brandId: i.brandId ? String(i.brandId) : lkIdByName("brands", i.brand), model: i.model ?? "", unit: i.unit, unitId: i.unitId ? String(i.unitId) : lkIdByName("units", i.unit), size: i.size ?? "", sizeId: i.sizeId ? String(i.sizeId) : lkIdByName("sizes", i.size), color: i.color ?? "", colorId: i.colorId ? String(i.colorId) : lkIdByName("colors", i.color), design: i.design ?? "", designId: i.designId ? String(i.designId) : lkIdByName("designs", i.design), origin: i.origin, featured: i.featured, costPrice: Number(i.costPrice), salePrice: Number(i.salePrice), reorderLevel: Number(i.reorderLevel), openingStock: Number(i.openingStock), hsCode: i.hsCode ?? "", taxClass: i.taxClass ?? "standard", taxRate: Number(i.taxRate ?? 18), documents: i.documents ?? "", pictures: i.pictures ?? "", warehouseId: "", active: i.active });
    setShow(true);
  }
  function navItem(dir: 1 | -1) {
    const all = data?.items ?? [];
    if (!all.length) return setMsg("!کوئی items نہیں");
    const cur = edit?.id ?? lastId;
    const idx = all.findIndex((x) => x.id === cur);
    const t = idx < 0 ? (dir > 0 ? all[0] : all[all.length - 1]) : all[idx + dir];
    if (!t) return setMsg(dir < 0 ? "!یہ پہلا item ہے" : "!یہ آخری item ہے");
    openItem(t);
  }
  function jumpItem() {
    const query = navQ.trim().toLowerCase();
    if (!query) return;
    const all = data?.items ?? [];
    const hit = all.find((x) => x.code.toLowerCase() === query || (x.barcode ?? "").toLowerCase() === query) ?? all.find((x) => x.name.toLowerCase().includes(query) || x.code.toLowerCase().includes(query));
    if (!hit) return setMsg(`"${navQ}" نہیں ملا`);
    openItem(hit); setNavQ("");
  }
  function newItem() { setEdit(null); setForm({ ...EMPTY, warehouseId: whData?.rows[0] ? String(whData.rows[0].id) : "" }); setShow(true); }

  async function save() {
    if (!form.code || !form.name) return setMsg("!Code and Name are required");
    try {
      const isEdit = !!edit;
      const res = isEdit
        ? await api<{ item: Item }>("/api/items", { method: "PUT", body: JSON.stringify({ id: edit.id, item: form }) })
        : await api<{ item: Item }>("/api/items", { method: "POST", body: JSON.stringify({ item: form }) });
      const nid = res.item?.id ?? edit?.id ?? null;
      reload();
      setMsg(`Saved ${String(form.code)} ✓ — اگلا item درج کریں، یا Prev/Next/Search سے دیکھیں`);
      if (isEdit) { if (nid) setLastId(nid); }
      else { setEdit(null); setForm({ ...EMPTY, warehouseId: whData?.rows[0] ? String(whData.rows[0].id) : "" }); if (nid) setLastId(nid); }
      setShow(true);
    } catch (e) { setMsg("!" + (e instanceof Error ? e.message : "Save failed")); }
  }

  return (
    <div>
      <PageHead title="📦 Items & Catalog" sub={`${list.length} items · live stock from ledger · HS codes for FBR invoices`}
        actions={<><SearchInput value={q} onChange={setQ} placeholder="Search items…" /><Btn onClick={newItem}>+ New Item</Btn></>} />
      {loading ? <div className="text-slate-500">Loading…</div> : (
        <Table head={["Code", "Name", "HS Code", "Tax Class", "Origin", "Cost", "Sale", "Stock", "Sold/mo", "Actions"]}>
          {list.map((i) => (
            <tr key={i.id}>
              <td className="px-3 py-2 font-mono text-xs">{i.code}</td>
              <td className="px-3 py-2 font-medium">
                <div className="flex items-center gap-2">
                  <div className="h-8 w-8 shrink-0 overflow-hidden rounded-md border bg-slate-100 grid place-items-center text-xs">
                    {i.pictures ? <UploadedImage src={i.pictures.split(",")[0]} alt="" width={32} height={32} className="h-full w-full object-cover" /> : "📦"}
                  </div>
                  <span>{i.name}{i.nameUrdu ? <span className="block text-xs font-normal text-slate-500">{i.nameUrdu}</span> : null}</span>{i.featured && <span title="Featured">⭐</span>}
                  {i.pictures && i.pictures.split(",").filter(Boolean).length > 1 && (
                    <span className="rounded bg-slate-100 px-1 text-[10px] font-bold text-slate-500">{i.pictures.split(",").filter(Boolean).length} 📷</span>
                  )}
                </div>
              </td>
              <td className="px-3 py-2 font-mono text-xs">{i.hsCode ?? <span className="text-amber-600">— missing</span>}</td>
              <td className="px-3 py-2 text-xs">{TAX_LABEL[i.taxClass] ?? i.taxClass} · {i.taxRate}%</td>
              <td className="px-3 py-2">{i.origin === "Imported" ? "✈️ Imported" : "🇵🇰 Local"}</td>
              <td className="px-3 py-2 text-right">{money(i.costPrice)}</td>
              <td className="px-3 py-2 text-right font-bold">{money(i.salePrice)}</td>
              <td className="px-3 py-2"><Badge tone={i.stock <= 0 ? "red" : i.stock <= Number(i.reorderLevel) ? "amber" : "green"}>{i.stock}</Badge></td>
              <td className="px-3 py-2">{i.sold30}</td>
              <td className="px-3 py-2 text-right whitespace-nowrap space-x-1.5">
                <button className="text-xs font-semibold text-indigo-600 hover:underline" onClick={() => setViewItem(i)}>View</button>
                <button className="text-xs font-semibold text-slate-600 hover:underline" onClick={() => openItem(i)}>Edit</button>
                <button className="text-xs font-semibold text-rose-600 hover:underline" onClick={async () => { if (!confirm(`Delete ${i.code}?`)) return; try { await api(`/api/items?id=${i.id}`, { method: "DELETE" }); reload(); } catch (e) { setMsg("!" + (e instanceof Error ? e.message : "Delete failed")); } }}>Delete</button>
              </td>
            </tr>
          ))}
        </Table>
      )}
      {show && (
        <Modal title={edit ? "Edit Item" : "New Item"} onClose={() => setShow(false)} wide>
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2 rounded-xl bg-slate-50 px-3 py-2">
              <Btn small tone="ghost" onClick={() => navItem(-1)}>◀ Prev</Btn>
              <Btn small tone="ghost" onClick={() => navItem(1)}>Next ▶</Btn>
              <Btn small tone="success" onClick={newItem}>+ New Item</Btn>
              <span className="flex items-center gap-1">
                <input value={navQ} onChange={(e) => setNavQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") jumpItem(); }}
                  placeholder="🔍 Code/Barcode/Name + Enter" className="w-52 rounded-lg border border-slate-300 px-2 py-1.5 text-sm outline-none focus:border-indigo-500" />
                <Btn small tone="ghost" onClick={jumpItem}>Search</Btn>
              </span>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Code *"><input className={inputCls} value={String(form.code)} onChange={(e) => set("code", e.target.value)} /></Field>
              <Field label="Barcode"><input className={inputCls} value={String(form.barcode)} onChange={(e) => set("barcode", e.target.value)} /></Field>
              <Field label="Name *"><input className={inputCls} value={String(form.name)} onChange={(e) => set("name", e.target.value)} /></Field>
              <Field label="Name (اردو)"><input className={inputCls} dir="rtl" value={String(form.nameUrdu ?? "")} onChange={(e) => set("nameUrdu", e.target.value)} placeholder="آئٹم کا نام اردو میں" /></Field>
              <Field label="Category"><SearchSelect value={String(form.categoryId ?? "")} onChange={pickLookup("categoryId", "category", lkOpts("categories"))} options={lkOpts("categories")} placeholder="🔍 کیٹیگری تلاش کریں…" searchPlaceholder="نام لکھیں…" onCreate={(n) => void createLookup("categories", n, "categoryId", "category")} /></Field>
              <Field label="Brand"><SearchSelect value={String(form.brandId ?? "")} onChange={pickLookup("brandId", "brand", lkOpts("brands"))} options={lkOpts("brands")} placeholder="🔍 برانڈ تلاش کریں…" searchPlaceholder="نام لکھیں…" onCreate={(n) => void createLookup("brands", n, "brandId", "brand")} /></Field>
              <Field label="Model"><input className={inputCls} value={String(form.model)} onChange={(e) => set("model", e.target.value)} /></Field>
              <Field label="Unit"><SearchSelect value={String(form.unitId ?? "")} onChange={pickLookup("unitId", "unit", lkOpts("units"))} options={lkOpts("units")} placeholder="🔍 یونٹ تلاش کریں…" searchPlaceholder="نام لکھیں…" onCreate={(n) => void createLookup("units", n, "unitId", "unit")} /></Field>
              <Field label="Size"><SearchSelect value={String(form.sizeId ?? "")} onChange={pickLookup("sizeId", "size", lkOpts("sizes"))} options={lkOpts("sizes")} placeholder="🔍 سائز تلاش کریں…" searchPlaceholder="نام لکھیں…" onCreate={(n) => void createLookup("sizes", n, "sizeId", "size")} /></Field>
              <Field label="Color"><SearchSelect value={String(form.colorId ?? "")} onChange={pickLookup("colorId", "color", lkOpts("colors"))} options={lkOpts("colors")} placeholder="🔍 رنگ تلاش کریں…" searchPlaceholder="نام لکھیں…" onCreate={(n) => void createLookup("colors", n, "colorId", "color")} /></Field>
              <Field label="Design"><SearchSelect value={String(form.designId ?? "")} onChange={pickLookup("designId", "design", lkOpts("designs"))} options={lkOpts("designs")} placeholder="🔍 ڈیزائن تلاش کریں…" searchPlaceholder="نام لکھیں…" onCreate={(n) => void createLookup("designs", n, "designId", "design")} /></Field>
              <Field label="Origin"><select className={inputCls} value={String(form.origin)} onChange={(e) => set("origin", e.target.value)}>
                <option value="Local">🇵🇰 Local</option><option value="Imported">✈️ Imported</option>
              </select></Field>
              <Field label="Warehouse"><select className={inputCls} value={String(form.warehouseId)} onChange={(e) => set("warehouseId", e.target.value)}>
                <option value="">—</option>{(whData?.rows ?? []).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </select></Field>
              <Field label="Cost Price"><input type="number" className={inputCls} value={Number(form.costPrice)} onChange={(e) => set("costPrice", Number(e.target.value))} /></Field>
              <Field label="Sale Price"><input type="number" className={inputCls} value={Number(form.salePrice)} onChange={(e) => set("salePrice", Number(e.target.value))} /></Field>
              <Field label="Reorder Level"><input type="number" className={inputCls} value={Number(form.reorderLevel)} onChange={(e) => set("reorderLevel", Number(e.target.value))} /></Field>
              <Field label="Opening Stock"><input type="number" className={inputCls} value={Number(form.openingStock)} onChange={(e) => set("openingStock", Number(e.target.value))} /></Field>
              <Field label="HS / PCT Code (FBR)"><input className={inputCls} placeholder="e.g. 6910.1000" value={String(form.hsCode)} onChange={(e) => set("hsCode", e.target.value)} /></Field>
              <Field label="Tax Class"><select className={inputCls} value={String(form.taxClass)} onChange={(e) => set("taxClass", e.target.value)}>
                <option value="standard">Standard rated (18%)</option>
                <option value="reduced">Reduced (8th Schedule)</option>
                <option value="zero">Zero-rated (5th Schedule)</option>
                <option value="exempt">Exempt (6th Schedule)</option>
              </select></Field>
              <Field label="Item Tax Rate %"><input type="number" step="0.01" className={inputCls} value={Number(form.taxRate)} onChange={(e) => set("taxRate", Number(e.target.value))} /></Field>
            </div>

            <MultiImageUploader label="Product Pictures — multiple angles (first image shows on the storefront)" value={String(form.pictures || "")} onChange={(v) => set("pictures", v)} />
            <MultiFileUploader label="Attached Brochures / Documents" value={String(form.documents || "")} onChange={(urls) => set("documents", urls)} />

            <div className="flex flex-wrap gap-4">
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!form.featured} onChange={(e) => set("featured", e.target.checked)} /> ⭐ Featured on storefront</label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!form.active} onChange={(e) => set("active", e.target.checked)} /> Active</label>
            </div>
          </div>
          <div className="mt-4 flex justify-end gap-2"><Btn tone="ghost" onClick={() => setShow(false)}>Cancel</Btn><Btn onClick={save}>Save</Btn></div>
        </Modal>
      )}
      {viewItem && (
        <Modal title={`Item details — ${viewItem.code}`} onClose={() => setViewItem(null)}>
          <div className="space-y-4">
            <div>
              <span className="text-xs uppercase font-semibold text-slate-500 tracking-wider">Item Name</span>
              <div className="text-xl font-bold text-slate-900">{viewItem.name} {viewItem.featured && "⭐"}</div>
            </div>
            {viewItem.pictures && viewItem.pictures.split(",").filter(Boolean).length > 0 && (
              <div className="rounded-xl border p-3">
                <div className="mb-2 text-xs font-bold text-slate-700">🖼️ Product Pictures ({viewItem.pictures.split(",").filter(Boolean).length})</div>
                <div className="flex flex-wrap gap-2">
                  {viewItem.pictures.split(",").filter(Boolean).map((p, idx) => (
                    <a key={idx} href={p} target="_blank" rel="noreferrer">
                      <UploadedImage src={p} alt={`p${idx}`} width={96} height={96} className="h-24 w-24 rounded-lg border object-cover hover:opacity-80" />
                    </a>
                  ))}
                </div>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3 border-t pt-3">
              <div><span className="text-xs text-slate-500">Category</span><div className="font-semibold">{viewItem.category}</div></div>
              <div><span className="text-xs text-slate-500">Brand</span><div className="font-semibold">{viewItem.brand || "—"}</div></div>
              <div><span className="text-xs text-slate-500">Model</span><div className="font-semibold">{viewItem.model || "—"}</div></div>
              <div><span className="text-xs text-slate-500">Unit</span><div className="font-semibold">{viewItem.unit}</div></div>
              <div><span className="text-xs text-slate-500">Size / Dimension</span><div className="font-semibold">{viewItem.size || "—"}</div></div>
              <div><span className="text-xs text-slate-500">Color / Design</span><div className="font-semibold">{[viewItem.color, viewItem.design].filter(Boolean).join(" — ") || "—"}</div></div>
              <div><span className="text-xs text-slate-500">Origin</span><div className="font-semibold">{viewItem.origin === "Imported" ? "✈️ Imported" : "🇵🇰 Local"}</div></div>
              <div><span className="text-xs text-slate-500">FBR HS / PCT Code</span><div className="font-semibold font-mono text-indigo-700">{viewItem.hsCode || "—"}</div></div>
              <div><span className="text-xs text-slate-500">FBR Tax Class</span><div className="font-semibold text-indigo-700">{TAX_LABEL[viewItem.taxClass] || viewItem.taxClass} ({viewItem.taxRate}%)</div></div>
              <div><span className="text-xs text-slate-500">Status</span><div className="font-semibold"><Badge tone={viewItem.active ? "green" : "red"}>{viewItem.active ? "Active" : "Inactive"}</Badge></div></div>
            </div>
            <div className="grid grid-cols-3 gap-3 border-t pt-3 bg-slate-50 p-3 rounded-xl">
              <div><span className="text-xs text-slate-500">Cost Price</span><div className="font-bold text-slate-800">Rs {money(viewItem.costPrice)}</div></div>
              <div><span className="text-xs text-slate-500">Sale Price</span><div className="font-bold text-indigo-700">Rs {money(viewItem.salePrice)}</div></div>
              <div><span className="text-xs text-slate-500">Reorder Alarm</span><div className="font-semibold text-amber-700">{viewItem.reorderLevel} {viewItem.unit}</div></div>
            </div>
            <div className="grid grid-cols-3 gap-3 border-t pt-3">
              <div><span className="text-xs text-slate-500">Opening Stock</span><div className="font-semibold">{viewItem.openingStock}</div></div>
              <div><span className="text-xs text-slate-500">Current Stock</span><div className={`font-extrabold ${viewItem.stock <= 0 ? "text-rose-700" : "text-emerald-700"}`}>{viewItem.stock}</div></div>
              <div><span className="text-xs text-slate-500">Sold (Last 30 days)</span><div className="font-semibold">{viewItem.sold30} {viewItem.unit}</div></div>
            </div>

            {/* Render item attachments */}
            {viewItem.documents && (
              <div className="mt-4 rounded-xl border p-4 bg-slate-50">
                <h3 className="font-bold text-xs text-slate-800 mb-2">📁 Attached Technical Documentation &amp; Media</h3>
                <div className="flex flex-wrap gap-3">
                  {viewItem.documents.split(",").filter(Boolean).map((url, idx) => (
                    <a key={idx} href={url} target="_blank" rel="noreferrer" className="flex items-center gap-2 bg-white rounded-lg border px-3 py-2 text-xs font-semibold text-indigo-700 hover:bg-slate-100 shadow-sm">
                      <span>📄 File Attachment {idx + 1}</span>
                    </a>
                  ))}
                </div>
              </div>
            )}
          </div>
          <div className="mt-5 flex justify-end"><Btn onClick={() => setViewItem(null)}>Close</Btn></div>
        </Modal>
      )}
      {toast}
    </div>
  );
}
