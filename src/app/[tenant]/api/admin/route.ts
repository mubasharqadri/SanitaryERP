import { tenantRoute } from "@/lib/tenant";
import { permitted, forbidden } from "@/lib/authorization";
import { NextResponse } from "next/server";
import { db, type DbExecutor } from "@/db";
import { users, permissions, salesmen, letterheads, companies, currencies, warehouses, branches, auditLog, incentives, documents, vouchers, stockLedger, authSessions } from "@/db/schema";
import { eq, desc, sql, and } from "drizzle-orm";
import { hashPassword, newPasswordIsValid, MENU_KEYS } from "@/lib/auth";
import { requireTenantUser } from "@/lib/tenant";
import { ensureSeed, provisionCompanyChart } from "@/lib/seed";
import { audit } from "@/lib/posting";
import { resolveWriteScope, scopedWhere, type ScopedUser } from "@/lib/scope";

export const dynamic = "force-dynamic";

const USER_ROLES = new Set(["admin","manager","cashier","user"]);
const positiveId = (value: unknown) => { const n = Number(value); return Number.isSafeInteger(n) && n>0?n:null; };

async function checkUserScope(role:string,companyId:number|null,branchId:number|null,executor:DbExecutor=db):Promise<string|null>{
  if (!USER_ROLES.has(role)) return "Invalid user role.";
  if (role!=="admin" && (!companyId || !branchId)) return "Assign staff to an active company and branch.";
  if (companyId && !(await executor.select({id:companies.id}).from(companies).where(eq(companies.id,companyId)).limit(1))[0]) return "Selected company not found.";
  if (branchId && (!companyId || !(await executor.select({id:branches.id}).from(branches).where(and(eq(branches.id,branchId),eq(branches.companyId,companyId),eq(branches.active,true))).limit(1))[0])) return "Branch must be active and belong to that company.";
  return null;
}

function userInputTextValid(value:unknown,max:number){return typeof value==="string"&&value.trim().length>0&&value.length<=max;}


async function handleGET(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  await ensureSeed();
  const url = new URL(req.url);
  const entity = url.searchParams.get("entity") ?? "users";
  const scopeUser = user as ScopedUser;
  if (entity === "users") {
    if (user.role !== "admin") return NextResponse.json({ error: "Admin only" }, { status: 403 });
    const rows = await db.select({ id: users.id, username: users.username, fullName: users.fullName, role: users.role, companyId: users.companyId, branchId: users.branchId, picture: users.picture, active: users.active, createdAt: users.createdAt }).from(users);
    return NextResponse.json({ rows, menuKeys: [...MENU_KEYS] });
  }
  if (entity === "permissions") {
    if (user.role !== "admin") return NextResponse.json({ error: "Admin only" }, { status: 403 });
    const uid = url.searchParams.get("userId");
    const rows = await db.select().from(permissions).where(uid ? eq(permissions.userId, Number(uid)) : undefined);
    return NextResponse.json({ rows, menuKeys: [...MENU_KEYS] });
  }
  if (entity === "branches") {
    if (user.role !== "admin") return NextResponse.json({ error: "Admin only" }, { status: 403 });
    const cid = url.searchParams.get("companyId");
    const rows = await db.select().from(branches).where(cid ? eq(branches.companyId, Number(cid)) : undefined).orderBy(branches.companyId, branches.isHeadOffice, branches.name);
    const cos = await db.select({ id: companies.id, name: companies.name }).from(companies);
    return NextResponse.json({ rows: rows.map((b) => ({ ...b, companyName: cos.find((c) => c.id === b.companyId)?.name ?? "Unknown company" })) });
  }
  if (entity === "salesmen") {
    const w = scopedWhere(scopeUser, salesmen.companyId, salesmen.branchId, { allowCompanyWide: true });
    return NextResponse.json({ rows: await db.select().from(salesmen).where(w).orderBy(salesmen.name) });
  }
  if (entity === "letterheads") {
    const w = scopedWhere(scopeUser, letterheads.companyId, letterheads.branchId, { allowCompanyWide: true });
    const rows = await db.select().from(letterheads).where(w).orderBy(desc(letterheads.isDefault), letterheads.name);
    return NextResponse.json({ rows });
  }
  if (entity === "companies") {
    const rows = user.role === "admin"
      ? await db.select().from(companies)
      : await db.select().from(companies).where(eq(companies.id, Number(user.companyId)));
    return NextResponse.json({ rows });
  }
  if (entity === "currencies") return NextResponse.json({ rows: await db.select().from(currencies) });
  if (entity === "warehouses") {
    const w = scopedWhere(scopeUser, warehouses.companyId, warehouses.branchId, { branchOperational: true });
    return NextResponse.json({ rows: await db.select().from(warehouses).where(w) });
  }
  if (entity === "incentives") {
    if (!(await permitted(user, "commission"))) return forbidden();
    const w = scopedWhere(scopeUser, incentives.companyId, incentives.branchId, { branchOperational: true });
    return NextResponse.json({ rows: await db.select().from(incentives).where(w).orderBy(desc(incentives.date)).limit(200) });
  }
  if (entity === "audit") {
    if (!(await permitted(user, "audit_log"))) return forbidden();
    const w = scopedWhere(scopeUser, auditLog.companyId, auditLog.branchId, { branchOperational: true });
    const rows = await db.select().from(auditLog).where(w).orderBy(desc(auditLog.id)).limit(300);
    return NextResponse.json({ rows });
  }
  return NextResponse.json({ error: "Unknown entity" }, { status: 400 });
}

