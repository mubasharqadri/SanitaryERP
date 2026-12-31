import { tenantRoute } from "@/lib/tenant";
import { permitted, forbidden } from "@/lib/authorization";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { salesmen, parties, documents, vouchers, voucherLines, paymentPromises, recoverySchedules, recoverySheets, recoveryEntries } from "@/db/schema";
import { eq, and, gte, lte, inArray, desc, sql, or, isNull } from "drizzle-orm";
import { type SessionUser } from "@/lib/auth";
import { requireTenantUser } from "@/lib/tenant";
import { ensureSeed } from "@/lib/seed";
import { num, todayISO } from "@/lib/utils";
import { nextVoucherNo, audit, round2, accountIdByCode, countsTowardSettlement, settlementEffect, settlementAmount, voucherFlow } from "@/lib/posting";
import { scopedWhere, resolveWriteScope, type ScopedUser } from "@/lib/scope";

export const dynamic = "force-dynamic";

type PartyRow = typeof parties.$inferSelect;
type DocRow = typeof documents.$inferSelect;
type VchRow = typeof vouchers.$inferSelect;

/** Customer outstanding (receivable) — same rule as party balances/ledger. */
function outstandingOf(p: PartyRow, docs: DocRow[], vchs: VchRow[]): number {
  let invoiced = num(p.openingBalance);
  let settled = 0;
  for (const d of docs) {
    if (d.partyId !== p.id) continue;
    if (d.docType === "SINV" || d.docType === "POS") invoiced += num(d.grandTotal);
    if (d.docType === "SRET") invoiced -= num(d.grandTotal);
  }
  for (const v of vchs) {
    if (v.partyId !== p.id) continue;
    settled += settlementEffect(v, "customer") * settlementAmount(v);
  }
  return Math.round((invoiced - settled) * 100) / 100;
}

function salesmanScope(user: SessionUser) {
  const su = user as ScopedUser;
  return or(isNull(salesmen.companyId), su.companyId == null ? sql`true` : eq(salesmen.companyId, su.companyId));
}

async function loadBooks(user: SessionUser) {
  const su = user as ScopedUser;
  const docScope = scopedWhere(su, documents.companyId, documents.branchId, { branchOperational: true });
  const vScope = scopedWhere(su, vouchers.companyId, vouchers.branchId, { branchOperational: true });
  const [docs, vchs] = await Promise.all([
    db.select().from(documents).where(and(docScope, sql`${documents.status} != 'Cancelled'`)),
    db.select().from(vouchers).where(and(vScope, sql`${vouchers.status} != 'Cancelled'`)),
  ]);
  return { docs, vchs };
}

