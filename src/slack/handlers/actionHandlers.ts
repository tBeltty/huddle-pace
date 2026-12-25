import type { SlackClient } from "../utils/slackClient.js";
import { resolveZoneForUser } from "../utils/scheduleZone.js";
import { formatEventTime } from "../../utils/timezone.js";
import { App } from "@slack/bolt";
import { MeetupService } from "../../services/meetupService.js";
import { buildLiveTrackerBlocks } from "../ui/trackerBlock.js";
import { formatMinutes } from "../../utils/progressBar.js";
import { findChannelHuddles } from "../utils/huddleDiscovery.js";
import { buildHuddleSelectionModal } from "../ui/huddleSelectModal.js";
import { ensureBotInChannel } from "../utils/channelUtils.js";
import { publishHomeTab } from "./homeHandlers.js";
import { buildAppHomeDeepLink } from "../utils/deepLinks.js";
import { formatModuleStartingText } from "../../utils/pacingMessages.js";

interface MissedMeetup {
  id: string;
  teamId: string;
  channelId: string;
  title: string;
  speakerUserId: string;
  scheduledFor: Date | null;
  createdByUserId: string | null;
}

/**
 * Validates whether the user triggering an action is an authorized speaker/organizer.
 */
export function isUserAuthorizedForMeetup(speakerUserId: string, userId?: string): boolean {
  if (!userId) return false;
  const speakerIds = MeetupService.parseSpeakerIds(speakerUserId);
  return speakerIds.includes(userId);
}

/**
 * Privately DMs the designated speaker(s) that HuddlePace bot auto-launched their scheduled session,
 * instead of announcing it in the shared channel/thread. Tracks the DM so it can be cleaned
 * up automatically once the session concludes.
 */
export async function notifySpeakersOfAutoLaunch(client: any, meetup: any, botToken?: string) {
  if (!meetup.reminderDmEnabled) return;
  const speakerIds = MeetupService.parseSpeakerIds(meetup.speakerUserId);
  const text = `🛫 *Huddle Detected!* HuddlePace bot has automatically launched your scheduled session: *"${meetup.title}"* (${meetup.totalMinutes}m).\nLive pacing has started in the Huddle thread!`;

  for (const speakerId of speakerIds) {
    try {
      const res = await client.chat.postMessage({
        token: botToken,
        channel: speakerId,
        text,
      });
      if (res?.ts && res?.channel) {
        await MeetupService.recordDmMessage(meetup.id, res.channel as string, res.ts as string);
      }
    } catch (err) {
      console.warn(`Failed to send auto-launch DM to speaker ${speakerId}:`, err);
    }
  }
}

/**
 * Privately DMs the person who created a pace that no Huddle started in its capture window,
 * with a button to pick a new time. Paces created before creators were recorded have no
 * creator, so their speakers get the notice instead.
 */
export async function notifyCreatorOfMissedHuddle(client: SlackClient, meetup: MissedMeetup, botToken?: string) {
  const recipients = meetup.createdByUserId ? [meetup.createdByUserId] : MeetupService.parseSpeakerIds(meetup.speakerUserId);
  for (const recipientId of recipients) {
    try {
      const zone = await resolveZoneForUser(client, recipientId, meetup.teamId);
      const when = meetup.scheduledFor ? formatEventTime(meetup.scheduledFor, zone) : "its scheduled time";
      const text = `⏳ No Huddle started in <#${meetup.channelId}> around ${when}, so *"${meetup.title}"* did not start. Pick a new time and HuddlePace will watch for a Huddle again.`;
      await client.chat.postMessage({
        token: botToken,
        channel: recipientId,
        text,
        blocks: [
          { type: "section", text: { type: "mrkdwn", text } },
          {
            type: "actions",
            elements: [
              {
                type: "button",
                text: { type: "plain_text", text: "🔁 Reschedule", emoji: true },
                style: "primary",
                value: meetup.id,
                action_id: "edit_scheduled_meetup_action",
              },
            ],
          },
        ],
      });
    } catch (err) {
      console.warn(`Failed to send missed-Huddle DM to ${recipientId} (meetupId=${meetup.id}):`, err);
    }
  }
}

