/** Convert database constraint failures to actionable feedback without exposing
 * raw SQL statements, bound parameter values, or connection details. */
export function masterImportError(error: unknown, entity: string): string {
  const outer = error as { code?: string; cause?: { code?: string }; message?: string } | null;
  const code = outer?.cause?.code || outer?.code;
  if (code === "23505") {
    return entity === "account" || entity === "item"
      ? "Code conflicts with an existing record. Use a unique code or update the existing record with the appropriate permissions."
      : "A unique record already exists. Review the existing master rather than adding it twice.";
  }
  if (code === "23503") return "A referenced record is unavailable in the selected company or branch. Check the related master data.";
  if (code === "23514") return "A value violates a database validation rule. Check numeric amounts, allowed types and tax/status fields.";
  if (code === "23502") return "A required value is missing. Check all mandatory template fields.";
  if (code === "22001") return "A text value exceeds its allowed length. Shorten the source field.";
  if (code === "22003") return "A numeric value is outside the allowed range. Check its amount and decimal places.";
  if (code === "22P02") return "A field has the wrong data type. Use the format shown in the template.";
  const message = typeof outer?.message === "string" ? outer.message : "Row rejected";
  return /failed query|params:|insert into|update .* set|select .* from|postgres(?:ql)?:\/\//i.test(message)
    ? "Invalid or conflicting master record; check required fields, code uniqueness and configured values."
    : message;
}
