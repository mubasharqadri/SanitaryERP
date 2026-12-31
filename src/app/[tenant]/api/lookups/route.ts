import { tenantRoute } from "@/lib/tenant";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { items } from "@/db/schema";
import { and, eq, sql } from "drizzle-orm";
import { LOOKUPS, LOOKUP_TYPES, isLookupKey, findOrCreateLookup, type LookupKey } from "@/lib/lookups";
import { getSessionUser, can } from "@/lib/auth";
import { requireTenantUser } from "@/lib/tenant";
import { ensureSeed } from "@/lib/seed";
import { audit } from "@/lib/posting";
import { scopedWhere, resolveWriteScope, type ScopedUser } from "@/lib/scope";

/* Company-wide master lists for item attributes (brand/category/color/unit/
   size/design). Items store the FK plus a denormalized text copy; these
   endpoints own the FK side, the items API keeps both in sync. */

/**
 * One-time backfill: turn the free-text values already sitting on items
 * into lookup rows and link the FKs. Runs lazily per company when the
 * table is empty or items still carry unlinked text values.
 */
async function seedLookup(key: LookupKey, companyId: number | null) {
  const def = LOOKUPS[key];
  const companyCond = companyId == null ? sql`${items.companyId} is null` : eq(items.companyId, companyId);
  const existing = await db.select({ id: def.table.id }).from(def.table)
    .where(companyId == null ? sql`${def.table.companyId} is null` : eq(def.table.companyId, companyId)).limit(1);
  const companyItems = await db.select({
    id: items.id,
    brand: items.brand, brandId: items.brandId,
    category: items.category, categoryId: items.categoryId,
    color: items.color, colorId: items.colorId,
    unit: items.unit, unitId: items.unitId,
    size: items.size, sizeId: items.sizeId,
    design: items.design, designId: items.designId,
  }).from(items).where(companyCond);
  const textOf = (it: (typeof companyItems)[number]) => String(it[def.textKey] ?? "").trim();
  const fkOf = (it: (typeof companyItems)[number]) => it[def.fkKey] as number | null;
  const pending = companyItems.some((it) => !fkOf(it) && textOf(it));
  if (existing[0] && !pending) return;

  const names = [...new Set(companyItems.map(textOf).filter(Boolean))];
  for (const name of names) await findOrCreateLookup(key, name, companyId, true);

  const all = await db.select().from(def.table)
    .where(companyId == null ? sql`${def.table.companyId} is null` : eq(def.table.companyId, companyId));
  const byName = new Map(all.map((r) => [r.name, r.id]));
  for (const it of companyItems) {
    if (fkOf(it)) continue;
    const id = byName.get(textOf(it));
    if (id) await db.update(items).set({ [def.fkKey]: id } as never).where(eq(items.id, it.id));
  }
}

async function rowsWithCounts(key: LookupKey, su: ScopedUser) {
  const def = LOOKUPS[key];
  const scope = scopedWhere(su, def.table.companyId, def.table.branchId, { allowCompanyWide: true });
  const rows = await db.select().from(def.table).where(scope).orderBy(def.table.sortOrder, def.table.name).limit(2000);
  const fkRows = await db.select({
    brandId: items.brandId, categoryId: items.categoryId, colorId: items.colorId,
    unitId: items.unitId, sizeId: items.sizeId, designId: items.designId,
  }).from(items);
  const cmap = new Map<number, number>();
  for (const r of fkRows) {
    const fk = r[def.fkKey] as number | null;
    if (fk != null) cmap.set(fk, (cmap.get(fk) ?? 0) + 1);
  }
  return rows.map((r) => ({ ...r, itemCount: cmap.get(r.id) ?? 0 }));
}

async function handleGET(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  await ensureSeed();
  const url = new URL(req.url);
  const su = user as ScopedUser;
  const type = url.searchParams.get("type") ?? "all";

  try {
    if (type === "all") {
      const out: Record<string, unknown> = {};
      for (const k of LOOKUP_TYPES) {
        await seedLookup(k, su.companyId ?? null);
        out[k] = await rowsWithCounts(k, su);
      }
      return NextResponse.json(out);
    }
    if (!isLookupKey(type)) return NextResponse.json({ error: "Unknown lookup type" }, { status: 400 });
    await seedLookup(type, su.companyId ?? null);
    return NextResponse.json({ rows: await rowsWithCounts(type, su) });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Load failed" }, { status: 500 });
  }
}

