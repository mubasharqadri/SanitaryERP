import { NextResponse } from "next/server";
import { db } from "@/db";
import { items, stockLedger, companies } from "@/db/schema";
import { eq, ilike, or, and } from "drizzle-orm";
import {  } from "@/lib/auth";
import { enterTenant, requireTenantUser } from "@/lib/tenant";
import { ensureSeed } from "@/lib/seed";
import { num } from "@/lib/utils";
import { audit, recordRateChange, round2 } from "@/lib/posting";
import { findOrCreateLookup, lookupNameById, type LookupKey } from "@/lib/lookups";
import { scopedWhere, resolveWriteScope, type ScopedUser } from "@/lib/scope";
import { toPublicCatalogItem } from "@/lib/catalog";

export const dynamic = "force-dynamic";

export async function stockMap(scopeUser?: ScopedUser): Promise<Record<number, { stock: number; sold30: number; soldTotal: number }>> {
  const itemScope = scopeUser ? scopedWhere(scopeUser, items.companyId, items.branchId, { allowCompanyWide: true }) : undefined;
  const moveScope = scopeUser ? scopedWhere(scopeUser, stockLedger.companyId, stockLedger.branchId, { branchOperational: true }) : undefined;
  const all = await db.select().from(items).where(itemScope);
  const moves = await db.select().from(stockLedger).where(moveScope);
  const map: Record<number, { stock: number; sold30: number; soldTotal: number }> = {};
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - 30);
  for (const it of all) map[it.id] = { stock: num(it.openingStock), sold30: 0, soldTotal: 0 };
  for (const m of moves) {
    if (!m.itemId || !map[m.itemId]) continue;
    // Damaged / broken sales returns never rejoin saleable stock
    const isLossReturn = m.docType === "SRET" && (m.returnCondition === "damaged" || m.returnCondition === "broken");
    map[m.itemId].stock += isLossReturn ? 0 : num(m.qtyIn) - num(m.qtyOut);
    if (num(m.qtyOut) > 0 && (m.docType === "SINV" || m.docType === "POS" || m.docType === "SO")) {
      map[m.itemId].soldTotal += num(m.qtyOut);
      if (new Date(String(m.date)) >= cutoff) map[m.itemId].sold30 += num(m.qtyOut);
    }
  }
  return map;
}


/* Item attribute fields: [lookup key, FK id field, denormalized text field, fallback text] */
const ITEM_LOOKUPS: Array<[LookupKey, string, string, string | null]> = [
  ["brands", "brandId", "brand", null],
  ["categories", "categoryId", "category", "General"],
  ["colors", "colorId", "color", null],
  ["units", "unitId", "unit", "PCS"],
  ["sizes", "sizeId", "size", null],
  ["designs", "designId", "design", null],
];

/**
 * Resolve the six attribute fields into { fkId, text } pairs.
 *  - explicit id  -> text from the lookup table (source of truth)
 *  - text only    -> find-or-create the lookup row (legacy/import clients)
 *  - neither      -> fallback text (General/PCS) or nulls
 * In edit mode (partial=true) fields absent from the payload stay undefined
 * so PUT leaves them untouched. Clearing a field needs id: null or "".
 */
async function resolveItemLookups(p: Record<string, unknown>, companyId: number | null, partial: boolean) {
  const out: Record<string, number | string | null | undefined> = {};
  for (const [key, idKey, textKey, fallback] of ITEM_LOOKUPS) {
    const hasId = p[idKey] !== undefined;
    const hasText = p[textKey] !== undefined;
    if (partial && !hasId && !hasText) { out[idKey] = undefined; out[textKey] = undefined; continue; }
    const idNum = hasId && p[idKey] != null && p[idKey] !== "" ? Number(p[idKey]) : null;
    if (idNum) {
      const name = await lookupNameById(key, idNum);
      if (name != null) { out[idKey] = idNum; out[textKey] = name; continue; }
    }
    let text = hasText && p[textKey] != null ? String(p[textKey]).trim() : "";
    if (!text && !partial) text = fallback ?? "";
    if (!text) {
      // explicit clear (or no value at create): category/unit keep their defaults
      if (!partial && fallback) {
        const row = await findOrCreateLookup(key, fallback, companyId, true);
        out[idKey] = row?.id ?? null; out[textKey] = row?.name ?? fallback;
      } else {
        out[idKey] = null; out[textKey] = partial ? (fallback ? undefined : text || null) : null;
      }
      continue;
    }
    const row = await findOrCreateLookup(key, text, companyId, true);
    out[idKey] = row?.id ?? null; out[textKey] = row?.name ?? text;
  }
  return out;
}

