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
