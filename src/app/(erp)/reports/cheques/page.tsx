"use client";
import { useMemo, useState } from "react";
import { api, useApi, PageHead, Btn, inputCls, SearchInput, Table, Badge, money, useToast } from "@/components/erp";

type Chq = { id: number; voucherNo: string; voucherType: string; date: string; partyName: string; partyType: string; direction: string; flow: string | null; kind: string | null; chequeNo: string | null; chequeDate: string | null; chequeAmount: string | null; chequeStatus: string | null; clearedDate: string | null; status: string; narration: string | null };

export default function ChequeRegisterPage() {
  const { data, loading, reload } = useApi<{ rows: Chq[] }>("/api/reports?type=cheques");
  const { data: auth } = useApi<{ user: { role: string } | null; permissions: Record<string, { view: boolean; create: boolean; edit: boolean }> }>("/api/auth");
  const { msg, setMsg, toast } = useToast();
  const [statusF, setStatusF] = useState("pending");
  const [dirF, setDirF] = useState("");
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<number[]>([]);
  const [clearDate, setClearDate] = useState(new Date().toISOString().slice(0, 10));
  const [busy, setBusy] = useState(false);

  const canClear = auth?.user?.role === "admin" || !!auth?.permissions?.cheque_clearance?.edit;
  const rows = useMemo(() => data?.rows ?? [], [data]);
  const filtered = rows.filter((r) =>
    (statusF === "all" || r.chequeStatus === statusF) &&
    (!dirF || r.direction === dirF) &&
    (!q.trim() || `${r.partyName} ${r.chequeNo ?? ""} ${r.voucherNo}`.toLowerCase().includes(q.trim().toLowerCase())));
  const summary = useMemo(() => {
    const s = { pending: 0, pendingAmt: 0, cleared: 0, clearedAmt: 0, bounced: 0, bouncedAmt: 0 };
    for (const r of rows) {
      const a = Number(r.chequeAmount ?? 0);
      if (r.chequeStatus === "pending") { s.pending++; s.pendingAmt += a; }
      else if (r.chequeStatus === "cleared") { s.cleared++; s.clearedAmt += a; }
      else if (r.chequeStatus === "bounced") { s.bounced++; s.bouncedAmt += a; }
    }
    return s;
  }, [rows]);

  async function act(kind: "clear-cheque" | "bounce-cheque") {
    if (!sel.length) return setMsg("!پہلے cheque منتخب کریں");
    if (!confirm(kind === "clear-cheque" ? `${sel.length} cheque(s) clear کر دیں؟` : `${sel.length} cheque(s) bounced قرار دیں؟ یہ پارٹی کے بقایا میں کبھی شمار نہیں ہوں گے۔`)) return;
    setBusy(true);
    let ok = 0; let lastErr = "";
    for (const id of sel) {
      try { await api("/api/vouchers", { method: "POST", body: JSON.stringify({ action: kind, id, date: clearDate }) }); ok++; }
      catch (e) { lastErr = e instanceof Error ? e.message : "Failed"; }
    }
    setBusy(false); setSel([]); reload();
    setMsg(ok ? `${ok} cheque(s) ${kind === "clear-cheque" ? "clear" : "bounced"} ✓${lastErr ? " — آخری error: " + lastErr : ""}` : "!" + lastErr);
  }

  const selPending = filtered.filter((r) => sel.includes(r.id));

  return (
    <div>
      <PageHead title="🔖 Cheque Register" sub="Received & issued cheques — pending cheques are NOT counted in party balances until cleared"
        actions={<><SearchInput value={q} onChange={setQ} placeholder="Party / cheque no / voucher…" />
          <select value={statusF} onChange={(e) => setStatusF(e.target.value)} className={inputCls} style={{ width: "auto" }}>
            <option value="pending">⏳ Pending</option><option value="cleared">✓ Cleared</option><option value="bounced">✗ Bounced</option><option value="all">All</option>
          </select>
          <select value={dirF} onChange={(e) => setDirF(e.target.value)} className={inputCls} style={{ width: "auto" }}>
            <option value="">All (received + issued)</option><option value="received">Received (from customer)</option><option value="issued">Issued (to vendor)</option>
          </select>
          <Btn tone="ghost" onClick={() => window.print()}>🖨️ Print</Btn></>} />
      {toast}
      {!canClear && auth?.user && (
        <div className="mb-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2 text-sm font-semibold text-amber-900">
          🔒 آپ کے user کے پاس cheque clear کرنے کی اجازت نہیں ہے۔ Admin سے درخواست کریں: Settings → Permissions میں اس user کو <b>cheque_clearance — Edit</b> کا right دیا جائے (ایک سے زیادہ users کو بھی دیا جا سکتا ہے)۔
        </div>
      )}
      <div className="mb-3 grid gap-2 sm:grid-cols-3">
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3"><div className="text-xs text-amber-700">⏳ Pending</div><div className="text-lg font-extrabold">{summary.pending} · Rs {money(summary.pendingAmt)}</div></div>
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3"><div className="text-xs text-emerald-700">✓ Cleared</div><div className="text-lg font-extrabold">{summary.cleared} · Rs {money(summary.clearedAmt)}</div></div>
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-3"><div className="text-xs text-rose-700">✗ Bounced</div><div className="text-lg font-extrabold">{summary.bounced} · Rs {money(summary.bouncedAmt)}</div></div>
      </div>
      <div className="no-print mb-3 flex flex-wrap items-center gap-2 rounded-xl border bg-white p-3 shadow-sm">
        <span className="text-sm font-bold">{selPending.length} cheque(s) selected</span>
        <label className="text-xs text-slate-500">Clearance date <input type="date" className="ml-1 rounded border px-2 py-1" value={clearDate} onChange={(e) => setClearDate(e.target.value)} /></label>
        <Btn tone="success" disabled={!canClear || busy || !sel.length} onClick={() => act("clear-cheque")}>✓ Clear Selected</Btn>
        <Btn tone="danger" disabled={!canClear || busy || !sel.length} onClick={() => act("bounce-cheque")}>✗ Bounce Selected</Btn>
        <span className="text-xs text-slate-400">صرف منتخب (select) کیے گئے cheques clear ہوں گے۔</span>
      </div>
      {loading ? <div className="text-slate-500">Loading…</div> : (
        <div className="print-area"><Table head={["☐", "Voucher", "Party", "Direction", "Cheque No", "Cheque Date", "Amount", "Status", "Cleared"]}>
          {filtered.map((r) => (
            <tr key={r.id} className={r.chequeStatus === "pending" ? "" : "opacity-70"}>
              <td className="px-3 py-2"><input type="checkbox" disabled={r.chequeStatus !== "pending"} checked={sel.includes(r.id)} onChange={(e) => setSel(e.target.checked ? [...sel, r.id] : sel.filter((x) => x !== r.id))} /></td>
              <td className="px-3 py-2 font-mono text-xs font-bold">{r.voucherNo}<div className="font-normal text-slate-400">{String(r.date).slice(0, 10)}</div></td>
              <td className="px-3 py-2">{r.partyName} {r.kind === "refund" && <Badge tone="amber">refund</Badge>}</td>
              <td className="px-3 py-2">{r.direction === "received" ? <Badge tone="green">Received</Badge> : <Badge tone="blue">Issued</Badge>}</td>
              <td className="px-3 py-2 font-mono">{r.chequeNo ?? "—"}</td>
              <td className="px-3 py-2">{r.chequeDate ? String(r.chequeDate).slice(0, 10) : "—"}</td>
              <td className="px-3 py-2 text-right font-bold">{money(r.chequeAmount)}</td>
              <td className="px-3 py-2">{r.chequeStatus === "pending" ? <Badge tone="amber">⏳ Pending</Badge> : r.chequeStatus === "cleared" ? <Badge tone="green">✓ Cleared</Badge> : <Badge tone="red">✗ Bounced</Badge>}</td>
              <td className="px-3 py-2 text-xs">{r.chequeStatus === "cleared" ? String(r.clearedDate ?? "").slice(0, 10) : "—"}</td>
            </tr>
          ))}
          {filtered.length === 0 && <tr><td colSpan={9} className="px-3 py-8 text-center text-slate-400">کوئی cheque نہیں ملا</td></tr>}
        </Table></div>
      )}
    </div>
  );
}
