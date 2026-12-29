import { getScheduleContext, resolveZoneForUser } from "../utils/scheduleZone.js";
import { createHash } from "node:crypto";
import { App } from "@slack/bolt";
import { clientWithToken } from "../utils/slackClient.js";
import { MeetupService } from "../../services/meetupService.js";
import { buildHomeTabView, buildGuideModal } from "../ui/homeTab.js";
import { buildScheduleModal } from "../ui/scheduleModal.js";
import { buildPacingReportBlocks } from "../ui/reportBlock.js";
import { buildSettingsModal } from "../ui/settingsModal.js";
import { prisma } from "../../db/client.js";

/** Fingerprint of the last view Slack accepted for each person, by workspace and user. */
const lastPublishedViews = new Map<string, string>();

/**
 * Centralized publisher for a user's App Home view. With `onlyIfChanged`, a view identical to the
 * last one published is not sent again; periodic refreshes use it to stay clear of Slack's rate limits.
 */
export async function publishHomeTab(
  client: any,
  userId: string,
  teamId?: string,
  options: { onlyIfChanged?: boolean } = {}
): Promise<void> {
  const viewKey = `${teamId || "default"}:${userId}`;
  try {
    const [active, upcoming, manualStart, missed, zone] = await Promise.all([
      MeetupService.getActiveMeetups(teamId),
      MeetupService.getUpcomingMeetups(teamId),
      MeetupService.getManualStartMeetupsForTeam(teamId),
      MeetupService.getMissedMeetups(teamId),
      resolveZoneForUser(client, userId, teamId || "default"),
    ]);

    // The view shows no analytics, so none are computed: that would cost an admin lookup in Slack per refresh.
    const view = buildHomeTabView(active, upcoming, undefined, userId, { manualStartMeetups: manualStart, missedMeetups: missed, zone });
    const fingerprint = createHash("sha256").update(JSON.stringify(view)).digest("base64");
    if (options.onlyIfChanged && lastPublishedViews.get(viewKey) === fingerprint) return;

    await client.views.publish({
      user_id: userId,
      view,
    });
    lastPublishedViews.set(viewKey, fingerprint);
    console.info(`⚡ App Home tab published for user ${userId} (blocks: ${view.blocks.length})`);
  } catch (error: any) {
    lastPublishedViews.delete(viewKey);
    console.error(`Error publishing App Home tab for user ${userId}:`, error?.data || error.message || error);
  }
}

/**
 * Proactively pushes updated App Home views to all non-bot workspace members on server boot.
 */
export async function syncAllAppHomes(app: App): Promise<void> {
  try {
    const installations = await prisma.slackInstallation.findMany();
    for (const install of installations) {
      if (!install.botToken) continue;
      // Fetch workspace members using WebClient
      const teamClient = clientWithToken(app.client, install.botToken);
      const usersRes = (await teamClient.users.list({
        limit: 100,
      })) as any;

      const nonBots = (usersRes.members || []).filter(
        (m: any) => !m.is_bot && !m.deleted && m.id !== "USLACKBOT"
      );

      for (const member of nonBots) {
        await publishHomeTab(teamClient, member.id, install.teamId || undefined);
      }
    }
    console.info("⚡ Startup sync completed: Proactively updated App Home views across workspaces.");
  } catch (err: any) {
    console.warn("Notice: Startup sync of App Home tabs deferred:", err?.message || err);
  }
}

