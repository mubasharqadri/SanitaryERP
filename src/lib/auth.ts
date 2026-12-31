import { createHmac, scrypt, scryptSync, randomBytes, timingSafeEqual } from "crypto";
import { cookies, headers } from "next/headers";
import { db, getCurrentTenantSlug, type DbExecutor } from "@/db";
import { users, permissions, branches, companies, authSessions } from "@/db/schema";
import { eq, and, gt, lt } from "drizzle-orm";

const COOKIE = "erp_session";
const SESSION_MAX_AGE = 86400;

function requiredSessionSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret) {
    throw new Error("SESSION_SECRET is required. Set a long, random value before starting the app.");
  }
  if (secret.length < 32) {
    throw new Error("SESSION_SECRET must contain at least 32 characters.");
  }
  return secret;
}

// The secret is read lazily in sign() rather than at module import time:
// `next build` imports route modules without executing them, and must be
// able to finish without runtime credentials. The first real sign/decode
// at runtime still fails fast (decodeSession fails closed by returning
// null) when SESSION_SECRET is missing or too short.
function secureCookieAttribute(): string {
  return process.env.NODE_ENV === "production" ? "; Secure" : "";
}

export type SessionUser = {
  /** Tenant slug this session is bound to (its own database). Always set for sessions issued after multi-tenancy; legacy cookies without it are rejected. */
  tenant?: string;
  id: number;
  username: string;
  fullName: string;
  role: string;
  picture?: string | null;
  companyId?: number | null;
  branchId?: number | null;
  companyName?: string | null;
  branchName?: string | null;
  allBranches?: boolean;
};

/** New and reset passwords only; existing hashes remain compatible. */
export function newPasswordIsValid(value: unknown): value is string {
  return typeof value === "string" && value.length >= 12 && Buffer.byteLength(value, "utf8") <= 1024 && /\S/.test(value);
}
export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  try {
    const [salt, hash] = stored.split(":");
    if (!salt || !hash) return false;
    const derived = scryptSync(password, salt, 64).toString("hex");
    const a = Buffer.from(derived, "hex");
    const b = Buffer.from(hash, "hex");
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

// A dummy comparison uses the same legacy scrypt parameters as real passwords.
const DUMMY_PASSWORD_HASH = "8ec3a259ab3ad711dc464cf3456f7d55:" + "00".repeat(64);

/** Always perform a password hash comparison, including for unknown or inactive users. */
export async function verifyLoginPassword(password: string, stored?: string): Promise<boolean> {
  const candidate = stored ?? DUMMY_PASSWORD_HASH;
  if (Buffer.byteLength(password, "utf8") > 1024) return false;
  const validShape = /^[a-f0-9]{32}:[a-f0-9]{128}$/i.test(candidate);
  const [salt, hash] = (validShape ? candidate : DUMMY_PASSWORD_HASH).split(":");
  try {
    const derived = await new Promise<Buffer>((resolve,reject) => scrypt(password,salt,64,(err,key)=>err?reject(err):resolve(key)));
    return validShape && stored !== undefined && timingSafeEqual(derived,Buffer.from(hash,"hex"));
  } catch { return false; }
}

function sign(payload: string): string {
  return createHmac("sha256", requiredSessionSecret()).update(payload).digest("hex");
}

type SessionToken = SessionUser & { sid: string; exp: number; stamp: string };
function fingerprint(hash: string, role: string, updatedAt: Date) {
  return sign(JSON.stringify([hash, role, updatedAt.toISOString()]));
}
export async function issueSession(u: SessionUser, passwordHash: string, updatedAt: Date): Promise<string> {
  const sid = randomBytes(32).toString("hex");
  const exp = Math.floor(Date.now()/1000) + SESSION_MAX_AGE;
  await db.delete(authSessions).where(lt(authSessions.expiresAt, new Date()));
  await db.insert(authSessions).values({id:sid, userId:u.id, expiresAt:new Date(exp*1000)});
  // Never include potentially large avatars in the cookie. Database lookups
  // supply current profile details after authentication.
  const { picture: _picture, ...claims } = u;
  void _picture;
  return encodeSession({...claims,sid,exp,stamp:fingerprint(passwordHash,u.role,updatedAt)});
}
export function encodeSession(u: SessionToken): string {
  const payload = Buffer.from(JSON.stringify(u)).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

export function decodeSession(token: string | undefined | null): SessionToken | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2 || token.length > 8192) return null;
  const [payload, sig] = parts;
  if (!payload || !/^[a-f0-9]{64}$/.test(sig)) return null;
  try {
    const expected = sign(payload);
    const a = Buffer.from(sig, "utf8");
    const b = Buffer.from(expected, "utf8");
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as SessionToken;
    if (!decoded || !Number.isInteger(decoded.id) || typeof decoded.tenant !== "string" ||
        typeof decoded.sid !== "string" || !/^[a-f0-9]{64}$/.test(decoded.sid) ||
        !Number.isInteger(decoded.exp) || decoded.exp <= Math.floor(Date.now()/1000) || typeof decoded.stamp !== "string") return null;
    return decoded;
  } catch {
    return null;
  }
}