export async function GET(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const gate = enterTenant(tenant);
  if (gate) return gate;
  const url = new URL(req.url);
  const publicMode = url.searchParams.get("public") === "1";
  let scopeUser: ScopedUser | undefined;
  if (!publicMode) {
    const auth = await requireTenantUser(tenant);
    if ("response" in auth) return auth.response;
    scopeUser = auth.user as ScopedUser;
  } else {
    const co = await db.select().from(companies).where(eq(companies.isDefault, true)).limit(1);
    if (co[0]) scopeUser = { id: 0, username: "storefront", fullName: "Storefront", role: "admin", companyId: co[0].id, branchId: null, allBranches: true };
  }
  await ensureSeed();
  const search = url.searchParams.get("search") ?? "";
  const category = url.searchParams.get("category") ?? "";
  const conds = [];
  const scope = scopeUser ? scopedWhere(scopeUser, items.companyId, items.branchId, { allowCompanyWide: true }) : undefined;
  if (scope) conds.push(scope);
  if (search) conds.push(or(ilike(items.name, `%${search}%`), ilike(items.code, `%${search}%`), ilike(items.brand, `%${search}%`), ilike(items.barcode, `%${search}%`))!);
  if (category) conds.push(eq(items.category, category));
  const rows = await db.select().from(items).where(conds.length ? and(...conds) : undefined).orderBy(items.name);
  const sm = await stockMap(scopeUser);
  const out = rows.map((r) => {
    const stock = {
      stock: Math.round((sm[r.id]?.stock ?? num(r.openingStock)) * 100) / 100,
      sold30: sm[r.id]?.sold30 ?? 0,
      soldTotal: sm[r.id]?.soldTotal ?? 0,
    };
    return publicMode ? toPublicCatalogItem(r, stock) : { ...r, ...stock };
  });
  const cats = [...new Set(rows.map((r) => r.category))];
  return NextResponse.json({ items: out, categories: cats });
}

