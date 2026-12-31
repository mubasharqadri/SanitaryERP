/** Shared CSV parser/serializer for browser batching and server validation. */
export const MAX_IMPORT_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_IMPORT_ROWS = 2500;
export const MAX_IMPORT_GROUPS = 25;
export const FINANCIAL_IMPORT_ENTITIES = ["voucher","receipt","payment","sinv","sret","pinv","pret","so","po","quot","adj"] as const;
export const isFinancialImport = (entity:string) => (FINANCIAL_IMPORT_ENTITIES as readonly string[]).includes(entity);
export function parseImportCsv(input:string):string[][] {
  const text=input.replace(/^\uFEFF/,"");
  const rows:string[][]=[];let row:string[]=[],field="",quoted=false,closed=false;
  const finishField=()=>{row.push(field);field="";closed=false;};
  const finishRow=()=>{finishField();if(row.some(v=>v.trim()))rows.push(row);row=[];};
  for(let i=0;i<text.length;i++) {
    const c=text[i];
    if(quoted){if(c==='"'&&text[i+1]==='"'){field+='"';i++;}else if(c==='"'){quoted=false;closed=true;}else field+=c;continue;}
    if(c==='\r' && text[i+1]==='\n')continue;
    if(c===','){finishField();continue;}
    if(c==='\n'||c==='\r'){finishRow();continue;}
    if(closed) throw new Error("Unexpected character after quoted CSV field");
    if(c==='"'){if(field)throw new Error("Quote must begin a CSV field");quoted=true;continue;}
    field+=c;
  }
  if(quoted)throw new Error("Unclosed quoted CSV field");
  if(field||closed||row.length)finishRow();
  return rows;
}
export const csvCell=(value:unknown)=>{const s=String(value??"");return /[",\n\r]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s;};
export const csvRows=(rows:readonly (readonly unknown[])[])=>rows.map(r=>r.map(csvCell).join(",")).join("\n");
export function importRows(text:string) {
  const parsed=parseImportCsv(text);
  if(parsed.length<2)throw new Error("File has no data rows");
  const headers=parsed[0].map(h=>h.trim());
  if(headers.some(h=>!h)||new Set(headers).size!==headers.length)throw new Error("CSV headers must be non-empty and unique");
  const example=headers.indexOf("exampleRow");
  const rows=parsed.slice(1).map((cells,i)=>({cells,rowNo:i+2})).filter(r=>example<0||r.cells[example]?.trim().toUpperCase()!=="EXAMPLE");
  if(!rows.length)throw new Error("No actual data rows. Leave EXAMPLE sample rows marked.");
  for(const r of rows)if(r.cells.length!==headers.length)throw new Error("Row "+r.rowNo+" has "+r.cells.length+" columns, expected "+headers.length);
  const get=(r:{cells:string[]},column:string)=>(r.cells[headers.indexOf(column)]??"").trim();
  return {headers,rows,get};
}
export function financialGroups(input:ReturnType<typeof importRows>,entity:string) {
  if(!input.headers.includes("externalRef"))throw new Error("externalRef is mandatory for financial imports. Use one stable unique reference per source transaction.");
  const groups=new Map<string,typeof input.rows>();
  for(const r of input.rows){
    const key=input.get(r,"externalRef").toUpperCase();
    if(!key||key.length>120)throw new Error("Row "+r.rowNo+": externalRef is required (maximum 120 characters)");
    const list=groups.get(key)??[];list.push(r);groups.set(key,list);
  }
  if((entity==="receipt"||entity==="payment")&&[...groups.values()].some(g=>g.length!==1))throw new Error("Receipts/payments require exactly one row per unique externalRef");
  return groups;
}
export function validateImportDate(value:string,label="Date"):string {
  if(!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(Date.parse(value+"T00:00:00Z"))||new Date(value+"T00:00:00Z").toISOString().slice(0,10)!==value)throw new Error(label+" must be a valid YYYY-MM-DD date");
  return value;
}
export function importDecimal(value:string,label:string,options:{optional?:boolean;positive?:boolean;max?:number;scale?:number}={}):number {
  if(!value&&options.optional)return 0;
  const scale=options.scale??2;
  if(!new RegExp("^\\d+(?:\\.\\d{1,"+scale+"})?$").test(value))throw new Error(label+" must be a nonnegative decimal (max "+scale+" decimal places)");
  const n=Number(value);
  if(!Number.isFinite(n)||n>(options.max??999999999999.99)||(options.positive&&n<=0))throw new Error(label+" is out of range");
  return n;
}
/** Never split the rows constituting a voucher or invoice across requests. */
export function splitImportBatches(text:string,entity:string):string[] {
  const input=importRows(text);
  const groups=isFinancialImport(entity)?[...financialGroups(input,entity).values()]:input.rows.map(r=>[r]);
  const output:string[]=[];let batch:string[][]=[],groupCount=0;
  const maxGroups=isFinancialImport(entity)?MAX_IMPORT_GROUPS:100;
  const flush=()=>{if(batch.length)output.push(csvRows([input.headers,...batch]));batch=[];groupCount=0;};
  for(const g of groups){if(g.length>MAX_IMPORT_ROWS)throw new Error("One transaction exceeds "+MAX_IMPORT_ROWS+" rows");if(groupCount>=maxGroups||batch.length+g.length>MAX_IMPORT_ROWS)flush();batch.push(...g.map(r=>r.cells));groupCount++;}
  flush();return output;
}
