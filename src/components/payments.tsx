"use client";
import { useMemo, useState } from "react";
import { api, useApi, PageHead, Btn, Field, inputCls, Table, Badge, Modal, money, SearchSelect, useToast, usePrintContext, type SearchOption } from "@/components/erp";
import { amountInWords } from "@/lib/utils";

type Party = { id: number; name: string; type: string; phone: string | null; mobile: string | null; city: string | null; outstanding: number };
type Voucher = { id: number; voucherType: string; voucherNo: string; date: string; narration: string | null; totalDebit: string; totalCredit: string; partyId: number | null; status: string; flow: string | null; kind: string | null; paymentMode: string | null; chequeNo: string | null; chequeDate: string | null; chequeAmount: string | null; chequeStatus: string | null; earlyDiscount: string; discount: string };
type Saved = { voucher: Voucher; settledAmount: number; promise: { id: number; promisedDate: string } | null; party: { id: number; name: string; type: string } };

export default function PaymentsFlow({ partyKind }: { partyKind: "customer" | "vendor" }) {
  const isCust = partyKind === "customer";
  const { data: partyData, reload: reloadParties } = useApi<{ parties: Party[] }>(`/api/parties?type=${partyKind}`);
  const { data: vData, reload: reloadVouchers } = useApi<{ vouchers: Voucher[] }>("/api/vouchers");
  const printCtx = usePrintContext();
  const { msg, setMsg, toast } = useToast();
  const today = new Date().toISOString().slice(0, 10);

  const [kind, setKind] = useState(isCust ? "receipt" : "payment"); // receipt|refund or payment|refund
  const [partyId, setPartyId] = useState("");
  const [date, setDate] = useState(today);
  const [amount, setAmount] = useState("");
  const [earlyDiscount, setEarlyDiscount] = useState("");
  const [discount, setDiscount] = useState("");
  const [method, setMethod] = useState("cash");
  const [chequeNo, setChequeNo] = useState("");
  const [chequeDate, setChequeDate] = useState(today);
  const [narration, setNarration] = useState("");
  const [usePromise, setUsePromise] = useState(false);
  const [promiseDate, setPromiseDate] = useState("");
  const [promiseAmount, setPromiseAmount] = useState("");
  const [promiseNote, setPromiseNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<Saved | null>(null);

  const parties = partyData?.parties ?? [];
  const partyMap: Record<number, Party> = {};
  for (const p of parties) partyMap[p.id] = p;
  const party = partyId ? partyMap[Number(partyId)] : undefined;
  const options: SearchOption[] = parties.map((p) => ({ value: p.id, label: p.name, keywords: `${p.name} ${p.city ?? ""} ${p.phone ?? ""}` }));

  const amt = Number(amount) || 0;
  const ed = kind === "refund" ? 0 : Number(earlyDiscount) || 0;
  const disc = kind === "refund" ? 0 : Number(discount) || 0;
  const settled = Math.round((amt + ed + disc) * 100) / 100;
  const outstandingBefore = party ? Number(party.outstanding) : 0;
  const outstandingAfter = Math.round((outstandingBefore + (kind === "refund" ? amt : -settled)) * 100) / 100;

  const recent = useMemo(() => (vData?.vouchers ?? []).filter((v) => v.partyId && partyMap[v.partyId] && v.flow), [vData, partyData]); // eslint-disable-line react-hooks/exhaustive-deps

  async function save() {
    if (!partyId) return setMsg("!پارٹی منتخب کریں");
    if (amt <= 0) return setMsg("!رقم درست درج کریں");
    if (method === "cheque" && (!chequeNo.trim() || !chequeDate)) return setMsg("!Cheque نمبر اور تاریخ ضروری ہے");
    if (usePromise && !promiseDate) return setMsg("!وعدے کی تاریخ درج کریں");
    setSaving(true);
    try {
      const res = await api<Saved>("/api/payments", {
        method: "POST",
        body: JSON.stringify({
          partyId: Number(partyId), kind, method, date, amount: amt,
          earlyDiscount: ed, discount: disc,
          chequeNo: method === "cheque" ? chequeNo.trim() : "", chequeDate: method === "cheque" ? chequeDate : "",
          narration: narration || null,
          ...(usePromise ? { promiseDate, promiseAmount: promiseAmount || "", promiseNote: promiseNote || "" } : {}),
        }),
      });
      setSaved(res);
      setAmount(""); setEarlyDiscount(""); setDiscount(""); setChequeNo(""); setNarration("");
      setUsePromise(false); setPromiseDate(""); setPromiseAmount(""); setPromiseNote("");
      reloadParties(); reloadVouchers();
      setMsg(`${res.voucher.voucherNo} محفوظ ہو گیا ✓`);
    } catch (e) { setMsg("!" + (e instanceof Error ? e.message : "Save failed")); }
    finally { setSaving(false); }
  }

  async function navSaved(dir: 1 | -1) {
    if (!saved) return;
    const ids = recent.map((v) => v.id);
    const idx = ids.indexOf(saved.voucher.id);
    const t = recent[idx + dir];
    if (!t) return setMsg(dir < 0 ? "!یہ پہلا لین دین ہے" : "!یہ آخری لین دین ہے");
    try {
      const det = await api<{ voucher: Voucher }>("/api/vouchers?id=" + t.id);
      const v = det.voucher;
      const pp = v.partyId ? partyMap[v.partyId] : undefined;
      setSaved({
        voucher: v,
        settledAmount: v.flow === "out" ? Number(v.totalDebit) : Number(v.totalCredit),
        promise: null,
        party: { id: v.partyId ?? 0, name: pp?.name ?? saved.party.name, type: pp?.type ?? saved.party.type },
      });
    } catch (e) { setMsg("!" + (e instanceof Error ? e.message : "Navigation failed")); }
  }

  function startNew() { setSaved(null); setPartyId(""); setAmount(""); setEarlyDiscount(""); setDiscount(""); setChequeNo(""); setNarration(""); setUsePromise(false); setPromiseDate(""); setPromiseAmount(""); setPromiseNote(""); }

  const title = isCust ? "🧾 Customer Receipts" : "💸 Vendor Payments";
  const sub = isCust
    ? "Receipt from customer · Refund to customer · Early-payment & general discount · Cheque (pending till cleared) · Balance promise (waada)"
    : "Payment to vendor · Refund from vendor · Early-payment & general discount · Cheque (pending till presented) · Our promise date to vendor";

  return (
    <div>
      <PageHead title={title} sub={sub} />
      {toast}
      <div className="grid gap-4 lg:grid-cols-5">
        <div className="rounded-2xl border bg-white p-4 shadow-sm lg:col-span-3">
          <div className="mb-3 flex flex-wrap gap-2">
            {(isCust ? [["receipt", "💵 Receipt (وصولی)"], ["refund", "↩️ Refund to Customer (واپسی)"]] : [["payment", "💸 Payment (ادائیگی)"], ["refund", "↩️ Refund from Vendor (واپسی)"]]).map(([k, label]) => (
              <button key={k} onClick={() => setKind(k)} className={`rounded-lg px-3 py-1.5 text-sm font-bold ${kind === k ? "bg-indigo-600 text-white" : "bg-slate-100"}`}>{label}</button>
            ))}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={isCust ? "Customer *" : "Vendor *"}>
              <SearchSelect value={partyId} onChange={(v) => setPartyId(String(v ?? ""))} options={options}
                placeholder={isCust ? "🔍 Customer تلاش کریں…" : "🔍 Vendor تلاش کریں…"} searchPlaceholder="نام لکھیں…" emptyText="کوئی پارٹی نہیں ملی" />
            </Field>
            <Field label="Date"><input type="date" className={inputCls} value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          </div>
          {party && (
            <div className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-sm">
              👤 <b>{party.name}</b>{party.mobile || party.phone ? <> · 📞 {party.mobile || party.phone}</> : null}
              {" · "}<span className="text-slate-500">موجودہ بقایا:</span> <b className={outstandingBefore > 0 ? "text-indigo-700" : "text-emerald-700"}>Rs {money(outstandingBefore)}</b>
            </div>
          )}
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <Field label={kind === "refund" ? (isCust ? "Refund Amount (Rs) *" : "Refund Amount (Rs) *") : isCust ? "Amount Received (Rs) *" : "Amount Paid (Rs) *"}>
              <input type="number" min={0} className={inputCls} value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0" />
            </Field>
            {kind !== "refund" && (
              <>
                <Field label="Early Payment Discount (Rs)"><input type="number" min={0} className={inputCls} value={earlyDiscount} onChange={(e) => setEarlyDiscount(e.target.value)} placeholder="0" /></Field>
                <Field label="Discount (Rs)"><input type="number" min={0} className={inputCls} value={discount} onChange={(e) => setDiscount(e.target.value)} placeholder="0" /></Field>
              </>
            )}
          </div>
          <div className="mt-3">
            <div className="mb-1 text-xs font-semibold text-slate-500">Payment Method — طریقہ</div>
            <div className="flex flex-wrap gap-2">
              {[["cash", "💵 Cash"], ["bank", "🏦 Bank"], ["cheque", "🔖 Cheque"]].map(([m, label]) => (
                <button key={m} onClick={() => setMethod(m)} className={`rounded-lg px-3 py-1.5 text-sm font-bold capitalize ${method === m ? "bg-indigo-600 text-white" : "bg-slate-100"}`}>{label}</button>
              ))}
            </div>
            {method === "cheque" && (
              <div className="mt-2 grid gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 sm:grid-cols-2">
                <Field label="Cheque No. *"><input className={inputCls} value={chequeNo} onChange={(e) => setChequeNo(e.target.value)} placeholder="Cheque number" /></Field>
                <Field label="Cheque Date *"><input type="date" className={inputCls} value={chequeDate} onChange={(e) => setChequeDate(e.target.value)} /></Field>
                <div className="text-xs font-semibold text-amber-800 sm:col-span-2">⏳ یہ چیک تب تک پارٹی کے بقایا میں شمار نہیں ہوگا جب تک Cheque Register سے clear نہ کر دیا جائے۔</div>
              </div>
            )}
          </div>
          <label className="mt-3 flex items-center gap-2 text-sm font-semibold">
            <input type="checkbox" checked={usePromise} onChange={(e) => setUsePromise(e.target.checked)} />
            {isCust ? "بقایا رقم کے وعدے کی تاریخ ریکارڈ کریں (Customer Promise)" : "بقایا ادائیگی کے وعدے کی تاریخ ریکارڈ کریں (Our Promise to Vendor)"}
          </label>
          {usePromise && (
            <div className="mt-2 grid gap-3 rounded-lg border border-indigo-200 bg-indigo-50 p-3 sm:grid-cols-3">
              <Field label="Promise Date *"><input type="date" className={inputCls} value={promiseDate} onChange={(e) => setPromiseDate(e.target.value)} /></Field>
              <Field label="Promised Amount (optional)"><input type="number" min={0} className={inputCls} value={promiseAmount} onChange={(e) => setPromiseAmount(e.target.value)} placeholder="بقایا رقم" /></Field>
              <Field label="Note"><input className={inputCls} value={promiseNote} onChange={(e) => setPromiseNote(e.target.value)} placeholder="Note…" /></Field>
            </div>
          )}
          <div className="mt-3"><Field label="Narration"><input className={inputCls} value={narration} onChange={(e) => setNarration(e.target.value)} placeholder="Being…" /></Field></div>

          <div className="mt-4 space-y-1 border-t pt-3 text-sm">
            <div className="flex justify-between"><span className="text-slate-500">{isCust ? "Amount received" : "Amount paid"}</span><span>Rs {money(amt)}</span></div>
            {ed > 0 && <div className="flex justify-between"><span className="text-slate-500">Early payment discount</span><span>Rs {money(ed)}</span></div>}
            {disc > 0 && <div className="flex justify-between"><span className="text-slate-500">Discount</span><span>Rs {money(disc)}</span></div>}
            <div className="flex justify-between font-bold"><span>{kind === "refund" ? "Refund amount" : "Total settled against balance"}</span><span className="text-indigo-700">Rs {money(kind === "refund" ? amt : settled)}</span></div>
            {party && method !== "cheque" && (
              <div className="flex justify-between text-xs text-slate-500"><span>بقایا بعد از اندراج (Outstanding after)</span><span className="font-bold">Rs {money(outstandingAfter)}</span></div>
            )}
            {party && method === "cheque" && (
              <div className="text-xs text-amber-700">بقایا clearance کے بعد تبدیل ہوگا (ابھی: Rs {money(outstandingBefore)})</div>
            )}
          </div>
          <Btn tone="success" onClick={save} disabled={saving}>
            <span className="block w-full py-1 text-base">{saving ? "Saving…" : kind === "refund" ? `↩️ Refund Rs ${money(amt)}` : isCust ? `💵 Save Receipt Rs ${money(settled)}` : `💸 Save Payment Rs ${money(settled)}`}</span>
          </Btn>
        </div>

        <div className="lg:col-span-2">
          <div className="rounded-2xl border bg-white p-4 shadow-sm">
            <h3 className="font-bold">حالیہ لین دین (Recent)</h3>
            <div className="mt-2 max-h-[520px] overflow-y-auto">
              <table className="w-full text-xs">
                <thead><tr className="border-b text-left text-slate-500"><th className="py-1">Voucher</th><th>Party</th><th className="text-right">Amount</th><th>Status</th></tr></thead>
                <tbody>
                  {recent.slice(0, 30).map((v) => (
                    <tr key={v.id} className="border-b last:border-0">
                      <td className="py-1.5 font-mono font-bold">{v.voucherNo}<div className="font-normal text-slate-400">{String(v.date).slice(0, 10)} · {v.paymentMode || v.voucherType}{v.chequeNo ? ` · Chq ${v.chequeNo}` : ""}</div></td>
                      <td>{v.partyId ? partyMap[v.partyId]?.name ?? "—" : "—"}{v.kind === "refund" && <Badge tone="amber">refund</Badge>}</td>
                      <td className="text-right font-bold">{money(v.flow === "out" ? v.totalDebit : v.totalCredit)}</td>
                      <td>{v.status === "Cancelled" ? <Badge tone="red">Cancelled</Badge> : v.chequeStatus === "pending" ? <Badge tone="amber">⏳ Cheque pending</Badge> : v.chequeStatus === "cleared" ? <Badge tone="green">✓ Chq cleared</Badge> : v.chequeStatus === "bounced" ? <Badge tone="red">Chq bounced</Badge> : <Badge tone="green">Posted</Badge>}</td>
                    </tr>
                  ))}
                  {recent.length === 0 && <tr><td colSpan={4} className="py-6 text-center text-slate-400">ابھی کوئی لین دین نہیں</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      {saved && (
        <Modal title={`${saved.voucher.kind === "refund" ? "↩️ Refund" : isCust ? "💵 Customer Receipt" : "💸 Vendor Payment"} — ${saved.voucher.voucherNo}`} onClose={() => setSaved(null)}>
          <div className="print-area mx-auto w-full max-w-[640px] bg-white p-5 text-slate-900">
            <div className="text-center">
              <div className="text-lg font-extrabold">{printCtx.companyName}</div>
              {printCtx.branchName && <div className="text-xs">{printCtx.branchName}{printCtx.branchCode ? ` (${printCtx.branchCode})` : ""}</div>}
              {printCtx.address && <div className="text-xs">{printCtx.address}</div>}
              <div className="text-xs">{[printCtx.phone, printCtx.ntn ? `NTN: ${printCtx.ntn}` : null, printCtx.strn ? `STRN: ${printCtx.strn}` : null].filter(Boolean).join(" · ")}</div>
            </div>
            <div className="mt-1 text-center text-base font-bold underline">{saved.voucher.kind === "refund" ? (isCust ? "REFUND TO CUSTOMER" : "REFUND FROM VENDOR") : isCust ? "CUSTOMER RECEIPT" : "VENDOR PAYMENT"}</div>
            <div className="mt-2 flex justify-between text-sm"><span>Voucher: <b>{saved.voucher.voucherNo}</b></span><span>Date: {String(saved.voucher.date).slice(0, 10)}</span></div>
            <div className="text-sm">{isCust ? "Customer" : "Vendor"}: <b>{saved.party.name}</b></div>
            <div className="my-2 border-t border-dashed" />
            <table className="w-full text-sm">
              <tbody>
                <tr><td className="py-0.5">{saved.voucher.kind === "refund" ? "Refund amount" : isCust ? "Amount received" : "Amount paid"}</td><td className="text-right font-bold">{money(saved.voucher.kind === "refund" ? saved.settledAmount : Number(saved.voucher.totalDebit || 0) - Number(saved.voucher.earlyDiscount || 0) - Number(saved.voucher.discount || 0))}</td></tr>
                {Number(saved.voucher.earlyDiscount) > 0 && <tr><td className="py-0.5">Early payment discount</td><td className="text-right">{money(saved.voucher.earlyDiscount)}</td></tr>}
                {Number(saved.voucher.discount) > 0 && <tr><td className="py-0.5">Discount</td><td className="text-right">{money(saved.voucher.discount)}</td></tr>}
                <tr className="border-t font-bold"><td className="py-1">{saved.voucher.kind === "refund" ? "Total refund" : "Total settled against balance"}</td><td className="text-right">Rs {money(saved.settledAmount)}</td></tr>
              </tbody>
            </table>
            <div className="mt-1 text-sm">Method: <b className="uppercase">{saved.voucher.paymentMode}</b>
              {saved.voucher.chequeNo && <> · Cheque No: <b>{saved.voucher.chequeNo}</b> · Date: {saved.voucher.chequeDate ? String(saved.voucher.chequeDate).slice(0, 10) : "—"}</>}
            </div>
            {saved.voucher.chequeStatus === "pending" && <div className="mt-1 rounded bg-amber-50 px-2 py-1 text-xs font-bold text-amber-800">⏳ Cheque pending clearance — balance will update when cleared.</div>}
            {saved.promise && <div className="mt-1 rounded bg-indigo-50 px-2 py-1 text-xs font-bold text-indigo-800">🤝 Promise recorded: balance by {saved.promise.promisedDate}</div>}
            <div className="mt-1 text-sm italic">Rupees {amountInWords(saved.settledAmount)} only</div>
            {saved.voucher.narration && <div className="mt-1 text-xs text-slate-500">{saved.voucher.narration}</div>}
            <div className="my-2 border-t border-dashed" />
            <div className="flex justify-between text-xs"><span>Prepared By</span><span>Signature / Stamp</span></div>
            <div className="mt-4 text-center text-[11px] text-slate-400">Thank you! · {printCtx.companyName}</div>
          </div>
          <div className="no-print mt-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex gap-2">
              <Btn tone="ghost" onClick={() => navSaved(-1)}>◀ Prev</Btn>
              <Btn tone="ghost" onClick={() => navSaved(1)}>Next ▶</Btn>
            </div>
            <div className="flex gap-2">
              <Btn tone="ghost" onClick={() => window.print()}>🖨️ Direct Print</Btn>
              <Btn tone="ghost" onClick={() => window.print()}>📄 Save as PDF</Btn>
              <Btn tone="success" onClick={startNew}>+ New</Btn>
              <Btn onClick={() => setSaved(null)}>Close</Btn>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
