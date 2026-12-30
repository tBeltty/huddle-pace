import { test, describe, before, beforeEach, after, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID } from "node:crypto";
import { App } from "@slack/bolt";
import { prisma } from "../src/db/client.js";
import { TimerWorker } from "../src/scheduler/timerWorker.js";
import { MeetupService } from "../src/services/meetupService.js";
import { getBotTokenForTeam } from "../src/slack/oauth/installationStore.js";
import { publishHomeTab, syncAllAppHomes } from "../src/slack/handlers/homeHandlers.js";

// A local stand-in for the Slack Web API that checks credentials the way Slack does: no token is
// `not_authed`, and a token only reaches the people and channels of its own workspace.

interface Workspace {
  teamId: string;
  token: string;
  user: string;
  channel: string;
}
interface Call {
  method: string;
  /** Workspace the token belongs to. Tokens themselves are never kept, so no failure can print one. */
  workspace: string | null;
  target?: string;
  error?: string;
}

const run = randomUUID().slice(0, 8);
const workspace = (name: string): Workspace => ({
  teamId: `T_${name}_${run}`,
  token: `fake-token-${randomUUID()}`,
  user: `U_${name}_${run}`,
  channel: `C_${name}_${run}`,
});
const alpha = workspace("ALPHA");
const beta = workspace("BETA");
const orphan = workspace("ORPHAN"); // Never gets an installation
const workspaces = [alpha, beta];
const teamIds = [alpha, beta, orphan].map((w) => w.teamId);
const huddleTs = `${Math.floor(Date.now() / 1000)}.000100`;

let calls: Call[] = [];

function answer(method: string, token: string | undefined, args: URLSearchParams) {
  const target = args.get("user_id") ?? args.get("user") ?? args.get("channel") ?? undefined;
  const owner = workspaces.find((w) => w.token === token);
  const reply = (body: Record<string, unknown>) => {
    calls.push({ method, workspace: owner?.teamId ?? null, target, error: body.error as string | undefined });
    return body;
  };
  if (!token) return reply({ ok: false, error: "not_authed" });
  if (!owner) return { ok: true, members: [], messages: [] }; // Another test file's workspace
  if (target && target !== owner.user && target !== owner.channel) {
    return reply({ ok: false, error: "user_not_found" });
  }
  if (method === "users.list") return reply({ ok: true, members: [{ id: owner.user }] });
  if (method === "users.info") return reply({ ok: true, user: { id: owner.user, tz: "Europe/Madrid" } });
  if (method === "conversations.history") {
    return reply({ ok: true, messages: [{ ts: huddleTs, subtype: "huddle_thread", room: { id: "R1", date_end: 0 } }] });
  }
  return reply({ ok: true, ts: "1700000000.000200", channel: target });
}

const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    const args = new URLSearchParams(body);
    const token = req.headers.authorization?.replace("Bearer ", "") || args.get("token") || undefined;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(answer(req.url!.replace(/^.*\//, ""), token, args)));
  });
});

let app: App;
let worker: any;
let warnings: string[] = [];
const envToken = process.env.SLACK_BOT_TOKEN;
const envSocketMode = process.env.SOCKET_MODE;

const published = () => calls.filter((c) => c.method === "views.publish");
const failed = () => calls.filter((c) => c.error);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The Home refresh is not awaited by the worker, so wait for it to reach Slack. */
async function waitForPublishes(count: number) {
  for (let i = 0; i < 100 && published().length < count; i++) await pause(30);
}

/** Waits until no request has arrived for a moment, so late ones do not leak into the next step. */
async function settle() {
  for (let seen = -1; seen !== calls.length; ) {
    seen = calls.length;
    await pause(200);
  }
}

async function createPace(w: Workspace, data: Record<string, unknown> = {}) {
  const pace = await MeetupService.createMeetup({
    title: `Pace ${w.teamId}`,
    totalMinutes: 60,
    channelId: w.channel,
    speakerUserId: w.user,
    createdByUserId: w.user,
    teamId: w.teamId,
    modules: [{ title: "Topic", percentage: 100 }],
  });
  return await prisma.meetup.update({ where: { id: pace.id }, data, include: { modules: true } });
}

