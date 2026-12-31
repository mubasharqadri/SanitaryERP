import { join } from "path";

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

/** Human-readable limit for error messages, e.g. "25 MB". */
export const MAX_UPLOAD_LABEL = `${MAX_UPLOAD_BYTES / (1024 * 1024)} MB`;

/** Canonical extensions keep user-controlled filenames out of stored paths. */
export const UPLOAD_EXTENSION_BY_MIME: Readonly<Record<string, string>> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
  "text/csv": "csv",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "text/plain": "txt",
  "application/zip": "zip",
  "application/x-zip-compressed": "zip",
};

export const UPLOAD_MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  pdf: "application/pdf",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  csv: "text/csv",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain",
  zip: "application/zip",
};

/** New files live outside public/ so they cannot bypass the API authorization check. */
export function uploadDirectory(): string {
  return join(/*turbopackIgnore: true*/ process.cwd(), "uploads");
}

/** Per-tenant upload directory: every tenant's files stay in their own subtree. */
export function uploadDirectoryForTenant(tenant: string): string {
  return join(/*turbopackIgnore: true*/ process.cwd(), "uploads", tenant);
}

/** Existing installations may still have files in the old public directory. */
export function legacyUploadDirectory(): string {
  return join(/*turbopackIgnore: true*/ process.cwd(), "public", "uploads");
}

/** Content signature checks keep a spoofed browser MIME type from being treated
 * as an inline image/document. Archives are never extracted on the server; this
 * is format validation, not malware scanning. */
export function uploadSignatureMatches(mime: string, data: Uint8Array): boolean {
  const b = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const has = (signature: number[], offset=0) => b.length >= offset + signature.length &&
    b.subarray(offset, offset + signature.length).equals(Buffer.from(signature));
  switch (mime) {
    case "image/jpeg": case "image/jpg": return has([0xff,0xd8,0xff]);
    case "image/png": return has([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]);
    case "image/gif": return ["GIF87a","GIF89a"].includes(b.subarray(0,6).toString("ascii"));
    case "image/webp": return b.length >= 12 && b.subarray(0,4).toString("ascii")==="RIFF" && b.subarray(8,12).toString("ascii")==="WEBP";
    case "image/bmp": return has([0x42,0x4d]);
    case "application/pdf": return b.subarray(0,5).toString("ascii")==="%PDF-";
    case "application/vnd.ms-excel": case "application/msword":
      return has([0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1]);
    case "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
    case "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    case "application/zip": case "application/x-zip-compressed":
      return has([0x50,0x4b,0x03,0x04]) || has([0x50,0x4b,0x05,0x06]) || has([0x50,0x4b,0x07,0x08]);
    case "text/csv": case "text/plain":
      try {
        return !b.includes(0) && new TextDecoder("utf-8",{fatal:true}).decode(b).length > 0;
      } catch { return false; }
    default: return false;
  }
}