async function handleGET(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  if (!(await permitted(user, "recovery"))) return forbidden();
  await ensureSeed();
  const url = new URL(req.url);
  const view = url.searchParams.get("view") ?? "day";
  const su = user as ScopedUser;
  const partyScope = scopedWhere(su, parties.companyId, parties.branchId, { allowCompanyWide: true });
  const smScope = salesmanScope(user);

  if (view === "schedules") {
    const sid = url.searchParams.get("salesmanId") ?? "";
    const scope = scopedWhere(su, recoverySchedules.companyId, recoverySchedules.branchId, { allowCompanyWide: true });
    const rows = await db.select().from(recoverySchedules)
      .where(and(scope, sid ? eq(recoverySchedules.salesmanId, Number(sid)) : undefined))
      .orderBy(recoverySchedules.weekday, recoverySchedules.id).limit(500);
    const sms = await db.select({ id: salesmen.id, name: salesmen.name }).from(salesmen).where(smScope);
    const smMap: Record<number, string> = {};
    for (const s of sms) smMap[s.id] = s.name;
    return NextResponse.json({
      rows: rows.map((r) => ({ ...r, salesmanName: r.salesmanId ? smMap[r.salesmanId] ?? "—" : "—" })),
    });
  }

  if (view === "sheet") {
    const id = Number(url.searchParams.get("id"));
    const scope = scopedWhere(su, recoverySheets.companyId, recoverySheets.branchId, { allowCompanyWide: true });
    const rows = await db.select().from(recoverySheets).where(and(eq(recoverySheets.id, id), scope)).limit(1);
    if (!rows[0]) return NextResponse.json({ error: "Sheet not found" }, { status: 404 });
    const entries = await db.select().from(recoveryEntries).where(eq(recoveryEntries.sheetId, id)).orderBy(recoveryEntries.id);
    const pIds = [...new Set(entries.map((e) => e.partyId).filter((x): x is number => !!x))];
    const ps = pIds.length ? await db.select({ id: parties.id, name: parties.name }).from(parties).where(inArray(parties.id, pIds)) : [];
    const pm: Record<number, string> = {};
    for (const p of ps) pm[p.id] = p.name;
    const vIds = [...new Set(entries.map((e) => e.voucherId).filter((x): x is number => !!x))];
    const vs = vIds.length ? await db.select({ id: vouchers.id, voucherNo: vouchers.voucherNo }).from(vouchers).where(inArray(vouchers.id, vIds)) : [];
    const vm: Record<number, string> = {};
    for (const v of vs) vm[v.id] = v.voucherNo;
    return NextResponse.json({
      sheet: rows[0],
      entries: entries.map((e) => ({ ...e, partyName: e.partyId ? pm[e.partyId] ?? "—" : "—", voucherNo: e.voucherId ? vm[e.voucherId] ?? null : null })),
    });
  }

  if (view === "report") {
    const sid = url.searchParams.get("salesmanId") ?? "";
    const from = url.searchParams.get("from") ?? "2000-01-01";
    const to = url.searchParams.get("to") ?? todayISO();
    const scope = scopedWhere(su, recoverySheets.companyId, recoverySheets.branchId, { allowCompanyWide: true });
    const sheets = await db.select().from(recoverySheets)
      .where(and(scope, gte(recoverySheets.date, from), lte(recoverySheets.date, to), sid ? eq(recoverySheets.salesmanId, Number(sid)) : undefined))
      .orderBy(desc(recoverySheets.date), desc(recoverySheets.id)).limit(500);
    const sms = await db.select().from(salesmen).where(smScope);
    const smMap: Record<number, string> = {};
    const summary: Record<number, { salesmanId: number; name: string; target: number; collected: number; sheets: number; promises: number; entries: number }> = {};
    for (const s of sms) if (!sid || String(s.id) === sid) summary[s.id] = { salesmanId: s.id, name: s.name, target: 0, collected: 0, sheets: 0, promises: 0, entries: 0 };
    const seriesMap: Record<string, number> = {};
    for (const sh of sheets) {
      const dkey = String(sh.date).slice(0, 10);
      seriesMap[dkey] = (seriesMap[dkey] ?? 0) + num(sh.collectedAmount);
      const k = sh.salesmanId ?? 0;
      summary[k] ??= { salesmanId: k, name: sh.salesmanId ? sms.find((x) => x.id === sh.salesmanId)?.name ?? "—" : "—", target: 0, collected: 0, sheets: 0, promises: 0, entries: 0 };
      summary[k].target += num(sh.targetAmount);
      summary[k].collected += num(sh.collectedAmount);
      summary[k].sheets += 1;
      summary[k].promises += sh.promiseCount;
      summary[k].entries += sh.entryCount;
    }
    for (const k of Object.keys(summary)) {
      const s2 = summary[Number(k)];
      smMap[s2.salesmanId] = s2.name;
    }
    return NextResponse.json({
      sheets: sheets.map((sh) => ({ ...sh, salesmanName: sh.salesmanId ? smMap[sh.salesmanId] ?? sms.find((x) => x.id === sh.salesmanId)?.name ?? "—" : "—" })),
      summary: Object.values(summary).map((s2) => ({ ...s2, pct: s2.target > 0 ? Math.round((s2.collected / s2.target) * 1000) / 10 : 0 })),
      series: Object.entries(seriesMap).map(([date, collected]) => ({ date, collected: Math.round(collected * 100) / 100 })).sort((a, b) => a.date.localeCompare(b.date)),
      from, to,
    });
  }

  // view=day (default): who to visit on a date, with balances/promise/last payment
  const salesmanId = url.searchParams.get("salesmanId") ?? "";
  const date = url.searchParams.get("date") ?? todayISO();
  const weekday = new Date(date + "T00:00:00").getDay();
  const scope = scopedWhere(su, recoverySchedules.companyId, recoverySchedules.branchId, { allowCompanyWide: true });
  const schedules = salesmanId
    ? await db.select().from(recoverySchedules).where(and(scope, eq(recoverySchedules.salesmanId, Number(salesmanId)), eq(recoverySchedules.weekday, weekday)))
    : [];
  const scheduled = schedules.length > 0;
  const matchOne = (p: PartyRow) => schedules.some((sch) => {
    const areaOk = !sch.area || (p.area ?? "").toLowerCase().includes(sch.area.toLowerCase()) || sch.area.toLowerCase().includes((p.area ?? "").toLowerCase());
    const cityOk = !sch.city || (p.city ?? "").toLowerCase().includes(sch.city.toLowerCase()) || sch.city.toLowerCase().includes((p.city ?? "").toLowerCase());
    return areaOk && cityOk;
  });

  const { docs, vchs } = await loadBooks(user);
  const allCust = await db.select().from(parties).where(and(partyScope, eq(parties.type, "customer"))).orderBy(parties.name);
  const plist = scheduled ? allCust.filter(matchOne) : allCust;

  const promScope = scopedWhere(su, paymentPromises.companyId, paymentPromises.branchId, { allowCompanyWide: true });
  const openProms = await db.select().from(paymentPromises)
    .where(and(promScope, eq(paymentPromises.direction, "receivable"), eq(paymentPromises.status, "open")));

  const rows = plist.map((p) => {
    let lastPayDate: string | null = null; let lastPayAmt = 0;
    for (const v of vchs) {
      if (v.partyId !== p.id || !countsTowardSettlement(v) || voucherFlow(v) !== "in") continue;
      const d = String(v.date).slice(0, 10);
      if (!lastPayDate || d > lastPayDate) { lastPayDate = d; lastPayAmt = settlementAmount(v); }
    }
    const pr = openProms.filter((x) => x.partyId === p.id).sort((a, b) => String(a.promisedDate).localeCompare(String(b.promisedDate)))[0];
    return {
      id: p.id, name: p.name, phone: p.phone, mobile: p.mobile,
      area: p.area, city: p.city, address: [p.area, p.city].filter(Boolean).join(", ") || null,
      outstanding: outstandingOf(p, docs, vchs),
      lastPaymentDate: lastPayDate, lastPaymentAmount: lastPayAmt,
      nextPromiseDate: pr ? String(pr.promisedDate).slice(0, 10) : null,
      nextPromiseAmount: pr?.amount != null ? num(pr.amount) : null,
    };
  }).sort((a, b) => Math.abs(b.outstanding) - Math.abs(a.outstanding));

  return NextResponse.json({
    rows, date, weekday, scheduled,
    scheduleAreas: schedules.map((sch) => ({ area: sch.area, city: sch.city, note: sch.note })),
    targetTotal: Math.round(rows.reduce((a, r) => a + Math.max(0, r.outstanding), 0) * 100) / 100,
  });
}

