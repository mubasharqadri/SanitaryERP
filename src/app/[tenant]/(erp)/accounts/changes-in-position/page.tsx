"use client";
import { useApi, PageHead, Btn, Table, money, LetterheadPrintWrapper } from "@/components/erp";
import { FinToolbar, useFinPeriod, modeLabel, excelFromInner } from "@/components/fin-report";

type FfRow = { label: string; amount: number };
type FfResp = {
  from: string; to: string; mode: string;
  wcOpening: number; wcClosing: number; netChangeWC: number; checkDiff: number; balanced: boolean;
  currentAssetsOpen: number; currentAssetsClose: number; currentLiabOpen: number; currentLiabClose: number;
  provided: FfRow[]; applied: FfRow[]; totalProvided: number; totalApplied: number;
};

function amt(n: number, bold = false) {
  if (n === 0) return <span className="text-slate-400">—</span>;
  return <span className={bold ? "font-extrabold" : ""}>{money(n)}</span>;
}

export default function ChangesInPositionPage() {
  const p = useFinPeriod();
  const { data, loading } = useApi<FfResp>(`/api/reports?type=fundsFlow&from=${p.applied.from}&to=${p.applied.to}&mode=${p.mode}`);
  const title = `Statement of Changes in Financial Position — ${modeLabel(p.mode)} (${p.applied.from} to ${p.applied.to})`;

  return (
    <div>
      <PageHead title="🔁 Changes in Financial Position" sub="فنڈز فلو اسٹیٹمنٹ — ورکنگ کیپیٹل کی تبدیلی کی وضاحت (Funds Provided vs Applied)"
        actions={<>
          <Btn tone="ghost" onClick={() => excelFromInner("ff-inner", title, "changes_in_position.xls")} disabled={!data}>📊 Excel</Btn>
          <Btn onClick={() => window.print()} disabled={!data}>🖨️ Print A4 / PDF</Btn>
        </>} />

      <FinToolbar p={p} />

      {loading || !data ? <div className="text-slate-500">Loading statement…</div> : (
        <div className="print-area">
          <LetterheadPrintWrapper title={title} layout="A4">
            <div id="ff-inner" className="mx-auto max-w-4xl">
              <div className="grid gap-4 md:grid-cols-2">
                <div>
                  <div className="mb-1 rounded-lg bg-emerald-600 px-3 py-2 text-sm font-extrabold text-white">Funds Provided (فراہم کردہ فنڈز)</div>
                  <Table head={["Source", "Rs"]}>
                    {data.provided.map((r) => (
                      <tr key={r.label} className="border-b border-slate-100 text-[12px]">
                        <td className="px-3 py-1.5">{r.label}</td>
                        <td className="px-3 py-1.5 text-right">{amt(r.amount)}</td>
                      </tr>
                    ))}
                    <tr className="border-t-2 border-emerald-700 bg-emerald-50 text-[12px]">
                      <td className="px-3 py-2 font-extrabold text-emerald-900">Total Funds Provided</td>
                      <td className="px-3 py-2 text-right">{amt(data.totalProvided, true)}</td>
                    </tr>
                  </Table>
                </div>
                <div>
                  <div className="mb-1 rounded-lg bg-rose-600 px-3 py-2 text-sm font-extrabold text-white">Funds Applied (استعمال شدہ فنڈز)</div>
                  <Table head={["Application", "Rs"]}>
                    {data.applied.length === 0 && (
                      <tr className="border-b border-slate-100 text-[12px]"><td className="px-3 py-1.5 text-slate-400" colSpan={2}>— کوئی استعمال نہیں —</td></tr>
                    )}
                    {data.applied.map((r) => (
                      <tr key={r.label} className="border-b border-slate-100 text-[12px]">
                        <td className="px-3 py-1.5">{r.label}</td>
                        <td className="px-3 py-1.5 text-right">{amt(r.amount)}</td>
                      </tr>
                    ))}
                    <tr className="border-t-2 border-rose-700 bg-rose-50 text-[12px]">
                      <td className="px-3 py-2 font-extrabold text-rose-900">Total Funds Applied</td>
                      <td className="px-3 py-2 text-right">{amt(data.totalApplied, true)}</td>
                    </tr>
                  </Table>
                </div>
              </div>

              <div className="mt-4 rounded-xl border bg-white p-3">
                <div className="mb-2 text-sm font-extrabold text-slate-800">Working Capital Statement (ورکنگ کیپیٹل)</div>
                <Table head={["Particulars", "Opening (Rs)", "Closing (Rs)"]}>
                  <tr className="border-b border-slate-100 text-[12px]">
                    <td className="px-3 py-1.5">Current Assets (incl. cash &amp; bank)</td>
                    <td className="px-3 py-1.5 text-right">{money(data.currentAssetsOpen)}</td>
                    <td className="px-3 py-1.5 text-right">{money(data.currentAssetsClose)}</td>
                  </tr>
                  <tr className="border-b border-slate-100 text-[12px]">
                    <td className="px-3 py-1.5">Less: Current Liabilities</td>
                    <td className="px-3 py-1.5 text-right">({money(data.currentLiabOpen)})</td>
                    <td className="px-3 py-1.5 text-right">({money(data.currentLiabClose)})</td>
                  </tr>
                  <tr className="border-t-2 border-slate-900 bg-slate-100 text-[12px] font-extrabold">
                    <td className="px-3 py-2">Working Capital</td>
                    <td className="px-3 py-2 text-right">{money(data.wcOpening)}</td>
                    <td className="px-3 py-2 text-right">{money(data.wcClosing)}</td>
                  </tr>
                </Table>
                <div className={`mt-3 rounded-xl p-2.5 text-center text-xs font-bold ${data.balanced ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-800"}`}>
                  {data.balanced
                    ? `✓ Increase/(decrease) in working capital Rs ${money(data.netChangeWC)} = Funds Provided ${money(data.totalProvided)} − Applied ${money(data.totalApplied)}`
                    : `✗ Difference of Rs ${money(Math.abs(data.checkDiff))} — check account classification`}
                </div>
              </div>
            </div>
          </LetterheadPrintWrapper>
        </div>
      )}
    </div>
  );
}