/**
 * Every erp_session value the browser sent, in header order. Next's cookie
 * jar is Map-backed and collapses duplicate names (last one wins), which
 * would let a stale legacy cookie shadow the tenant-scoped one — so parse
 * the raw Cookie header instead and fall back to the jar.
 */
export async function getSessionCookieValues(): Promise<string[]> {
  try {
    const raw = (await headers()).get("cookie") ?? "";
    const values = raw
      .split(";")
      .map((part) => part.trim())
      .filter((part) => part.startsWith(`${COOKIE}=`))
      .map((part) => part.slice(COOKIE.length + 1));
    if (values.length > 0) return values;
  } catch {
    // fall through to the cookie jar
  }
  const jar = await cookies();
  return jar.getAll(COOKIE).map((c) => c.value);
}

export async function getSessionUser(): Promise<SessionUser | null> {
  // Tenant binding: the signed session must belong to the tenant whose
  // context this request entered (i.e. the tenant in the URL). A session
  // issued for another tenant's database is never accepted here, and
  // legacy cookies without a tenant claim must sign in again.
  let currentTenant: string | null = null;
  try {
    currentTenant = getCurrentTenantSlug();
  } catch {
    return null;
  }
  if (!currentTenant) return null;

  // A browser can hold several same-name cookies at once — e.g. a legacy
  // Path=/ session from before path-based tenancy sitting next to the
  // tenant-scoped one — and cookie ordering is not something we control.
  // Try each signed token bound to THIS tenant until one belongs to an
  // active user of this tenant's database (a disabled/removed account
  // must not keep working through any of its cookies).
  for (const value of await getSessionCookieValues()) {
    const decoded = decodeSession(value);
    if (!decoded || decoded.tenant !== currentTenant) continue;
    const row = (await db.select({id:users.id, username:users.username, fullName:users.fullName, picture:users.picture, role:users.role, passwordHash:users.passwordHash, companyId:users.companyId, branchId:users.branchId, updatedAt:users.updatedAt}).from(users)
      .innerJoin(authSessions,and(eq(authSessions.userId,users.id),eq(authSessions.id,decoded.sid),gt(authSessions.expiresAt,new Date())))
      .where(and(eq(users.id, decoded.id), eq(users.active, true))).limit(1))[0];
    if (!row || fingerprint(row.passwordHash,row.role,row.updatedAt) !== decoded.stamp || !decoded.companyId) continue;
    if (row.role !== "admin" && (row.companyId !== decoded.companyId || row.branchId == null || row.branchId !== decoded.branchId)) continue;
    if (!(await db.select({id:companies.id}).from(companies).where(eq(companies.id,decoded.companyId)).limit(1))[0]) continue;
    if (decoded.branchId != null && !(await db.select({id: branches.id}).from(branches).where(and(eq(branches.id, decoded.branchId),eq(branches.companyId,decoded.companyId),eq(branches.active,true))).limit(1))[0]) continue;
    return {tenant:decoded.tenant,id:row.id,username:row.username,fullName:row.fullName,picture:row.picture,role:row.role,companyId:decoded.companyId,branchId:decoded.branchId,companyName:decoded.companyName,branchName:decoded.branchName,allBranches:row.role==="admin"&&decoded.branchId==null};
  }
  return null;
}

