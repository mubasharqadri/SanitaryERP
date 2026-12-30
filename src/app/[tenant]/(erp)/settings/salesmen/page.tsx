"use client";
import { useState } from "react";
import { api, useApi, PageHead, Btn, Field, inputCls, Table, Badge, Modal, useToast, MultiImageUploader, MultiFileUploader } from "@/components/erp";
import { UploadedImage } from "@/components/UploadedImage";

type Sm = { id: number; name: string; phone: string | null; area: string | null; commissionRate: string; joiningDate?: string | null; leftDate?: string | null; leftReason?: string | null; active: boolean; pictures: string | null; documents: string | null };
const LEFT_REASONS = ["Resigned", "Terminated", "Retired", "Transferred", "Contract Ended", "Left for another job", "Health / Personal", "Deceased", "Other"];
const fmtDate = (v?: string | null) => v ? String(v).slice(0, 10) : "—";

export default function SalesmenPage() {
  const { data, loading, reload } = useApi<{ rows: Sm[] }>("/api/admin?entity=salesmen");
  const [show, setShow] = useState(false);
  const [edit, setEdit] = useState<Sm | null>(null);
  const blankForm = () => ({ name: "", phone: "", area: "", commissionRate: 0, joiningDate: "", leftDate: "", leftReason: "", active: true, pictures: "", documents: "" });
  const [form, setForm] = useState(blankForm());
  const { msg, setMsg, toast } = useToast();
  const WEEKDAYS = ["اتوار Sunday", "پیر Monday", "منگل Tuesday", "بدھ Wednesday", "جمعرات Thursday", "جمعہ Friday", "ہفتہ Saturday"];
  const [schedSm, setSchedSm] = useState("");
  const { data: schedData, reload: reloadSched } = useApi<{ rows: Array<{ id: number; salesmanId: number | null; weekday: number; area: string | null; city: string | null; note: string | null }> }>(
    schedSm ? `/api/recovery?view=schedules&salesmanId=${schedSm}` : "/api/recovery?view=schedules");
  const [schedForm, setSchedForm] = useState({ weekday: "1", area: "", city: "", note: "" });
  async function addSchedule() {
    if (!schedSm) return setMsg("!پہلے Salesman منتخب کریں");
    try {
      await api("/api/recovery", { method: "POST", body: JSON.stringify({ action: "schedule-create", salesmanId: Number(schedSm), weekday: Number(schedForm.weekday), area: schedForm.area || undefined, city: schedForm.city || undefined, note: schedForm.note || undefined }) });
      setSchedForm({ weekday: "1", area: "", city: "", note: "" }); reloadSched(); setMsg("Schedule محفوظ ہو گیا ✓");
    } catch (e) { setMsg("!" + (e instanceof Error ? e.message : "Failed")); }
  }

  async function save() {
    if (!form.name) return setMsg("!Name required");
    try {
      if (edit) await api("/api/admin", { method: "PUT", body: JSON.stringify({ entity: "salesmen", id: edit.id, data: form }) });
      else await api("/api/admin", { method: "POST", body: JSON.stringify({ entity: "salesmen", data: form }) });
      setShow(false); setEdit(null); reload(); setMsg("Saved ✓");
    } catch (e) { setMsg("!" + (e instanceof Error ? e.message : "Save failed")); }
  }

  return (
    <div>
      <PageHead title="🧑‍💼 Salesmen" sub="Commission rates, areas, joining & leaving record" actions={<><Btn tone="ghost" onClick={() => window.print()}>🖨 Print list</Btn><Btn onClick={() => { setEdit(null); setForm(blankForm()); setShow(true); }}>+ New Salesman</Btn></>} />
      {loading ? <div className="text-slate-500">Loading…</div> : (
        <Table head={["Photo", "Name", "Phone", "Area", "Commission %", "Joining Date", "Left Date", "Reason for Leaving", "Files", "Status", ""]}>
          {(data?.rows ?? []).map((s) => (
            <tr key={s.id}>
              <td className="px-3 py-2"><div className="h-9 w-9 overflow-hidden rounded-full border bg-slate-100 grid place-items-center text-sm">
                {s.pictures ? <UploadedImage src={s.pictures.split(",")[0]} alt="" width={36} height={36} className="h-full w-full object-cover" /> : "🧑‍💼"}</div></td>
              <td className="px-3 py-2 font-medium">{s.name}</td><td className="px-3 py-2">{s.phone ?? "—"}</td>
            <td className="px-3 py-2">{s.area ?? "—"}</td><td className="px-3 py-2">{s.commissionRate}%</td>
            <td className="px-3 py-2 whitespace-nowrap">{fmtDate(s.joiningDate)}</td>
            <td className="px-3 py-2 whitespace-nowrap">{fmtDate(s.leftDate)}</td>
            <td className="px-3 py-2">{s.leftDate ? (s.leftReason ?? "—") : "—"}</td>
            <td className="px-3 py-2 text-xs">{((s.pictures?.split(",").filter(Boolean).length ?? 0) + (s.documents?.split(",").filter(Boolean).length ?? 0)) || "—"}</td>
            <td className="px-3 py-2"><Badge tone={s.active ? "green" : "red"}>{s.active ? "Active" : "Inactive"}</Badge></td>
            <td className="px-3 py-2 text-right whitespace-nowrap">
              <button className="mr-2 text-xs font-semibold text-slate-600 hover:underline" onClick={() => { setEdit(s); setForm({ name: s.name, phone: s.phone ?? "", area: s.area ?? "", commissionRate: Number(s.commissionRate), joiningDate: s.joiningDate ? String(s.joiningDate).slice(0, 10) : "", leftDate: s.leftDate ? String(s.leftDate).slice(0, 10) : "", leftReason: s.leftReason ?? "", active: s.active, pictures: s.pictures ?? "", documents: s.documents ?? "" }); setShow(true); }}>Edit</button>
              <button className="text-xs font-semibold text-rose-600 hover:underline" onClick={async () => { if (confirm("Delete?")) { await api(`/api/admin?entity=salesmen&id=${s.id}`, { method: "DELETE" }); reload(); } }}>Delete</button>
            </td></tr>
          ))}
        </Table>
      )}
      {show && (
        <Modal title={edit ? "Edit Salesman" : "New Salesman"} onClose={() => setShow(false)}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Name *"><input className={inputCls} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
            <Field label="Phone"><input className={inputCls} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
            <Field label="Area"><input className={inputCls} value={form.area} onChange={(e) => setForm({ ...form, area: e.target.value })} /></Field>
            <Field label="Commission %"><input type="number" step="0.1" className={inputCls} value={form.commissionRate} onChange={(e) => setForm({ ...form, commissionRate: Number(e.target.value) })} /></Field>
            <Field label="Joining Date"><input type="date" className={inputCls} value={form.joiningDate} onChange={(e) => setForm({ ...form, joiningDate: e.target.value })} /></Field>
            <Field label="Left Date (if left)"><input type="date" className={inputCls} value={form.leftDate} onChange={(e) => setForm({ ...form, leftDate: e.target.value, active: e.target.value ? false : form.active })} /></Field>
            {form.leftDate ? (
              <Field label="Reason for Leaving *"><select className={inputCls} value={LEFT_REASONS.includes(form.leftReason) ? form.leftReason : ""} onChange={(e) => setForm({ ...form, leftReason: e.target.value })}>
                <option value="">— Select reason —</option>
                {form.leftReason && !LEFT_REASONS.includes(form.leftReason) ? <option value={form.leftReason}>{form.leftReason}</option> : null}
                {LEFT_REASONS.map((r) => <option key={r} value={r}>{r}</option>)}
              </select></Field>
            ) : null}
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} /> Active</label>
          </div>
            <MultiImageUploader label="Salesman Pictures — face photo, CNIC front, CNIC back, etc." value={form.pictures} onChange={(v) => setForm({ ...form, pictures: v })} />
            <MultiFileUploader label="Attached Documents — resume, contracts, references" value={form.documents} onChange={(v) => setForm({ ...form, documents: v })} />
          <div className="mt-4 flex justify-end gap-2"><Btn tone="ghost" onClick={() => setShow(false)}>Cancel</Btn><Btn onClick={save}>Save</Btn></div>
        </Modal>
      )}
      <div className="mt-6 rounded-2xl border bg-white p-4 shadow-sm">
        <h3 className="font-bold">🤝 Recovery Schedule — دن کے حساب سے علاقہ/شہر</h3>
        <p className="mb-3 text-xs text-slate-500">Salesman (جو recovery man بھی ہے) کو مقرر کریں کہ وہ کس دن کس علاقے/شہر میں وصولی کے لیے جائے گا۔ اس دن کی فہرست Accounts → Salesman Recovery پر خودکار بن جائے گی۔</p>
        <div className="mb-3 flex flex-wrap items-end gap-2">
          <label className="min-w-[200px] flex-1"><span className="mb-1 block text-[11px] font-semibold text-slate-500">Salesman</span>
            <select className={inputCls} value={schedSm} onChange={(e) => setSchedSm(e.target.value)}>
              <option value="">— تمام / منتخب کریں —</option>
              {(data?.rows ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select></label>
          <label><span className="mb-1 block text-[11px] font-semibold text-slate-500">دن</span>
            <select className={inputCls} value={schedForm.weekday} onChange={(e) => setSchedForm({ ...schedForm, weekday: e.target.value })} style={{ width: "auto" }}>
              {WEEKDAYS.map((d, i) => <option key={i} value={i}>{d}</option>)}
            </select></label>
          <label className="min-w-[140px] flex-1"><span className="mb-1 block text-[11px] font-semibold text-slate-500">علاقہ (Area)</span>
            <input className={inputCls} value={schedForm.area} onChange={(e) => setSchedForm({ ...schedForm, area: e.target.value })} placeholder="e.g. Model Town" /></label>
          <label className="min-w-[120px] flex-1"><span className="mb-1 block text-[11px] font-semibold text-slate-500">شہر (City)</span>
            <input className={inputCls} value={schedForm.city} onChange={(e) => setSchedForm({ ...schedForm, city: e.target.value })} placeholder="e.g. Gujranwala" /></label>
          <label className="min-w-[140px] flex-1"><span className="mb-1 block text-[11px] font-semibold text-slate-500">Note</span>
            <input className={inputCls} value={schedForm.note} onChange={(e) => setSchedForm({ ...schedForm, note: e.target.value })} /></label>
          <Btn onClick={addSchedule}>+ Schedule شامل کریں</Btn>
        </div>
        <Table head={["دن", "Area", "City", "Note", ""]}>
          {(schedData?.rows ?? []).map((r) => (
            <tr key={r.id}>
              <td className="px-3 py-2 font-medium">{WEEKDAYS[r.weekday]}</td>
              <td className="px-3 py-2">{r.area ?? "—"}</td>
              <td className="px-3 py-2">{r.city ?? "—"}</td>
              <td className="px-3 py-2 text-xs">{r.note ?? "—"}</td>
              <td className="px-3 py-2 text-right"><button className="text-xs font-bold text-rose-600 hover:underline"
                onClick={async () => { if (confirm("یہ schedule حذف کریں؟")) { await api("/api/recovery", { method: "POST", body: JSON.stringify({ action: "schedule-delete", id: r.id }) }); reloadSched(); } }}>Delete</button></td>
            </tr>
          ))}
          {(schedData?.rows ?? []).length === 0 && <tr><td colSpan={5} className="px-3 py-6 text-center text-slate-400">ابھی کوئی schedule نہیں</td></tr>}
        </Table>
      </div>
      {/* Printable salesman list */}
      <div className="print-area hidden print:block">
        <h1 className="text-center text-xl font-bold">Salesmen List</h1>
        <p className="mb-4 text-center text-sm text-slate-600">{(data?.rows ?? []).length} salesmen</p>
        <table className="w-full border-collapse text-sm">
          <thead><tr>
            <th className="border border-slate-400 px-2 py-1 text-left">#</th>
            <th className="border border-slate-400 px-2 py-1 text-left">Name</th>
            <th className="border border-slate-400 px-2 py-1 text-left">Phone</th>
            <th className="border border-slate-400 px-2 py-1 text-left">Area</th>
            <th className="border border-slate-400 px-2 py-1 text-right">Commission %</th>
            <th className="border border-slate-400 px-2 py-1 text-center">Joining Date</th>
            <th className="border border-slate-400 px-2 py-1 text-center">Left Date</th>
            <th className="border border-slate-400 px-2 py-1 text-left">Reason for Leaving</th>
            <th className="border border-slate-400 px-2 py-1 text-center">Status</th>
          </tr></thead>
          <tbody>
            {(data?.rows ?? []).map((s, i) => (
              <tr key={s.id}>
                <td className="border border-slate-400 px-2 py-1">{i + 1}</td>
                <td className="border border-slate-400 px-2 py-1">{s.name}</td>
                <td className="border border-slate-400 px-2 py-1">{s.phone ?? "—"}</td>
                <td className="border border-slate-400 px-2 py-1">{s.area ?? "—"}</td>
                <td className="border border-slate-400 px-2 py-1 text-right">{s.commissionRate}%</td>
                <td className="border border-slate-400 px-2 py-1 text-center">{fmtDate(s.joiningDate)}</td>
                <td className="border border-slate-400 px-2 py-1 text-center">{fmtDate(s.leftDate)}</td>
                <td className="border border-slate-400 px-2 py-1">{s.leftDate ? (s.leftReason ?? "—") : "—"}</td>
                <td className="border border-slate-400 px-2 py-1 text-center">{s.active ? "Active" : s.leftDate ? "Left" : "Inactive"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {toast}
    </div>
  );
}
