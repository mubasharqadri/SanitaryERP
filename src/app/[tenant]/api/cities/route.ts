import { tenantRoute } from "@/lib/tenant";
import { permitted, forbidden } from "@/lib/authorization";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { cities, areas } from "@/db/schema";
import { eq, and, asc } from "drizzle-orm";
import { requireTenantUser } from "@/lib/tenant";
import { ensureSeed } from "@/lib/seed";
import { audit } from "@/lib/posting";
import { scopedWhere, resolveWriteScope, type ScopedUser } from "@/lib/scope";

export const dynamic = "force-dynamic";

async function handleGET(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  await ensureSeed();
  const url = new URL(req.url);
  const su = user as ScopedUser;
  const cityScope = scopedWhere(su, cities.companyId, cities.branchId, { allowCompanyWide: true });
  const areaScope = scopedWhere(su, areas.companyId, areas.branchId, { allowCompanyWide: true });
  const cityId = url.searchParams.get("cityId");
  if (cityId) {
    const rows = await db.select().from(areas)
      .where(and(areaScope, eq(areas.cityId, Number(cityId))))
      .orderBy(asc(areas.name)).limit(1000);
    return NextResponse.json({ areas: rows });
  }
  const cityRows = await db.select().from(cities).where(cityScope).orderBy(asc(cities.name)).limit(1000);
  const areaRows = await db.select({ cityId: areas.cityId }).from(areas).where(areaScope);
  const counts: Record<number, number> = {};
  for (const a of areaRows) counts[a.cityId] = (counts[a.cityId] ?? 0) + 1;
  return NextResponse.json({ cities: cityRows.map((c) => ({ ...c, areaCount: counts[c.id] ?? 0 })) });
}

async function handlePOST(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  if (!(await permitted(user, "cities", "create"))) return forbidden();
  await ensureSeed();
  const body = await req.json().catch(() => ({}));
  const kind = String(body.kind || "city");
  let writeScope;
  try { writeScope = await resolveWriteScope(user as ScopedUser); }
  catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : "Invalid company/branch" }, { status: 400 }); }
  try {
    if (kind === "area") {
      const cityId = Number(body.cityId);
      const name = String(body.name || "").trim();
      if (!cityId || !name) return NextResponse.json({ error: "City and area name are required" }, { status: 400 });
      const cityScope = scopedWhere(user as ScopedUser, cities.companyId, cities.branchId, { allowCompanyWide: true });
      const parent = await db.select({ id: cities.id }).from(cities).where(and(eq(cities.id, cityId), cityScope)).limit(1);
      if (!parent[0]) return NextResponse.json({ error: "City not found in your company" }, { status: 404 });
      const rows = await db.insert(areas).values({ cityId, name, companyId: writeScope.companyId, branchId: null }).returning();
      await audit(user.id, user.username, "create", "areas", String(rows[0].id), rows[0]);
      return NextResponse.json({ area: rows[0] });
    }
    const name = String(body.name || "").trim();
    if (!name) return NextResponse.json({ error: "City name is required" }, { status: 400 });
    const rows = await db.insert(cities).values({
      name, province: body.province ? String(body.province) : null,
      companyId: writeScope.companyId, branchId: null,
    }).returning();
    await audit(user.id, user.username, "create", "cities", String(rows[0].id), rows[0]);
    return NextResponse.json({ city: rows[0] });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Save failed";
    if (/duplicate|unique/i.test(msg)) return NextResponse.json({ error: "یہ نام پہلے سے موجود ہے" }, { status: 400 });
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

async function handlePUT(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  if (!(await permitted(user, "cities", "edit"))) return forbidden();
  const body = await req.json().catch(() => ({}));
  const kind = String(body.kind || "city");
  const id = Number(body.id);
  const su = user as ScopedUser;
  if (kind === "area") {
    const scope = scopedWhere(su, areas.companyId, areas.branchId, { allowCompanyWide: true });
    const rows = await db.update(areas).set({
      name: body.name ? String(body.name) : undefined,
      active: body.active !== undefined ? !!body.active : undefined,
      updatedAt: new Date(),
    }).where(and(eq(areas.id, id), scope)).returning();
    if (!rows[0]) return NextResponse.json({ error: "Area not found" }, { status: 404 });
    await audit(user.id, user.username, "update", "areas", String(id), body);
    return NextResponse.json({ area: rows[0] });
  }
  const scope = scopedWhere(su, cities.companyId, cities.branchId, { allowCompanyWide: true });
  const rows = await db.update(cities).set({
    name: body.name ? String(body.name) : undefined,
    province: body.province !== undefined ? (body.province ? String(body.province) : null) : undefined,
    active: body.active !== undefined ? !!body.active : undefined,
    updatedAt: new Date(),
  }).where(and(eq(cities.id, id), scope)).returning();
  if (!rows[0]) return NextResponse.json({ error: "City not found" }, { status: 404 });
  await audit(user.id, user.username, "update", "cities", String(id), body);
  return NextResponse.json({ city: rows[0] });
}

async function handleDELETE(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  if (!(await permitted(user, "cities", "del"))) return forbidden();
  const url = new URL(req.url);
  let kind = url.searchParams.get("kind") ?? "city";
  let id = Number(url.searchParams.get("id"));
  if (!id) {
    const body = (await req.json().catch(() => ({}))) as { kind?: string; id?: number };
    kind = String(body.kind ?? kind);
    id = Number(body.id ?? 0);
  }
  const su = user as ScopedUser;
  if (kind === "area") {
    const scope = scopedWhere(su, areas.companyId, areas.branchId, { allowCompanyWide: true });
    const rows = await db.delete(areas).where(and(eq(areas.id, id), scope)).returning();
    if (!rows[0]) return NextResponse.json({ error: "Area not found" }, { status: 404 });
    await audit(user.id, user.username, "delete", "areas", String(id), {});
    return NextResponse.json({ ok: true });
  }
  const scope = scopedWhere(su, cities.companyId, cities.branchId, { allowCompanyWide: true });
  const rows = await db.delete(cities).where(and(eq(cities.id, id), scope)).returning();
  if (!rows[0]) return NextResponse.json({ error: "City not found" }, { status: 404 });
  await audit(user.id, user.username, "delete", "cities", String(id), {});
  return NextResponse.json({ ok: true });
}

export const GET = tenantRoute(handleGET);
export const POST = tenantRoute(handlePOST);
export const PUT = tenantRoute(handlePUT);
export const DELETE = tenantRoute(handleDELETE);
