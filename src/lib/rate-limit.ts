import { db } from "@/db";
import { authLoginAttempts } from "@/db/schema";
import { eq, lt, sql } from "drizzle-orm";
import { createHmac } from "node:crypto";
import { isIP } from "node:net";

/** Atomically reserve one attempt across every serverless instance of a tenant. */
export async function reserveLoginAttempt(key: string, maxAttempts = MAX_ATTEMPTS) {
  const now = new Date();
  const resetAt = new Date(now.getTime()+WINDOW_MS);
  return db.transaction(async tx => {
    await tx.delete(authLoginAttempts).where(lt(authLoginAttempts.resetAt,now));
    const row=(await tx.insert(authLoginAttempts).values({key,count:1,resetAt})
      .onConflictDoUpdate({target:authLoginAttempts.key,set:{
        count:sql`case when ${authLoginAttempts.resetAt} <= ${now} then 1 else least(${authLoginAttempts.count}+1, ${maxAttempts+1}) end`,
        resetAt:sql`case when ${authLoginAttempts.resetAt} <= ${now} then ${resetAt} else ${authLoginAttempts.resetAt} end`
      }}).returning())[0];
    return {allowed:row.count<=maxAttempts,retryAfter:Math.max(1,Math.ceil((row.resetAt.getTime()-now.getTime())/1000))};
  });
}
/** Vercel overwrites x-forwarded-for; don't trust arbitrary client-supplied
 * forwarding headers on self-hosted installations. Fallback is a bounded
 * per-tenant budget; a self-hosted reverse proxy should enforce IP-level rate limits. */
export function loginSourceBudget(req: Request, tenant: string): { key:string; max:number } {
  const ip = process.env.VERCEL === "1" ? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() : undefined;
  if (ip && isIP(ip)) {
    const fingerprint = createHmac("sha256", process.env.SESSION_SECRET ?? tenant).update(ip).digest("hex");
    return {key:"source:"+fingerprint,max:120};
  }
  return {key:"source:unattributed",max:300};
}
export async function clearDurableLoginAttempts(key:string) { await db.delete(authLoginAttempts).where(eq(authLoginAttempts.key,key)); }
type LoginAttempt = { count: number; resetAt: number };

const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 10;

const globalForLoginLimit = globalThis as typeof globalThis & {
  __sanitaryErpLoginAttempts?: Map<string, LoginAttempt>;
};
const attempts = globalForLoginLimit.__sanitaryErpLoginAttempts ?? new Map<string, LoginAttempt>();
globalForLoginLimit.__sanitaryErpLoginAttempts = attempts;

export function loginRateLimit(key: string): { allowed: boolean; retryAfter: number } {
  const now = Date.now();
  const current = attempts.get(key);
  if (!current || current.resetAt <= now) return { allowed: true, retryAfter: 0 };
  if (current.count < MAX_ATTEMPTS) return { allowed: true, retryAfter: 0 };
  return { allowed: false, retryAfter: Math.max(1, Math.ceil((current.resetAt - now) / 1000)) };
}

export function recordLoginFailure(key: string): void {
  const now = Date.now();
  const current = attempts.get(key);
  if (!current || current.resetAt <= now) {
    attempts.set(key, { count: 1, resetAt: now + WINDOW_MS });
    return;
  }
  current.count += 1;
}

export function clearLoginFailures(key: string): void {
  attempts.delete(key);
}