export function registerHomeHandlers(app: App) {
  // Publish Home tab whenever a user opens the App Home
  app.event("app_home_opened", async ({ event, client, context }) => {
    console.info(`📥 app_home_opened received for user ${event.user}, tab: ${(event as any).tab}`);
    const teamId = (event as any).view?.team_id || context.teamId;
    await publishHomeTab(client, event.user, teamId);
  });

  // Action: Open Schedule Modal from Home Tab button
  app.action("open_schedule_modal", async ({ ack, body, client }) => {
    const b = body as any;
    const triggerId = b.trigger_id;
    const currentUserId = b.user?.id;
    const teamId = b.team?.id;

    console.info(`🎯 open_schedule_modal clicked by user ${currentUserId} in team ${teamId}, trigger: ${triggerId?.slice(0, 15)}...`);

    try {
      const templates = await MeetupService.listTemplateOptions(teamId || "default", currentUserId).catch(() => []);
      const scheduleContext = await getScheduleContext(client, currentUserId, teamId || "default");
      const modalView = buildScheduleModal({
        ...scheduleContext,
        subtopicCount: 3,
        currentUserId,
        templates: templates,
      });

      await Promise.all([
        ack(),
        client.views.open({
          trigger_id: triggerId,
          view: modalView,
        }),
      ]);
      console.info(`✅ Schedule modal opened successfully for user ${currentUserId}`);
    } catch (error: any) {
      console.error("Error opening schedule modal from Home:", error?.data || error.message || error);
    }
  });

  // Action: Open Detailed Pacing Report Modal from Analytics button
  app.action("open_report_modal", async ({ ack, body, client, context }) => {
    const b = body as any;
    const triggerId = b.trigger_id;
    const teamId = b.team?.id || context.teamId;

    try {
      const [, stats] = await Promise.all([
        ack(),
        MeetupService.getReportViewer(client, b.user?.id, teamId).then((viewer) =>
          MeetupService.getPacingReportStats(30, teamId, viewer)
        ),
      ]);

      await client.views.open({
        trigger_id: triggerId,
        view: {
          type: "modal",
          title: {
            type: "plain_text",
            text: "Pacing Report",
            emoji: true,
          },
          close: {
            type: "plain_text",
            text: "Close",
          },
          blocks: buildPacingReportBlocks(stats, 30),
        },
      });
    } catch (error: any) {
      console.error("Error opening pacing report modal:", error?.data || error.message || error);
    }
  });

  // Action: Open Quick Guide Modal from Guide button
  app.action("open_guide_modal", async ({ ack, body, client }) => {
    const b = body as any;
    const triggerId = b.trigger_id;

    try {
      await Promise.all([
        ack(),
        client.views.open({
          trigger_id: triggerId,
          view: buildGuideModal(),
        }),
      ]);
    } catch (error: any) {
      console.error("Error opening guide modal:", error?.data || error.message || error);
    }
  });

  // Action: Open Settings Modal from Settings button
  app.action("open_settings_modal", async ({ ack, body, client, context }) => {
    const b = body as any;
    const triggerId = b.trigger_id;
    const teamId = b.team?.id || context.teamId || "default";
    const userId = b.user?.id;

    try {
      const [settings, canEdit] = await Promise.all([
        MeetupService.getWorkspaceSettings(teamId),
        userId ? MeetupService.isUserWorkspaceManager(client, userId, teamId) : Promise.resolve(false),
        ack(),
      ]);

      await client.views.open({
        trigger_id: triggerId,
        view: buildSettingsModal({
          teamId,
          reminderTextEnabled: settings.reminderTextEnabled,
          reminderImageEnabled: settings.reminderImageEnabled,
          reminderDmEnabled: settings.reminderDmEnabled,
          defaultPacingMode: settings.defaultPacingMode,
          flexibilityMode: settings.flexibilityMode,
          timezone: settings.timezone,
          managerUserIds: settings.managerUserIds,
          canEdit,
        }),
      });
    } catch (error: any) {
      console.error("Error opening settings modal from Home:", error?.data || error.message || error);
    }
  });

  // Backward-compatibility: If a user clicks Refresh on a cached legacy view
  app.action("refresh_home_tab", async ({ ack, body, client, context }) => {
    await ack();
    const b = body as any;
    const teamId = b.team?.id || context.teamId;
    const userId = b.user?.id;
    if (userId) {
      await publishHomeTab(client, userId, teamId);
    }
  });

  // Backward-compatibility: If a user clicks any sub-tab button on a cached view
  app.action("nav_tab_meetups", async ({ ack, body, client, context }) => {
    await ack();
    const b = body as any;
    const teamId = b.team?.id || context.teamId;
    const userId = b.user?.id;
    if (userId) {
      await publishHomeTab(client, userId, teamId);
    }
  });

  app.action("nav_tab_analytics", async ({ ack, body, client, context }) => {
    const b = body as any;
    const triggerId = b.trigger_id;
    const teamId = b.team?.id || context.teamId;

    try {
      const [, stats] = await Promise.all([
        ack(),
        MeetupService.getReportViewer(client, b.user?.id, teamId).then((viewer) =>
          MeetupService.getPacingReportStats(30, teamId, viewer)
        ),
        publishHomeTab(client, b.user?.id, teamId),
      ]);

      if (triggerId) {
        await client.views.open({
          trigger_id: triggerId,
          view: {
            type: "modal",
            title: { type: "plain_text", text: "Pacing Report", emoji: true },
            close: { type: "plain_text", text: "Close" },
            blocks: buildPacingReportBlocks(stats, 30),
          },
        });
      }
    } catch (error: any) {
      console.error("Error handling legacy nav_tab_analytics:", error?.message || error);
    }
  });

  app.action("nav_tab_guide", async ({ ack, body, client, context }) => {
    const b = body as any;
    const triggerId = b.trigger_id;
    const teamId = b.team?.id || context.teamId;

    try {
      await Promise.all([
        ack(),
        publishHomeTab(client, b.user?.id, teamId),
        triggerId
          ? client.views.open({
              trigger_id: triggerId,
              view: buildGuideModal(),
            })
          : Promise.resolve(),
      ]);
    } catch (error: any) {
      console.error("Error handling legacy nav_tab_guide:", error?.message || error);
    }
  });
}
