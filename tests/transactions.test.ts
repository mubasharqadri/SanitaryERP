import test from "node:test";
import assert from "node:assert/strict";
import { sequences } from "../src/db/schema";
import type { DbExecutor } from "../src/db";

process.env.DATABASE_URL ??= "postgresql://user:password@127.0.0.1:5432/test";

type SequenceRow = { prefix: string; period: string; lastNo: number };

function createStockExecutor(failAtInsert: number) {
  let committed: unknown[] = [];
  let pending: unknown[] = [];
  let inserts = 0;
  let transactionCalls = 0;

  const tx = {
    insert: () => ({
      values: async (values: unknown) => {
        inserts += 1;
        if (inserts === failAtInsert) throw new Error("simulated stock insert failure");
        pending.push(values);
      },
    }),
  };

  const executor = {
    transaction: async <T>(callback: (transaction: typeof tx) => Promise<T>): Promise<T> => {
      transactionCalls += 1;
      const snapshot = committed.slice();
      pending = [];
      try {
        const result = await callback(tx);
        committed.push(...pending);
        return result;
      } catch (error) {
        committed = snapshot;
        pending = [];
        throw error;
      }
    },
  };

  return {
    executor: executor as unknown as DbExecutor,
    committed: () => committed,
    transactionCalls: () => transactionCalls,
  };
}

function createNumberExecutor(failAfterSequenceWrite = false) {
  let sequence: SequenceRow | null = null;
  let lockTail: Promise<void> = Promise.resolve();
  let locks = 0;

  const executor = {
    transaction: async <T>(callback: (transaction: {
      execute: (query: unknown) => Promise<void>;
      select: () => {
        from: (table: unknown) => {
          where: () => Promise<unknown[]> & { limit?: (count: number) => Promise<unknown[]> };
        };
      };
      insert: (table: unknown) => {
        values: (values: SequenceRow) => { onConflictDoUpdate: (options: unknown) => Promise<void> };
      };
    }) => Promise<T>): Promise<T> => {
      const sequenceSnapshot = sequence;
      let release: (() => void) | undefined;
      const tx = {
        execute: async () => {
          locks += 1;
          const previous = lockTail;
          let unlock!: () => void;
          lockTail = new Promise<void>((resolve) => { unlock = resolve; });
          release = unlock;
          await previous;
        },
        select: () => ({
          from: (table: unknown) => ({
            where: () => {
              if (table === sequences) return Promise.resolve(sequence ? [sequence] : []);
              const empty = Promise.resolve([]) as unknown as Promise<unknown[]> & {
                limit: (count: number) => Promise<unknown[]>;
              };
              empty.limit = async () => [];
              return empty;
            },
          }),
        }),
        insert: (table: unknown) => {
          if (table !== sequences) throw new Error("unexpected insert table");
          return {
            values: (values: SequenceRow) => ({
              onConflictDoUpdate: async () => {
                sequence = { ...values };
                if (failAfterSequenceWrite) throw new Error("simulated sequence commit failure");
              },
            }),
          };
        },
      };
      try {
        return await callback(tx);
      } catch (error) {
        sequence = sequenceSnapshot;
        throw error;
      } finally {
        release?.();
      }
    },
  };

  return {
    executor: executor as unknown as DbExecutor,
    sequence: () => sequence,
    locks: () => locks,
  };
}

test("stock posting rolls back all ledger rows when a later insert fails", async () => {
  const { postStock } = await import("../src/lib/posting");
  const fake = createStockExecutor(2);
  const lines = [
    { itemId: 1, qty: 2, rate: 100 },
    { itemId: 2, qty: 3, rate: 200 },
  ];

  await assert.rejects(
    postStock(10, "SINV", "2026-12-15", null, lines, "out", "test", null, null, fake.executor),
    /simulated stock insert failure/,
  );
  assert.equal(fake.transactionCalls(), 1);
  assert.deepEqual(fake.committed(), []);
});

test("stock posting commits every ledger row in one transaction", async () => {
  const { postStock } = await import("../src/lib/posting");
  const fake = createStockExecutor(99);
  const lines = [
    { itemId: 1, qty: 2, rate: 100 },
    { itemId: 2, qty: 3, rate: 200 },
  ];

  await postStock(10, "SINV", "2026-12-15", null, lines, "out", "test", null, null, fake.executor);
  assert.equal(fake.transactionCalls(), 1);
  assert.equal(fake.committed().length, 2);
});

test("document sequence updates roll back when the transaction fails", async () => {
  const { nextDocNo } = await import("../src/lib/posting");
  const fake = createNumberExecutor(true);

  await assert.rejects(
    nextDocNo("SINV", "2026-12-15", fake.executor),
    /simulated sequence commit failure/,
  );
  assert.equal(fake.sequence(), null);
});

test("concurrent document number allocation remains unique through the transaction lock", async () => {
  const { nextDocNo } = await import("../src/lib/posting");
  const fake = createNumberExecutor();
  const numbers = await Promise.all(
    Array.from({ length: 8 }, () => nextDocNo("SINV", "2026-12-15", fake.executor)),
  );

  assert.equal(new Set(numbers).size, 8);
  assert.equal(fake.locks(), 8);
  assert.equal(fake.sequence()?.lastNo, 8);
  assert.ok(numbers.every((no) => /^INV-2026-12-\d{4}$/.test(no)));
});

test("stock adjustment posting routes each line to qtyIn or qtyOut by its own direction", async () => {
  const { postStock } = await import("../src/lib/posting");
  const fake = createStockExecutor(99);
  const lines = [
    { itemId: 1, qty: 4, rate: 100, adjDirection: "in" },
    { itemId: 2, qty: 3, rate: 200, adjDirection: "out" },
    { itemId: 3, qty: 1, rate: 50 },
  ];

  // Global direction is "in" for ADJ; per-line direction must win for the "out" line.
  await postStock(20, "ADJ", "2026-12-26", null, lines, "in", "adjustment", null, null, fake.executor);
  const rows = fake.committed() as Array<{ itemId: number; qtyIn: string; qtyOut: string }>;
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => [r.qtyIn, r.qtyOut]), [["4", "0"], ["0", "3"], ["1", "0"]]);
  assert.deepEqual(rows.map((r) => r.itemId), [1, 2, 3]);
});
