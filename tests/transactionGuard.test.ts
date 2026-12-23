import { test, describe, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createSqliteAdapter, prisma } from "../src/db/client.js";

const TEAM = "T_TRANSACTION_GUARD";
const MODULE_ID = "guarded-module";

const pause = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

const templateData = (id: string) => ({
  id,
  teamId: TEAM,
  ownerUserId: "U1",
  name: id,
  channelId: "C1",
  speakerUserId: "U1",
  totalMinutes: 30,
  modulesJson: "[]",
});

const writeTemplate = (id: string) => prisma.meetupTemplate.create({ data: templateData(id) });
const countTemplates = () => prisma.meetupTemplate.count({ where: { teamId: TEAM } });

const createMeetup = (moduleId: string) =>
  prisma.meetup.create({
    data: {
      teamId: TEAM,
      title: "Guarded",
      channelId: "C1",
      speakerUserId: "U1",
      totalMinutes: 30,
      status: "COMPLETED",
      modules: {
        create: [
          { id: moduleId, title: "Topic", orderIndex: 0, percentage: 100, durationMinutes: 30, startOffsetMin: 0, endOffsetMin: 30 },
        ],
      },
    },
  });

/** Opens a transaction that writes, stays open for a moment and then rolls back. */
async function startFailingTransaction(): Promise<{ finished: Promise<unknown> }> {
  let markOpen = (): void => {};
  const opened = new Promise<void>((resolve) => {
    markOpen = resolve;
  });
  const finished = prisma
    .$transaction(async (tx) => {
      await tx.meetupTemplate.create({ data: templateData("undone") });
      markOpen();
      await pause(20);
      throw new Error("forced rollback");
    })
    .catch((error: unknown) => error);
  await opened;
  return { finished };
}

async function cleanUp(): Promise<void> {
  await prisma.meetup.deleteMany({ where: { teamId: TEAM } });
  await prisma.meetupTemplate.deleteMany({ where: { teamId: TEAM } });
}

describe("transaction guard", () => {
  beforeEach(cleanUp);
  after(async () => {
    await cleanUp();
    await prisma.$disconnect();
  });

  const insertSql = `INSERT INTO MeetupTemplate (id, teamId, ownerUserId, name, channelId, speakerUserId, totalMinutes, modulesJson, updatedAt)
    VALUES ('kept', '${TEAM}', 'U1', 'kept', 'C1', 'U1', 30, '[]', 0)`;
  const overlappingWrites: Array<[string, () => Promise<unknown>]> = [
    ["model query", () => writeTemplate("kept")],
    ["raw SQL statement", () => prisma.$executeRawUnsafe(insertSql)],
    ["raw SQL returning rows", () => prisma.$queryRawUnsafe(`${insertSql} RETURNING id`)],
    ["list transaction", () => prisma.$transaction([writeTemplate("kept")])],
    ["callback transaction", () => prisma.$transaction((tx) => tx.meetupTemplate.create({ data: templateData("kept") }))],
  ];
  for (const [name, write] of overlappingWrites) {
    test(`keeps a ${name} issued while another transaction rolls back`, async () => {
      const { finished } = await startFailingTransaction();
      await write();
      assert.equal(((await finished) as Error).message, "forced rollback");

      const stored = await prisma.meetupTemplate.findMany({ where: { teamId: TEAM } });
      assert.deepEqual(stored.map((template) => template.id), ["kept"]);
    });
  }

  test("keeps writes that overlap a meetup whose topics cannot be saved", async () => {
    await createMeetup(MODULE_ID);
    const attempts = 50;
    for (let attempt = 0; attempt < attempts; attempt++) {
      const rejected = assert.rejects(createMeetup(MODULE_ID), { code: "P2002" });
      for (let step = 0; step < attempt; step++) await Promise.resolve();
      await Promise.all([rejected, writeTemplate(`overlap-${attempt}`)]);
    }
    assert.equal(await countTemplates(), attempts);
    assert.equal(await prisma.meetup.count({ where: { teamId: TEAM } }), 1);
  });

  test("releases the turn after a commit, an error and a timeout", async () => {
    await prisma.$transaction((tx) => tx.meetup.findMany());
    await writeTemplate("after-commit");

    await (await startFailingTransaction()).finished;
    await writeTemplate("after-error");

    const expired = prisma.$transaction(
      async (tx) => {
        await tx.meetup.findMany();
        await pause(60);
        await tx.meetup.findMany();
      },
      { timeout: 20 }
    );
    await assert.rejects(expired, { code: "P2028" });
    await writeTemplate("after-timeout");

    await prisma.$transaction([writeTemplate("after-everything")]);
    assert.equal(await countTemplates(), 4);
  });

  test("releases the turn when a transaction gives up waiting", async () => {
    const { finished } = await startFailingTransaction();
    await assert.rejects(prisma.$transaction((tx) => tx.meetup.findMany(), { maxWait: 5 }), { code: "P2028" });
    await finished;
    await writeTemplate("after-wait");
    assert.equal(await countTemplates(), 1);
  });

  test("rolls back and continues when COMMIT fails", async () => {
    const directory = mkdtempSync(path.join(tmpdir(), "huddle-pace-guard-"));
    const adapter = createSqliteAdapter(`file:${directory}/commit.db`);
    const writer = await adapter.connect();
    const reader = await adapter.connect();
    const statement = (sql: string) => ({ sql, args: [], argTypes: [] });
    try {
      await writer.executeScript("PRAGMA busy_timeout = 0; CREATE TABLE items (id INTEGER);");
      const openRead = await reader.startTransaction();
      await openRead.queryRaw(statement("SELECT * FROM items"));

      const blocked = await writer.startTransaction();
      await blocked.executeRaw(statement("INSERT INTO items VALUES (1)"));
      await assert.rejects(blocked.executeRaw(statement("COMMIT")));
      await blocked.rollback();
      await openRead.executeRaw(statement("COMMIT"));
      await openRead.commit();

      const next = await writer.startTransaction();
      await next.executeRaw(statement("INSERT INTO items VALUES (2)"));
      await next.executeRaw(statement("COMMIT"));
      await next.commit();
      const stored = await reader.queryRaw(statement("SELECT id FROM items"));
      assert.deepEqual(stored.rows, [[2]]);
    } finally {
      await writer.dispose();
      await reader.dispose();
      rmSync(directory, { recursive: true });
    }
  });

  const misuses: Array<[string, () => unknown]> = [
    ["model queries", () => prisma.meetup.findMany()],
    ["raw SQL", () => prisma.$queryRaw`SELECT 1`],
    ["nested transactions", () => prisma.$transaction([])],
  ];
  for (const [name, misuse] of misuses) {
    test(`rejects ${name} on the general client inside a transaction at once`, async () => {
      const startedAt = Date.now();
      await assert.rejects(
        prisma.$transaction(async (tx) => {
          await tx.meetup.findMany();
          await misuse();
        }),
        /was used inside a transaction/
      );
      assert.ok(Date.now() - startedAt < 1000);
      await writeTemplate("after-misuse");
    });
  }

  test("leaves callers outside the transaction alone", async () => {
    const { finished } = await startFailingTransaction();
    assert.ok(Array.isArray(await prisma.meetup.findMany()));
    await finished;
  });
});