async function handlePOST(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  if (user.role !== "admin") return NextResponse.json({ error: "Admin only" }, { status: 403 });
  const body = await req.json();
  const entity = body.entity as string;
  const d = body.data ?? {};
  if (entity === "users") {
    if (!newPasswordIsValid(d.password)) return NextResponse.json({error:"Choose a password of at least 12 characters (maximum 1024 UTF-8 bytes)."}, {status:400});
    if (!userInputTextValid(d.username,60) || (d.fullName && !userInputTextValid(d.fullName,120))) return NextResponse.json({error:"Enter a valid username and full name."},{status:400});
    if (d.active!==undefined && typeof d.active!=="boolean") return NextResponse.json({error:"Invalid user status."},{status:400});
    const role=d.role??"user", companyId=positiveId(d.companyId), branchId=positiveId(d.branchId);
    if ((d.companyId!=null&&d.companyId!==""&&!companyId)||(d.branchId!=null&&d.branchId!==""&&!branchId)) return NextResponse.json({error:"Invalid company or branch."},{status:400});
    const scopeError=await checkUserScope(role,companyId,branchId);
    if(scopeError)return NextResponse.json({error:scopeError},{status:400});
    try {
      const rows = await db.insert(users).values({
        username: d.username.trim(), passwordHash: hashPassword(d.password),
        fullName: d.fullName?.trim() || d.username.trim(), role,
        companyId, branchId, active: d.active ?? true,
      }).returning();
      await audit(user.id, user.username, "create", "users", String(rows[0].id), { username: d.username });
      return NextResponse.json({ row: { ...rows[0], passwordHash: undefined } });
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "";
      if (msg.includes("duplicate") || msg.includes("unique")) return NextResponse.json({ error: "Username already exists" }, { status: 400 });
      throw e;
    }
  }
  if (entity === "permissions") {
    const { userId, menuKey, ...rights } = d;
    const existing = await db.select().from(permissions).where(eq(permissions.userId, Number(userId)));
    const found = existing.find((r) => r.menuKey === menuKey);
    const vals = {
      canView: !!rights.canView, canCreate: !!rights.canCreate, canEdit: !!rights.canEdit,
      canDelete: !!rights.canDelete, canPrint: !!rights.canPrint, canExport: !!rights.canExport,
      canUpload: !!rights.canUpload, canDownload: !!rights.canDownload,
    };
    if (found) await db.update(permissions).set(vals).where(eq(permissions.id, found.id));
    else await db.insert(permissions).values({ userId: Number(userId), menuKey, ...vals });
    return NextResponse.json({ ok: true });
  }
  if (entity === "branches") {
    const companyId = Number(d.companyId);
    if (!Number.isInteger(companyId) || !d.code?.trim() || !d.name?.trim()) return NextResponse.json({ error: "Company, branch code and branch name are required." }, { status: 400 });
    const co = await db.select({ id: companies.id }).from(companies).where(eq(companies.id, companyId)).limit(1);
    if (!co[0]) return NextResponse.json({ error: "Selected company was not found." }, { status: 400 });
    try {
      if (d.isHeadOffice) await db.update(branches).set({ isHeadOffice: false }).where(eq(branches.companyId, companyId));
      const rows = await db.insert(branches).values({ companyId, code: d.code.trim().toUpperCase(), name: d.name.trim(), address: d.address || null, phone: d.phone || null, isHeadOffice: !!d.isHeadOffice, active: d.active ?? true }).returning();
      await audit(user.id, user.username, "create", "branches", String(rows[0].id), rows[0]);
      return NextResponse.json({ row: rows[0] });
    } catch (e) {
      const m = e instanceof Error ? e.message : "";
      if (m.includes("unique") || m.includes("duplicate")) return NextResponse.json({ error: "That branch code already exists in this company." }, { status: 400 });
      return NextResponse.json({ error: m || "Could not create branch." }, { status: 400 });
    }
  }
  if (entity === "salesmen") {
    const rows = await db.insert(salesmen).values({ name: d.name, phone: d.phone || null, area: d.area || null, commissionRate: String(d.commissionRate ?? 0), joiningDate: d.joiningDate || null, leftDate: d.leftDate || null, leftReason: d.leftReason || null, active: d.active ?? true, pictures: d.pictures || null, documents: d.documents || null, companyId: (user as unknown as { companyId?: number | null }).companyId ?? null, branchId: (user as unknown as { branchId?: number | null }).branchId ?? null }).returning();
    await audit(user.id, user.username, "create", "salesmen", String(rows[0].id), rows[0]);
    return NextResponse.json({ row: rows[0] });
  }
  if (entity === "letterheads") {
    if (d.isDefault) await db.update(letterheads).set({ isDefault: false });
    const rows = await db.insert(letterheads).values({ companyId: d.companyId ? Number(d.companyId) : null, name: d.name, headerText: d.headerText || null, footerText: d.footerText || null, headerImage: d.headerImage || null, footerImage: d.footerImage || null, isDefault: !!d.isDefault }).returning();
    return NextResponse.json({ row: rows[0] });
  }
  if (entity === "companies") {
    const row=await db.transaction(async tx=>{
      if(d.isDefault) await tx.update(companies).set({isDefault:false});
      const c=(await tx.insert(companies).values({name:d.name,address:d.address||null,phone:d.phone||null,email:d.email||null,ntn:d.ntn||null,strn:d.strn||null,baseCurrencyId:d.baseCurrencyId?Number(d.baseCurrencyId):null,isDefault:!!d.isDefault,documents:d.documents||null}).returning())[0];
      const b=(await tx.insert(branches).values({companyId:c.id,code:"HO",name:"Head Office",isHeadOffice:true,active:true}).returning())[0];
      await provisionCompanyChart(tx,c.id,b.id);
      await audit(user.id,user.username,"create","companies",String(c.id),{name:c.name},tx);
      return c;
    });
    return NextResponse.json({row});
  }
  if (entity === "currencies") {
    const rows = await db.insert(currencies).values({ code: d.code, name: d.name, symbol: d.symbol || "Rs", rateToBase: String(d.rateToBase ?? 1), isBase: !!d.isBase }).returning();
    return NextResponse.json({ row: rows[0] });
  }
  if (entity === "warehouses") {
    if(!userInputTextValid(d.code,20)||!userInputTextValid(d.name,120))return NextResponse.json({error:"Warehouse code and name are required."},{status:400});
    let scope;
    try {scope=await resolveWriteScope(user as ScopedUser,d.companyId?Number(d.companyId):undefined,d.branchId?Number(d.branchId):undefined);}
    catch {return NextResponse.json({error:"Select a valid company and branch first."},{status:400});}
    const rows = await db.insert(warehouses).values({ companyId:scope.companyId,branchId:scope.branchId,code: d.code.trim(), name: d.name.trim(), address: d.address || null, active: d.active ?? true }).returning();
    await audit(user.id,user.username,"create","warehouses",String(rows[0].id),{code:rows[0].code,...scope});
    return NextResponse.json({ row: rows[0] });
  }
  if (entity === "incentives") {
    const rows = await db.insert(incentives).values({ date: d.date, kind: d.kind, partyId: d.partyId ? Number(d.partyId) : null, documentId: d.documentId ? Number(d.documentId) : null, amount: String(d.amount ?? 0), narration: d.narration || null }).returning();
    return NextResponse.json({ row: rows[0] });
  }
  return NextResponse.json({ error: "Unknown entity" }, { status: 400 });
}

