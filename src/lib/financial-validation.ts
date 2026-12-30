/** Decimal money boundaries: do not silently turn invalid input into zero. */
export function paisa(value: unknown): number {
  if (value === undefined || value === null || value === "") return 0;
  if (typeof value !== "number" && typeof value !== "string") throw new Error("Invalid money amount");
  const s=String(value).trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(s)) throw new Error("Amount must be nonnegative with at most two decimal places");
  const [whole,frac=""]=s.split(".");
  const out=Number(whole)*100+Number(frac.padEnd(2,"0"));
  if(!Number.isSafeInteger(out)||out>99999999999999) throw new Error("Amount out of range");
  return out;
}
export function validateVoucherLines(lines: {accountId:number; debit?:unknown; credit?:unknown}[]) {
  if (!Array.isArray(lines) || lines.length < 2) throw new Error("A voucher needs at least 2 lines");
  let debit=0,credit=0;
  for (const l of lines) {
    if (!Number.isSafeInteger(Number(l.accountId)) || Number(l.accountId)<=0) throw new Error("Select an account for each line");
    const d=paisa(l.debit), c=paisa(l.credit);
    if ((d===0)===(c===0)) throw new Error("Each line must contain exactly one positive debit or credit");
    debit+=d;credit+=c;
  }
  if (!Number.isSafeInteger(debit)||debit>99999999999999 || debit!==credit) throw new Error("Voucher debits and credits must match exactly");
  return {td:debit/100,tc:credit/100};
}
export function allocateResidual(total:number, previous:number, fraction:number, final:boolean) {
  const rest=Math.max(0,paisa(total)-paisa(previous));
  return (final?rest:Math.min(rest,Math.round(paisa(total)*Math.max(0,fraction))))/100;
}
