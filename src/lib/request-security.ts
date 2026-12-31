/** Browser-origin defence for cookie-authenticated mutations. Non-browser clients
 * and internally delegated handlers may omit browser-only headers; their session
 * and permissions are still verified in each handler. */
export function mutationOriginAllowed(req: Request): boolean {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method.toUpperCase())) return true;
  const site = req.headers.get("sec-fetch-site")?.toLowerCase();
  if (site === "cross-site") return false;
  const origin = req.headers.get("origin");
  if (origin == null) return site !== "same-site";
  try {
    const supplied = new URL(origin);
    if (supplied.origin !== origin || !["http:", "https:"].includes(supplied.protocol)) return false;
    const origins = new Set([new URL(req.url).origin]);
    // Vercel overwrites its forwarding headers. Never accept arbitrary forwarding
    // headers on a self-hosted installation; configure the external proxy's exact
    // HTTPS origin with ERP_ALLOWED_ORIGINS instead.
    if (process.env.VERCEL === "1") {
      const host = req.headers.get("host");
      const proto = req.headers.get("x-forwarded-proto");
      if (host && proto === "https" && !/[\s,\/\\]/.test(host)) {
        origins.add(new URL(`https://${host}`).origin);
      }
    }
    for (const configured of (process.env.ERP_ALLOWED_ORIGINS ?? "").split(",").map(v => v.trim()).filter(Boolean)) {
      const parsed = new URL(configured);
      if (parsed.origin === configured && ["http:", "https:"].includes(parsed.protocol)) origins.add(configured);
    }
    return origins.has(supplied.origin);
  } catch {
    return false;
  }
}

export function isPublicApi(req: Request): boolean {
  const url = new URL(req.url);
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  const path = url.pathname.split("/").filter(Boolean);
  return path.length === 3 && path[1] === "api" && (path[2] === "storefront" ||
    (path[2] === "items" && url.searchParams.get("public") === "1"));
}

export class RequestTooLarge extends Error {
  constructor() { super("Request body too large"); }
}

/** Limit bytes while streaming, not only using a client-provided Content-Length.
 * The copy is only used by endpoints that need strict limits. */
export async function readBodyBounded(req: Request, maxBytes: number): Promise<Uint8Array<ArrayBuffer>> {
  const declared = req.headers.get("content-length");
  if (declared !== null && Number(declared) > maxBytes) throw new RequestTooLarge();
  const reader = req.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        // Cancellation can await the sender indefinitely; signal it without making
        // the 413 response wait for a potentially malicious upload.
        void reader.cancel().catch(() => {});
        throw new RequestTooLarge();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}
