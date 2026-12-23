import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/db/client.js";

const TEAM = "T_LEGACY_DATES";
const LEGACY_EARLY = new Date("2026-06-15T11:59:59.999Z");
const NEW_MIDDLE = new Date("2026-06-15T12:00:00.000Z");
const LEGACY_LATE = new Date("2026-06-15T12:00:00.001Z");

/** Writes a meetup the way Prisma 6 stored it: dates as integer Unix milliseconds. */
async function insertLegacyMeetup(id: string, date: Date): Promise<void> {
  const stored = date.getTime();
  await prisma.$executeRaw`
    INSERT INTO Meetup (id, teamId, title, channelId, speakerUserId, totalMinutes, status, scheduledFor, createdAt, updatedAt)
    VALUES (${id}, ${TEAM}, 'Legacy', 'C1', 'U1', 30, 'COMPLETED', ${stored}, ${stored}, ${stored})`;
}

describe("dates written before Prisma 7", () => {
  before(async () => {
    await prisma.meetup.deleteMany({ where: { teamId: TEAM } });
    await insertLegacyMeetup("legacy-late", LEGACY_LATE);
    await insertLegacyMeetup("legacy-early", LEGACY_EARLY);
    await prisma.meetup.create({
      data: {
        id: "new-middle",
        teamId: TEAM,
        title: "New",
        channelId: "C1",
        speakerUserId: "U1",
        totalMinutes: 30,
        status: "COMPLETED",
        scheduledFor: NEW_MIDDLE,
      },
    });
  });

  after(async () => {
    await prisma.meetup.deleteMany({ where: { teamId: TEAM } });
    await prisma.$disconnect();
  });

  test("are read with millisecond precision", async () => {
    const meetup = await prisma.meetup.findUniqueOrThrow({ where: { id: "legacy-early" } });
    assert.deepEqual(meetup.scheduledFor, LEGACY_EARLY);
  });

  test("share one storage format with new dates", async () => {
    const formats = await prisma.$queryRaw`
      SELECT DISTINCT typeof(scheduledFor) AS scheduled, typeof(createdAt) AS created, typeof(updatedAt) AS updated
      FROM Meetup WHERE teamId = ${TEAM}`;
    assert.deepEqual(formats, [{ scheduled: "integer", created: "integer", updated: "integer" }]);
  });

  test("sort and filter together with new dates", async () => {
    const ordered = await prisma.meetup.findMany({ where: { teamId: TEAM }, orderBy: { scheduledFor: "asc" } });
    assert.deepEqual(ordered.map((m) => m.id), ["legacy-early", "new-middle", "legacy-late"]);

    const due = await prisma.meetup.findMany({
      where: { teamId: TEAM, scheduledFor: { lte: NEW_MIDDLE } },
      orderBy: { scheduledFor: "desc" },
    });
    assert.deepEqual(due.map((m) => m.id), ["new-middle", "legacy-early"]);
  });
});
