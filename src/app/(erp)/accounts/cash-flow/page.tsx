"use client";
import { useApi, PageHead, Btn, Table, money, LetterheadPrintWrapper } from "@/components/erp";
import { FinToolbar, useFinPeriod, modeLabel, excelFromInner } from "@/components/fin-report";

type CfRow = { label: string; amount: number };
type CfResp = {
  from: string; to: string; mode: string;
  openingCash: number; closingCash: number; netChange: number; checkDiff: number; balanced: boolean;
  sections: Array<{ title: string; total: number; rows: CfRow[] }>;
};

function amt(n: number, bold = false) {
  if (n === 0) return <span className="text-slate-400">—</span>;
  const s = n < 0 ? `(${money(-n)})` : money(n);
  return <span className={`${bold ? "font-extrabold" : ""} ${n < 0 ? "text-rose-600" : ""}`}>{s}</span>;
}

export default function CashFlowPage() {
  const p = useFinPeriod();
  const { data, loading } = useApi<CfResp>(`/api/reports?type=cashFlow&from=${p.applied.from}&to=${p.applied.to}&mode=${p.mode}`);
  const title = `Cash Flow Statement — ${modeLabel(p.mode)} (${p.applied.from} to ${p.applied.to})`;

  return (
    <div>
      <PageHead title="🌊 Cash Flow Statement" sub="شرحِ نقد بہاؤ — بالواسطہ طریقہ (Indirect Method): منافع سے شروع کر کے کیش تبدیلی تک"
        actions={<>
          <Btn tone="ghost" onClick={() => excelFromInner("cf-inner", title, "cash_flow.xls")} disabled={!data}>📊 Excel</Btn>
          <Btn onClick={() => window.print()} disabled={!data}>🖨️ Print A4 / PDF</Btn>
        </>} />

      <FinToolbar p={p} />

      {loading || !data ? <div className="text-slate-500">Loading cash flow…</div> : (
        <div className="print-area">
          <LetterheadPrintWrapper title={title} layout="A4">
            <div id="cf-inner" className="mx-auto max-w-3xl">
              <Table head={["Particulars", "Rs"]}>
                {data.sections.map((sec) => (
                  <>
                    <tr key={`h-${sec.title}`} className="bg-indigo-50/70">
                      <td className="px-3 py-2 text-[12px] font-extrabold uppercase text-indigo-900" colSpan={2}>{sec.title}</td>
                    </tr>
                    {sec.rows.map((r) => (
                      <tr key={`${sec.title}-${r.label}`} className="border-b border-slate-100 text-[12px]">
                        <td className="px-5 py-1.5 pl-8">{r.label}</td>
                        <td className="px-3 py-1.5 text-right">{amt(r.amount)}</td>
                      </tr>
                    ))}
                    <tr className="border-b-2 border-slate-300 bg-slate-50 text-[12px]">
                      <td className="px-5 py-2 pl-8 font-bold">{sec.title.startsWith("A.") ? "Net cash from operating activities" : sec.title.startsWith("B.") ? "Net cash used in investing activities" : "Net cash from financing activities"}</td>
                      <td className="px-3 py-2 text-right">{amt(sec.total, true)}</td>
                    </tr>
                  </>
                ))}
                <tr className="border-y-2 border-slate-900 bg-slate-100 text-[13px]">
                  <td className="px-3 py-2.5 font-extrabold">Net increase / (decrease) in cash &amp; cash equivalents</td>
                  <td className="px-3 py-2.5 text-right">{amt(data.netChange, true)}</td>
                </tr>
                <tr className="text-[12px]">
                  <td className="px-5 py-1.5 pl-8 text-slate-600">Cash &amp; cash equivalents at beginning of period</td>
                  <td className="px-3 py-1.5 text-right">{money(data.openingCash)}</td>
                </tr>
                <tr className="border-t-2 border-slate-900 bg-emerald-50 text-[13px] font-extrabold text-emerald-900">
                  <td className="px-3 py-2.5">Cash &amp; cash equivalents at end of period</td>
                  <td className="px-3 py-2.5 text-right">{money(data.closingCash)}</td>
                </tr>
              </Table>
              <div className={`mt-3 rounded-xl p-2.5 text-center text-xs font-bold ${data.balanced ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-800"}`}>
                {data.balanced ? "✓ Reconciles with ledger cash/bank balances (opening + net change = closing)" : `✗ Reconciliation difference of Rs ${money(Math.abs(data.checkDiff))} — check account classification in the Chart of Accounts`}
              </div>
              <p className="mt-2 text-[10px] leading-relaxed text-slate-400">
                Prepared by the indirect method. Accounts are bucketed by type+name (cash/bank, receivables, inventories, fixed assets, payables, borrowings, equity) — rename accounts to match these keywords if your chart uses different wording.
              </p>
            </div>
          </LetterheadPrintWrapper>
        </div>
      )}
    </div>
  );
}
