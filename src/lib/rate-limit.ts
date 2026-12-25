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
