import { config } from "dotenv";
config({quiet:true});
import { runTenantContext } from "../src/db/index";
import { isCatalogSlug, normalizeSlug } from "../src/lib/tenant-catalog";
import { provisionTenant } from "../src/lib/seed";
const tenant=normalizeSlug(process.argv[2]);
if(!tenant||!isCatalogSlug(tenant)) throw new Error("Specify a configured tenant slug. Use a new empty, migrated database.");
async function main(){ await runTenantContext(tenant, async()=>{
  try{const created=await provisionTenant(process.argv.includes("--demo"));console.log(created?"Tenant provisioned":"Tenant already exists; no changes made.");}
  catch(e){console.error(e instanceof Error?e.message:"Provisioning failed");process.exitCode=1;}
});
process.exit(process.exitCode??0); }
void main().catch(e=>{console.error(e instanceof Error?e.message:"Provisioning failed");process.exitCode=1;});
