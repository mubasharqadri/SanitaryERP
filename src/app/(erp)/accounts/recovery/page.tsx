"use client";
import { useState } from "react";
import { api, useApi, PageHead, Btn, Field, inputCls, Table, Badge, Modal, money, useToast, usePrintContext } from "@/components/erp";

type Sm = { id: number; name: string; area: string | null };
type DayRow = { id: number; name: string; phone: string | null; mobile: string | null; area: string | null; city: string | null; address: string | null; outstanding: number; lastPaymentDate: string | null; lastPaymentAmount: number; nextPromiseDate: string | null; nextPromiseAmount: number | null };
type SheetResult = { sheet: { id: number; salesman: string; date: string; area: string | null; city: string | null; targetAmount: number; collectedAmount: number; promiseCount: number; entryCount: number }; results: Array<{ partyId: number; partyName: string; amount: number; balanceBefore: number; voucherNo: string | null; promiseDate: string | null; promiseAmount: number | null }> };
type SheetEntry = { id: number; partyId: number | null; partyName: string; collectedAmount: string; promiseDate: string | null; promiseAmount: string | null; voucherNo: string | null; voucherId: number | null; promiseId: number | null };
type SheetDetail = { sheet: { id: number; salesmanId: number | null; date: string; area: string | null; city: string | null; targetAmount: string; collectedAmount: string; promiseCount: number; entryCount: number }; entries: SheetEntry[] };
type SheetRow = { id: number; salesmanId: number | null; salesmanName: string; date: string; area: string | null; city: string | null; targetAmount: string; collectedAmount: string; promiseCount: number; entryCount: number };

const WEEKDAYS = ["اتوار (Sunday)", "پیر (Monday)", "منگل (Tuesday)", "بدھ (Wednesday)", "جمعرات (Thursday)", "جمعہ (Friday)", "ہفتہ (Saturday)"];

