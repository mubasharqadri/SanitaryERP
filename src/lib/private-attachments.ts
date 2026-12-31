import { db } from "@/db";
import { attachments } from "@/db/schema";
import { eq } from "drizzle-orm";
import { get, put, del } from "@vercel/blob";
import { mkdir, writeFile, readFile, unlink } from "node:fs/promises";
import { basename, join } from "node:path";
import { uploadDirectoryForTenant } from "@/lib/uploads";
import { can, type SessionUser } from "@/lib/auth";
import { normalizeSlug } from "@/lib/tenant-catalog";
export function usesBlob() { return process.env.VERCEL==="1" || process.env.ERP_ATTACHMENT_STORAGE==="blob"; }
export async function persistAttachment(tenant:string,user:SessionUser,id:string,mime:string,bytes:Buffer) {
 if(!user.companyId)throw new Error("Choose a company first.");
 const backend=usesBlob()?"blob":"local", key=backend==="blob"?`erp/${normalizeSlug(tenant)}/${id}`:id;
 if(backend==="blob")await put(key,bytes,{access:"private",contentType:mime,addRandomSuffix:false});
 else{const dir=uploadDirectoryForTenant(normalizeSlug(tenant));await mkdir(dir,{recursive:true});await writeFile(join(dir,id),bytes,{flag:"wx"});}
 try{await db.insert(attachments).values({id,userId:user.id,companyId:user.companyId,branchId:user.branchId??null,mime,storageKey:key,storageBackend:backend,size:bytes.length});}
 catch(e){if(backend==="blob")await del(key).catch(()=>{});else await unlink(join(uploadDirectoryForTenant(normalizeSlug(tenant)),id)).catch(()=>{});throw e;}
}
export async function readAttachment(tenant:string,user:SessionUser,id:string):Promise<Response> {
 if(!id||id!==basename(id)||!/^([a-f0-9]{32})\.[a-z0-9]+$/.test(id))return new Response("Not found",{status:404});
 const r=(await db.select().from(attachments).where(eq(attachments.id,id)).limit(1))[0];
 if(!r||r.companyId!==user.companyId||(user.role!=="admin"&&r.branchId!==user.branchId)||
   (r.userId!==user.id&&!(await can(user,"attachments","view"))))return new Response("Not found",{status:404});
 const expectedKey=r.storageBackend==="blob"?`erp/${normalizeSlug(tenant)}/${id}`:id;
 if(r.storageKey!==expectedKey)return new Response("Not found",{status:404});
 const headers={"Content-Type":r.mime,"Content-Disposition":`${r.mime.startsWith("image/")?"inline":"attachment"}; filename="${id}"`,"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Content-Security-Policy":"sandbox; default-src 'none'","Referrer-Policy":"no-referrer"};
 try{
   if(r.storageBackend==="blob"){const result=await get(r.storageKey,{access:"private"});if(!result||result.statusCode!==200)return new Response("Not found",{status:404});return new Response(result.stream,{headers});}
   if(r.storageBackend==="local"){const bytes=await readFile(join(uploadDirectoryForTenant(normalizeSlug(tenant)),id));return new Response(new Uint8Array(bytes),{headers});}
 }catch{ return new Response("File unavailable",{status:404});}
 return new Response("Not found",{status:404});
}

/** Delete only verified object names from the one reset tenant, never arbitrary paths. */
export async function removeDemoObjects(tenant:string,objects:Array<{id:string;storageKey:string;storageBackend:string}>) {
  const remaining:typeof objects=[];
  for(const obj of objects){
    const {id,storageBackend,storageKey}=obj;
    if(!/^[a-f0-9]{32}\.[a-z0-9]+$/.test(id)||id!==basename(id)||
       storageKey!==(storageBackend==="blob"?`erp/${normalizeSlug(tenant)}/${id}`:id)||!["blob","local"].includes(storageBackend)){remaining.push(obj);continue;}
    try{
      if(storageBackend==="blob")await del(storageKey);
      else await unlink(join(uploadDirectoryForTenant(normalizeSlug(tenant)),id));
    }catch(e){if((e as {code?:string})?.code!=="ENOENT")remaining.push(obj);}
  }
  return remaining;
}