export async function POST(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  const body = await req.json();
  const p = body.item ?? body;
  let writeScope;
  try { writeScope = await resolveWriteScope(user as ScopedUser, p.companyId ? Number(p.companyId) : undefined, p.branchId ? Number(p.branchId) : undefined); }
  catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : "Invalid company/branch" }, { status: 400 }); }
  const lk = await resolveItemLookups(p, writeScope.companyId, false);
  try {
    const rows = await db.insert(items).values({
      code: p.code, barcode: p.barcode || null, name: p.name, nameUrdu: p.nameUrdu || null, category: (lk.category as string) || "General",
      brand: (lk.brand as string) || null, model: p.model || null, unit: (lk.unit as string) || "PCS",
      size: (lk.size as string) || null, color: (lk.color as string) || null, design: (lk.design as string) || null,
      brandId: (lk.brandId as number | null) ?? null, categoryId: (lk.categoryId as number | null) ?? null,
      colorId: (lk.colorId as number | null) ?? null, unitId: (lk.unitId as number | null) ?? null,
      sizeId: (lk.sizeId as number | null) ?? null, designId: (lk.designId as number | null) ?? null,
      origin: p.origin || "Local", featured: !!p.featured,
      costPrice: String(p.costPrice ?? 0), salePrice: String(p.salePrice ?? 0),
      reorderLevel: String(p.reorderLevel ?? 0), openingStock: String(p.openingStock ?? 0),
      hsCode: p.hsCode || null, taxClass: p.taxClass || "standard", taxRate: String(p.taxRate ?? 18),
      pictures: p.pictures || null, documents: p.documents || null,
      companyId: writeScope.companyId, branchId: writeScope.branchId,
      warehouseId: p.warehouseId ? Number(p.warehouseId) : null, active: p.active ?? true,
    }).returning();
    await audit(user.id, user.username, "create", "items", String(rows[0].id), rows[0]);
    return NextResponse.json({ item: rows[0] });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "Insert failed";
    if (msg.includes("duplicate") || msg.includes("unique")) return NextResponse.json({ error: `Item code "${p.code}" already exists.` }, { status: 400 });
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

export async function PUT(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  const body = await req.json();
  const url = new URL(req.url);
  const id = Number(body.id ?? url.searchParams.get("id"));
  const p = body.item ?? body;
  const rowScope = scopedWhere(user as ScopedUser, items.companyId, items.branchId, { allowCompanyWide: true });
  const current = await db.select().from(items).where(and(eq(items.id, id), rowScope)).limit(1);
  if (!current[0]) return NextResponse.json({ error: "Item not found in your selected company/branch" }, { status: 404 });
  const lk = await resolveItemLookups(p, current[0].companyId, true);
  await db.update(items).set({
    code: p.code, barcode: p.barcode, name: p.name, nameUrdu: p.nameUrdu !== undefined ? (p.nameUrdu || null) : undefined, category: lk.category as string | undefined, brand: lk.brand as string | null | undefined,
    model: p.model, unit: lk.unit as string | undefined, size: lk.size as string | null | undefined, color: lk.color as string | null | undefined, design: lk.design as string | null | undefined,
    brandId: lk.brandId as number | null | undefined, categoryId: lk.categoryId as number | null | undefined,
    colorId: lk.colorId as number | null | undefined, unitId: lk.unitId as number | null | undefined,
    sizeId: lk.sizeId as number | null | undefined, designId: lk.designId as number | null | undefined,
    origin: p.origin, featured: p.featured, costPrice: p.costPrice !== undefined ? String(p.costPrice) : undefined,
    salePrice: p.salePrice !== undefined ? String(p.salePrice) : undefined,
    reorderLevel: p.reorderLevel !== undefined ? String(p.reorderLevel) : undefined,
    openingStock: p.openingStock !== undefined ? String(p.openingStock) : undefined,
    hsCode: p.hsCode, taxClass: p.taxClass, taxRate: p.taxRate !== undefined ? String(p.taxRate) : undefined,
    pictures: p.pictures, documents: p.documents,
    warehouseId: p.warehouseId === null || p.warehouseId === "" ? null : (p.warehouseId ? Number(p.warehouseId) : undefined),
    active: p.active, updatedAt: new Date(),
  }).where(and(eq(items.id, id), rowScope));
  // Rate edits through the item form are audited in the rate history too
  if (p.costPrice !== undefined && round2(num(p.costPrice)) !== round2(num(current[0].costPrice))) {
    await recordRateChange(db, { itemId: id, companyId: current[0].companyId, branchId: current[0].branchId, field: "cost_price", oldRate: num(current[0].costPrice), newRate: num(p.costPrice), source: "item-edit", createdBy: user.id, createdByName: user.username });
  }
  if (p.salePrice !== undefined && round2(num(p.salePrice)) !== round2(num(current[0].salePrice))) {
    await recordRateChange(db, { itemId: id, companyId: current[0].companyId, branchId: current[0].branchId, field: "sale_price", oldRate: num(current[0].salePrice), newRate: num(p.salePrice), source: "item-edit", createdBy: user.id, createdByName: user.username });
  }
  await audit(user.id, user.username, "update", "items", String(id), p);
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  const url = new URL(req.url);
  const id = Number(url.searchParams.get("id"));
  const rowScope = scopedWhere(user as ScopedUser, items.companyId, items.branchId, { allowCompanyWide: true });
  try {
    await db.delete(items).where(and(eq(items.id, id), rowScope));
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "";
    if (msg.includes("restrict") || msg.includes("stock_ledger") || msg.includes("violates")) {
      return NextResponse.json({ error: "Cannot delete: this item has stock movement history. Mark it Inactive instead." }, { status: 400 });
    }
    return NextResponse.json({ error: msg || "Delete failed" }, { status: 400 });
  }
  await audit(user.id, user.username, "delete", "items", String(id), {});
  return NextResponse.json({ ok: true });
}
