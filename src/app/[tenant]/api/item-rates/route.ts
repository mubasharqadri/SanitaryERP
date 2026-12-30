import { tenantRoute } from "@/lib/tenant";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { items, itemRateHistory } from "@/db/schema";
import { and, desc, eq, gte, ilike, or, sql } from "drizzle-orm";
import { getSessionUser, can } from "@/lib/auth";
import { requireTenantUser } from "@/lib/tenant";
import { ensureSeed } from "@/lib/seed";
import { audit, recordRateChange, round2 } from "@/lib/posting";
import { num } from "@/lib/utils";
import { scopedWhere, type ScopedUser } from "@/lib/scope";
import { stockMap } from "@/app/[tenant]/api/items/route";

/* Rate Revision backend: filtered item list with editable sale/purchase
   rates, manual + bulk updates, and a complete change history.
   Invariant: sale rate is never allowed below purchase (cost) rate. */

export const dynamic = "force-dynamic";

type Filter = {
  search?: string; brandId?: number; categoryId?: number; colorId?: number;
  unitId?: number; sizeId?: number; designId?: number; taxClass?: string;
  reorderMin?: number; activeOnly?: boolean;
};

function filterFromParams(sp: URLSearchParams): Filter {
  const n = (k: string) => (sp.get(k) ? Number(sp.get(k)) : undefined);
  return {
    search: sp.get("search") || undefined,
    brandId: n("brandId"), categoryId: n("categoryId"), colorId: n("colorId"),
    unitId: n("unitId"), sizeId: n("sizeId"), designId: n("designId"),
    taxClass: sp.get("taxClass") || undefined,
    reorderMin: n("reorderMin"),
    activeOnly: sp.get("active") !== "0",
  };
}

function filterFromBody(b: Record<string, unknown>): Filter {
  const n = (k: string) => (b[k] != null && b[k] !== "" ? Number(b[k]) : undefined);
  return {
    search: b.search ? String(b.search) : undefined,
    brandId: n("brandId"), categoryId: n("categoryId"), colorId: n("colorId"),
    unitId: n("unitId"), sizeId: n("sizeId"), designId: n("designId"),
    taxClass: b.taxClass ? String(b.taxClass) : undefined,
    reorderMin: n("reorderMin"),
    activeOnly: b.active !== "0" && b.active !== 0 && b.active !== false,
  };
}

function buildConds(su: ScopedUser, f: Filter) {
  const conds = [];
  const scope = scopedWhere(su, items.companyId, items.branchId, { allowCompanyWide: true });
  if (scope) conds.push(scope);
  if (f.activeOnly) conds.push(eq(items.active, true));
  if (f.brandId) conds.push(eq(items.brandId, f.brandId));
  if (f.categoryId) conds.push(eq(items.categoryId, f.categoryId));
  if (f.colorId) conds.push(eq(items.colorId, f.colorId));
  if (f.unitId) conds.push(eq(items.unitId, f.unitId));
  if (f.sizeId) conds.push(eq(items.sizeId, f.sizeId));
  if (f.designId) conds.push(eq(items.designId, f.designId));
  if (f.taxClass) conds.push(eq(items.taxClass, f.taxClass));
  if (f.reorderMin != null) conds.push(gte(items.reorderLevel, String(f.reorderMin)));
  if (f.search) {
    const like = `%${f.search}%`;
    conds.push(or(ilike(items.name, like), ilike(items.code, like), ilike(items.brand, like), ilike(items.barcode, like))!);
  }
  return conds;
}

async function handleGET(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  await ensureSeed();
  const url = new URL(req.url);
  const su = user as ScopedUser;

  const historyId = url.searchParams.get("history");
  if (historyId) {
    const scope = scopedWhere(su, items.companyId, items.branchId, { allowCompanyWide: true });
    const itemRows = await db.select({ id: items.id, code: items.code, name: items.name })
      .from(items).where(and(eq(items.id, Number(historyId)), scope)).limit(1);
    if (!itemRows[0]) return NextResponse.json({ error: "Item not found" }, { status: 404 });
    const rows = await db.select().from(itemRateHistory)
      .where(eq(itemRateHistory.itemId, Number(historyId)))
      .orderBy(desc(itemRateHistory.createdAt), desc(itemRateHistory.id)).limit(300);
    return NextResponse.json({
      item: itemRows[0],
      history: rows.map((r) => ({ ...r, oldRate: num(r.oldRate), newRate: num(r.newRate), createdAt: String(r.createdAt) })),
    });
  }

  const f = filterFromParams(url.searchParams);
  const conds = buildConds(su, f);
  const rows = await db.select().from(items).where(conds.length ? and(...conds) : undefined).orderBy(items.name).limit(5000);
  const sm = await stockMap(su);
  return NextResponse.json({
    items: rows.map((r) => ({
      ...r,
      costPrice: num(r.costPrice), salePrice: num(r.salePrice), reorderLevel: num(r.reorderLevel),
      stock: Math.round((sm[r.id]?.stock ?? num(r.openingStock)) * 100) / 100,
    })),
  });
}

async function requireEditor(user: Awaited<ReturnType<typeof getSessionUser>>) {
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!(await can(user, "items", "edit"))) {
    return NextResponse.json({ error: "Rate changes need the Items (Edit) right. Ask the admin to grant it (Settings → Permissions)." }, { status: 403 });
  }
  return null;
}

