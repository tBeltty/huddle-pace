import { test, describe, after, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { App } from "@slack/bolt";
import { prisma } from "../src/db/client.js";
import { TimerWorker } from "../src/scheduler/timerWorker.js";
import { MeetupService } from "../src/services/meetupService.js";
import { registerActionHandlers } from "../src/slack/handlers/actionHandlers.js";
import { registerHuddleHandlers } from "../src/slack/handlers/huddleHandlers.js";

const teamId = `T_TEST_${randomUUID()}`;
const channelId = "C_ACTIONS";
const speaker = "U_SPEAKER";
const threadTs = "1700000000.000100";

/** Slack rejects the whole message when two elements of one actions block share an action_id. */
function assertAcceptedBySlack(blocks: any[] = []) {
  for (const block of blocks.filter((b) => b.type === "actions")) {
    const ids = block.elements.map((e: any) => e.action_id);
    const repeated = ids.find((id: string, index: number) => ids.indexOf(id) !== index);
    if (repeated) throw new Error(`invalid_blocks: action_id "${repeated}" already exists`);
  }
}

let posted: any[] = [];

const receiver = { init() {}, start: async () => {}, stop: async () => {} };
const app = new App({
  receiver: receiver as any,
  authorize: async () => ({ botToken: "xoxb-test", botId: "B_TEST", botUserId: "U_BOT", teamId }),
});
// Every Slack client Bolt creates from here on answers locally, so nothing reaches the network.
const SlackWebClient = app.client.constructor as any;
SlackWebClient.prototype.apiCall = async (method: string, args: any) => {
  if (method === "chat.postMessage" || method === "chat.update") {
    assertAcceptedBySlack(args.blocks);
    if (method === "chat.postMessage") posted.push(args);
    return { ok: true, ts: "1700000000.000200", channel: args.channel };
  }
  return { ok: true, messages: [], user: { tz: "UTC" }, channel: { id: channelId, is_member: true } };
};
const client = new SlackWebClient("xoxb-test");
registerHuddleHandlers(app);
registerActionHandlers(app);

const sendEvent = (event: Record<string, unknown>) =>
  app.processEvent({
    ack: async () => {},
    body: { type: "event_callback", team_id: teamId, event: { channel: channelId, ...event } },
  } as any);

const click = (action_id: string, value: string) =>
  app.processEvent({
    ack: async () => {},
    body: {
      type: "block_actions",
      team: { id: teamId },
      user: { id: speaker },
      channel: { id: channelId },
      message: { ts: "1700000000.000200", thread_ts: threadTs },
      actions: [{ type: "button", block_id: "b", action_id, value }],
    },
  } as any);

const buttonsOf = (message: any): any[] => message.blocks.find((b: any) => b.type === "actions").elements;

async function createPace(totalMinutes = 30) {
  return await MeetupService.createMeetup({
    title: "Pace",
    totalMinutes,
    channelId,
    speakerUserId: speaker,
    teamId,
    modules: [{ title: "Topic", percentage: 100 }],
  });
}

/** Runs one worker tick that only sees a pace whose scheduled time is over. */
async function postTimeboxMessage() {
  const pace = await createPace();
  const running = await prisma.meetup.update({
    where: { id: pace.id },
    data: { status: "ACTIVE", startedAt: new Date(Date.now() - 31 * 60_000), trackerMessageTs: threadTs },
    include: { modules: true },
  });
  // The test database is shared, so the tick must not touch other paces.
  const active = mock.method(MeetupService, "getActiveMeetups", async () => [running] as any);
  const missed = mock.method(MeetupService, "markMissedMeetups", async () => []);
  try {
    await (new TimerWorker({ client } as any) as any).tick();
  } finally {
    active.mock.restore();
    missed.mock.restore();
  }
  return { pace, message: posted.find((m) => m.text.includes("Timebox Reached")) };
}

describe("messages with several buttons for the same action", () => {
  beforeEach(async () => {
    posted = [];
    await prisma.meetup.deleteMany({ where: { teamId } });
  });
  after(async () => {
    await prisma.meetup.deleteMany({ where: { teamId } });
    await prisma.$disconnect();
  });

  test("Slack accepts the standby card posted when a Huddle starts", async () => {
    await sendEvent({ type: "message", subtype: "huddle_thread", ts: threadTs, room: { id: "R1", date_end: 0 } });
    assert.equal(posted.length, 1, "the standby card was not delivered");
    assert.deepEqual(buttonsOf(posted[0]).map((b) => JSON.parse(b.value).minutes), [15, 25]);
  });

  test("Slack accepts the card posted when someone mentions the bot", async () => {
    await sendEvent({ type: "app_mention", user: speaker, ts: threadTs, text: "<@UBOT>" });
    assert.equal(posted.length, 1, "the duration card was not delivered");
    assert.deepEqual(buttonsOf(posted[0]).map((b) => JSON.parse(b.value).minutes), [15, 25]);
  });

  test("Slack accepts the message posted when the scheduled time is over", async () => {
    const { message } = await postTimeboxMessage();
    assert.ok(message, "the Timebox Reached message was not delivered");
    assert.equal(buttonsOf(message).length, 5);
  });

  test("each quick launch button starts a pace of its own length", async () => {
    await sendEvent({ type: "app_mention", user: speaker, ts: threadTs, text: "<@UBOT>" });
    for (const button of buttonsOf(posted[0])) await click(button.action_id, button.value);
    const paces = await prisma.meetup.findMany({ where: { teamId }, orderBy: { totalMinutes: "asc" } });
    assert.deepEqual(paces.map((p) => [p.totalMinutes, p.status]), [[15, "ACTIVE"], [25, "ACTIVE"]]);
  });

  test("each snooze button adds its own minutes", async () => {
    const { pace, message } = await postTimeboxMessage();
    for (const button of buttonsOf(message).slice(0, 3)) await click(button.action_id, button.value);
    assert.equal((await MeetupService.getMeetupById(pace.id))?.totalMinutes, 30 + 5 + 10 + 20);
  });

  test("buttons published with the previous action_ids keep working", async () => {
    await click("quick_launch_huddle_action", JSON.stringify({ minutes: 25, threadTs }));
    const [launched] = await prisma.meetup.findMany({ where: { teamId } });
    assert.deepEqual([launched?.totalMinutes, launched?.status], [25, "ACTIVE"]);

    await click("snooze_meetup_action", JSON.stringify({ meetupId: launched.id, minutes: 10 }));
    assert.equal((await MeetupService.getMeetupById(launched.id))?.totalMinutes, 35);
  });
});
