/** Convert rendered reports into genuine .xlsx. Text remains text (CNIC, mobile,
 * account codes, and any formula-looking content are never executable). */
export async function exportHtmlXlsx(html:string, filename:string) {
  const {default:writeXlsxFile}=await import("write-excel-file/browser");
  const doc=new DOMParser().parseFromString(html,"text/html");
  const rows: import("write-excel-file/browser").Row[]=[];
  const putText=(text:string)=>rows.push([{type:String,value:text,fontWeight:"bold"}]);
  for(const el of Array.from(doc.body.children)){
    if(el instanceof HTMLElement && /^H[1-6]$/.test(el.tagName))putText(el.textContent??"");
    if(el.tagName==="P")putText(el.textContent??"");
    const tables=el.tagName==="TABLE"?[el]:Array.from(el.querySelectorAll("table"));
    for(const table of tables){
      let numericCols:boolean[]=[];
      for(const tr of Array.from(table.querySelectorAll("tr"))){
        const cells=Array.from(tr.querySelectorAll(":scope > th, :scope > td")) as HTMLTableCellElement[];
        if(!cells.length)continue;
        if(cells.some(c=>c.tagName==="TH")) numericCols=cells.map(c=>/^(qty|quantity|rate|gross|net|amount|debit|credit|balance|total|stock|cost|sales tax|ait|disc amt|discount|opening|closing|value|price|paid|profit)\b/i.test(c.textContent?.trim()??""));
        const row:import("write-excel-file/browser").Row=[];
        let col=0;
        for(const c of cells){
          const value=(c.textContent??"").trim(), stripped=value.replace(/,/g,"");
          const isNum=numericCols[col] && /^-?\d+(?:\.\d+)?$/.test(stripped) && Number.isFinite(Number(stripped));
          const fontWeight=(c.tagName==="TH"||!!c.querySelector("b,strong"))?"bold" as const:undefined;
          row.push(isNum?{type:Number,value:Number(stripped),fontWeight}:{type:String,value,fontWeight});
          for(let n=1;n<c.colSpan;n++)row.push(null);
          col+=c.colSpan;
        }
        rows.push(row);
      }
      rows.push([]);
    }
  }
  if(!rows.length)throw new Error("Nothing to export");
  await writeXlsxFile(rows).toFile(filename.replace(/\.xls$/i,".xlsx"));
}
