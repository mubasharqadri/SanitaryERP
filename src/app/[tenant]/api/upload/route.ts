import { persistAttachment, usesBlob } from "@/lib/private-attachments";
import { tenantRoute } from "@/lib/tenant";
import { randomBytes } from "crypto";
import { NextResponse } from "next/server";
import { requireTenantUser } from "@/lib/tenant";
import { can } from "@/lib/auth";
import { readBodyBounded, RequestTooLarge } from "@/lib/request-security";
import { MAX_UPLOAD_BYTES, UPLOAD_EXTENSION_BY_MIME, uploadSignatureMatches } from "@/lib/uploads";

export const dynamic = "force-dynamic";

async function handlePOST(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant } = await ctx.params;
  const auth = await requireTenantUser(tenant);
  if ("response" in auth) return auth.response;
  const user = auth.user;
  if (!(await can(user,"attachments","create"))) return NextResponse.json({error:"Attachment upload is not permitted for this account."},{status:403});

  const max=usesBlob()? 4*1024*1024:MAX_UPLOAD_BYTES;
  const MAX_UPLOAD_LABEL=usesBlob()?"4 MB":"25 MB";
  const contentLength = Number(req.headers.get("content-length"));
  // Multipart framing needs some headroom, but this still rejects oversized requests early.
  if (Number.isFinite(contentLength) && contentLength > max + 256 * 1024) {
    return NextResponse.json({ error: `File exceeds the ${MAX_UPLOAD_LABEL} limit` }, { status: 413 });
  }

  try {
    const contentType = req.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().startsWith("multipart/form-data;")) return NextResponse.json({error:"Expected a multipart attachment"},{status:415});
    const body = await readBodyBounded(req,max + 256*1024);
    const data = await new Response(body,{headers:{"content-type":contentType}}).formData();
    if (data.getAll("file").length !== 1) return NextResponse.json({error:"Exactly one attachment is required"},{status:400});
    const file = data.get("file");
    if (!file || typeof file === "string") {
      return NextResponse.json({ error: "No file provided" }, { status: 400 });
    }
    if (file.size === 0) {
      return NextResponse.json({ error: "Empty files are not allowed" }, { status: 400 });
    }
    if (file.size > max) {
      return NextResponse.json({ error: `File exceeds the ${MAX_UPLOAD_LABEL} limit` }, { status: 413 });
    }

    const mime = file.type.toLowerCase().split(";", 1)[0].trim();
    const extension = Object.hasOwn(UPLOAD_EXTENSION_BY_MIME,mime)?UPLOAD_EXTENSION_BY_MIME[mime]:undefined;
    if (!extension) {
      return NextResponse.json({ error: "This file type is not allowed" }, { status: 415 });
    }

    const bytes = await file.arrayBuffer();
    const buffer = Buffer.from(bytes);
    if (!uploadSignatureMatches(mime, buffer)) return NextResponse.json({error:"File content does not match an allowed file format."},{status:415});
    const uniqueName=`${randomBytes(16).toString("hex")}.${extension}`;
    await persistAttachment(tenant,user,uniqueName,mime,buffer);

    return NextResponse.json({ ok: true, url: `/${tenant}/api/uploads/${uniqueName}`, name: file.name });
  } catch (e) {
    if (e instanceof RequestTooLarge) return NextResponse.json({error:`File exceeds the ${MAX_UPLOAD_LABEL} limit`},{status:413});
    console.error("Attachment upload failed");
    return NextResponse.json({ error: "Upload failed — please check server storage permissions / disk space, or try a smaller file." }, { status: 500 });
  }
}

export const POST = tenantRoute(handlePOST);
