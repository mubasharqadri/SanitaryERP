import { Client } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { config } from "dotenv";
config({quiet:true});
const url=process.env.DATABASE_URL;
if(!url) throw new Error("Set DATABASE_URL to the verified isolated target database. No default is allowed.");
const client=new Client({connectionString:url,connectionTimeoutMillis:10000});
const cwd=process.cwd(), baseline=resolve(cwd,"drizzle"), archive=resolve(cwd,"drizzle-archive");
function manifest(dir:string) {
  const entries=JSON.parse(readFileSync(resolve(dir,"meta/_journal.json"),"utf8")).entries as {tag:string;when:number}[];
  return entries.map(e=>({...e,hash:createHash("sha256").update(readFileSync(resolve(dir,e.tag+".sql"))).digest("hex")}));
}
async function main(){
  await client.connect();
  try {
    await client.query("SELECT pg_advisory_lock(hashtext('sanitary-erp-migrate'))");
    const id=await client.query("SELECT current_database() AS db");
    console.log("Migration target:",id.rows[0].db);
    const existing=await client.query("SELECT to_regclass('drizzle.__drizzle_migrations') AS history, (SELECT count(*) FROM pg_tables WHERE schemaname='public') AS tables");
    const {history,tables}=existing.rows[0];
    const old=manifest(archive), next=manifest(baseline);
    if(!history && Number(tables)>0) throw new Error("Existing tables without Drizzle history. Reconcile a backed-up test copy first; refusing to rerun schema.");
    if(history) {
      const {rows}=await client.query("SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at");
      if(!rows.length && Number(tables)>0) throw new Error("Existing tables but no migration history; refusing to overwrite.");
      if(rows.length){
        const legacy=rows[0].hash===old[0].hash;
        const fresh=rows[0].hash===next[0].hash;
        if(!legacy&&!fresh) throw new Error("Unknown baseline hash; refusing to update schema.");
        const expected=legacy?[...old,...next.slice(1)]:next;
        for(let i=0;i<rows.length;i++) if(!expected[i] || rows[i].hash!==expected[i].hash || Number(rows[i].created_at)!==expected[i].when)
          throw new Error("Migration history is incomplete or diverged. Restore/reconcile an isolated backed-up copy.");
        if(legacy && rows.length<old.length) await migrate(drizzle(client),{migrationsFolder:archive});
      }
    }
    await migrate(drizzle(client),{migrationsFolder:baseline});
    const result=await client.query("SELECT to_regclass('public.auth_sessions') AS sessions, to_regclass('public.recovery_sheets') AS recovery, to_regclass('public.item_rate_history') AS rates");
    if(Object.values(result.rows[0]).some(v=>v==null)) throw new Error("Schema verification failed");
    console.log("Migration complete; current schema markers verified.");
  } finally { await client.end(); }
}
main().catch(e=>{console.error(e instanceof Error?e.message:"Migration failed");process.exitCode=1;});
