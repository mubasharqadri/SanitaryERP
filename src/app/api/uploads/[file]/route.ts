/** Legacy shared URLs are intentionally unavailable until their tenant ownership
 * is established and the files migrate to the attachment registry. */
export const dynamic="force-dynamic";
export async function GET(){return new Response("Legacy attachment requires migration",{status:404});}