export async function revokeCurrentSession(): Promise<void> {
  const tenant=getCurrentTenantSlug();
  for (const raw of await getSessionCookieValues()) {
    const token=decodeSession(raw);
    if(token?.tenant===tenant) await db.delete(authSessions).where(and(eq(authSessions.id,token.sid),eq(authSessions.userId,token.id)));
  }
}

export async function requireSessionUser(): Promise<SessionUser> {
  const u = await getSessionUser();
  if (!u) throw new Error("UNAUTHORIZED");
  return u;
}

export function sessionCookie(token: string, tenant: string) {
  // Path-scoped to the tenant subtree: the browser only sends this
  // tenant's session cookie to this tenant's URLs.
  return `${COOKIE}=${token}; Path=/${tenant}; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MAX_AGE}${secureCookieAttribute()}`;
}

export function clearSessionCookie(tenant: string) {
  return `${COOKIE}=; Path=/${tenant}; HttpOnly; SameSite=Strict; Max-Age=0${secureCookieAttribute()}`;
}

/** Expires the pre-tenancy Path=/ cookie so duplicate same-name cookies cannot linger. */
export function legacyClearSessionCookie() {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secureCookieAttribute()}`;
}

export const MENU_KEYS = [
  "dashboard",
  "customers",
  "vendors",
  "items",
  "warehouses",
  "stock",
  "quotations",
  "sales_orders",
  "sales",
  "purchase_orders",
  "purchases",
  "returns",
  "pos",
  "chart",
  "vouchers",
  "cheque_clearance",
  "negative_stock",
  "trial",
  "pl",
  "balance_sheet",
  "reports_sales",
  "reports_purchases",
  "reports_stock",
  "data_upload",
  "aging",
  "daily",
  "reports_tax",
  "reports_online",
  "tax_settings",
  "fbr_sync",
  "salesmen",
  "users",
  "permissions",
  "letterheads",
  "companies",
  "currencies",
  "integrity",
  "backup",
  "audit_log",
  "stock_adjustments", "customer_receipts", "vendor_payments", "recovery",
  "party_ledger", "general_ledger", "cash_flow", "funds_flow", "account_notes",
  "order_fulfilment", "commission", "payment_promises", "cities", "branches", "attachments",
] as const;

export async function getUserPermissions(userId: number) {
  const rows = await db.select().from(permissions).where(eq(permissions.userId, userId));
  const map: Record<string, { view: boolean; create: boolean; edit: boolean; del: boolean; print: boolean; exp: boolean }> = {};
  for (const r of rows) {
    map[r.menuKey] = {
      view: r.canView, create: r.canCreate, edit: r.canEdit, del: r.canDelete, print: r.canPrint, exp: r.canExport,
    };
  }
  return map;
}

export async function can(user: SessionUser, menuKey: string, action: "view" | "create" | "edit" | "del" = "view", executor:DbExecutor=db): Promise<boolean> {
  if (user.role === "admin") return true;
  const rows = await executor
    .select()
    .from(permissions)
    .where(and(eq(permissions.userId, user.id), eq(permissions.menuKey, menuKey)));
  const p = rows[0];
  if (!p) return false;
  if (action === "view") return p.canView;
  if (action === "create") return p.canCreate;
  if (action === "edit") return p.canEdit;
  return p.canDelete;
}

export async function findUserByUsername(username: string) {
  const rows = await db.select().from(users).where(eq(users.username, username));
  return rows[0] ?? null;
}
