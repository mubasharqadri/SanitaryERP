"use client";
import { useMemo, useState } from "react";
import { api, useApi, PageHead, Btn, inputCls, SearchInput, Table, Badge, useToast, useTenantSlug } from "@/components/erp";

export type LookupType = "brands" | "categories" | "colors" | "units" | "sizes" | "designs";
type Row = { id: number; name: string; nameUrdu: string | null; active: boolean; sortOrder: number; itemCount: number };

export function LookupPage({ type, title, icon, urdu, hint }: { type: LookupType; title: string; icon: string; urdu: string; hint: string }) {
  const tenant = useTenantSlug();
  const { data: transfer } = useApi<{ canUploadLookups: boolean; canDownload: boolean }>("/api/import?action=rights");
  const { data, loading, reload } = useApi<{ rows: Row[] }>(`/api/lookups?type=${type}`);
  const rows = useMemo(() => data?.rows ?? [], [data]);
  const [q, setQ] = useState("");
  const [name, setName] = useState("");
  const [nameUrdu, setNameUrdu] = useState("");
  const [saving, setSaving] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [editName, setEditName] = useState("");
  const [editUrdu, setEditUrdu] = useState("");
  const { msg, setMsg, toast } = useToast();

  const filtered = useMemo(() => rows.filter((r) =>
    !q || `${r.name} ${r.nameUrdu ?? ""}`.toLowerCase().includes(q.trim().toLowerCase())), [rows, q]);
  const activeCount = rows.filter((r) => r.active).length;
  const linkedItems = rows.reduce((a, r) => a + (r.itemCount || 0), 0);

  async function addRow() {
    if (!name.trim()) return setMsg(`!${title.slice(0, -1)} name is required`);
    setSaving(true);
    try {
      await api("/api/lookups", { method: "POST", body: JSON.stringify({ type, name: name.trim(), nameUrdu: nameUrdu.trim() || undefined }) });
      setName(""); setNameUrdu(""); reload(); setMsg("Added ✓");
    } catch (e) {
      setMsg("!" + (e instanceof Error ? e.message : "Failed to add"));
    } finally { setSaving(false); }
  }

  async function saveEdit(r: Row) {
    if (!editName.trim()) return setMsg("!Name is required");
    try {
      await api("/api/lookups", { method: "PUT", body: JSON.stringify({ type, id: r.id, name: editName.trim(), nameUrdu: editUrdu.trim() || undefined, active: r.active }) });
      setEditId(null); reload(); setMsg("Updated ✓");
    } catch (e) { setMsg("!" + (e instanceof Error ? e.message : "Failed to update")); }
  }

  async function toggleActive(r: Row) {
    try {
      await api("/api/lookups", { method: "PUT", body: JSON.stringify({ type, id: r.id, name: r.name, active: !r.active }) });
      reload();
    } catch (e) { setMsg("!" + (e instanceof Error ? e.message : "Failed to update")); }
  }

  async function removeRow(r: Row) {
    if (!window.confirm(`Delete "${r.name}"? ${r.itemCount} item(s) will lose this link (their text value stays).`)) return;
    try {
      await api("/api/lookups", { method: "DELETE", body: JSON.stringify({ type, id: r.id }) });
      reload(); setMsg("Deleted ✓");
    } catch (e) { setMsg("!" + (e instanceof Error ? e.message : "Failed to delete")); }
  }

  return (
    <div>
      <PageHead title={`${icon} ${title}`}
        sub={`${urdu} — یہ لسٹ Items کے فارم میں dropdowns میں آتی ہے۔ ${hint}`}
        actions={<>
          {transfer?.canUploadLookups && <a className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold" href={`/${tenant}/settings/data-upload?entity=${type}`}>⬆️ Bulk Upload</a>}
          {transfer?.canDownload && <a className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold" href={`/${tenant}/api/import?action=template&entity=${type}&format=xlsx`}>⬇️ Excel Template</a>}
          <Btn onClick={() => document.getElementById("lk-newname")?.focus()}>+ نیا شامل کریں</Btn>
        </>} />

      <div className="mb-3 grid grid-cols-3 gap-3">
        {([[`${title} (کل)`, rows.length], ["Active (فعال)", activeCount], ["Linked Items (منسلک آئٹمز)", linkedItems]] as const).map(([label, val]) => (
          <div key={label} className="rounded-xl border bg-white p-3 shadow-sm">
            <div className="text-[11px] font-semibold text-slate-500">{label}</div>
            <div className="mt-0.5 text-xl font-extrabold text-slate-800">{val}</div>
          </div>
        ))}
      </div>

      <div className="no-print mb-4 flex flex-wrap items-end gap-3 rounded-xl border bg-white p-4 shadow-sm">
        <div className="min-w-[220px] flex-1">
          <span className="mb-1 block text-xs font-semibold text-slate-500">نام / Name *</span>
          <input id="lk-newname" className={inputCls} value={name} onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") void addRow(); }} placeholder={`${title} کا نام لکھیں…`} />
        </div>
        <div className="min-w-[180px] flex-1">
          <span className="mb-1 block text-xs font-semibold text-slate-500">اردو نام (اختیاری)</span>
          <input className={inputCls} dir="rtl" value={nameUrdu} onChange={(e) => setNameUrdu(e.target.value)} placeholder="اردو نام" />
        </div>
        <Btn onClick={addRow} disabled={saving}>{saving ? "Saving…" : "＋ Add"}</Btn>
        <div className="min-w-[200px] flex-1">
          <span className="mb-1 block text-xs font-semibold text-slate-500">سرچ / Search</span>
          <SearchInput value={q} onChange={setQ} placeholder="نام تلاش کریں…" />
        </div>
      </div>

      {loading ? <div className="text-slate-500">Loading…</div> : (
        <Table head={["#", "Name", "اردو نام", "Items", "Status", "Actions"]}>
          {filtered.map((r, i) => (
            <tr key={r.id} className={`text-[12px] ${r.active ? "" : "opacity-55"}`}>
              <td className="px-2 py-1.5 text-slate-500">{i + 1}</td>
              <td className="px-2 py-1.5">
                {editId === r.id ? (
                  <input className={inputCls} value={editName} onChange={(e) => setEditName(e.target.value)} autoFocus />
                ) : <span className="font-semibold">{r.name}</span>}
              </td>
              <td className="px-2 py-1.5">
                {editId === r.id ? (
                  <input className={inputCls} dir="rtl" value={editUrdu} onChange={(e) => setEditUrdu(e.target.value)} />
                ) : <span>{r.nameUrdu ?? "—"}</span>}
              </td>
              <td className="px-2 py-1.5 text-center font-bold">{r.itemCount || "—"}</td>
              <td className="px-2 py-1.5">{r.active ? <Badge tone="green">Active</Badge> : <Badge tone="slate">Inactive</Badge>}</td>
              <td className="no-print whitespace-nowrap px-2 py-1.5">
                {editId === r.id ? (
                  <>
                    <button className="mr-1 text-xs font-bold text-emerald-700 hover:underline" onClick={() => void saveEdit(r)}>✓ Save</button>
                    <button className="text-xs font-bold text-rose-600 hover:underline" onClick={() => setEditId(null)}>Cancel</button>
                  </>
                ) : (
                  <>
                    <button className="mr-2 text-xs font-semibold text-indigo-600 hover:underline"
                      onClick={() => { setEditId(r.id); setEditName(r.name); setEditUrdu(r.nameUrdu ?? ""); }}>✏️ Edit</button>
                    <button className="mr-2 text-xs font-semibold text-amber-700 hover:underline" onClick={() => void toggleActive(r)}>
                      {r.active ? "Deactivate" : "Activate"}
                    </button>
                    <button className="text-xs font-semibold text-rose-600 hover:underline" onClick={() => void removeRow(r)}>Delete</button>
                  </>
                )}
              </td>
            </tr>
          ))}
          {filtered.length === 0 && <tr><td className="px-2 py-6 text-center text-slate-400" colSpan={6}>کوئی ریکارڈ نہیں — No records</td></tr>}
        </Table>
      )}
      {toast}
    </div>
  );
}