async function requireItemEditor(user: Awaited<ReturnType<typeof getSessionUser>>) {
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!(await can(user, "items", "edit"))) {
    return NextResponse.json({ error: "Lookup changes need the Items (Edit) right. Ask the admin to grant it (Settings → Permissions)." }, { status: 403 });
  }
  return null;
}

async function handlePOST(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  const denied = await requireItemEditor(user);
  if (denied) return denied;
  await ensureSeed();
  const body = await req.json().catch(() => ({}));
  const key = String(body.type || "");
  if (!isLookupKey(key)) return NextResponse.json({ error: "Unknown lookup type" }, { status: 400 });
  const def = LOOKUPS[key];
  const name = String(body.name || "").trim();
  if (!name) return NextResponse.json({ error: "Name is required" }, { status: 400 });
  let writeScope;
  try { writeScope = await resolveWriteScope(user as ScopedUser); }
  catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : "Invalid company/branch" }, { status: 400 }); }
  try {
    const rows = await db.insert(def.table).values({
      name, nameUrdu: body.nameUrdu ? String(body.nameUrdu) : null,
      sortOrder: body.sortOrder ? Number(body.sortOrder) : 0,
      companyId: writeScope.companyId, branchId: null,
    }).returning();
    await audit(user!.id, user!.username, "create", key, String(rows[0].id), rows[0]);
    return NextResponse.json({ row: rows[0] });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Save failed";
    if (/duplicate|unique/i.test(msg)) return NextResponse.json({ error: "یہ نام پہلے سے موجود ہے (already exists)" }, { status: 400 });
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

async function handlePUT(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  const denied = await requireItemEditor(user);
  if (denied) return denied;
  const body = await req.json().catch(() => ({}));
  const key = String(body.type || "");
  if (!isLookupKey(key)) return NextResponse.json({ error: "Unknown lookup type" }, { status: 400 });
  const def = LOOKUPS[key];
  const id = Number(body.id);
  if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
  const su = user as ScopedUser;
  const scope = scopedWhere(su, def.table.companyId, def.table.branchId, { allowCompanyWide: true });
  const cur = await db.select().from(def.table).where(and(eq(def.table.id, id), scope)).limit(1);
  if (!cur[0]) return NextResponse.json({ error: "Not found in your company" }, { status: 404 });
  const name = body.name ? String(body.name).trim() : cur[0].name;
  if (!name) return NextResponse.json({ error: "Name is required" }, { status: 400 });
  try {
    await db.transaction(async (tx) => {
      await tx.update(def.table).set({
        name,
        nameUrdu: body.nameUrdu !== undefined ? (body.nameUrdu ? String(body.nameUrdu) : null) : undefined,
        active: body.active !== undefined ? !!body.active : undefined,
        sortOrder: body.sortOrder !== undefined ? Number(body.sortOrder) : undefined,
        updatedAt: new Date(),
      }).where(eq(def.table.id, id));
      // Keep the denormalized text on items in sync with a rename
      if (name !== cur[0].name) {
        await tx.update(items).set({ [def.textKey]: name } as never).where(eq(def.fkCol, id));
      }
      await audit(user!.id, user!.username, "update", key, String(id), { name }, tx);
    });
    return NextResponse.json({ ok: true });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Save failed";
    if (/duplicate|unique/i.test(msg)) return NextResponse.json({ error: "یہ نام پہلے سے موجود ہے (already exists)" }, { status: 400 });
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

async function handleDELETE(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  const denied = await requireItemEditor(user);
  if (denied) return denied;
  const url = new URL(req.url);
  const body = await req.json().catch(() => ({}));
  const key = String(body.type || url.searchParams.get("type") || "");
  if (!isLookupKey(key)) return NextResponse.json({ error: "Unknown lookup type" }, { status: 400 });
  const def = LOOKUPS[key];
  const id = Number(body.id || url.searchParams.get("id"));
  if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
  const su = user as ScopedUser;
  const scope = scopedWhere(su, def.table.companyId, def.table.branchId, { allowCompanyWide: true });
  try {
    const rows = await db.delete(def.table).where(and(eq(def.table.id, id), scope)).returning();
    if (!rows[0]) return NextResponse.json({ error: "Not found in your company" }, { status: 404 });
    await audit(user!.id, user!.username, "delete", key, String(id), {});
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Delete failed" }, { status: 400 });
  }
}

export const GET = tenantRoute(handleGET);
export const POST = tenantRoute(handlePOST);
export const PUT = tenantRoute(handlePUT);
export const DELETE = tenantRoute(handleDELETE);
