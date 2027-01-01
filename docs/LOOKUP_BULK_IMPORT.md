# Item attribute master data — bulk upload

Use **Settings → Data Upload** or **Bulk Upload** from a Brands, Categories,
Colors, Sizes, Designs or Units master screen. Templates are available in
UTF-8 CSV and native Excel (.xlsx); Excel includes a separate instructions
sheet. The application accepts CSV uploads: fill the Data sheet, then save it
as CSV UTF-8 (comma delimited). Leave example rows marked EXAMPLE or delete
them; actual rows have a blank exampleRow column.

| Column | Rule |
| --- | --- |
| name | Required, 1–80 characters; keep sizes/codes in text format. |
| nameUrdu | Optional text, up to 200 characters. |
| active | Optional true/false, yes/no or 1/0; default true. |
| sortOrder | Optional nonnegative integer; default 0. |

Import these masters before the Item catalog, and match existing master
names exactly when preparing the Item file. The bulk importer compares names
case-insensitively within the current company, skips duplicate names and
preserves existing Urdu names, active status and sort order. To change an
existing master, use its normal edit screen. Company and branch IDs are
derived from the authenticated session and may not be supplied in the file;
new attribute masters are company-wide, not branch-specific.

Bulk Upload plus Items Edit are required to upload; Bulk Download is needed
for either template format. Valid rows are inserted in a batched transaction,
invalid rows are reported separately, and a downloadable result identifies
each name, batch row and status. Retry the same lookup rows without creating
duplicates. Nothing is deleted or overwritten by a lookup import.

No database migration, new dependency, environment variable or manual seed
is needed for this release. The existing six master tables and current
tenant migration chain are used.
