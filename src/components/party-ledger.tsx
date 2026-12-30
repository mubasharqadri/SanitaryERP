"use client";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useApi, PageHead, Btn, Card, Field, inputCls, Table, Badge, SearchSelect, money, useToast, type SearchOption, withTenantFileName, useTenantPath } from "@/components/erp";

type PartyRow = { id: number; name: string; nameUrdu?: string | null; outstanding?: number; city?: string | null; area?: string | null; phone?: string | null; mobile?: string | null; ntn?: string | null; strn?: string | null; creditLimit?: string | number };
type DocLine = { description: string | null; qty: string; unit: string | null; rate: string; discountPct: string; amount: string };
type Alloc = { docId?: number; docNo: string; docType?: string; date?: string; amount: number; voucherId?: number; voucherNo?: string; voucherType?: string; chequeStatus?: string | null; excluded?: boolean };
type Entry = {
  date: string; ref: string; label: string; debit: number; credit: number; balance: number; excluded: boolean;
  kind: "invoice" | "return" | "voucher"; docType?: string; docId?: number; voucherId?: number; voucherType?: string;
  chequeStatus?: string | null; chequeNo?: string | null; chequeDate?: string | null; paymentMode?: string; narration?: string | null;
  status?: string; fbrStatus?: string; paidAmount?: number; settledAmount?: number; remaining?: number;
  lines: DocLine[] | Array<{ accountCode: string; accountTitle: string; debit: number; credit: number; narration: string | null }>;
  allocations: Alloc[];
};
type LedgerData = {
  party: { id: number; name: string; nameUrdu: string | null; type: string; phone: string | null; mobile: string | null; city: string | null; area: string | null; ntn: string | null; strn: string | null; creditLimit: number; active: boolean };
  isCustomer: boolean; from: string; to: string; openingBalance: number; closingBalance: number;
  totalDebit: number; totalCredit: number; entries: Entry[];
};

const DOC_ROUTE: Record<string, string> = {
  SINV: "/inventory/sales", PINV: "/inventory/purchases", SRET: "/inventory/returns", PRET: "/inventory/returns", POS: "/pos",
};
const DOC_KIND_LABEL: Record<string, string> = { SINV: "Sales Invoice", POS: "POS Sale", PINV: "Purchase Invoice", SRET: "Sales Return", PRET: "Purchase Return" };