async function handlePOST(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  if (!(await permitted(user, "recovery", "edit"))) return forbidden();
  await ensureSeed();
  const body = await req.json().catch(() => ({}));
  const action = String(body.action || "sheet");
  const su = user as ScopedUser;

  if (action === "schedule-create") {
    const salesmanId = Number(body.salesmanId);
    const weekday = Number(body.weekday);
    if (!salesmanId || !(weekday >= 0 && weekday <= 6)) return NextResponse.json({ error: "Salesman and a valid day are required" }, { status: 400 });
    const smScope = salesmanScope(user);
    const sm = await db.select().from(salesmen).where(and(eq(salesmen.id, salesmanId), smScope)).limit(1);
    if (!sm[0]) return NextResponse.json({ error: "Salesman not found" }, { status: 404 });
    let writeScope;
    try { writeScope = await resolveWriteScope(su, sm[0].companyId ?? undefined, sm[0].branchId ?? undefined); }
    catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : "Invalid company/branch" }, { status: 400 }); }
    const rows = await db.insert(recoverySchedules).values({
      salesmanId, weekday,
      area: body.area ? String(body.area) : null,
      city: body.city ? String(body.city) : null,
      note: body.note ? String(body.note) : null,
      companyId: writeScope.companyId, branchId: writeScope.branchId, createdBy: user.id,
    }).returning();
    await audit(user.id, user.username, "create", "recovery_schedules", String(rows[0].id), rows[0]);
    return NextResponse.json({ schedule: rows[0] });
  }

  if (action === "schedule-delete") {
    const scope = scopedWhere(su, recoverySchedules.companyId, recoverySchedules.branchId, { allowCompanyWide: true });
    await db.delete(recoverySchedules).where(and(eq(recoverySchedules.id, Number(body.id)), scope));
    await audit(user.id, user.username, "delete", "recovery_schedules", String(body.id), {});
    return NextResponse.json({ ok: true });
  }

  // ---- Edit a saved recovery sheet: adjust amounts/promises per entry ----
  if (action === "sheet-update") {
    const sheetId = Number(body.sheetId);
    const upd = (body.entries ?? []) as Array<{ entryId: number; amount?: number; promiseDate?: string | null; promiseAmount?: number | null }>;
    if (!sheetId || !upd.length) return NextResponse.json({ error: "sheetId and entries are required" }, { status: 400 });
    const scope = scopedWhere(su, recoverySheets.companyId, recoverySheets.branchId, { allowCompanyWide: true });
    const sheetRows = await db.select().from(recoverySheets).where(and(eq(recoverySheets.id, sheetId), scope)).limit(1);
    if (!sheetRows[0]) return NextResponse.json({ error: "Sheet not found" }, { status: 404 });
    const sheet = sheetRows[0];
    const result = await db.transaction(async (tx) => {
      const cashId = await accountIdByCode("1001", tx, sheet.companyId);
      const recvId = await accountIdByCode("1100", tx, sheet.companyId);
      if (!cashId || !recvId) throw new Error("Missing system account: 1001 / 1100");
      const allEntries = await tx.select().from(recoveryEntries).where(eq(recoveryEntries.sheetId, sheetId));
      const byId = new Map(allEntries.map((e) => [e.id, e]));
      const promScope = scopedWhere(su, paymentPromises.companyId, paymentPromises.branchId, { allowCompanyWide: true });
      for (const u of upd) {
        const entry = byId.get(Number(u.entryId));
        if (!entry) continue;
        const amount = round2(num(u.amount));
        const promiseDate = u.promiseDate ? String(u.promiseDate).slice(0, 10) : null;
        const promiseAmount = u.promiseAmount != null && String(u.promiseAmount) !== "" ? round2(num(u.promiseAmount)) : null;
        let voucherDbId = entry.voucherId;
        // --- voucher adjustment (create / update / cancel) ---
        if (amount > 0) {
          if (voucherDbId) {
            const v = (await tx.select().from(vouchers).where(eq(vouchers.id, voucherDbId)).limit(1))[0];
            if (v && v.status !== "Cancelled") {
              await tx.update(vouchers).set({ totalDebit: String(amount), totalCredit: String(amount) }).where(eq(vouchers.id, voucherDbId));
              const vlines = await tx.select().from(voucherLines).where(eq(voucherLines.voucherId, voucherDbId));
              for (const l of vlines) {
                if (num(l.debit) > 0) await tx.update(voucherLines).set({ debit: String(amount) }).where(eq(voucherLines.id, l.id));
                if (num(l.credit) > 0) await tx.update(voucherLines).set({ credit: String(amount) }).where(eq(voucherLines.id, l.id));
              }
            } else voucherDbId = null;
          }
          if (!voucherDbId) {
            const vNo = await nextVoucherNo("CRV", String(sheet.date).slice(0, 10), tx);
            const vRows = await tx.insert(vouchers).values({
              voucherType: "CRV", voucherNo: vNo, date: String(sheet.date).slice(0, 10),
              narration: `Recovery (edit) — Sheet #${sheetId}`,
              partyId: entry.partyId, companyId: sheet.companyId, branchId: sheet.branchId,
              createdBy: user.id, totalDebit: String(amount), totalCredit: String(amount),
              flow: "in", kind: "receipt", paymentMode: "cash",
            }).returning();
            await tx.insert(voucherLines).values([
              { voucherId: vRows[0].id, accountId: cashId, debit: String(amount), credit: "0", narration: "Cash received (recovery edit)", partyId: null },
              { voucherId: vRows[0].id, accountId: recvId, debit: "0", credit: String(amount), narration: "Receivable settled (recovery edit)", partyId: entry.partyId },
            ]);
            voucherDbId = vRows[0].id;
          }
        } else if (voucherDbId) {
          await tx.update(vouchers).set({ status: "Cancelled" }).where(eq(vouchers.id, voucherDbId));
        }
        // --- promise adjustment (create / update / cancel) ---
        let promiseDbId = entry.promiseId;
        if (promiseDate) {
          if (promiseDbId) {
            await tx.update(paymentPromises).set({
              promisedDate: promiseDate,
              amount: promiseAmount != null ? String(promiseAmount) : undefined,
              status: "open", updatedAt: new Date(),
            }).where(and(eq(paymentPromises.id, promiseDbId), promScope));
          } else {
            const pr = await tx.insert(paymentPromises).values({
              partyId: entry.partyId, voucherId: voucherDbId, direction: "receivable",
              promisedDate: promiseDate, amount: promiseAmount != null ? String(promiseAmount) : null,
              note: `Recovery promise (edit) — Sheet #${sheetId}`,
              companyId: sheet.companyId, branchId: sheet.branchId, createdBy: user.id,
            }).returning();
            promiseDbId = pr[0].id;
          }
        } else if (promiseDbId) {
          await tx.update(paymentPromises).set({ status: "cancelled", updatedAt: new Date() })
            .where(and(eq(paymentPromises.id, promiseDbId), promScope));
        }
        await tx.update(recoveryEntries).set({
          collectedAmount: String(amount), promiseDate,
          promiseAmount: promiseDate ? (promiseAmount != null ? String(promiseAmount) : entry.promiseAmount) : null,
          voucherId: voucherDbId, promiseId: promiseDbId,
        }).where(eq(recoveryEntries.id, entry.id));
      }
      // recompute sheet totals from final entries
      const finalEntries = await tx.select().from(recoveryEntries).where(eq(recoveryEntries.sheetId, sheetId));
      let collected = 0, promiseCount = 0, entryCount = 0;
      for (const e of finalEntries) {
        let active = false;
        if (num(e.collectedAmount) > 0) {
          if (e.voucherId) {
            const v = (await tx.select({ status: vouchers.status }).from(vouchers).where(eq(vouchers.id, e.voucherId)).limit(1))[0];
            if (v && v.status !== "Cancelled") { collected = round2(collected + num(e.collectedAmount)); active = true; }
          } else active = true;
        }
        if (e.promiseDate) {
          let pOpen = true;
          if (e.promiseId) {
            const pr = (await tx.select({ status: paymentPromises.status }).from(paymentPromises).where(eq(paymentPromises.id, e.promiseId)).limit(1))[0];
            pOpen = !!pr && pr.status === "open";
          }
          if (pOpen) promiseCount++;
          active = active || pOpen;
        }
        if (active) entryCount++;
      }
      await tx.update(recoverySheets).set({ collectedAmount: String(collected), promiseCount, entryCount }).where(eq(recoverySheets.id, sheetId));
      await audit(user.id, user.username, "update", "recovery_sheets", String(sheetId), { action: "sheet-update", collected, promiseCount }, tx);
      return { collected, promiseCount, entryCount };
    }).catch((e) => ({ error: e instanceof Error ? e.message : "Update failed" } as const));
    if ("error" in result) return NextResponse.json({ error: result.error }, { status: 400 });
    return NextResponse.json({ ok: true, ...result });
  }

  // ---- Save a recovery day sheet: receipts + promises in one posting ----
  const salesmanId = Number(body.salesmanId);
  const date = String(body.date || todayISO()).slice(0, 10);
  const area = body.area ? String(body.area) : null;
  const city = body.city ? String(body.city) : null;
  const entriesIn = (body.entries ?? []) as Array<{ partyId: number; amount?: number; promiseDate?: string; promiseAmount?: number; note?: string }>;
  if (!salesmanId) return NextResponse.json({ error: "Salesman منتخب کریں" }, { status: 400 });
  if (!entriesIn.length) return NextResponse.json({ error: "کم از کم ایک انٹری (رقم یا وعدہ) لازم ہے" }, { status: 400 });

  const smScope = salesmanScope(user);
  const sm = await db.select().from(salesmen).where(and(eq(salesmen.id, salesmanId), smScope)).limit(1);
  if (!sm[0]) return NextResponse.json({ error: "Salesman not found" }, { status: 404 });
  const salesman = sm[0];

  const partyScope = scopedWhere(su, parties.companyId, parties.branchId, { allowCompanyWide: true });
  const pIds = [...new Set(entriesIn.map((e) => Number(e.partyId)))];
  const partyRows = await db.select().from(parties).where(and(inArray(parties.id, pIds), partyScope));
  const pmap: Record<number, PartyRow> = {};
  for (const p of partyRows) pmap[p.id] = p;
  if (partyRows.length !== pIds.length) return NextResponse.json({ error: "ایک یا زیادہ customers آپ کے company/branch میں نہیں ملے" }, { status: 400 });

  const { docs, vchs } = await loadBooks(user);
  const outstandingMap: Record<number, number> = {};
  let target = 0;
  for (const pid of pIds) {
    const o = outstandingOf(pmap[pid], docs, vchs);
    outstandingMap[pid] = o;
    target += Math.max(0, o);
  }
  target = round2(target);

  let writeScope;
  try { writeScope = await resolveWriteScope(su, salesman.companyId ?? undefined, salesman.branchId ?? undefined); }
  catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : "Invalid company/branch" }, { status: 400 }); }

  const result = await db.transaction(async (tx) => {
    const cashId = await accountIdByCode("1001", tx, writeScope.companyId);
    const recvId = await accountIdByCode("1100", tx, writeScope.companyId);
    if (!cashId || !recvId) throw new Error("Missing system account: 1001 Cash in Hand / 1100 Accounts Receivable");

    const sheetRows = await tx.insert(recoverySheets).values({
      salesmanId, date, area, city,
      targetAmount: String(target), collectedAmount: "0", promiseCount: 0, entryCount: 0,
      companyId: writeScope.companyId, branchId: writeScope.branchId, createdBy: user.id,
    }).returning();
    const sheet = sheetRows[0];

    let collected = 0, promiseCount = 0, entryCount = 0;
    const results: Array<{ partyId: number; partyName: string; amount: number; balanceBefore: number; voucherNo: string | null; promiseDate: string | null; promiseAmount: number | null }> = [];
    for (const e of entriesIn) {
      const party = pmap[Number(e.partyId)];
      const amount = round2(num(e.amount));
      const promiseDate = e.promiseDate ? String(e.promiseDate).slice(0, 10) : null;
      if (amount <= 0 && !promiseDate) continue;
      entryCount++;
      let voucherNo: string | null = null;
      let voucherDbId: number | null = null;
      if (amount > 0) {
        const vNo = await nextVoucherNo("CRV", date, tx);
        const vRows = await tx.insert(vouchers).values({
          voucherType: "CRV", voucherNo: vNo, date,
          narration: `Recovery (${[area, city].filter(Boolean).join(", ") || "visit"}) by ${salesman.name}`,
          partyId: party.id, companyId: writeScope.companyId, branchId: writeScope.branchId,
          createdBy: user.id, totalDebit: String(amount), totalCredit: String(amount),
          flow: "in", kind: "receipt", paymentMode: "cash",
        }).returning();
        await tx.insert(voucherLines).values([
          { voucherId: vRows[0].id, accountId: cashId, debit: String(amount), credit: "0", narration: "Cash received (recovery)", partyId: null },
          { voucherId: vRows[0].id, accountId: recvId, debit: "0", credit: String(amount), narration: "Receivable settled (recovery)", partyId: party.id },
        ]);
        voucherNo = vNo;
        voucherDbId = vRows[0].id;
        collected = round2(collected + amount);
      }
      let promiseAmount: number | null = null;
      let promiseId: number | null = null;
      if (promiseDate) {
        promiseAmount = e.promiseAmount !== undefined && String(e.promiseAmount) !== "" && e.promiseAmount != null
          ? round2(num(e.promiseAmount))
          : round2(Math.max(0, (outstandingMap[party.id] ?? 0) - amount));
        const prRows = await tx.insert(paymentPromises).values({
          partyId: party.id, voucherId: voucherDbId, direction: "receivable",
          promisedDate: promiseDate, amount: String(promiseAmount),
          note: e.note ? String(e.note) : `Recovery promise via ${salesman.name}`,
          companyId: writeScope.companyId, branchId: writeScope.branchId, createdBy: user.id,
        }).returning();
        promiseId = prRows[0].id;
        promiseCount++;
      }
      await tx.insert(recoveryEntries).values({
        sheetId: sheet.id, partyId: party.id,
        collectedAmount: String(amount),
        promiseDate, promiseAmount: promiseAmount != null ? String(promiseAmount) : null,
        voucherId: voucherDbId, promiseId,
      });
      results.push({ partyId: party.id, partyName: party.name, amount, balanceBefore: outstandingMap[party.id] ?? 0, voucherNo, promiseDate, promiseAmount });
    }
    await tx.update(recoverySheets).set({
      collectedAmount: String(collected), promiseCount, entryCount,
    }).where(eq(recoverySheets.id, sheet.id));
    await audit(user.id, user.username, "create", "recovery_sheets", String(sheet.id), { salesmanId, date, area, city, target, collected, promiseCount, entryCount }, tx);
    return { sheetId: sheet.id, collected, promiseCount, entryCount, results };
  }).catch((e) => ({ error: e instanceof Error ? e.message : "Save failed" } as const));

  if ("error" in result) return NextResponse.json({ error: result.error }, { status: 400 });
  return NextResponse.json({
    sheet: { id: result.sheetId, salesman: salesman.name, date, area, city, targetAmount: target, collectedAmount: result.collected, promiseCount: result.promiseCount, entryCount: result.entryCount },
    results: result.results,
  });
}

export const GET = tenantRoute(handleGET);
export const POST = tenantRoute(handlePOST);