const running = () => ({
  status: "ACTIVE",
  // Five seconds into a minute, so the elapsed minutes do not change while a test runs.
  startedAt: new Date(Date.now() - 10 * 60_000 - 5_000),
  trackerMessageTs: "1700000000.000200",
});

before(async () => {
  delete process.env.SLACK_BOT_TOKEN;
  process.env.SOCKET_MODE = "false"; // OAuth mode
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const slackApiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/`;
  // Like production in OAuth mode, app.client has no token of its own.
  app = new App({
    receiver: { init() {}, start: async () => {}, stop: async () => {} } as any,
    authorize: async () => ({}),
    clientOptions: { slackApiUrl, retryConfig: { retries: 0 } },
  });
  for (const w of workspaces) {
    await prisma.slackInstallation.create({ data: { teamId: w.teamId, botToken: w.token, installationData: "{}" } });
    await MeetupService.updateWorkspaceSettings(w.teamId, { timezone: "USER" });
  }
});

beforeEach(() => {
  calls = [];
  warnings = [];
  worker = new TimerWorker(app);
  for (const level of ["warn", "error"] as const) {
    mock.method(console, level, (...args: unknown[]) => {
      warnings.push(args.map((a) => (a instanceof Error ? a.message : typeof a === "string" ? a : JSON.stringify(a))).join(" "));
    });
  }
  // The test database is shared with other files, so a tick must only see the paces of this one.
  const getActive = MeetupService.getActiveMeetups.bind(MeetupService);
  mock.method(MeetupService, "getActiveMeetups", async (teamId?: string) =>
    (await getActive(teamId)).filter((m) => teamIds.includes(m.teamId))
  );
  mock.method(MeetupService, "markMissedMeetups", async () => []);
});

afterEach(async () => {
  await settle();
  mock.restoreAll();
  await prisma.meetup.deleteMany({ where: { teamId: { in: teamIds } } });
});

after(async () => {
  if (envToken !== undefined) process.env.SLACK_BOT_TOKEN = envToken;
  if (envSocketMode === undefined) delete process.env.SOCKET_MODE;
  else process.env.SOCKET_MODE = envSocketMode;
  await prisma.slackInstallation.deleteMany({ where: { teamId: { in: teamIds } } });
  await prisma.workspaceSettings.deleteMany({ where: { teamId: { in: teamIds } } });
  await prisma.$disconnect();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

/** Every call was accepted, and each speaker's Home was published with their own workspace's token. */
function assertOwnTokens() {
  assert.deepEqual(failed(), []);
  assert.deepEqual(
    published().map((c) => [c.workspace, c.target]).sort(),
    workspaces.map((w) => [w.teamId, w.user]).sort()
  );
  assert.deepEqual(warnings.filter((w) => w.includes("Could not verify Slack admin status")), []);
}

describe("background work uses the token of each workspace", () => {
  test("the Home refresh during a running pace", async () => {
    for (const w of workspaces) await createPace(w, running());
    await worker.tick();
    await waitForPublishes(2);
    assertOwnTokens();
  });

  test("the Home refresh when the Huddle ends", async () => {
    for (const w of workspaces) await createPace(w, { ...running(), threadTs: huddleTs });
    const history = mock.method(app.client.conversations, "history", async () => ({
      ok: true,
      messages: [{ ts: huddleTs, room: { has_ended: true } }],
    }) as any);
    try {
      await worker.tick();
    } finally {
      history.mock.restore();
    }
    await waitForPublishes(2);
    assertOwnTokens();
  });

  test("the notice and the Home refresh of a missed Huddle", async () => {
    const missed: any[] = [];
    for (const w of workspaces) missed.push(await createPace(w, { status: "MISSED", scheduledFor: new Date(Date.now() - 30 * 60_000) }));
    mock.method(MeetupService, "markMissedMeetups", async () => missed);
    await worker.tick();
    await waitForPublishes(2);
    assertOwnTokens();
    assert.equal(calls.filter((c) => c.method === "chat.postMessage").length, 2);
  });

  test("the automatic launch of a scheduled pace", async () => {
    const paces: any[] = [];
    for (const w of workspaces) paces.push(await createPace(w, { status: "SCHEDULED", scheduledFor: new Date() }));
    await worker.tick();
    for (const pace of paces) assert.equal((await MeetupService.getMeetupById(pace.id))?.status, "ACTIVE");
    await waitForPublishes(2);
    assert.deepEqual(failed(), []);
    for (const c of published()) assert.equal(workspaces.find((w) => w.teamId === c.workspace)?.user, c.target);
  });

  test("the Home refresh on boot, including the timezone of each person", async () => {
    await syncAllAppHomes(app);
    assertOwnTokens();
    assert.equal(calls.filter((c) => c.method === "users.info").length, 2);
  });
});

describe("a workspace without a token", () => {
  test("is logged once and does not stop the others", async () => {
    await createPace(orphan, running());
    await createPace(alpha, running());
    for (let i = 0; i < 3; i++) {
      await worker.tick();
      await settle();
    }
    assert.deepEqual(failed(), []);
    assert.deepEqual(published().map((c) => c.target), [alpha.user]);
    assert.equal(warnings.filter((w) => w.includes(orphan.teamId)).length, 1);
  });
});

describe("a token in the environment that belongs to another workspace", () => {
  beforeEach(() => {
    process.env.SLACK_BOT_TOKEN = alpha.token;
  });
  afterEach(() => {
    delete process.env.SLACK_BOT_TOKEN;
    process.env.SOCKET_MODE = "false";
  });
  // Booleans only, so a failure cannot print a token.
  const usesEnvToken = async (teamId: unknown) => (await getBotTokenForTeam(teamId as string)) === alpha.token;

  test("is never used for a workspace without its own in OAuth mode", async () => {
    await createPace(orphan, running());
    await createPace(beta, running());
    await worker.tick();
    await waitForPublishes(1);
    assert.deepEqual(failed(), []);
    assert.deepEqual([...new Set(calls.map((c) => c.workspace))], [beta.teamId]);
    assert.equal(warnings.filter((w) => w.includes(orphan.teamId)).length, 1);
  });

  test("is not used either when the workspace is unknown or the database read fails", async () => {
    assert.equal(await usesEnvToken(null), false);
    assert.equal(await usesEnvToken("default"), false);
    assert.equal(await usesEnvToken({ not: "a team id" }), false); // Prisma rejects the query
    assert.equal(warnings.filter((w) => w.includes("Failed to resolve bot token")).length, 1);
  });

  test("still serves the only workspace in Socket Mode", async () => {
    process.env.SOCKET_MODE = "true";
    assert.equal(await usesEnvToken("default"), true);
    assert.equal(await usesEnvToken(orphan.teamId), true);
    assert.equal(await usesEnvToken(beta.teamId), false);
    delete process.env.SOCKET_MODE; // Socket Mode is the default
    assert.equal(await usesEnvToken(orphan.teamId), true);
  });
});

describe("the Home refresh during a running pace", () => {
  test("is sent again only when the view changed", async () => {
    const pace = await createPace(alpha, running());
    await worker.tick();
    await waitForPublishes(1);
    await worker.tick();
    await pause(300);
    assert.equal(published().length, 1, "an identical view was published again");

    await prisma.meetup.update({ where: { id: pace.id }, data: { startedAt: new Date(Date.now() - 12 * 60_000 - 5_000) } });
    await worker.tick();
    await waitForPublishes(2);
    assert.equal(published().length, 2, "a changed view was not published");
  });

  test("always answers a person who opens Home, changed or not", async () => {
    await createPace(alpha, running());
    const client = new (app.client.constructor as any)(alpha.token, { slackApiUrl: app.client.slackApiUrl });
    await publishHomeTab(client, alpha.user, alpha.teamId);
    await publishHomeTab(client, alpha.user, alpha.teamId);
    assert.equal(published().length, 2);
  });
});
