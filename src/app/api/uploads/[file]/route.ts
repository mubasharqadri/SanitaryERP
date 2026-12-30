import { readFile } from "fs/promises";
import { basename, join } from "path";
import { NextResponse } from "next/server";
import { requireUserFromTokenTenant } from "@/lib/tenant";
import { legacyUploadDirectory, UPLOAD_MIME_BY_EXTENSION, uploadDirectory, uploadDirectoryForTenant } from "@/lib/uploads";

/*
 * Legacy upload URLs ("/uploads/<file>", rewritten here by
 * next.config.ts) predate path-based tenancy, so the tenant cannot be
 * read from the URL. It is taken from the signed session's tenant
 * claim instead: the file is only served when the caller has a valid
 * session for some catalogued tenant, and files are looked up in that
 * tenant's directory first, then the legacy shared directories.
 * New uploads are stored per tenant and served from
 * /{tenant}/api/uploads/<file>.
 */
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ file: string }> }) {
  const user = await requireUserFromTokenTenant();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { file } = await ctx.params;
  let safe: string;
  try {
    safe = decodeURIComponent(file);
  } catch {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  if (
    !safe || safe !== basename(safe) || safe.startsWith(".") || safe.includes("\\") ||
    /[\x00-\x1f\x7f]/.test(safe)
  ) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const extension = safe.split(".").pop()?.toLowerCase() ?? "";
  const contentType = UPLOAD_MIME_BY_EXTENSION[extension] ?? "application/octet-stream";
  const isImage = contentType.startsWith("image/");
  const downloadName = safe.replace(/["\\]/g, "_");

  const directories = [
    ...(user.tenant ? [uploadDirectoryForTenant(user.tenant)] : []),
    uploadDirectory(),
    legacyUploadDirectory(),
  ];
  for (const directory of directories) {
    try {
      const buf = await readFile(join(/*turbopackIgnore: true*/ directory, safe));
      return new NextResponse(new Uint8Array(buf), {
        headers: {
          "Content-Type": contentType,
          "Content-Disposition": `${isImage ? "inline" : "attachment"}; filename="${downloadName}"`,
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "sandbox; default-src 'none'",
          "Referrer-Policy": "no-referrer",
        },
      });
    } catch {
      // Try the next directory; missing files are handled uniformly below.
    }
  }

  return NextResponse.json({ error: "File not found" }, { status: 404 });
}