async function handlePOST(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  const denied = await requireEditor(user);
  if (denied) return denied;
  await ensureSeed();
  const body = await req.json().catch(() => ({}));
  const su = user as ScopedUser;
  const action = String(body.action || "");

  try {
    if (action === "update") {
      const updates = (body.updates ?? []) as Array<{ id: number; salePrice?: number; costPrice?: number }>;
      if (!updates.length) return NextResponse.json({ error: "No rate changes supplied" }, { status: 400 });
      const scope = scopedWhere(su, items.companyId, items.branchId, { allowCompanyWide: true });
      const prepared: Array<{ row: typeof items.$inferSelect; newSale: number; newCost: number }> = [];
      for (const u of updates) {
        const rows = await db.select().from(items).where(and(eq(items.id, Number(u.id)), scope)).limit(1);
        if (!rows[0]) return NextResponse.json({ error: `Item #${u.id} not found in your company` }, { status: 404 });
        const cur = rows[0];
        const newSale = u.salePrice !== undefined ? round2(num(u.salePrice)) : round2(num(cur.salePrice));
        const newCost = u.costPrice !== undefined ? round2(num(u.costPrice)) : round2(num(cur.costPrice));
        if (newSale < 0 || newCost < 0) return NextResponse.json({ error: `${cur.code}: rates cannot be negative` }, { status: 400 });
        if (newSale < newCost - 0.005) {
          return NextResponse.json({ error: `${cur.code} — ${cur.name}: Sale rate (Rs ${newSale}) خرچ/purchase rate (Rs ${newCost}) سے کم نہیں ہو سکتی۔` }, { status: 400 });
        }
        prepared.push({ row: cur, newSale, newCost });
      }
      let changed = 0;
      await db.transaction(async (tx) => {
        for (const p of prepared) {
          const oldSale = round2(num(p.row.salePrice)), oldCost = round2(num(p.row.costPrice));
          if (p.newSale !== oldSale || p.newCost !== oldCost) {
            await tx.update(items).set({ salePrice: String(p.newSale), costPrice: String(p.newCost), updatedAt: new Date() }).where(eq(items.id, p.row.id));
            changed++;
            if (p.newSale !== oldSale) await recordRateChange(tx, { itemId: p.row.id, companyId: p.row.companyId, branchId: p.row.branchId, field: "sale_price", oldRate: oldSale, newRate: p.newSale, source: "manual", createdBy: user!.id, createdByName: user!.username });
            if (p.newCost !== oldCost) await recordRateChange(tx, { itemId: p.row.id, companyId: p.row.companyId, branchId: p.row.branchId, field: "cost_price", oldRate: oldCost, newRate: p.newCost, source: "manual", createdBy: user!.id, createdByName: user!.username });
          }
        }
        await audit(user!.id, user!.username, "rate-update", "items", "bulk", { count: changed }, tx);
      });
      return NextResponse.json({ ok: true, changed });
    }

    if (action === "bulk") {
      const targets: string[] = Array.isArray(body.targets) ? body.targets : [];
      const doSale = targets.includes("sale");
      const doCost = targets.includes("cost");
      if (!doSale && !doCost) return NextResponse.json({ error: "Select at least one rate to change (Sale / Purchase)" }, { status: 400 });
      const mode = String(body.mode || "");
      const value = num(body.value);
      if (mode !== "percent" && mode !== "fixed") return NextResponse.json({ error: "Mode must be percent or fixed" }, { status: 400 });
      if (!Number.isFinite(value) || value === 0) return NextResponse.json({ error: "Enter a non-zero increase/decrease value" }, { status: 400 });
      if (mode === "percent" && value <= -100) return NextResponse.json({ error: "Percentage decrease must be above -100%" }, { status: 400 });

      const f = filterFromBody((body.filter ?? {}) as Record<string, unknown>);
      const conds = buildConds(su, f);
      const matched = await db.select().from(items).where(conds.length ? and(...conds) : undefined).orderBy(items.id).limit(20000);
      if (!matched.length) return NextResponse.json({ error: "No items match the selected filters" }, { status: 400 });

      const applyVal = (old: number) => round2(Math.max(0, mode === "percent" ? old * (1 + value / 100) : old + value));
      let updated = 0, adjusted = 0;
      await db.transaction(async (tx) => {
        for (const cur of matched) {
          const oldSale = round2(num(cur.salePrice)), oldCost = round2(num(cur.costPrice));
          let newSale = doSale ? applyVal(oldSale) : oldSale;
          let newCost = doCost ? applyVal(oldCost) : oldCost;
          // invariant: sale >= cost
          if (newSale < newCost) { newSale = newCost; adjusted++; }
          if (newSale === oldSale && newCost === oldCost) continue;
          await tx.update(items).set({ salePrice: String(newSale), costPrice: String(newCost), updatedAt: new Date() }).where(eq(items.id, cur.id));
          updated++;
          if (newSale !== oldSale) await recordRateChange(tx, { itemId: cur.id, companyId: cur.companyId, branchId: cur.branchId, field: "sale_price", oldRate: oldSale, newRate: newSale, source: "bulk", createdBy: user!.id, createdByName: user!.username });
          if (newCost !== oldCost) await recordRateChange(tx, { itemId: cur.id, companyId: cur.companyId, branchId: cur.branchId, field: "cost_price", oldRate: oldCost, newRate: newCost, source: "bulk", createdBy: user!.id, createdByName: user!.username });
        }
        await audit(user!.id, user!.username, "rate-bulk", "items", "bulk", { updated, adjusted, mode, value, targets }, tx);
      });
      return NextResponse.json({ ok: true, matched: matched.length, updated, adjusted });
    }

    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Rate update failed" }, { status: 400 });
  }
}

export const GET = tenantRoute(handleGET);
export const POST = tenantRoute(handlePOST);
