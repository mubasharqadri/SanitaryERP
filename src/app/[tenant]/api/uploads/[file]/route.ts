import { requireTenantUser, tenantRoute } from "@/lib/tenant";
import { readAttachment } from "@/lib/private-attachments";
export const dynamic="force-dynamic";
export const GET=tenantRoute(async (_req:Request,ctx:{params:Promise<{tenant:string;file:string}>})=>{
  const {tenant,file}=await ctx.params;const auth=await requireTenantUser(tenant);
  if("response" in auth)return auth.response;
  return readAttachment(tenant,auth.user,file);
});
