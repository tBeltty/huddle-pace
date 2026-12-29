import { test, after, mock } from "node:test";
import assert from "node:assert/strict";
import { App } from "@slack/bolt";
import { prisma } from "../src/db/client.js";
import { registerHuddleHandlers } from "../src/slack/handlers/huddleHandlers.js";

after(() => prisma.$disconnect());

test("user_huddle_changed logs each set of field names once and none of the values", async () => {
  const app = new App({
    receiver: { init() {}, start: async () => {}, stop: async () => {} } as any,
    authorize: async () => ({ botToken: "fake-token", botId: "B_TEST", botUserId: "U_BOT" }),
  });
  registerHuddleHandlers(app);

  const event = (n: number, extraProfile: object = {}) => ({
    type: "user_huddle_changed",
    cache_ts: 777000 + n,
    event_ts: `777000.${n}`,
    user: {
      id: `U_SECRET_${n}`,
      team_id: "T_SECRET",
      name: `secret-login-${n}`,
      profile: {
        real_name: `Secret Name ${n}`,
        email: `secret-${n}@example.com`,
        fields: { XfSECRET: { value: "secret-custom", alt: "" } },
        ...extraProfile,
      },
    },
  });
  const send = (e: object) =>
    app.processEvent({ ack: async () => {}, body: { type: "event_callback", team_id: "T_SECRET", event: e } } as any);

  const lines: string[] = [];
  const info = mock.method(console, "info", (...args: unknown[]) => void lines.push(args.join(" ")));
  try {
    await send(event(1));
    await send(event(2)); // Same fields, another person
    await send(event(3, { status_text: "secret-status" }));
    await send({ type: "user_huddle_changed", user: "U_SECRET_4" }); // No user object at all
  } finally {
    info.mock.restore();
  }

  const shapes = lines.filter((line) => line.includes("new event shape"));
  assert.deepEqual(shapes, [
    "user_huddle_changed new event shape: event=[cache_ts,event_ts,type,user] user=[id,name,profile,team_id] profile=[email,fields,real_name]",
    "user_huddle_changed new event shape: event=[cache_ts,event_ts,type,user] user=[id,name,profile,team_id] profile=[email,fields,real_name,status_text]",
    "user_huddle_changed new event shape: event=[type,user] user=[(missing)] profile=[(missing)]",
  ]);
  for (const line of shapes) assert.doesNotMatch(line, /secret|777000|example\.com/i);
});