/**
 * Launches a SCHEDULED or MANUAL_START meetup and attaches its live tracker to the Huddle thread (or channel feed). Returns false when it was not launched
 * (missing, already running, or claimed by another caller a moment earlier).
 */
export async function launchMeetupInThread(
  client: any,
  meetupId: string,
  threadTs?: string,
  options?: { skipSpeakerDm?: boolean }
): Promise<boolean> {
  const meetup = await MeetupService.getMeetupById(meetupId);
  if (!meetup) {
    console.error(`Meetup ${meetupId} not found.`);
    return false;
  }

  if (meetup.status === "ACTIVE" || meetup.status === "JUST_CHATTING") {
    return false; // Already in progress
  }

  // Claim first: whoever flips the status owns the launch, so concurrent Huddle events,
  // co-speakers and the timer worker cannot post two trackers for one meetup.
  const previousStatus = await MeetupService.claimMeetupForLaunch(meetup.id);
  if (!previousStatus) return false;

  const initialModule = meetup.modules[0];
  const nextModule = meetup.modules[1] || null;

  let trackerMsg: any;
  try {
    // 1. Ensure bot is present in channel (auto-joins public channels)
    await ensureBotInChannel(client, meetup.channelId);

    // 2. Post live tracker message (in Huddle thread or main feed)
    trackerMsg = await client.chat.postMessage({
      channel: meetup.channelId,
      thread_ts: threadTs || undefined,
      text: `⏱️ *Live Tracker Started: ${meetup.title}*`,
      blocks: buildLiveTrackerBlocks({
        meetupId: meetup.id,
        title: meetup.title,
        totalMinutes: meetup.totalMinutes,
        speakerUserId: meetup.speakerUserId,
        elapsedMinutes: 0,
        currentModuleName: initialModule?.title || "Introduction",
        moduleRemainingMinutes: initialModule?.durationMinutes || meetup.totalMinutes,
        nextModuleName: nextModule?.title || null,
        pacingMode: (meetup.pacingMode as any) || "FREEFORM",
      }),
    });
  } catch (err) {
    await MeetupService.releaseLaunchClaim(meetup.id, previousStatus, meetup.manualStartCode);
    throw err;
  }

  // 2. Update DB record with startedAt, tracker message TS, and Huddle thread TS
  await MeetupService.startMeetup(
    meetup.id,
    trackerMsg.ts as string,
    threadTs || (trackerMsg.ts as string)
  );

  // 3. Send private introductory pacing DM to all assigned speakers (only if reminderDmEnabled) and refresh their App Home
  const speakerIds = MeetupService.parseSpeakerIds(meetup.speakerUserId);
  for (const spkId of speakerIds) {
    if (meetup.reminderDmEnabled && !options?.skipSpeakerDm) {
      try {
        const res = await client.chat.postMessage({
          channel: spkId,
          text: `🚀 *Meetup Started: ${meetup.title}*\nYour live tracker is running in <#${meetup.channelId}>${threadTs ? " inside the selected Huddle chat" : ""}.\nYou will receive private pacing alerts here as you transition between modules.`,
        });
        if (res?.ts && res?.channel) {
          await MeetupService.recordDmMessage(meetup.id, res.channel as string, res.ts as string);
        }
      } catch (err: any) {
        console.warn(`Failed to send start DM to speaker ${spkId}:`, err);
      }
    }

    publishHomeTab(client, spkId, meetup.teamId).catch(() => {});
  }
  return true;
}


