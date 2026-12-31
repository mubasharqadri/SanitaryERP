import test from "node:test";
import assert from "node:assert/strict";
import { createFifoConsumer } from "../src/lib/fifo-allocation";

test("FIFO resumes after settled invoices, honours linked returns, and handles later invoices", () => {
  const a = [{id:1,remaining:20},{id:2,remaining:30},{id:3,remaining:40}];
  const consume=createFifoConsumer(a);
  const allocations: [number,number][]=[];
  const alloc=(i:typeof a[number],amount:number)=>allocations.push([i.id,amount]);
  assert.equal(consume(20,alloc),0);
  a[1].remaining=0; // linked return settles invoice 2
  assert.equal(consume(35,alloc),0);
  assert.equal(consume(10,alloc),5);
  a.push({id:4,remaining:23.45});
  assert.equal(consume(5,alloc),0);
  assert.deepEqual(allocations,[[1,20],[3,35],[3,5],[4,5]]);
  assert.equal(a[3].remaining,18.45);
});

test("FIFO never rescans fully settled invoices over 50,000 sequential payments", () => {
  let reads=0;
  const a=Array.from({length:50000},(_,id)=>{
    let remaining=1;
    return {id,get remaining(){reads++;return remaining;},set remaining(v:number){remaining=v;}};
  });
  const consume=createFifoConsumer(a);
  for (let i=0;i<a.length;i++) assert.equal(consume(1,()=>{}),0);
  assert.ok(reads<250000,`Unexpected ${reads} invoice lookups`);
});
