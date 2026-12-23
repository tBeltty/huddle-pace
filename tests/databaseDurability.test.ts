import { test, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/db/client.js";

after(() => prisma.$disconnect());

test("the client syncs every commit to disk, in WAL mode too", async () => {
  await prisma.$queryRaw`PRAGMA journal_mode = WAL`;
  assert.deepEqual(await prisma.$queryRaw`PRAGMA journal_mode`, [{ journal_mode: "wal" }]);
  // 2 is FULL.
  assert.deepEqual(await prisma.$queryRaw`PRAGMA synchronous`, [{ synchronous: 2n }]);
});