async function handlePUT(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  if (user.role !== "admin") return NextResponse.json({ error: "Admin only" }, { status: 403 });
  const body = await req.json();
  const entity = body.entity as string;
  const d = body.data ?? {};
  const id = Number(body.id);
  if (entity === "users") {
    if (!positiveId(id)) return NextResponse.json({error:"Invalid user."},{status:400});
    if (d.password!==undefined && d.password!=="" && !newPasswordIsValid(d.password)) return NextResponse.json({error:"Choose a password of at least 12 characters (maximum 1024 UTF-8 bytes)."}, {status:400});
    if ((d.fullName!==undefined && !userInputTextValid(d.fullName,120)) || (d.active!==undefined && typeof d.active!=="boolean")) return NextResponse.json({error:"Invalid user details."},{status:400});
    const result=await db.transaction(async tx=>{
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('erp-admin-user-management'))`);
      const actor=(await tx.select({id:users.id}).from(users).where(and(eq(users.id,user.id),eq(users.role,"admin"),eq(users.active,true))).limit(1))[0];
      if(!actor)return {error:"Your administrator access is no longer active.",status:403};
      const old=(await tx.select().from(users).where(eq(users.id,id)).limit(1))[0];
      if(!old)return {error:"User not found.",status:404};
      const role=d.role??old.role, active=d.active??old.active;
      const companyId=d.companyId===undefined?old.companyId:positiveId(d.companyId);
      const branchId=d.branchId===undefined?old.branchId:positiveId(d.branchId);
      if ((d.companyId!=null&&d.companyId!==""&&!companyId)||(d.branchId!=null&&d.branchId!==""&&!branchId))return {error:"Invalid company or branch.",status:400};
      const scopeError=await checkUserScope(role,companyId,branchId,tx);
      if(scopeError)return {error:scopeError,status:400};
      if(id===user.id && (role!=="admin"||!active))return {error:"You cannot disable or demote your current administrator account.",status:400};
      await tx.update(users).set({
        fullName: d.fullName?.trim(), role, active, companyId, branchId,
        ...(d.picture !== undefined ? { picture: d.picture || null } : {}),
        ...(d.password ? { passwordHash: hashPassword(d.password) } : {}),
        updatedAt:new Date(),
      }).where(eq(users.id,id));
      // Explicit revocation complements session fingerprints and prevents
      // old sessions from accumulating after password/role/account changes.
      await tx.delete(authSessions).where(eq(authSessions.userId,id));
      await audit(user.id,user.username,"update","users",String(id),{username:old.username,role,active,companyId,branchId},tx);
      return {status:200};
    });
    return result.error?NextResponse.json({error:result.error},{status:result.status}):NextResponse.json({ok:true});
  }
  if (entity === "branches") {
    const existing = await db.select().from(branches).where(eq(branches.id, id)).limit(1);
    if (!existing[0]) return NextResponse.json({ error: "Branch not found." }, { status: 404 });
    if (existing[0].isHeadOffice && d.active === false) return NextResponse.json({ error: "Head Office cannot be closed. Assign another Head Office first." }, { status: 400 });
    const companyId = d.companyId ? Number(d.companyId) : existing[0].companyId;
    if (d.isHeadOffice) await db.update(branches).set({ isHeadOffice: false }).where(and(eq(branches.companyId, companyId), sql`${branches.id} <> ${id}`));
    try {
      await db.update(branches).set({ companyId, code: d.code?.trim().toUpperCase(), name: d.name?.trim(), address: d.address ?? null, phone: d.phone ?? null, isHeadOffice: !!d.isHeadOffice, active: d.active ?? existing[0].active, updatedAt: new Date() }).where(eq(branches.id, id));
      await audit(user.id, user.username, d.active === false ? "close" : "update", "branches", String(id), d);
      return NextResponse.json({ ok: true });
    } catch (e) {
      const m = e instanceof Error ? e.message : "";
      if (m.includes("unique") || m.includes("duplicate")) return NextResponse.json({ error: "That branch code already exists in this company." }, { status: 400 });
      return NextResponse.json({ error: m || "Could not update branch." }, { status: 400 });
    }
  }
  if (entity === "salesmen") {
    await db.update(salesmen).set({ name: d.name, phone: d.phone, area: d.area, commissionRate: d.commissionRate !== undefined ? String(d.commissionRate) : undefined, joiningDate: d.joiningDate !== undefined ? (d.joiningDate || null) : undefined, leftDate: d.leftDate !== undefined ? (d.leftDate || null) : undefined, leftReason: d.leftReason !== undefined ? (d.leftReason || null) : undefined, active: d.active, pictures: d.pictures, documents: d.documents, updatedAt: new Date() }).where(eq(salesmen.id, id));
    return NextResponse.json({ ok: true });
  }
  if (entity === "letterheads") {
    if (d.isDefault) await db.update(letterheads).set({ isDefault: false });
    await db.update(letterheads).set({ name: d.name, headerText: d.headerText, footerText: d.footerText, headerImage: d.headerImage, footerImage: d.footerImage, isDefault: d.isDefault }).where(eq(letterheads.id, id));
    return NextResponse.json({ ok: true });
  }
  if (entity === "companies") {
    if (d.isDefault) await db.update(companies).set({ isDefault: false });
    await db.update(companies).set({ name: d.name, address: d.address, phone: d.phone, email: d.email, ntn: d.ntn, strn: d.strn, isDefault: d.isDefault, documents: d.documents }).where(eq(companies.id, id));
    return NextResponse.json({ ok: true });
  }
  if (entity === "currencies") {
    await db.update(currencies).set({ code: d.code, name: d.name, symbol: d.symbol, rateToBase: d.rateToBase !== undefined ? String(d.rateToBase) : undefined, isBase: d.isBase }).where(eq(currencies.id, id));
    return NextResponse.json({ ok: true });
  }
  if (entity === "warehouses") {
    const row=(await db.update(warehouses).set({code:d.code,name:d.name,address:d.address,active:d.active}).where(and(eq(warehouses.id,id),scopedWhere(user as ScopedUser,warehouses.companyId,warehouses.branchId,{branchOperational:true}))).returning({id:warehouses.id}))[0];
    if(!row)return NextResponse.json({error:"Warehouse not found in selected company/branch."},{status:404});
    await audit(user.id,user.username,"update","warehouses",String(id),{active:d.active});
    return NextResponse.json({ ok: true });
  }
  return NextResponse.json({ error: "Unknown entity" }, { status: 400 });
}

async function handleDELETE(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  if (user.role !== "admin") return NextResponse.json({ error: "Admin only" }, { status: 403 });
  const url = new URL(req.url);
  const entity = url.searchParams.get("entity") ?? "";
  const id = Number(url.searchParams.get("id"));
  if (entity === "users") {
    if(id===user.id)return NextResponse.json({error:"You cannot delete your current administrator account."},{status:400});
    const allowed=await db.transaction(async tx=>{
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('erp-admin-user-management'))`);
      const actor=(await tx.select({id:users.id}).from(users).where(and(eq(users.id,user.id),eq(users.role,"admin"),eq(users.active,true))).limit(1))[0];
      if(!actor)return false;
      await tx.delete(users).where(eq(users.id,id));
      await audit(user.id,user.username,"delete","users",String(id),{},tx);
      return true;
    });
    if(!allowed)return NextResponse.json({error:"Your administrator access is no longer active."},{status:403});
  }
  else if (entity === "branches") {
    const b = await db.select().from(branches).where(eq(branches.id, id)).limit(1);
    if (!b[0]) return NextResponse.json({ error: "Branch not found." }, { status: 404 });
    if (b[0].isHeadOffice) return NextResponse.json({ error: "The Head Office branch cannot be deleted. Close it only after assigning another Head Office." }, { status: 400 });
    const [u, d, v, st] = await Promise.all([
      db.select({ n: sql<number>`count(*)::int` }).from(users).where(eq(users.branchId, id)),
      db.select({ n: sql<number>`count(*)::int` }).from(documents).where(eq(documents.branchId, id)),
      db.select({ n: sql<number>`count(*)::int` }).from(vouchers).where(eq(vouchers.branchId, id)),
      db.select({ n: sql<number>`count(*)::int` }).from(stockLedger).where(eq(stockLedger.branchId, id)),
    ]);
    const history = Number(d[0]?.n ?? 0) + Number(v[0]?.n ?? 0) + Number(st[0]?.n ?? 0);
    if (Number(u[0]?.n ?? 0) > 0) return NextResponse.json({ error: "Cannot delete: users are assigned to this branch. Reassign them first." }, { status: 400 });
    if (history > 0) return NextResponse.json({ error: `Cannot delete: this branch has ${history} document, voucher, or stock-history row(s). Close the branch to preserve its audit trail.` }, { status: 400 });
    await db.delete(branches).where(eq(branches.id, id));
    await audit(user.id, user.username, "delete", "branches", String(id), { code: b[0].code, name: b[0].name });
  }
  else if (entity === "salesmen") await db.delete(salesmen).where(eq(salesmen.id, id));
  else if (entity === "letterheads") await db.delete(letterheads).where(eq(letterheads.id, id));
  else if (entity === "companies") await db.delete(companies).where(eq(companies.id, id));
  else if (entity === "currencies") await db.delete(currencies).where(eq(currencies.id, id));
  else if (entity === "warehouses") {
    // Always deactivate rather than deleting: historic warehouse references
    // use ON DELETE SET NULL, which would manufacture unassigned stock.
    const row=(await db.update(warehouses).set({active:false}).where(and(eq(warehouses.id,id),scopedWhere(user as ScopedUser,warehouses.companyId,warehouses.branchId,{branchOperational:true}))).returning({id:warehouses.id}))[0];
    if(!row)return NextResponse.json({error:"Warehouse not found in selected company/branch."},{status:404});
    await audit(user.id,user.username,"deactivate","warehouses",String(id),{preservesHistory:true});
  }
  else return NextResponse.json({ error: "Unknown entity" }, { status: 400 });
  return NextResponse.json({ ok: true });
}

export const GET = tenantRoute(handleGET);
export const POST = tenantRoute(handlePOST);
export const PUT = tenantRoute(handlePUT);
export const DELETE = tenantRoute(handleDELETE);
