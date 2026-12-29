"use client";
import { useApi, PageHead, Btn, Table, money, LetterheadPrintWrapper } from "@/components/erp";
import { FinToolbar, useFinPeriod, modeLabel, excelFromInner } from "@/components/fin-report";

type NoteAcc = { code: string; name: string; type: string; opening: number; dr: number; cr: number; closing: number };
type Note = { no: number; title: string; lines?: string[]; accounts?: NoteAcc[] };
type NotesResp = { from: string; to: string; mode: string; notes: Note[]; netProfit: number; closingCash: number };

export default function NotesPage() {
  const p = useFinPeriod();
  const { data, loading } = useApi<NotesResp>(`/api/reports?type=accountNotes&from=${p.applied.from}&to=${p.applied.to}&mode=${p.mode}`);
  const title = `Notes to the Accounts — ${modeLabel(p.mode)} (${p.applied.from} to ${p.applied.to})`;

  return (
    <div>
      <PageHead title="📓 Notes to the Accounts" sub="اکاؤنٹس پر نوٹس — ہر اہم شے کی تفصیل (حرکت + اختتامی بیلنس)"
        actions={<>
          <Btn tone="ghost" onClick={() => excelFromInner("notes-inner", title, "notes_to_accounts.xls")} disabled={!data}>📊 Excel</Btn>
          <Btn onClick={() => window.print()} disabled={!data}>🖨️ Print A4 / PDF</Btn>
        </>} />

      <FinToolbar p={p} />

      {loading || !data ? <div className="text-slate-500">Loading notes…</div> : (
        <div className="print-area">
          <LetterheadPrintWrapper title={title} layout="A4">
            <div id="notes-inner" className="mx-auto max-w-3xl space-y-5">
              {data.notes.map((n) => (
                <div key={n.no} className="break-inside-avoid">
                  <div className="mb-1.5 flex items-baseline gap-2">
                    <span className="rounded-md bg-indigo-600 px-1.5 py-0.5 text-[10px] font-extrabold text-white">{n.no}</span>
                    <h3 className="text-[13px] font-extrabold text-slate-900">{n.title}</h3>
                  </div>
                  {n.lines && (
                    <ul className="list-disc space-y-0.5 pl-6 text-[12px] leading-relaxed text-slate-700">
                      {n.lines.map((l, i) => <li key={i}>{l}</li>)}
                    </ul>
                  )}
                  {n.accounts && (
                    <Table head={["Code", "Account", "Opening", "Debit", "Credit", "Closing"]}>
                      {n.accounts.map((a) => (
                        <tr key={a.code} className="border-b border-slate-100 text-[12px]">
                          <td className="px-3 py-1.5 font-mono text-[11px]">{a.code}</td>
                          <td className="px-3 py-1.5">{a.name}</td>
                          <td className="px-3 py-1.5 text-right">{money(a.opening)}</td>
                          <td className="px-3 py-1.5 text-right">{a.dr ? money(a.dr) : "—"}</td>
                          <td className="px-3 py-1.5 text-right">{a.cr ? money(a.cr) : "—"}</td>
                          <td className="px-3 py-1.5 text-right font-bold">{money(a.closing)}</td>
                        </tr>
                      ))}
                      <tr className="border-t-2 border-slate-900 bg-slate-50 text-[12px] font-extrabold">
                        <td className="px-3 py-2" colSpan={2}>Total</td>
                        <td className="px-3 py-2 text-right">{money(n.accounts.reduce((s, a) => s + a.opening, 0))}</td>
                        <td className="px-3 py-2 text-right">{money(n.accounts.reduce((s, a) => s + a.dr, 0))}</td>
                        <td className="px-3 py-2 text-right">{money(n.accounts.reduce((s, a) => s + a.cr, 0))}</td>
                        <td className="px-3 py-2 text-right">{money(n.accounts.reduce((s, a) => s + a.closing, 0))}</td>
                      </tr>
                    </Table>
                  )}
                </div>
              ))}

              <div className="grid gap-3 sm:grid-cols-2">
                <div className={`rounded-xl p-3 text-center text-[13px] font-extrabold ${data.netProfit >= 0 ? "bg-emerald-50 text-emerald-900" : "bg-rose-50 text-rose-900"}`}>
                  {data.netProfit >= 0 ? "Net Profit" : "Net Loss"} (P&amp;L): {money(Math.abs(data.netProfit))}
                </div>
                <div className="rounded-xl bg-indigo-50 p-3 text-center text-[13px] font-extrabold text-indigo-900">
                  Cash &amp; Bank (closing): {money(data.closingCash)}
                </div>
              </div>
            </div>
          </LetterheadPrintWrapper>
        </div>
      )}
    </div>
  );
}