function todayStr() { return new Date().toISOString().slice(0, 10); }
function monthStart() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`; }
function yearStart() { const d = new Date(); return `${d.getFullYear()}-01-01`; }
function daysAgo(n: number) { const d = new Date(); d.setDate(d.getDate() - n); return d.toISOString().slice(0, 10); }

export function PartyLedgerPage({ type, title, icon }: { type: "customer" | "vendor"; title: string; icon: string }) {
  const tp = useTenantPath();
  const isCust = type === "customer";
  const { data: partyData } = useApi<{ parties: PartyRow[] }>(`/api/parties?type=${type}`);
  const [partyId, setPartyId] = useState<string>("");
  const [from, setFrom] = useState(yearStart());
  const [to, setTo] = useState(todayStr());
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const { msg, setMsg, toast } = useToast();
  void msg;

  // Preselect party from ?partyId= (e.g. link from Customers/Vendors detail)
  const preDone = useRef(false);
  useEffect(() => {
    if (preDone.current) return;
    preDone.current = true;
    const q = new URLSearchParams(window.location.search);
    const pid = q.get("partyId");
    if (pid && (partyData?.parties ?? []).some((p) => String(p.id) === pid)) {
      const t = setTimeout(() => setPartyId(pid), 0);
      return () => clearTimeout(t);
    }
  }, [partyData]);

  const { data, loading } = useApi<LedgerData>(partyId ? `/api/reports?type=partyLedger&partyId=${partyId}&from=${from}&to=${to}` : null);
  const parties = partyData?.parties ?? [];
  const partyOptions: SearchOption[] = parties.map((p) => ({
    value: p.id,
    label: `${p.name}${p.nameUrdu ? ` — ${p.nameUrdu}` : ""}${p.city ? ` (${p.city})` : ""}`,
    keywords: `${p.name} ${p.nameUrdu ?? ""} ${p.city ?? ""} ${p.area ?? ""}`,
  }));
  const selParty = parties.find((p) => String(p.id) === partyId) ?? null;
  const entries = data?.entries ?? [];

  // API convention: positive balance = receivable (customer) / payable (vendor)
  const fmtBal = (b: number) => {
    const suffix = isCust ? (b >= 0 ? "Dr" : "Cr") : (b >= 0 ? "Cr" : "Dr");
    return `${money(Math.abs(b))} ${suffix}`;
  };

  const setRange = (label: string) => {
    if (label === "month") { setFrom(monthStart()); setTo(todayStr()); }
    else if (label === "year") { setFrom(yearStart()); setTo(todayStr()); }
    else if (label === "30") { setFrom(daysAgo(30)); setTo(todayStr()); }
    else if (label === "12m") { setFrom(daysAgo(365)); setTo(todayStr()); }
    else if (label === "all") { setFrom("2000-01-01"); setTo(todayStr()); }
  };

  function exportExcel() {
    if (!data) return;
    const esc = (v: unknown) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;");
    const p = data.party;
    const rows = entries.map((e, i) => `<tr><td>${i + 1}</td><td>${esc(e.date)}</td><td>${esc(e.ref)}</td><td>${esc(e.label)}${e.excluded ? " (Cheque pending — excluded)" : ""}</td><td>${e.debit || ""}</td><td>${e.credit || ""}</td><td>${e.balance}</td></tr>`).join("");
    const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40"><head><meta charset="utf-8"/><style>table { border-collapse: collapse; width: 100%; } th, td { border: 1px solid #cbd5e1; padding: 6px; font-family: Arial, sans-serif; text-align: left; } th { background: #eef2ff; } .num { text-align: right; }</style></head><body>
      <h2>${esc(title)} — ${esc(p.name)} ${esc(p.nameUrdu ?? "")}</h2>
      <p>Period: ${esc(data.from)} to ${esc(data.to)} &nbsp;|&nbsp; Opening: ${data.openingBalance} &nbsp;|&nbsp; Closing: ${data.closingBalance}</p>
      <table><thead><tr><th>#</th><th>Date</th><th>Ref</th><th>Details</th><th>Debit</th><th>Credit</th><th>Balance</th></tr></thead>
      <tbody>${rows}</tbody></table></body></html>`;
    const blob = new Blob(["\ufeff" + html], { type: "application/vnd.ms-excel" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = withTenantFileName(`${isCust ? "customer" : "vendor"}_ledger_${p.id}_${data.from}_${data.to}.xls`);
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  const overLimit = isCust && data && Number(selParty?.creditLimit ?? data.party.creditLimit) > 0 && data.closingBalance > Number(selParty?.creditLimit ?? data.party.creditLimit);

  const rangeBtns = useMemo(() => [
    ["month", "یہ مہینہ"], ["year", "یہ سال"], ["30", "آخری 30 دن"], ["12m", "آخری 12 ماہ"], ["all", "تمام ریکارڈ"],
  ] as const, []);

  function docLinks(docType: string | undefined, docId: number | undefined, fbrStatus?: string) {
    if (!docType || !docId) return null;
    const route = DOC_ROUTE[docType];
    if (!route) return null;
    const canEdit = fbrStatus !== "synced";
    return (
      <span className="flex gap-1.5">
        <Link href={`${tp(route)}?open=${docId}`} className="rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-indigo-700">👁 View {DOC_KIND_LABEL[docType] ?? docType}</Link>
        {canEdit ? (
          <Link href={`${tp(route)}?open=${docId}&edit=1`} className="rounded-md bg-white px-2.5 py-1 text-[11px] font-bold text-slate-700 ring-1 ring-slate-300 hover:bg-slate-50">✏️ Edit</Link>
        ) : <span className="rounded-md bg-slate-100 px-2.5 py-1 text-[11px] font-bold text-slate-500">🔒 FBR Synced — edit نہیں ہو سکتا</span>}
      </span>
    );
  }

  function renderDetail(e: Entry, idx: number) {
    const key = `${e.kind}-${idx}`;
    void key;
    if (e.kind === "voucher") {
      const vlines = e.lines as Array<{ accountCode: string; accountTitle: string; debit: number; credit: number; narration: string | null }>;
      return (
        <div className="space-y-3 px-2 py-2">
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <Badge tone="blue">{e.voucherType}</Badge>
            <span className="rounded bg-slate-100 px-2 py-0.5 font-semibold">{e.paymentMode ?? "—"}</span>
            {e.chequeNo && <span className="rounded bg-amber-100 px-2 py-0.5 font-semibold text-amber-900">Cheque #: {e.chequeNo} · {e.chequeDate ?? ""} {e.chequeStatus ? `(${e.chequeStatus})` : ""}</span>}
            {e.narration && <span className="text-slate-600">{e.narration}</span>}
            {e.excluded && <Badge tone="amber">⏳ Balance میں شامل نہیں — cheque pending</Badge>}
            <span className="ml-auto flex gap-1.5">
              <Link href={`${tp("/accounts/vouchers")}?voucher=${e.voucherId}`} className="rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-indigo-700">👁 View Voucher</Link>
              <Link href={`${tp("/accounts/vouchers")}?voucher=${e.voucherId}&edit=1`} className="rounded-md bg-white px-2.5 py-1 text-[11px] font-bold text-slate-700 ring-1 ring-slate-300 hover:bg-slate-50">✏️ Edit Voucher</Link>
            </span>
          </div>
          {vlines.length > 0 && (
            <table className="w-full text-[11px]">
              <thead><tr className="text-left text-slate-500"><th className="py-1 pr-2 font-semibold">Account</th><th className="py-1 pr-2 font-semibold">Narration</th><th className="py-1 pr-2 text-right font-semibold">Debit</th><th className="py-1 text-right font-semibold">Credit</th></tr></thead>
              <tbody>
                {vlines.map((l, i) => (
                  <tr key={i} className="border-t border-slate-100">
                    <td className="py-1 pr-2"><span className="font-mono text-slate-400">{l.accountCode}</span> {l.accountTitle}</td>
                    <td className="py-1 pr-2 text-slate-500">{l.narration ?? ""}</td>
                    <td className="py-1 pr-2 text-right">{l.debit ? money(l.debit) : "—"}</td>
                    <td className="py-1 text-right">{l.credit ? money(l.credit) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div>
            <div className="mb-1 text-[11px] font-bold text-slate-700">🧾 کس کس Invoices کے خلاف وصولی/ادائیگی ہوئی (FIFO):</div>
            {e.allocations.length === 0 ? (
              <div className="text-[11px] text-slate-400">{e.excluded ? "Cheque clear ہونے پر allocation بنے گی" : "کوئی کھلی ہوئی Invoice نہیں ملی — رقم advance/balance میں ہے"}</div>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {e.allocations.map((a, i) => (
                  <span key={i} className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-900 ring-1 ring-emerald-200">
                    {a.docNo} · {a.date} · <b>{money(a.amount)}</b>
                    {a.docId && a.docType ? <Link href={`${a.docType && DOC_ROUTE[a.docType] ? tp(DOC_ROUTE[a.docType]) : "#"}?open=${a.docId}`} className="text-indigo-700 hover:underline">👁</Link> : null}
                    {a.docId && a.docType && DOC_ROUTE[a.docType] !== "/pos" ? <Link href={`${tp(DOC_ROUTE[a.docType])}?open=${a.docId}&edit=1`} className="text-slate-600 hover:underline">✏️</Link> : null}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      );
    }
    // invoice / return detail
    const dlines = e.lines as DocLine[];
    const total = e.debit + e.credit;
    const settled = e.kind === "invoice" ? (e.settledAmount ?? 0) : 0;
    const remaining = e.kind === "invoice" ? (e.remaining ?? total) : 0;
    const pct = total > 0 ? Math.min(100, Math.round((settled / total) * 100)) : 0;
    return (
      <div className="space-y-3 px-2 py-2">
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <Badge tone={e.kind === "return" ? "amber" : "blue"}>{DOC_KIND_LABEL[e.docType ?? ""] ?? e.docType}</Badge>
          {e.fbrStatus === "synced" && <Badge tone="green">FBR Synced</Badge>}
          {e.kind === "invoice" && (
            remaining <= 0
              ? <Badge tone="green">✓ مکمل ادا شدہ (Paid)</Badge>
              : settled > 0
                ? <Badge tone="amber">جزوی ادا — بقایا {money(remaining)}</Badge>
                : <Badge tone="red">بقایا — Unpaid {money(remaining)}</Badge>
          )}
          <span className="ml-auto">{docLinks(e.docType, e.docId, e.fbrStatus)}</span>
        </div>
        {dlines.length > 0 && (
          <table className="w-full text-[11px]">
            <thead><tr className="text-left text-slate-500"><th className="py-1 pr-2 font-semibold">Item</th><th className="py-1 pr-2 text-right font-semibold">Qty</th><th className="py-1 pr-2 text-right font-semibold">Rate</th><th className="py-1 pr-2 text-right font-semibold">Disc %</th><th className="py-1 text-right font-semibold">Amount</th></tr></thead>
            <tbody>
              {dlines.map((l, i) => (
                <tr key={i} className="border-t border-slate-100">
                  <td className="py-1 pr-2">{l.description ?? "—"}</td>
                  <td className="py-1 pr-2 text-right">{l.qty} {l.unit ?? ""}</td>
                  <td className="py-1 pr-2 text-right">{money(Number(l.rate))}</td>
                  <td className="py-1 pr-2 text-right">{Number(l.discountPct) || "—"}</td>
                  <td className="py-1 text-right font-semibold">{money(Number(l.amount))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {e.kind === "invoice" && (
          <div>
            <div className="mb-1 flex justify-between text-[11px] font-semibold text-slate-600"><span>وصولی کی پیشرفت — {money(settled)} / {money(total)}</span><span>{pct}%</span></div>
            <div className="h-2 overflow-hidden rounded-full bg-slate-200"><div className={`h-full ${remaining <= 0 ? "bg-emerald-500" : "bg-amber-400"}`} style={{ width: `${pct}%` }} /></div>
            {e.allocations.length > 0 && (
              <div className="mt-2">
                <div className="mb-1 text-[11px] font-bold text-slate-700">💰 اس Invoice کے خلاف وصولیاں/ادائیگیاں:</div>
                <div className="flex flex-wrap gap-1.5">
                  {e.allocations.map((a, i) => (
                    <span key={i} className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-50 px-2 py-1 text-[11px] font-semibold text-indigo-900 ring-1 ring-indigo-200">
                      {a.voucherType} {a.voucherNo} · {a.date} · <b>{money(a.amount)}</b>
                      {a.voucherId ? <Link href={`${tp("/accounts/vouchers")}?voucher=${a.voucherId}`} className="text-indigo-700 hover:underline">👁</Link> : null}
                      {a.voucherId ? <Link href={`${tp("/accounts/vouchers")}?voucher=${a.voucherId}&edit=1`} className="text-slate-600 hover:underline">✏️</Link> : null}
                    </span>
                  ))}
                </div>
              </div>
            )}
            {e.allocations.length === 0 && <div className="mt-1 text-[11px] text-slate-400">ابھی اس Invoice کے خلاف کوئی وصولی/ادائیگی allocate نہیں ہوئی</div>}
          </div>
        )}
      </div>
    );
  }

  return (
    <div>
      <PageHead
        title={`${icon} ${title}`}
        sub={isCust ? "کسٹمر کا مکمل کھاتہ — کسی بھی لائن پر کلک کریں، نیچے اس کی Invoice اور Receipt/Payment سامنے آ جائے گی اور وہیں سے Edit بھی ہو سکے گا" : "وینڈر کا مکمل کھاتہ — کسی بھی لائن پر کلک کریں، نیچے اس کی Invoice اور Payment سامنے آ جائے گی اور وہیں سے Edit بھی ہو سکے گا"}
        actions={
          <>
            {isCust ? <Link href={tp("/accounts/customer-receipts")}><Btn tone="success" small>+ New Receipt</Btn></Link> : <Link href={tp("/accounts/vendor-payments")}><Btn tone="success" small>+ New Payment</Btn></Link>}
            {data && <><Btn tone="ghost" small onClick={() => window.print()}>🖨 Print / PDF</Btn><Btn tone="ghost" small onClick={exportExcel}>⬇️ Excel</Btn></>}
          </>
        }
      />
      {toast}

      <Card>
        <div className="flex flex-wrap items-end gap-3 print:hidden">
          <div className="min-w-[280px] flex-1">
            <Field label={isCust ? "کسٹمر منتخب کریں *" : "وینڈر منتخب کریں *"}>
              <SearchSelect value={partyId} onChange={(v) => { setPartyId(String(v)); setExpanded({}); }} options={partyOptions} placeholder={isCust ? "🔍 کسٹمر search کریں…" : "🔍 وینڈر search کریں…"} searchPlaceholder="نام / اردو نام / شہر…" />
            </Field>
          </div>
          <Field label="From (تاریخ سے)"><input type="date" className={inputCls} value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="To (تاریخ تک)"><input type="date" className={inputCls} value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          <div className="flex gap-1 pb-0.5">
            {rangeBtns.map(([k, label]) => (
              <button key={k} type="button" onClick={() => setRange(k)} className="rounded-lg border border-slate-300 px-2 py-1.5 text-[11px] font-bold text-slate-600 hover:bg-slate-50">{label}</button>
            ))}
          </div>
        </div>
        {selParty && (
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-600 print:hidden">
            <span><b>{selParty.name}</b>{selParty.nameUrdu ? ` · ${selParty.nameUrdu}` : ""}</span>
            {(selParty.city || selParty.area) && <span>📍 {[selParty.area, selParty.city].filter(Boolean).join(" · ")}</span>}
            {(selParty.mobile || selParty.phone) && <span>📞 {selParty.mobile || selParty.phone}</span>}
            {Number(selParty.creditLimit ?? 0) > 0 && <span>Credit Limit: <b>{money(Number(selParty.creditLimit))}</b></span>}
          </div>
        )}
      </Card>

      {!partyId ? (
        <div className="mt-4 rounded-2xl border border-dashed py-16 text-center text-slate-400">اوپر سے {isCust ? "کسٹمر" : "وینڈر"} منتخب کریں — اس کا مکمل ledger یہیں آ جائے گا۔</div>
      ) : loading || !data ? (
        <div className="mt-4 text-slate-500">Ledger لوڈ ہو رہا ہے…</div>
      ) : (
        <>
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4 print:hidden">
            <Card><div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Opening Balance</div><div className="mt-1 text-xl font-bold text-slate-900">{fmtBal(data.openingBalance)}{" "}<span className="text-xs font-semibold text-slate-500">{isCust ? (data.openingBalance > 0 ? "Receivable" : data.openingBalance < 0 ? "Advance" : "") : (data.openingBalance > 0 ? "Payable" : data.openingBalance < 0 ? "Advance" : "")}</span></div></Card>
            <Card><div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{isCust ? "کل Invoices (Dr)" : "کل Payments (Dr)"}</div><div className="mt-1 text-xl font-bold text-indigo-700">{money(data.totalDebit)}</div></Card>
            <Card><div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{isCust ? "کل Receipts (Cr)" : "کل Purchases (Cr)"}</div><div className="mt-1 text-xl font-bold text-emerald-700">{money(data.totalCredit)}</div></Card>
            <Card className={overLimit ? "border-rose-300 bg-rose-50" : ""}>
              <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Closing Balance {overLimit ? "⚠️ Credit Limit سے زیادہ" : ""}</div>
              <div className={`mt-1 text-xl font-bold ${data.closingBalance !== 0 ? "text-slate-900" : "text-emerald-700"}`}>{fmtBal(data.closingBalance)}</div>
              <div className="text-[11px] text-slate-500">{isCust ? (data.closingBalance > 0 ? "وصول کرنا ہے" : data.closingBalance < 0 ? "Advance (کسٹمر کا بیلنس ہمارے پاس)" : "بیلنس صفر — حساب صاف ✓") : (data.closingBalance > 0 ? "ادا کرنا ہے" : data.closingBalance < 0 ? "Advance (ہمارا بیلنس وینڈر کے پاس)" : "بیلنس صفر — حساب صاف ✓")}</div>
            </Card>
          </div>

          <div className="mt-4 print:hidden">
            <Table head={["", "Date", "Ref", "Details", "Debit", "Credit", "Balance", ""]}>
              <tr className="bg-slate-50 font-semibold">
                <td className="px-3 py-2" colSpan={3}>Opening Balance <span className="text-slate-400">(from {from})</span></td>
                <td className="px-3 py-2" />
                <td className="px-3 py-2 text-right">{(() => { const od = isCust ? Math.max(data.openingBalance, 0) : Math.max(-data.openingBalance, 0); return od ? money(od) : "—"; })()}</td>
                <td className="px-3 py-2 text-right">{(() => { const oc = isCust ? Math.max(-data.openingBalance, 0) : Math.max(data.openingBalance, 0); return oc ? money(oc) : "—"; })()}</td>
                <td className="px-3 py-2 text-right font-bold">{fmtBal(data.openingBalance)}</td>
                <td className="px-3 py-2" />
              </tr>
              {entries.map((e, i) => {
                const key = `${e.kind}-${e.docId ?? e.voucherId ?? i}`;
                const open = !!expanded[key];
                const dot = e.kind === "invoice" ? "🔵" : e.kind === "return" ? "↩️" : "🟢";
                return (
                  <Fragment key={key}>
                    <tr className={`cursor-pointer hover:bg-indigo-50/50 ${e.excluded ? "bg-amber-50" : ""}`} onClick={() => setExpanded({ ...expanded, [key]: !open })}>
                      <td className="px-3 py-2 whitespace-nowrap">{dot}</td>
                      <td className="px-3 py-2 whitespace-nowrap text-xs">{e.date}</td>
                      <td className="px-3 py-2 whitespace-nowrap font-mono text-xs font-semibold">{e.ref}{e.excluded && <span className="ml-1"><Badge tone="amber">{e.chequeStatus === "bounced" ? "Bounced" : "Chq Pending"}</Badge></span>}</td>
                      <td className="px-3 py-2 text-xs">
                        <span className="font-semibold">{e.label}</span>
                        {e.kind === "invoice" && e.remaining !== undefined && e.remaining > 0 && <span className="text-rose-600"> · بقایا {money(e.remaining)}</span>}
                        {e.kind === "invoice" && e.remaining === 0 && <span className="text-emerald-700"> · ✓ Paid</span>}
                      </td>
                      <td className="px-3 py-2 text-right">{e.debit ? money(e.debit) : "—"}</td>
                      <td className="px-3 py-2 text-right">{e.credit ? money(e.credit) : "—"}</td>
                      <td className={`px-3 py-2 text-right font-bold ${e.excluded ? "text-slate-400" : ""}`}>{fmtBal(e.balance)}</td>
                      <td className="px-3 py-2 text-center text-indigo-600">{open ? "▾" : "▸"}</td>
                    </tr>
                    {open && (
                      <tr className="bg-slate-50/80">
                        <td colSpan={8} className="px-3 py-1">{renderDetail(e, i)}</td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
              {entries.length === 0 && (
                <tr><td colSpan={8} className="px-3 py-8 text-center text-slate-400">اس مدت میں کوئی انٹری نہیں — مدت تبدیل کر کے دیکھیں</td></tr>
              )}
            </Table>
            <p className="mt-2 text-[11px] text-slate-400">ℹ️ Receipts/Payments FIFO ترتیب سے پرانی ترین کھلی Invoices کے خلاف خودکار allocate دکھائی گئی ہیں۔ کسی بھی لائن پر کلک کرنے سے متعلقہ Invoice/Receipt کی تفصیل اور Edit کا بٹن مل جائے گا۔ Pending cheques ادھر دکھتے ہیں مگر Balance میں شامل نہیں ہوتے۔</p>
          </div>

          {/* Printable statement */}
          <div className="print-area hidden print:block">
            <h1 className="text-center text-lg font-bold">{title} — Account Statement</h1>
            <div className="mb-1 text-center text-sm"><b>{data.party.name}</b>{data.party.nameUrdu ? ` · ${data.party.nameUrdu}` : ""}</div>
            <div className="mb-3 text-center text-xs">Period: {from} to {to} · {[data.party.area, data.party.city].filter(Boolean).join(" · ")}</div>
            <table className="w-full border-collapse text-[12px]">
              <thead><tr>
                <th className="border border-slate-500 px-2 py-1 text-left">Date</th>
                <th className="border border-slate-500 px-2 py-1 text-left">Ref</th>
                <th className="border border-slate-500 px-2 py-1 text-left">Details</th>
                <th className="border border-slate-500 px-2 py-1 text-right">Debit</th>
                <th className="border border-slate-500 px-2 py-1 text-right">Credit</th>
                <th className="border border-slate-500 px-2 py-1 text-right">Balance</th>
              </tr></thead>
              <tbody>
                <tr><td className="border border-slate-500 px-2 py-1" colSpan={3}>Opening Balance</td><td className="border border-slate-500 px-2 py-1 text-right">{(() => { const od = isCust ? Math.max(data.openingBalance, 0) : Math.max(-data.openingBalance, 0); return od ? money(od) : "—"; })()}</td><td className="border border-slate-500 px-2 py-1 text-right">{(() => { const oc = isCust ? Math.max(-data.openingBalance, 0) : Math.max(data.openingBalance, 0); return oc ? money(oc) : "—"; })()}</td><td className="border border-slate-500 px-2 py-1 text-right font-bold">{fmtBal(data.openingBalance)}</td></tr>
                {entries.map((e, i) => (
                  <tr key={i}>
                    <td className="border border-slate-500 px-2 py-1">{e.date}</td>
                    <td className="border border-slate-500 px-2 py-1 font-mono">{e.ref}{e.excluded ? " (Chq Pending)" : ""}</td>
                    <td className="border border-slate-500 px-2 py-1">{e.label}</td>
                    <td className="border border-slate-500 px-2 py-1 text-right">{e.debit ? money(e.debit) : "—"}</td>
                    <td className="border border-slate-500 px-2 py-1 text-right">{e.credit ? money(e.credit) : "—"}</td>
                    <td className="border border-slate-500 px-2 py-1 text-right">{fmtBal(e.balance)}</td>
                  </tr>
                ))}
                <tr className="font-bold"><td className="border border-slate-500 px-2 py-1" colSpan={3}>Closing Balance</td><td className="border border-slate-500 px-2 py-1 text-right">{money(data.totalDebit)}</td><td className="border border-slate-500 px-2 py-1 text-right">{money(data.totalCredit)}</td><td className="border border-slate-500 px-2 py-1 text-right">{fmtBal(data.closingBalance)}</td></tr>
              </tbody>
            </table>
            <div className="mt-10 flex justify-between text-[11px]"><span className="border-t border-slate-900 px-6 pt-1">Prepared By</span><span className="border-t border-slate-900 px-6 pt-1">{isCust ? "Customer" : "Vendor"} Signature</span></div>
          </div>
        </>
      )}
    </div>
  );
}
