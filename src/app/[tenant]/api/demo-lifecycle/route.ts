import { NextResponse } from "next/server";
import { db } from "@/db";
import { tenantRoute, requireTenantUser } from "@/lib/tenant";
import { normalizeSlug } from "@/lib/tenant-catalog";
import { eq } from "drizzle-orm";
import { tenantLifecycle } from "@/db/schema";
import { activateTenantFromDemo, canActivateDemo, demoCounts, DEMO_CONFIRMATION, DemoResetError, lifecycleState, tenantDemoMode, type CleanupObject } from "@/lib/demo-lifecycle";
import { readBodyBounded, RequestTooLarge } from "@/lib/request-security";
import { reserveLoginAttempt } from "@/lib/rate-limit";
import { removeDemoObjects } from "@/lib/private-attachments";

async function GETHandler(_req:Request,ctx:{params:Promise<{tenant:string}>}) {
  const slug=normalizeSlug((await ctx.params).tenant);
  const auth=await requireTenantUser(slug);
  if("response" in auth)return auth.response;
  const mode=await tenantDemoMode(slug);
  const eligible=canActivateDemo(mode,auth.user);
  // Non-admins only need the status badge. No transaction counts or reset controls.
  if(!eligible)return NextResponse.json({mode,eligible:false,activatedAt:auth.user.role==="admin"?(await lifecycleState())?.activatedAt:null});
  return NextResponse.json({mode,eligible,confirmation:DEMO_CONFIRMATION(slug),counts:await demoCounts()});
}
async function POSTHandler(req:Request,ctx:{params:Promise<{tenant:string}>}) {
  const slug=normalizeSlug((await ctx.params).tenant);
  const auth=await requireTenantUser(slug);
  if("response" in auth)return auth.response;
  if(!canActivateDemo(await tenantDemoMode(slug),auth.user))return NextResponse.json({error:"Reset unavailable for this tenant."},{status:409});
  let body:{password?:unknown;confirmation?:unknown;backupAcknowledged?:unknown};
  try {body=JSON.parse(new TextDecoder().decode(await readBodyBounded(req,4096)));if(!body||typeof body!=="object"||Array.isArray(body))throw new Error("Invalid body");}
  catch(e){return NextResponse.json({error:"Invalid activation request"},{status:e instanceof RequestTooLarge?413:400});}
  if(typeof body.password!=="string"||!body.password||typeof body.confirmation!=="string"||body.backupAcknowledged!==true)return NextResponse.json({error:"Password, backup acknowledgement and confirmation are required."},{status:400});
  const budget=await reserveLoginAttempt("demo-activate:"+auth.user.id,5);
  if(!budget.allowed)return NextResponse.json({error:"Too many activation attempts. Wait before trying again."},{status:429,headers:{"Retry-After":String(budget.retryAfter)}});
  try{
    const result=await activateTenantFromDemo({slug,user:auth.user,password:body.password,confirmation:body.confirmation,backupAcknowledged:true});
    // SQL reset has committed. A storage cleanup failure must not misreport it as rolled back.
    let pending:CleanupObject[]=result.objects;
    try {
      const remaining=await removeDemoObjects(slug,result.objects);
      await db.update(tenantLifecycle).set({activationSummary:{removed:result.removed,pendingObjects:remaining}}).where(eq(tenantLifecycle.id,1));
      pending=remaining;
    }catch { /* retain original manifest for operator cleanup */ }
    return NextResponse.json({ok:true,mode:"live",removed:result.removed,activatedAt:result.activatedAt,attachmentCleanupPending:pending.length,signInAgain:true});
  }catch(e){if(e instanceof DemoResetError)return NextResponse.json({error:e.message},{status:e.status});throw e;}
}
export const dynamic="force-dynamic";
export const GET=tenantRoute(GETHandler);
export const POST=tenantRoute(POSTHandler,{lifecycleExclusive:true});