export default function RecoveryPage() {
  const { data: smData } = useApi<{ rows: Sm[] }>("/api/admin?entity=salesmen");
  const [salesmanId, setSalesmanId] = useState("");
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [areaOv, setAreaOv] = useState<string | null>(null);
  const [cityOv, setCityOv] = useState<string | null>(null);
  const { data, loading, reload } = useApi<{ rows: DayRow[]; scheduled: boolean; scheduleAreas: Array<{ area: string | null; city: string | null }>; targetTotal: number; weekday: number }>(
    salesmanId ? `/api/recovery?view=day&salesmanId=${salesmanId}&date=${date}` : null);
  const printCtx = usePrintContext();
  const { msg, setMsg, toast } = useToast();
  const [edits, setEdits] = useState<Record<number, { amount: string; promiseDate: string }>>({});
  const [saved, setSaved] = useState<SheetResult | null>(null);
  const { data: sheetsData, reload: reloadSheets } = useApi<{ sheets: SheetRow[] }>("/api/recovery?view=report&from=2000-01-01&to=2999-01-01");
  const [viewSheet, setViewSheet] = useState<SheetDetail | null>(null);
  const [editSheet, setEditSheet] = useState<SheetDetail | null>(null);
  const [editVals, setEditVals] = useState<Record<number, { amount: string; promiseDate: string; promiseAmount: string }>>({});
  const [sheetSaving, setSheetSaving] = useState(false);
  const [saving, setSaving] = useState(false);
  const area = areaOv ?? data?.scheduleAreas?.[0]?.area ?? "";
  const city = cityOv ?? data?.scheduleAreas?.[0]?.city ?? "";
  function pickSalesman(v: string) { setSalesmanId(v); setEdits({}); setAreaOv(null); setCityOv(null); }
  function pickDate(v: string) { setDate(v); setEdits({}); setAreaOv(null); setCityOv(null); }

  const rows = data?.rows ?? [];
  const enteredTotal = Object.values(edits).reduce((a, e) => a + (Number(e.amount) || 0), 0);
  const enteredCount = Object.values(edits).filter((e) => Number(e.amount) > 0 || e.promiseDate).length;
  const salesmanName = (smData?.rows ?? []).find((s) => String(s.id) === salesmanId)?.name ?? "";

  async function saveAll() {
    if (!salesmanId) return setMsg("!Salesman منتخب کریں");
    const entries = rows
      .map((r) => ({ partyId: r.id, amount: Number(edits[r.id]?.amount) || 0, promiseDate: edits[r.id]?.promiseDate || undefined }))
      .filter((e) => e.amount > 0 || e.promiseDate);
    if (!entries.length) return setMsg("!کم از کم ایک customer کی رقم یا وعدہ درج کریں");
    setSaving(true);
    try {
      const res = await api<SheetResult>("/api/recovery", { method: "POST", body: JSON.stringify({ salesmanId: Number(salesmanId), date, area: area || undefined, city: city || undefined, entries }) });
      setSaved(res);
      setEdits({});
      setMsg(`Recovery Sheet #${res.sheet.id} محفوظ ہو گئی ✓ کل وصولی Rs ${money(res.sheet.collectedAmount)}`);
      reload(); reloadSheets();
    } catch (e) { setMsg("!" + (e instanceof Error ? e.message : "Save failed")); }
    finally { setSaving(false); }
  }

  async function openSheet(id: number) {
    try {
      const d = await api<SheetDetail>(`/api/recovery?view=sheet&id=${id}`);
      setViewSheet(d); setEditSheet(null);
    } catch (e) { setMsg("!" + (e instanceof Error ? e.message : "Sheet نہیں ملی")); }
  }
  function startEdit(d: SheetDetail) {
    const vals: Record<number, { amount: string; promiseDate: string; promiseAmount: string }> = {};
    for (const e of d.entries) vals[e.id] = { amount: String(Number(e.collectedAmount) || 0), promiseDate: e.promiseDate ? String(e.promiseDate).slice(0, 10) : "", promiseAmount: e.promiseAmount != null ? String(e.promiseAmount) : "" };
    setEditVals(vals); setEditSheet(d);
  }
  async function saveSheetEdit() {
    if (!editSheet) return;
    const entries = editSheet.entries.map((e) => {
      const v = editVals[e.id] ?? { amount: "0", promiseDate: "", promiseAmount: "" };
      return { entryId: e.id, amount: Number(v.amount) || 0, promiseDate: v.promiseDate || null, promiseAmount: v.promiseDate && v.promiseAmount !== "" ? Number(v.promiseAmount) : null };
    });
    setSheetSaving(true);
    try {
      const res = await api<{ ok: boolean; collected: number; promiseCount: number }>("/api/recovery", { method: "POST", body: JSON.stringify({ action: "sheet-update", sheetId: editSheet.sheet.id, entries }) });
      setMsg(`Sheet #${editSheet.sheet.id} اپ ڈیٹ ہو گئی ✓ کل وصولی Rs ${money(res.collected)}`);
      setEditSheet(null);
      reloadSheets();
      await openSheet(editSheet.sheet.id);
    } catch (e) { setMsg("!" + (e instanceof Error ? e.message : "Update failed")); }
    finally { setSheetSaving(false); }
  }
  const viewSmName = viewSheet ? ((smData?.rows ?? []).find((x) => x.id === viewSheet.sheet.salesmanId)?.name ?? "") : "";

  return (
    <div>
      <PageHead title="💼 Salesman Recovery — دن کی فہرست اور انٹری" sub="Salesman کو دن کے حساب سے علاقہ/شہر کے customers ملیں گے (نام، پتہ، فون، بقایا، آخری ادائیگی، اگلا وعدہ) — آج کی وصولی یہیں درج کر کے ایک ساتھ save کریں" />
      {toast}
      <div className="mb-3 flex flex-wrap items-end gap-3 rounded-2xl border bg-white p-4 shadow-sm">
        <label className="min-w-[220px] flex-1">
          <span className="mb-1 block text-[11px] font-semibold text-slate-500">Salesman / Recovery Man *</span>
          <select className={inputCls} value={salesmanId} onChange={(e) => pickSalesman(e.target.value)}>
            <option value="">— منتخب کریں —</option>
            {(smData?.rows ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}{s.area ? ` · ${s.area}` : ""}</option>)}
          </select>
        </label>
        <label>
          <span className="mb-1 block text-[11px] font-semibold text-slate-500">تاریخ (دن خودکار schedule کے مطابق)</span>
          <input type="date" className={inputCls} value={date} onChange={(e) => pickDate(e.target.value)} />
        </label>
        <label className="min-w-[160px] flex-1">
          <span className="mb-1 block text-[11px] font-semibold text-slate-500">علاقہ (Area)</span>
          <input className={inputCls} value={area} onChange={(e) => setAreaOv(e.target.value)} placeholder="Area" />
        </label>
        <label className="min-w-[140px] flex-1">
          <span className="mb-1 block text-[11px] font-semibold text-slate-500">شہر (City)</span>
          <input className={inputCls} value={city} onChange={(e) => setCityOv(e.target.value)} placeholder="City" />
        </label>
      </div>

      {salesmanId && data && !data.scheduled && (
        <div className="mb-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2 text-sm font-semibold text-amber-900">
          ⚠️ {salesmanName} کے لیے {WEEKDAYS[data.weekday]} کا کوئی schedule مقرر نہیں — تمام customers دکھائے جا رہے ہیں۔ مستقل شیڈول Settings → Salesmen میں بنائیں۔
        </div>
      )}
      {salesmanId && data?.scheduled && (
        <div className="mb-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm font-semibold text-emerald-900">
          ✓ آج ({WEEKDAYS[data.weekday]}) کی فہرست schedule کے علاقے/شہر کے مطابق ہے: {data.scheduleAreas.map((a) => `${a.area ?? ""}${a.area && a.city ? " · " : ""}${a.city ?? ""}`).filter(Boolean).join(" | ") || "—"}
        </div>
      )}

      {salesmanId ? (
        loading ? <div className="text-slate-500">Loading…</div> : (
          <>
            <div className="mb-2 flex flex-wrap gap-2 text-sm">
              <span className="rounded-lg bg-indigo-50 px-3 py-1.5 font-bold text-indigo-800">🎯 Target (کل بقایا): Rs {money(data?.targetTotal ?? 0)}</span>
              <span className="rounded-lg bg-emerald-50 px-3 py-1.5 font-bold text-emerald-800">💰 درج شدہ وصولی: Rs {money(enteredTotal)}</span>
              <span className="rounded-lg bg-slate-100 px-3 py-1.5 font-bold">📋 {enteredCount} انٹری</span>
            </div>
            <Table head={["Customer", "فون", "علاقہ / پتہ", "بقایا (Balance)", "آخری ادائیگی", "اگلا وعدہ", "آج دی گئی رقم", "اگلا وعدہ (نیا)"]}>
              {rows.map((r) => {
                const e = edits[r.id] ?? { amount: "", promiseDate: "" };
                return (
                  <tr key={r.id}>
                    <td className="px-3 py-2 font-medium">{r.name}</td>
                    <td className="px-3 py-2 text-xs whitespace-nowrap">{r.mobile || r.phone || "—"}</td>
                    <td className="px-3 py-2 text-xs">{r.address ?? "—"}</td>
                    <td className={`px-3 py-2 text-right font-bold ${r.outstanding > 0 ? "text-indigo-700" : "text-emerald-700"}`}>{money(r.outstanding)}</td>
                    <td className="px-3 py-2 text-xs">{r.lastPaymentDate ? `${r.lastPaymentDate} · Rs ${money(r.lastPaymentAmount)}` : <span className="text-slate-400">—</span>}</td>
                    <td className="px-3 py-2 text-xs">{r.nextPromiseDate ? <Badge tone="amber">{r.nextPromiseDate}{r.nextPromiseAmount ? ` · ${money(r.nextPromiseAmount)}` : ""}</Badge> : "—"}</td>
                    <td className="px-3 py-2"><input type="number" min={0} className="w-28 rounded-lg border border-slate-300 px-2 py-1.5 text-right font-bold outline-none focus:border-indigo-500"
                      placeholder="0" value={e.amount} onChange={(ev) => setEdits({ ...edits, [r.id]: { ...e, amount: ev.target.value } })} /></td>
                    <td className="px-3 py-2"><input type="date" className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm outline-none focus:border-indigo-500"
                      value={e.promiseDate} onChange={(ev) => setEdits({ ...edits, [r.id]: { ...e, promiseDate: ev.target.value } })} /></td>
                  </tr>
                );
              })}
              {rows.length === 0 && <tr><td colSpan={8} className="px-3 py-8 text-center text-slate-400">اس علاقے/شہر میں کوئی customer نہیں ملا</td></tr>}
            </Table>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Btn tone="success" onClick={saveAll} disabled={saving}>
                <span className="block w-full max-w-md px-6 py-1 text-base">{saving ? "Saving…" : `💾 تمام Recovery ایک ساتھ Save کریں (Rs ${money(enteredTotal)})`}</span>
              </Btn>
              <span className="text-xs text-slate-400">Save پر ہر رقم کی Cash Receipt خودکار بنے گی اور وعدے Promise Report میں چلے جائیں گے۔</span>
            </div>
          </>
        )
      ) : (
        <div className="rounded-2xl border border-dashed py-16 text-center text-slate-400">اوپر سے Salesman اور تاریخ منتخب کریں — دن کی فہرست یہیں آ جائے گی۔</div>
      )}

      <div className="mt-6 rounded-2xl border bg-white p-4 shadow-sm">
        <h3 className="font-bold">📋 محفوظ Recovery Sheets — دوبارہ دیکھیں / تبدیل کریں</h3>
        <p className="mb-3 text-xs text-slate-500">ہر save شدہ sheet یہاں record رہے گی — View/Summary دوبارہ print کریں یا Edit سے رقوم اور وعدوں کی تاریخیں درست کریں (receipts اور promises خودکار adjust ہوں گے)۔</p>
        <Table head={["Sheet #", "تاریخ", "Salesman", "Area / City", "Target", "وصولی", "وعدے", "انٹریاں", ""]}>
          {(sheetsData?.sheets ?? []).map((sh) => (
            <tr key={sh.id} className="hover:bg-slate-50">
              <td className="px-3 py-2 font-bold">#{sh.id}</td>
              <td className="px-3 py-2 whitespace-nowrap">{String(sh.date).slice(0, 10)}</td>
              <td className="px-3 py-2">{sh.salesmanName}</td>
              <td className="px-3 py-2 text-xs">{[sh.area, sh.city].filter(Boolean).join(" · ") || "—"}</td>
              <td className="px-3 py-2 text-right">{money(Number(sh.targetAmount))}</td>
              <td className="px-3 py-2 text-right font-bold text-emerald-700">{money(Number(sh.collectedAmount))}</td>
              <td className="px-3 py-2 text-center">{sh.promiseCount}</td>
              <td className="px-3 py-2 text-center">{sh.entryCount}</td>
              <td className="px-3 py-2 text-right whitespace-nowrap">
                <button className="mr-2 text-xs font-semibold text-indigo-600 hover:underline" onClick={() => void openSheet(sh.id)}>View / Print</button>
                <button className="text-xs font-semibold text-slate-600 hover:underline" onClick={async () => { try { const d = await api<SheetDetail>(`/api/recovery?view=sheet&id=${sh.id}`); startEdit(d); } catch (e) { setMsg("!" + (e instanceof Error ? e.message : "Sheet نہیں ملی")); } }}>Edit</button>
              </td>
            </tr>
          ))}
          {(sheetsData?.sheets ?? []).length === 0 && <tr><td colSpan={9} className="px-3 py-6 text-center text-slate-400">ابھی کوئی sheet save نہیں ہوئی</td></tr>}
        </Table>
      </div>

      {viewSheet && (
        <Modal title={`💼 Recovery Sheet #${viewSheet.sheet.id} — ${viewSmName}`} onClose={() => setViewSheet(null)} wide>
          <div className="print-area mx-auto w-full max-w-[680px] bg-white p-5 text-slate-900">
            <div className="text-center">
              <div className="text-lg font-extrabold">{printCtx.companyName}</div>
              {printCtx.address && <div className="text-xs">{printCtx.address}</div>}
            </div>
            <div className="mt-1 text-center text-base font-bold underline">RECOVERY SUMMARY</div>
            <div className="mt-2 flex justify-between text-sm"><span>Salesman: <b>{viewSmName}</b></span><span>Date: {String(viewSheet.sheet.date).slice(0, 10)}</span></div>
            <div className="text-sm">Area/City: <b>{[viewSheet.sheet.area, viewSheet.sheet.city].filter(Boolean).join(", ") || "—"}</b></div>
            <table className="mt-3 w-full text-sm">
              <thead><tr className="border-b text-left"><th className="py-1">Customer</th><th className="text-right">آج وصولی</th><th className="text-right">وعدہ</th></tr></thead>
              <tbody>
                {viewSheet.entries.map((e) => (
                  <tr key={e.id} className="border-b border-slate-100">
                    <td className="py-1">{e.partyName}{e.voucherNo && <div className="text-[11px] text-slate-400">{e.voucherNo}</div>}</td>
                    <td className="text-right font-bold">{Number(e.collectedAmount) > 0 ? money(Number(e.collectedAmount)) : "—"}</td>
                    <td className="text-right">{e.promiseDate ? `${String(e.promiseDate).slice(0, 10)}${e.promiseAmount ? ` · ${money(Number(e.promiseAmount))}` : ""}` : "—"}</td>
                  </tr>
                ))}
                <tr className="font-bold"><td className="py-1.5">TOTAL</td><td className="text-right text-emerald-700">Rs {money(Number(viewSheet.sheet.collectedAmount))}</td><td className="text-right">🤝 {viewSheet.sheet.promiseCount}</td></tr>
              </tbody>
            </table>
            <div className="my-2 border-t border-dashed" />
            <div className="flex justify-between text-xs"><span>Salesman Signature</span><span>Received By (Cashier)</span></div>
          </div>
          <div className="no-print mt-3 flex justify-end gap-2">
            <Btn tone="ghost" onClick={() => window.print()}>🖨️ Direct Print</Btn>
            <Btn tone="ghost" onClick={() => window.print()}>📄 Save as PDF</Btn>
            <Btn onClick={() => startEdit(viewSheet)}>✏️ Edit Sheet</Btn>
          </div>
        </Modal>
      )}

      {editSheet && (
        <Modal title={`✏️ Edit Recovery Sheet #${editSheet.sheet.id}`} onClose={() => setEditSheet(null)} wide>
          <p className="mb-3 text-xs text-slate-500">رقم تبدیل کریں، وعدے کی تاریخ/رقم بدلیں یا خالی کریں (وعدہ منسوخ ہو جائے گا)، یا رقم 0 کریں (Receipt خودکار Cancel ہو جائے گی)۔</p>
          <Table head={["Customer", "وصولی (Rs)", "وعدے کی تاریخ", "وعدے کی رقم (Rs)", "Receipt"]}>
            {editSheet.entries.map((e) => {
              const v = editVals[e.id] ?? { amount: "0", promiseDate: "", promiseAmount: "" };
              return (
                <tr key={e.id}>
                  <td className="px-3 py-2 font-medium">{e.partyName}</td>
                  <td className="px-3 py-2"><input type="number" min={0} className="w-28 rounded-lg border border-slate-300 px-2 py-1.5 text-right font-bold outline-none focus:border-indigo-500" value={v.amount} onChange={(ev) => setEditVals({ ...editVals, [e.id]: { ...v, amount: ev.target.value } })} /></td>
                  <td className="px-3 py-2"><input type="date" className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm outline-none focus:border-indigo-500" value={v.promiseDate} onChange={(ev) => setEditVals({ ...editVals, [e.id]: { ...v, promiseDate: ev.target.value } })} /></td>
                  <td className="px-3 py-2"><input type="number" min={0} placeholder="بقیہ خودکار" className="w-28 rounded-lg border border-slate-300 px-2 py-1.5 text-right outline-none focus:border-indigo-500" value={v.promiseAmount} onChange={(ev) => setEditVals({ ...editVals, [e.id]: { ...v, promiseAmount: ev.target.value } })} /></td>
                  <td className="px-3 py-2 text-xs text-slate-400">{e.voucherNo ?? "—"}</td>
                </tr>
              );
            })}
          </Table>
          <div className="mt-3 flex justify-end gap-2">
            <Btn tone="ghost" onClick={() => setEditSheet(null)}>Cancel</Btn>
            <Btn tone="success" onClick={() => void saveSheetEdit()} disabled={sheetSaving}>{sheetSaving ? "Saving…" : "💾 Save Changes"}</Btn>
          </div>
        </Modal>
      )}

      {saved && (
        <Modal title={`💼 Recovery Sheet #${saved.sheet.id} — ${saved.sheet.salesman}`} onClose={() => setSaved(null)}>
          <div className="print-area mx-auto w-full max-w-[680px] bg-white p-5 text-slate-900">
            <div className="text-center">
              <div className="text-lg font-extrabold">{printCtx.companyName}</div>
              {printCtx.address && <div className="text-xs">{printCtx.address}</div>}
            </div>
            <div className="mt-1 text-center text-base font-bold underline">RECOVERY SUMMARY</div>
            <div className="mt-2 flex justify-between text-sm"><span>Salesman: <b>{saved.sheet.salesman}</b></span><span>Date: {saved.sheet.date}</span></div>
            <div className="text-sm">Area/City: <b>{[saved.sheet.area, saved.sheet.city].filter(Boolean).join(", ") || "—"}</b></div>
            <table className="mt-3 w-full text-sm">
              <thead><tr className="border-b text-left"><th className="py-1">Customer</th><th className="text-right">بقایا پہلے</th><th className="text-right">آج وصولی</th><th className="text-right">وعدہ</th></tr></thead>
              <tbody>
                {saved.results.map((r) => (
                  <tr key={r.partyId} className="border-b border-slate-100">
                    <td className="py-1">{r.partyName}{r.voucherNo && <div className="text-[11px] text-slate-400">{r.voucherNo}</div>}</td>
                    <td className="text-right">{money(r.balanceBefore)}</td>
                    <td className="text-right font-bold">{r.amount ? money(r.amount) : "—"}</td>
                    <td className="text-right">{r.promiseDate ? `${r.promiseDate}${r.promiseAmount ? ` · ${money(r.promiseAmount)}` : ""}` : "—"}</td>
                  </tr>
                ))}
                <tr className="font-bold"><td className="py-1.5">TOTAL</td><td className="text-right">🎯 {money(saved.sheet.targetAmount)}</td><td className="text-right text-emerald-700">Rs {money(saved.sheet.collectedAmount)}</td><td className="text-right">🤝 {saved.sheet.promiseCount}</td></tr>
              </tbody>
            </table>
            <div className="my-2 border-t border-dashed" />
            <div className="flex justify-between text-xs"><span>Salesman Signature</span><span>Received By (Cashier)</span></div>
          </div>
          <div className="no-print mt-3 flex justify-end gap-2">
            <Btn tone="ghost" onClick={() => window.print()}>🖨️ Direct Print</Btn>
            <Btn tone="ghost" onClick={() => window.print()}>📄 Save as PDF</Btn>
            <Btn tone="success" onClick={() => setSaved(null)}>+ نئی Sheet</Btn>
          </div>
        </Modal>
      )}
    </div>
  );
}
