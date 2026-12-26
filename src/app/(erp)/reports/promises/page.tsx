"use client";
import { useState } from "react";
import { api, useApi, PageHead, Btn, Field, inputCls, SearchInput, Table, Badge, Modal, money, SearchSelect, useToast, type SearchOption } from "@/components/erp";

type Prom = { id: number; partyId: number | null; partyName: string; partyType: string; partyPhone: string | null; direction: string; promisedDate: string; amount: string | null; note: string | null; status: string; voucherId: number | null; voucherNo: string | null; history: string[]; createdAt: string };

export default function PromisesPage() {
  const [status, setStatus] = useState("open");
  const { data, loading, reload } = useApi<{ rows: Prom[]; today: string }>(`/api/promises?status=${status}`);
  const { data: custData } = useApi<{ parties: Array<{ id: number; name: string; type: string }> }>("/api/parties?type=customer");
  const { data: vendData } = useApi<{ parties: Array<{ id: number; name: string; type: string }> }>("/api/parties?type=vendor");
  const { msg, setMsg, toast } = useToast();
  const [q, setQ] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [resched, setResched] = useState<Prom | null>(null);
  const [form, setForm] = useState({ partyId: "", promisedDate: "", amount: "", note: "" });
  const [rForm, setRForm] = useState({ newDate: "", reason: "" });

  const rows = (data?.rows ?? []).filter((r) => !q.trim() || `${r.partyName} ${r.note ?? ""}`.toLowerCase().includes(q.toLowerCase()));
  const today = data?.today ?? new Date().toISOString().slice(0, 10);
  const overdue = rows.filter((r) => r.status === "open" && String(r.promisedDate).slice(0, 10) < today).length;
  const partyOptions: SearchOption[] = [...(custData?.parties ?? []).map((p) => ({ value: p.id, label: `[CUSTOMER] ${p.name}`, keywords: p.name })), ...(vendData?.parties ?? []).map((p) => ({ value: p.id, label: `[VENDOR] ${p.name}`, keywords: p.name }))];

  async function create() {
    if (!form.partyId || !form.promisedDate) return setMsg("!پارٹی اور تاریخ ضروری ہے");
    try {
      await api("/api/promises", { method: "POST", body: JSON.stringify({ action: "create", partyId: Number(form.partyId), promisedDate: form.promisedDate, amount: form.amount || "", note: form.note || null }) });
      setShowCreate(false); setForm({ partyId: "", promisedDate: "", amount: "", note: "" }); reload(); setMsg("وعدہ ریکارڈ ہو گیا ✓");
    } catch (e) { setMsg("!" + (e instanceof Error ? e.message : "Failed")); }
  }
  async function fulfill(r: Prom) {
    if (!confirm(`${r.partyName} کا وعدہ fulfilled قرار دیں؟`)) return;
    try { await api("/api/promises", { method: "POST", body: JSON.stringify({ action: "fulfill", id: r.id }) }); reload(); setMsg("Fulfilled ✓"); }
    catch (e) { setMsg("!" + (e instanceof Error ? e.message : "Failed")); }
  }
  async function doReschedule() {
    if (!resched || !rForm.newDate) return setMsg("!نئی تاریخ درج کریں");
    try {
      await api("/api/promises", { method: "POST", body: JSON.stringify({ action: "reschedule", id: resched.id, newDate: rForm.newDate, reason: rForm.reason || null }) });
      setResched(null); setRForm({ newDate: "", reason: "" }); reload(); setMsg("نئی تاریخ کے ساتھ وعدہ اپ ڈیٹ ہو گیا ✓ (پرانی تاریخ تاریخچے میں محفوظ)");
    } catch (e) { setMsg("!" + (e instanceof Error ? e.message : "Failed")); }
  }

  return (
    <div>
      <PageHead title="🤝 Payment Promises (وعدے)" sub="کس کس نے کونسی تاریخ کا وعدہ کیا ہے — customer promises receivable ہیں، vendor promises ہماری ادائیگی کے وعدے ہیں"
        actions={<><SearchInput value={q} onChange={setQ} placeholder="Party تلاش کریں…" />
          <select value={status} onChange={(e) => setStatus(e.target.value)} className={inputCls} style={{ width: "auto" }}>
            <option value="open">Open (آنے والے)</option><option value="fulfilled">Fulfilled</option><option value="rescheduled">Rescheduled</option><option value="all">All Statuses</option>
          </select>
          <Btn tone="ghost" onClick={() => window.print()}>🖨️ Print</Btn>
          <Btn onClick={() => setShowCreate(true)}>+ نیا وعدہ</Btn></>} />
      {toast}
      {status === "open" && overdue > 0 && <div className="mb-3 rounded-xl border border-rose-300 bg-rose-50 px-4 py-2 text-sm font-bold text-rose-800">⚠️ {overdue} وعدے مقررہ تاریخ سے گزر چکے ہیں (overdue) — پیچھے نہ رہنے دیں۔</div>}
      {loading ? <div className="text-slate-500">Loading…</div> : (
        <div className="print-area"><Table head={["Party", "Direction", "Promise Date", "Amount", "Voucher", "History (پرانی تاریخیں)", "Note", "Actions"]}>
          {rows.map((r) => {
            const d = String(r.promisedDate).slice(0, 10);
            const isOver = r.status === "open" && d < today;
            const days = Math.floor((new Date(today).getTime() - new Date(d).getTime()) / 86400000);
            return (
              <tr key={r.id} className={isOver ? "bg-rose-50" : ""}>
                <td className="px-3 py-2 font-medium">{r.partyName}{r.partyPhone && <div className="text-xs font-normal text-slate-400">📞 {r.partyPhone}</div>}</td>
                <td className="px-3 py-2">{r.direction === "receivable" ? <Badge tone="green">وصول کرنا ہے (Customer)</Badge> : <Badge tone="blue">ادا کرنا ہے (to Vendor)</Badge>}</td>
                <td className="px-3 py-2 font-bold">{d}{isOver && <div><Badge tone="red">⚠️ {days}d overdue</Badge></div>}{r.status !== "open" && <div><Badge tone="slate">{r.status}</Badge></div>}</td>
                <td className="px-3 py-2 text-right">{r.amount ? money(r.amount) : "—"}</td>
                <td className="px-3 py-2 font-mono text-xs">{r.voucherNo ?? "—"}</td>
                <td className="px-3 py-2 text-xs text-slate-500">{r.history.length ? r.history.join(" ← ") : "—"}</td>
                <td className="px-3 py-2 text-xs">{r.note ?? "—"}</td>
                <td className="no-print px-3 py-2 text-right whitespace-nowrap space-x-1.5">
                  {r.status === "open" && <>
                    <button className="text-xs font-bold text-emerald-600 hover:underline" onClick={() => fulfill(r)}>✓ Fulfill</button>
                    <button className="rounded-md border border-slate-300 px-1.5 py-0.5 text-xs font-bold text-slate-700 hover:bg-slate-100" onClick={() => { setResched(r); setRForm({ newDate: "", reason: "" }); }}>📅 دوبارہ تاریخ</button>
                  </>}
                </td>
              </tr>
            );
          })}
          {rows.length === 0 && <tr><td colSpan={8} className="px-3 py-8 text-center text-slate-400">کوئی وعدہ نہیں ملا</td></tr>}
        </Table></div>
      )}

      {showCreate && (
        <Modal title="🤝 نیا وعدہ ریکارڈ کریں" onClose={() => setShowCreate(false)}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="پارٹی *"><SearchSelect value={form.partyId} onChange={(v) => setForm({ ...form, partyId: String(v ?? "") })} options={partyOptions} placeholder="🔍 Party تلاش کریں…" searchPlaceholder="نام لکھیں…" emptyText="نہیں ملا" /></Field>
            <Field label="وعدے کی تاریخ *"><input type="date" className={inputCls} value={form.promisedDate} onChange={(e) => setForm({ ...form, promisedDate: e.target.value })} /></Field>
            <Field label="رقم (اختیاری)"><input type="number" min={0} className={inputCls} value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></Field>
            <Field label="Note"><input className={inputCls} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
          </div>
          <div className="mt-3 flex justify-end gap-2"><Btn tone="ghost" onClick={() => setShowCreate(false)}>Cancel</Btn><Btn onClick={create}>🤝 وعدہ محفوظ کریں</Btn></div>
        </Modal>
      )}

      {resched && (
        <Modal title={`📅 تاریخ تبدیل کریں — ${resched.partyName}`} onClose={() => setResched(null)}>
          <div className="text-sm text-slate-600">پرانی تاریخ: <b>{String(resched.promisedDate).slice(0, 10)}</b> — یہ تاریخ تاریخچے (history) میں ہمیشہ کے لیے محفوظ رہے گی۔</div>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <Field label="نئی تاریخ *"><input type="date" className={inputCls} value={rForm.newDate} onChange={(e) => setRForm({ ...rForm, newDate: e.target.value })} /></Field>
            <Field label="وجہ (Reason)"><input className={inputCls} value={rForm.reason} onChange={(e) => setRForm({ ...rForm, reason: e.target.value })} placeholder="وجہ لکھیں…" /></Field>
          </div>
          <div className="mt-3 flex justify-end gap-2"><Btn tone="ghost" onClick={() => setResched(null)}>Cancel</Btn><Btn onClick={doReschedule}>📅 نئی تاریخ محفوظ کریں</Btn></div>
        </Modal>
      )}
    </div>
  );
}
