import { randomBytes } from "crypto";
import { mkdir, writeFile } from "fs/promises";
import { join } from "path";
import { NextResponse } from "next/server";
import {  } from "@/lib/auth";
import { requireTenantUser } from "@/lib/tenant";
import { MAX_UPLOAD_BYTES, MAX_UPLOAD_LABEL, UPLOAD_EXTENSION_BY_MIME, uploadDirectoryForTenant } from "@/lib/uploads";

export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;

  const contentLength = Number(req.headers.get("content-length"));
  // Multipart framing needs some headroom, but this still rejects oversized requests early.
  if (Number.isFinite(contentLength) && contentLength > MAX_UPLOAD_BYTES + 1024 * 1024) {
    return NextResponse.json({ error: `File exceeds the ${MAX_UPLOAD_LABEL} limit` }, { status: 413 });
  }

  try {
    const data = await req.formData();
    const file = data.get("file");
    if (!file || typeof file === "string") {
      return NextResponse.json({ error: "No file provided" }, { status: 400 });
    }
    if (file.size === 0) {
      return NextResponse.json({ error: "Empty files are not allowed" }, { status: 400 });
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      return NextResponse.json({ error: `File exceeds the ${MAX_UPLOAD_LABEL} limit` }, { status: 413 });
    }

    const mime = file.type.toLowerCase().split(";", 1)[0].trim();
    const extension = UPLOAD_EXTENSION_BY_MIME[mime];
    if (!extension) {
      return NextResponse.json({ error: "This file type is not allowed" }, { status: 415 });
    }

    const bytes = await file.arrayBuffer();
    const buffer = Buffer.from(bytes);
    const uploadsDir = uploadDirectoryForTenant(tenant);
    await mkdir(uploadsDir, { recursive: true });

    const uniqueName = `${randomBytes(16).toString("hex")}.${extension}`;
    const filePath = join(/*turbopackIgnore: true*/ uploadsDir, uniqueName);
    await writeFile(filePath, buffer, { flag: "wx" });

    return NextResponse.json({ ok: true, url: `/${tenant}/api/uploads/${uniqueName}`, name: file.name });
  } catch (e) {
    console.error("upload failed:", e);
    return NextResponse.json({ error: "Upload failed — please check server storage permissions / disk space, or try a smaller file." }, { status: 500 });
  }
}
