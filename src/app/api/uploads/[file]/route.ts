import { readFile } from "fs/promises";
import { basename, join } from "path";
import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { legacyUploadDirectory, UPLOAD_MIME_BY_EXTENSION, uploadDirectory } from "@/lib/uploads";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ file: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { file } = await ctx.params;
  let safe: string;
  try {
    safe = decodeURIComponent(file);
  } catch {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Never allow a decoded path to escape the upload directory or inject headers.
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

  // Read new files from outside public/, with a fallback for existing installations.
  for (const directory of [uploadDirectory(), legacyUploadDirectory()]) {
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
      // Try the legacy directory; missing files are handled uniformly below.
    }
  }

  return NextResponse.json({ error: "File not found" }, { status: 404 });
}
