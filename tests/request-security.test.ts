import test from "node:test";
import assert from "node:assert/strict";
import { mutationOriginAllowed, readBodyBounded, RequestTooLarge, isPublicApi } from "../src/lib/request-security";
import { uploadSignatureMatches } from "../src/lib/uploads";
import { hashPassword, verifyLoginPassword, newPasswordIsValid, encodeSession, decodeSession } from "../src/lib/auth";
import { loginSourceBudget } from "../src/lib/rate-limit";

test("cookie-authenticated mutations reject cross-origin and same-site sibling requests",()=>{
 const make=(origin?:string,site?:string)=>new Request("https://erp.example/default/api/import",{method:"POST",headers:{...(origin?{origin}:{}),...(site?{"sec-fetch-site":site}:{})}});
 assert.equal(mutationOriginAllowed(make("https://erp.example","same-origin")),true);
 assert.equal(mutationOriginAllowed(make("https://evil.example","same-site")),false);
 assert.equal(mutationOriginAllowed(make("https://evil.example","cross-site")),false);
 assert.equal(mutationOriginAllowed(make(undefined,"same-site")),false);
 assert.equal(mutationOriginAllowed(make("null")),false);
 assert.equal(mutationOriginAllowed(make("http://erp.example")),false);
 assert.equal(mutationOriginAllowed(make()),true,"authorized CLI or internal handler may omit browser headers");
 assert.equal(mutationOriginAllowed(new Request("https://erp.example/default/api/items",{headers:{origin:"https://other.example"}})),true);
});
test("public catalog caching exceptions do not include private endpoints",()=>{
 assert.equal(isPublicApi(new Request("https://erp.example/default/api/items?public=1")),true);
 assert.equal(isPublicApi(new Request("https://erp.example/default/api/storefront")),true);
 assert.equal(isPublicApi(new Request("https://erp.example/default/api/items")),false);
 assert.equal(isPublicApi(new Request("https://erp.example/default/api/items?public=1",{method:"POST"})),false);
 assert.equal(isPublicApi(new Request("https://erp.example/default/api/auth")),false);
});
test("bounded request reader rejects oversized or falsely declared bodies",async()=>{
 const make=(body:string,declared?:string)=>new Request("https://erp.example/api/auth",{method:"POST",headers:declared?{"content-length":declared}:{},body});
 assert.deepEqual(await readBodyBounded(make("abc"),3),new TextEncoder().encode("abc"));
 await assert.rejects(()=>readBodyBounded(make("abcdef","1"),3),RequestTooLarge);
 await assert.rejects(()=>readBodyBounded(make("abc","100"),3),RequestTooLarge);
});
test("upload signature checks reject MIME spoofing",()=>{
 assert.equal(uploadSignatureMatches("image/png",Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a])),true);
 assert.equal(uploadSignatureMatches("image/png",Buffer.from("<html><script>evil</script>")),false);
 assert.equal(uploadSignatureMatches("application/pdf",Buffer.from("%PDF-1.7")),true);
 assert.equal(uploadSignatureMatches("application/pdf",Buffer.from("fake")),false);
 assert.equal(uploadSignatureMatches("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",Buffer.from([0x50,0x4b,0x03,0x04])),true);
 assert.equal(uploadSignatureMatches("text/csv",Buffer.from("date,amount\n2027-01-01,100")),true);
 assert.equal(uploadSignatureMatches("text/plain",Buffer.from([0x00,0xff])),false);
 assert.equal(uploadSignatureMatches("constructor",Buffer.from("fake")),false);
});
test("async login verification works with existing password hashes and rejects malformed input",async()=>{
 const password="existing-legacy-secret";
 const hash=hashPassword(password);
 assert.equal(await verifyLoginPassword(password,hash),true);
 assert.equal(await verifyLoginPassword(password+"x",hash),false);
 assert.equal(await verifyLoginPassword(password),false);
 assert.equal(await verifyLoginPassword(password,"malformed"),false);
 assert.equal(newPasswordIsValid("short"),false);
 assert.equal(newPasswordIsValid(" ".repeat(12)),false);
 assert.equal(newPasswordIsValid("longer-password"),true);
 assert.equal(newPasswordIsValid(" x".repeat(600)),false);
});
test("session parser rejects trailing extra token parts",()=>{
 const previous=process.env.SESSION_SECRET;
 process.env.SESSION_SECRET="security-test-secret-with-more-than-32-characters";
 try{
  const token=encodeSession({id:1,username:"a",fullName:"A",role:"admin",tenant:"default",sid:"b".repeat(64),exp:Math.floor(Date.now()/1000)+100,stamp:"test"});
  assert.ok(decodeSession(token));
  assert.equal(decodeSession(token+".extra"),null);
 }finally{if(previous===undefined)delete process.env.SESSION_SECRET;else process.env.SESSION_SECRET=previous;}
});
test("only the trusted platform's source header changes the login budget",()=>{
 const previous=process.env.VERCEL;
 try {
  const req=(ip:string)=>new Request("https://erp.example/default/api/auth",{headers:{"x-forwarded-for":ip}});
  delete process.env.VERCEL;
  assert.equal(loginSourceBudget(req("192.0.2.2"),"default").key,loginSourceBudget(req("192.0.2.3"),"default").key);
  process.env.VERCEL="1";
  assert.notEqual(loginSourceBudget(req("192.0.2.2"),"default").key,loginSourceBudget(req("192.0.2.3"),"default").key);
  assert.equal(loginSourceBudget(req("bogus"),"default").key,"source:unattributed");
  assert.ok(!loginSourceBudget(req("192.0.2.2"),"default").key.includes("192.0.2.2"));
 }finally{if(previous===undefined)delete process.env.VERCEL;else process.env.VERCEL=previous;}
});