export function registerActionHandlers(app: App) {
  // Action: Start a scheduled meetup
  app.action("start_scheduled_meetup_action", async ({ ack, body, client }) => {
    await ack();
    try {
      const b = body as any;
      const meetupId = b.actions[0].value;
      const meetup = await MeetupService.getMeetupById(meetupId);

      if (!meetup) {
        console.error(`Meetup ${meetupId} not found.`);
        return;
      }

      if (!isUserAuthorizedForMeetup(meetup.speakerUserId, b.user?.id)) {
        try {
          await client.chat.postEphemeral({
            channel: b.channel?.id || meetup.channelId,
            user: b.user?.id,
            thread_ts: b.message?.thread_ts || b.message?.ts || meetup.threadTs || undefined,
            text: "⚠️ *Access Denied:* Only the designated speaker(s) or organizer can start this meetup.",
          });
        } catch {}
        return;
      }

      if (meetup.status === "ACTIVE" || meetup.status === "JUST_CHATTING") {
        return; // Already in progress
      }

      // Check if threadTs was explicitly pre-selected during schedule creation
      if (meetup.threadTs && meetup.threadTs !== "auto" && meetup.threadTs !== "main") {
        await launchMeetupInThread(client, meetupId, meetup.threadTs);
        return;
      }

      if (meetup.threadTs === "main") {
        await launchMeetupInThread(client, meetupId, undefined);
        return;
      }

      // Mode is "auto" or unset: scan channel for active Huddles
      const huddles = await findChannelHuddles(client, meetup.channelId);
      const active = huddles.filter((h) => h.isActive);

      // Disambiguate if multiple active Huddles exist
      if (active.length > 1 && b.trigger_id) {
        await client.views.open({
          trigger_id: b.trigger_id,
          view: buildHuddleSelectionModal(meetup.id, meetup.title, meetup.channelId, active),
        });
        return;
      }

      const targetThreadTs = active.length >= 1 ? active[0].ts : undefined;
      await launchMeetupInThread(client, meetupId, targetThreadTs);

      // Auto-refresh App Home for the user who initiated the action
      if (b.user?.id) {
        publishHomeTab(client, b.user.id, b.team?.id).catch(() => {});
      }
    } catch (error) {
      console.error("Error starting meetup from action button:", error);
    }
  });

  // Action: Quick Launch from Huddle standby presence card
  // Slack needs a different action_id per button in a block, so the minutes are a suffix.
  // The id without a suffix belongs to messages published before that.
  app.action(/^quick_launch_huddle_action(_\d+)?$/, async ({ ack, body, client }) => {
    await ack();
    try {
      const b = body as any;
      const payload = JSON.parse(b.actions[0]?.value || "{}");
      const minutes = parseInt(payload.minutes, 10) || 15;
      const threadTs = payload.threadTs || b.message?.thread_ts || b.message?.ts;
      const channelId = b.channel?.id;
      const userId = b.user?.id;
      const teamId = b.team?.id;

      if (!channelId || !userId) return;

      // Ensure bot is in channel
      await ensureBotInChannel(client, channelId, userId);

      const title = `${minutes}m Huddle Sync`;
      const modules = [
        { title: "Context & Intro", percentage: 20 },
        { title: "Core Topic", percentage: 60 },
        { title: "Wrap-up & Next Steps", percentage: 20 },
      ];

      const newMeetup = await MeetupService.createMeetup({
        title,
        totalMinutes: minutes,
        channelId,
        speakerUserId: userId,
        createdByUserId: userId,
        threadTs,
        teamId,
        modules,
      });

      await launchMeetupInThread(client, newMeetup.id, threadTs);

      // Clean up the standby card or update it in-place
      if (b.message?.ts) {
        await client.chat.update({
          channel: channelId,
          ts: b.message.ts,
          text: `🛫 *Flight Launched:* Started *"${title}"* (${minutes}m) in this Huddle!`,
          blocks: [
            {
              type: "section",
              text: {
                type: "mrkdwn",
                text: `🛫 *Flight Launched:* <@${userId}> started *"${title}"* (${minutes}m). Live flight tracker is active!`,
              },
            },
          ],
        }).catch(() => {});
      }
    } catch (err) {
      console.error("Error launching quick meetup from standby card:", err);
    }
  });

  // Action: Skip / Advance immediately to next module
  app.action("next_module_action", async ({ ack, body, client }) => {
    await ack();
    try {
      const b = body as any;
      const meetupId = b.actions[0].value;
      const meetup = await MeetupService.getMeetupById(meetupId);

      if (!meetup || !meetup.startedAt) return;

      if (!isUserAuthorizedForMeetup(meetup.speakerUserId, b.user?.id)) {
        try {
          await client.chat.postEphemeral({
            channel: b.channel?.id || meetup.channelId,
            user: b.user?.id,
            thread_ts: b.message?.thread_ts || b.message?.ts || meetup.threadTs || undefined,
            text: "⚠️ *Access Denied:* Only designated speaker(s) can skip to the next module.",
          });
        } catch {}
        return;
      }

      const updated = await MeetupService.skipToNextModule(meetupId);
      if (!updated) return;

      const currentStatus = MeetupService.getCurrentModule(updated);
      const elapsedMinutes = currentStatus?.elapsedMinutes || 0;

      // 1. Update live tracker block in-place
      if (updated.trackerMessageTs) {
        await client.chat.update({
          channel: updated.channelId,
          ts: updated.trackerMessageTs,
          text: `⏱️ Meetup Progress: ${updated.title} (${elapsedMinutes}/${updated.totalMinutes}m)`,
          blocks: buildLiveTrackerBlocks({
            meetupId: updated.id,
            title: updated.title,
            totalMinutes: updated.totalMinutes,
            speakerUserId: updated.speakerUserId,
            elapsedMinutes,
            currentModuleName: currentStatus?.module?.title || "Discussion",
            moduleRemainingMinutes: currentStatus?.remainingMinutes || 0,
            nextModuleName: currentStatus?.nextModule ? currentStatus.nextModule.title : null,
            isOvertime: elapsedMinutes >= updated.totalMinutes,
            pacingMode: (updated.pacingMode as any) || "FREEFORM",
          }),
        }).catch(() => {});
      }

      // 2. Notify about the transition
      if (currentStatus?.module) {
        const transitionNotice = formatModuleStartingText(currentStatus.module.title, currentStatus.module.durationMinutes);
        if (updated.reminderDmEnabled) {
          const speakerIds = MeetupService.parseSpeakerIds(updated.speakerUserId);
          for (const spkId of speakerIds) {
            await client.chat.postMessage({
              channel: spkId,
              text: transitionNotice,
            }).catch(() => {});
          }
        } else {
          await client.chat.postMessage({
            channel: updated.channelId,
            thread_ts: updated.threadTs || updated.trackerMessageTs || undefined,
            text: transitionNotice,
            blocks: [
              {
                type: "context",
                elements: [
                  {
                    type: "mrkdwn",
                    text: transitionNotice,
                  },
                ],
              },
            ],
          }).catch(() => {});
        }
      }

      // 3. Proactively refresh App Home for speakers
      const speakerIds = MeetupService.parseSpeakerIds(updated.speakerUserId);
      const usersToRefresh = Array.from(new Set([b.user?.id, ...speakerIds].filter(Boolean)));
      for (const uid of usersToRefresh) {
        publishHomeTab(client, uid, b.team?.id).catch(() => {});
      }
    } catch (error) {
      console.error("Error advancing to next module:", error);
    }
  });

  // Action: Switch to Just Chatting mode
  app.action("switch_to_chatting_action", async ({ ack, body, client }) => {
    await ack();
    try {
      const b = body as any;
      const meetupId = b.actions[0].value;
      const meetup = await MeetupService.getMeetupById(meetupId);

      if (!meetup || !meetup.startedAt) return;

      if (!isUserAuthorizedForMeetup(meetup.speakerUserId, b.user?.id)) {
        try {
          await client.chat.postEphemeral({
            channel: b.channel?.id || meetup.channelId,
            user: b.user?.id,
            thread_ts: b.message?.thread_ts || b.message?.ts || meetup.threadTs || undefined,
            text: "⚠️ *Access Denied:* Only the designated speaker(s) can switch this session to casual chatting.",
          });
        } catch {}
        return;
      }

      await MeetupService.switchToJustChatting(meetupId);

      const elapsedMinutes = Math.floor((Date.now() - new Date(meetup.startedAt).getTime()) / (60 * 1000));

      // Update tracker message in-place with the warm Just Chatting banner
      if (meetup.trackerMessageTs) {
        await client.chat.update({
          channel: meetup.channelId,
          ts: meetup.trackerMessageTs,
          text: `☕ *Formal Agenda Complete — Casual Chatting: ${meetup.title}*`,
          blocks: buildLiveTrackerBlocks({
            meetupId: meetup.id,
            title: meetup.title,
            totalMinutes: meetup.totalMinutes,
            speakerUserId: meetup.speakerUserId,
            elapsedMinutes,
            currentModuleName: "Just Chatting",
            moduleRemainingMinutes: 0,
            nextModuleName: null,
            isChatting: true,
            chattingElapsedMinutes: 0,
          }),
        });
      }

      // Notify that formal pacing is now complete
      const speakerIds = MeetupService.parseSpeakerIds(meetup.speakerUserId);
      const chattingNotice = `☕ *Formal Agenda Finished:* '${meetup.title}' wrapped up at *${elapsedMinutes}m* (budget: ${meetup.totalMinutes}m). The session is now in casual chat mode. Pacing alerts are complete!`;
      if (meetup.reminderDmEnabled) {
        for (const spkId of speakerIds) {
          await client.chat.postMessage({
            channel: spkId,
            text: chattingNotice,
          }).catch(() => {});
        }
      } else {
        await client.chat.postMessage({
          channel: meetup.channelId,
          thread_ts: meetup.threadTs || meetup.trackerMessageTs || undefined,
          text: chattingNotice,
          blocks: [
            {
              type: "context",
              elements: [
                {
                  type: "mrkdwn",
                  text: chattingNotice,
                },
              ],
            },
          ],
        }).catch(() => {});
      }

      // Auto-refresh App Home for triggering user and all speakers
      const usersToRefresh = Array.from(new Set([b.user?.id, ...speakerIds].filter(Boolean)));
      for (const uid of usersToRefresh) {
        publishHomeTab(client, uid, b.team?.id).catch(() => {});
      }
    } catch (error) {
      console.error("Error switching to Just Chatting:", error);
    }
  });

  // Action: Snooze / Extend meetup duration (+5m, +10m, +20m)
  // Slack needs a different action_id per button in a block, so the minutes are a suffix.
  // The id without a suffix belongs to messages published before that.
  app.action(/^snooze_meetup_action(_\d+)?$/, async ({ ack, body, client }) => {
    await ack();
    try {
      const b = body as any;
      const payload = JSON.parse(b.actions[0]?.value || "{}");
      const { meetupId, minutes } = payload;
      const additionalMin = parseInt(minutes, 10);
      if (!meetupId || isNaN(additionalMin) || additionalMin <= 0) return;

      const meetup = await MeetupService.getMeetupById(meetupId);
      if (!meetup) return;

      if (!isUserAuthorizedForMeetup(meetup.speakerUserId, b.user?.id)) {
        try {
          await client.chat.postEphemeral({
            channel: b.channel?.id || meetup.channelId,
            user: b.user?.id,
            thread_ts: b.message?.thread_ts || b.message?.ts || meetup.threadTs || undefined,
            text: "⚠️ *Access Denied:* Only designated speaker(s) can snooze or extend the session timebox.",
          });
        } catch {}
        return;
      }

      const updated = await MeetupService.extendMeetup(meetupId, additionalMin);
      const elapsedMinutes = updated.startedAt
        ? Math.floor((Date.now() - new Date(updated.startedAt).getTime()) / (60 * 1000))
        : 0;
      const currentMod = MeetupService.getCurrentModule(updated);

      // 1. Update live tracker block in-place with the extended budget
      if (updated.trackerMessageTs) {
        await client.chat.update({
          channel: updated.channelId,
          ts: updated.trackerMessageTs,
          text: `⏱️ Meetup Progress: ${updated.title} (${elapsedMinutes}/${updated.totalMinutes}m)`,
          blocks: buildLiveTrackerBlocks({
            meetupId: updated.id,
            title: updated.title,
            totalMinutes: updated.totalMinutes,
            speakerUserId: updated.speakerUserId,
            elapsedMinutes,
            currentModuleName: currentMod?.module?.title || "Discussion",
            moduleRemainingMinutes: currentMod?.remainingMinutes || additionalMin,
            nextModuleName: currentMod?.nextModule ? currentMod.nextModule.title : null,
            isOvertime: elapsedMinutes >= updated.totalMinutes,
            pacingMode: (updated.pacingMode as any) || "FREEFORM",
          }),
        }).catch(() => {});
      }

      // 2. Post brief confirmation in the thread
      await client.chat.postMessage({
        channel: updated.channelId,
        thread_ts: updated.threadTs || undefined,
        text: `⏱️ *Flight Time Extended:* Added *+${additionalMin}m* to the session budget (New total: *${updated.totalMinutes}m*). Pacing tracker updated!`,
      }).catch(() => {});

      // 3. Proactively refresh App Home for speakers
      const speakerIds = MeetupService.parseSpeakerIds(updated.speakerUserId);
      const usersToRefresh = Array.from(new Set([b.user?.id, ...speakerIds].filter(Boolean)));
      for (const uid of usersToRefresh) {
        publishHomeTab(client, uid, b.team?.id).catch(() => {});
      }
    } catch (error) {
      console.error("Error extending meetup timebox:", error);
    }
  });

  // Action: Conclude an active meetup
  app.action("conclude_meetup_action", async ({ ack, body, client }) => {
    await ack();
    try {
      const b = body as any;
      const meetupId = b.actions[0].value;
      const meetup = await MeetupService.getMeetupById(meetupId);

      if (!meetup) return;

      if (!isUserAuthorizedForMeetup(meetup.speakerUserId, b.user?.id)) {
        try {
          await client.chat.postEphemeral({
            channel: b.channel?.id || meetup.channelId,
            user: b.user?.id,
            thread_ts: b.message?.thread_ts || b.message?.ts || meetup.threadTs || undefined,
            text: "⚠️ *Access Denied:* Only the designated speaker(s) can conclude this session.",
          });
        } catch {}
        return;
      }

      const concluded = await MeetupService.concludeMeetup(meetupId);
      await MeetupService.cleanupReminderDMs(concluded, client);

      const started = meetup.startedAt ? new Date(meetup.startedAt).getTime() : Date.now();
      const formalEnded = meetup.formalEndsAt ? new Date(meetup.formalEndsAt).getTime() : Date.now();
      const ended = Date.now();

      const formalMinutes = Math.max(1, Math.round((formalEnded - started) / (60 * 1000)));
      const chatMinutes = Math.max(0, Math.round((ended - formalEnded) / (60 * 1000)));

      const speakers = MeetupService.formatSpeakerMentions(meetup.speakerUserId);

      // Update the channel message in-place to the completed state
      if (meetup.trackerMessageTs) {
        await client.chat.update({
          channel: meetup.channelId,
          ts: meetup.trackerMessageTs,
          text: `🏁 *Meetup Concluded: ${meetup.title}*`,
          blocks: [
            {
              type: "header",
              text: {
                type: "plain_text",
                text: `🏁 Concluded: ${meetup.title}`,
                emoji: true,
              },
            },
            {
              type: "section",
              text: {
                type: "mrkdwn",
                text: `🎉 *This meetup has officially concluded.*\n\n• *Formal Duration:* ${formatMinutes(formalMinutes)} (Scheduled: ${formatMinutes(meetup.totalMinutes)})\n${chatMinutes > 0 ? `• *Casual Chatting:* ${formatMinutes(chatMinutes)}\n` : ""}• *Speakers:* ${speakers}\n\n🦅 Great pacing — logged and ready for next time.`,
              },
            },
            {
              type: "context",
              elements: [
                {
                  type: "mrkdwn",
                  text: `📊 View workspace pacing reports and schedules in <${buildAppHomeDeepLink({ teamId: meetup.teamId })}|App Home>`,
                },
              ],
            },
          ],
        });
      }

      // Notify the speakers
      const speakerIds = MeetupService.parseSpeakerIds(meetup.speakerUserId);
      for (const spkId of speakerIds) {
        await client.chat.postMessage({
          channel: spkId,
          text: `🏁 *Session Concluded:* '${meetup.title}' wrapped up at *${formatMinutes(formalMinutes)}*. Great session!`,
        }).catch(() => {});
      }

      // Auto-refresh App Home for triggering user and all speakers
      const usersToRefresh = Array.from(new Set([b.user?.id, ...speakerIds].filter(Boolean)));
      for (const uid of usersToRefresh) {
        publishHomeTab(client, uid, b.team?.id).catch(() => {});
      }
    } catch (error) {
      console.error("Error concluding meetup:", error);
    }
  });
}
