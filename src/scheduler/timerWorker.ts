import { App } from "@slack/bolt";
import { MeetupService } from "../services/meetupService.js";
import { buildLiveTrackerBlocks } from "../slack/ui/trackerBlock.js";
import { prisma } from "../db/client.js";
import { getBotTokenForTeam } from "../slack/oauth/installationStore.js";
import { publishHomeTab } from "../slack/handlers/homeHandlers.js";
import { formatMinutes } from "../utils/progressBar.js";
import { findChannelHuddles, isHuddleEnded } from "../slack/utils/huddleDiscovery.js";
import { launchMeetupInThread, notifySpeakersOfAutoLaunch, notifyCreatorOfMissedHuddle } from "../slack/handlers/actionHandlers.js";
import { clientWithToken, type SlackClient } from "../slack/utils/slackClient.js";
import { formatOneMinuteWarningText, formatModuleStartingText } from "../utils/pacingMessages.js";

export class TimerWorker {
  private timer: NodeJS.Timeout | null = null;
  private isRunning = false;
  private exitRampsSent = new Set<string>();
  private moduleWarningsSent = new Set<string>();
  private healthyRemindersSent = new Set<string>();
  private teamsWithoutToken = new Set<string>();

  constructor(private app: App) {}

  public start(intervalMs = 30000) {
    if (this.timer) return;

    this.timer = setInterval(() => {
      this.tick().catch((err) => {
        console.error("Error during timer worker tick:", err);
      });
    }, intervalMs);

    console.info(`⏱️ Timer worker started (interval: ${intervalMs / 1000}s).`);
  }

  public stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /**
   * Client and token for background calls to one workspace, or null when there is no token for it.
   * The missing token is logged once, and again only if the workspace gets one and loses it.
   */
  private async getTeamAccess(teamId: string): Promise<{ client: SlackClient; botToken?: string } | null> {
    const botToken = await getBotTokenForTeam(teamId);
    if (botToken) {
      this.teamsWithoutToken.delete(teamId);
      return { client: clientWithToken(this.app.client, botToken), botToken };
    }
    // Single-workspace mode: the app client carries its own token.
    if (this.app.client.token) return { client: this.app.client };

    if (!this.teamsWithoutToken.has(teamId)) {
      this.teamsWithoutToken.add(teamId);
      console.warn(`No Slack token for team ${teamId}. Its paces are skipped until the app is installed there again.`);
    }
    return null;
  }

  private async tick() {
    if (this.isRunning) return; // Prevent concurrent overlapping ticks
    this.isRunning = true;

    try {
      // 0. Safety Net: Check for pending scheduled meetups in channels with active Huddles
      try {
        const pendingScheduled = await prisma.meetup.findMany({
          where: { status: "SCHEDULED" },
          include: { modules: { orderBy: { orderIndex: "asc" } } },
        });

        // One meetup per channel per tick: the one whose capture window covers now and is
        // closest to its time. Scheduling blocks paces closer than the window, so this is
        // normally the only candidate; the pick keeps legacy overlaps from launching together.
        const byChannel = new Map<string, typeof pendingScheduled>();
        for (const m of pendingScheduled) {
          const key = `${m.teamId}:${m.channelId}`;
          byChannel.set(key, [...(byChannel.get(key) ?? []), m]);
        }

        for (const candidates of byChannel.values()) {
          const scheduled = MeetupService.pickClosestToNow(candidates);
          if (!scheduled) continue;

          const access = await this.getTeamAccess(scheduled.teamId);
          if (!access) continue;
          const { client, botToken } = access;
          const huddles = await findChannelHuddles(client, scheduled.channelId, botToken);
          const activeHuddle = huddles.find((h) => h.isActive);

          if (activeHuddle) {
            // A Huddle already tracking a meetup keeps it; the next pace waits for its turn.
            const alreadyTracked = await prisma.meetup.findFirst({
              where: {
                channelId: scheduled.channelId,
                threadTs: activeHuddle.ts,
                status: { in: ["ACTIVE", "JUST_CHATTING"] },
              },
              select: { id: true },
            });
            if (alreadyTracked) continue;

            console.info(`⏱️ Timer worker detected active Huddle in channel ${scheduled.channelId}. Auto-launching scheduled meetup ${scheduled.id}.`);
            if (await launchMeetupInThread(client, scheduled.id, activeHuddle.ts, { skipSpeakerDm: true })) {
              await notifySpeakersOfAutoLaunch(client, scheduled, botToken);
            }
          }
        }
      } catch (scheduledErr) {
        console.warn("Error checking pending scheduled meetups in timer worker:", scheduledErr);
      }

      // Paces whose window closed without a Huddle become MISSED instead of staying SCHEDULED
      // forever, and wait for a new time. Only recent misses notify, so old backlog does not flood DMs.
      try {
        const missed = await MeetupService.markMissedMeetups();
        const recentMilliseconds = 24 * 3_600_000;
        const homesToRefresh = new Map<string, { userId: string; teamId: string }>();
        for (const meetup of missed) {
          const owners = meetup.createdByUserId ? [meetup.createdByUserId] : MeetupService.parseSpeakerIds(meetup.speakerUserId);
          for (const userId of owners) homesToRefresh.set(`${meetup.teamId}:${userId}`, { userId, teamId: meetup.teamId });

          if (!meetup.scheduledFor || Date.now() - meetup.scheduledFor.getTime() > recentMilliseconds) continue;
          const access = await this.getTeamAccess(meetup.teamId);
          if (access) await notifyCreatorOfMissedHuddle(access.client, meetup, access.botToken);
        }
        for (const { userId, teamId } of homesToRefresh.values()) {
          const access = await this.getTeamAccess(teamId);
          if (access) publishHomeTab(access.client, userId, teamId).catch(() => {});
        }
      } catch (missedErr) {
        console.warn("Error marking missed meetups in timer worker:", missedErr);
      }

      const activeMeetups = await MeetupService.getActiveMeetups();
      const activeIds = new Set(activeMeetups.map((m) => m.id));

      // Clean up exit ramp and warning caches for finished meetups
      for (const id of this.exitRampsSent) {
        if (!activeIds.has(id)) {
          this.exitRampsSent.delete(id);
        }
      }
      for (const id of this.healthyRemindersSent) {
        if (!activeIds.has(id)) {
          this.healthyRemindersSent.delete(id);
        }
      }

      for (const meetup of activeMeetups) {
        if (!meetup.startedAt || !meetup.trackerMessageTs) continue;

        const access = await this.getTeamAccess(meetup.teamId);
        if (!access) continue;
        const { client, botToken } = access;

        // 0. Safety Net: Verify if Slack Huddle thread has ended
        if (meetup.threadTs && meetup.threadTs !== "main") {
          try {
            const historyRes = await client.conversations.history({
              token: botToken,
              channel: meetup.channelId,
              latest: meetup.threadTs,
              oldest: meetup.threadTs,
              inclusive: true,
              limit: 1,
            });

            const parentMsg = historyRes.messages?.[0] as any;
            if (parentMsg && isHuddleEnded(parentMsg)) {
              console.info(`⏱️ Timer worker detected Huddle ${meetup.threadTs} has ended. Auto-concluding meetup ${meetup.id}.`);

                const updated = await MeetupService.concludeMeetup(meetup.id);
                const started = new Date(meetup.startedAt).getTime();
                const ended = updated.endsAt ? new Date(updated.endsAt).getTime() : Date.now();
                const formalMin = Math.max(1, Math.round((ended - started) / (60 * 1000)));
                const speakers = MeetupService.formatSpeakerMentions(meetup.speakerUserId);

                if (meetup.trackerMessageTs) {
                  await client.chat.update({
                    token: botToken,
                    channel: meetup.channelId,
                    ts: meetup.trackerMessageTs,
                    text: `🏁 *Meetup Concluded: ${meetup.title}*`,
                    blocks: [
                      {
                        type: "header",
                        text: { type: "plain_text", text: `🏁 Concluded: ${meetup.title}`, emoji: true },
                      },
                      {
                        type: "section",
                        text: {
                          type: "mrkdwn",
                          text: `🎉 *This meetup has officially concluded.*\n\n• *Formal Duration:* ${formatMinutes(formalMin)} (Scheduled: ${formatMinutes(meetup.totalMinutes)})\n• *Speakers:* ${speakers}\n\n🦅 Great pacing — logged and ready for next time.`,
                        },
                      },
                    ],
                  }).catch(() => {});
                }

                // Clean up speaker DM reminders (1-minute warnings, transitions, etc.)
                await MeetupService.cleanupReminderDMs(updated, client, botToken);
                this.exitRampsSent.delete(meetup.id);
                this.healthyRemindersSent.delete(meetup.id);

                // Refresh Home tabs
                const speakerIds = MeetupService.parseSpeakerIds(meetup.speakerUserId);
                for (const spkId of speakerIds) {
                  publishHomeTab(client, spkId, meetup.teamId).catch(() => {});
                }
                continue;
              }
          } catch (err: any) {
            // Ignore transient Slack history lookup errors
          }
        }

        const now = Date.now();
        const isChatting = meetup.status === "JUST_CHATTING";

        let elapsedMinutes: number;
        let chattingElapsedMinutes = 0;

        if (isChatting && meetup.formalEndsAt) {
          elapsedMinutes = Math.floor(
            (new Date(meetup.formalEndsAt).getTime() - new Date(meetup.startedAt).getTime()) / (60 * 1000)
          );
          chattingElapsedMinutes = Math.floor(
            (now - new Date(meetup.formalEndsAt).getTime()) / (60 * 1000)
          );
        } else {
          elapsedMinutes = Math.floor((now - new Date(meetup.startedAt).getTime()) / (60 * 1000));
        }

        const isOpenEnded = (meetup as any).pacingMode === "OPEN_ENDED";
        const status = MeetupService.getCurrentModule(meetup);
        if (!status && !isChatting && !isOpenEnded) continue;

        const isOvertime = isOpenEnded ? false : elapsedMinutes >= meetup.totalMinutes;

        // 1. Update the live in-channel tracker message
        try {
          await client.chat.update({
            token: botToken,
            channel: meetup.channelId,
            ts: meetup.trackerMessageTs,
            text: isChatting
              ? `☕ Just Chatting: ${meetup.title} (+${chattingElapsedMinutes}m)`
              : isOpenEnded
              ? `⏱️ Open Stopwatch: ${meetup.title} (${elapsedMinutes}m elapsed)`
              : `⏱️ Meetup Progress: ${meetup.title} (${elapsedMinutes}/${meetup.totalMinutes}m)`,
            blocks: buildLiveTrackerBlocks({
              meetupId: meetup.id,
              title: meetup.title,
              totalMinutes: meetup.totalMinutes,
              speakerUserId: meetup.speakerUserId,
              elapsedMinutes,
              currentModuleName: status?.module?.title || "Open Session",
              moduleRemainingMinutes: status?.remainingMinutes || 0,
              nextModuleName: status?.nextModule ? status.nextModule.title : null,
              isOvertime,
              isChatting,
              chattingElapsedMinutes,
              pacingMode: (meetup.pacingMode as any) || "FREEFORM",
            }),
          });
        } catch (err: any) {
          const slackError = err?.data?.error;
          console.warn(`Failed to update tracker message for meetup ${meetup.id}:`, slackError || err.message);

          if (slackError === "message_not_found" || slackError === "channel_not_found") {
            console.warn(`Tracker message missing for meetup ${meetup.id}. Concluding session.`);
            await MeetupService.concludeMeetup(meetup.id);
            await MeetupService.cleanupReminderDMs(meetup, client, botToken);
            this.exitRampsSent.delete(meetup.id);
            this.healthyRemindersSent.delete(meetup.id);
            continue;
          }
        }

        // 2. Proactively refresh App Home for speakers so progress updates in real time.
        // Ticks run twice a minute and the view counts whole minutes, so unchanged views are skipped.
        const speakerIds = MeetupService.parseSpeakerIds(meetup.speakerUserId);
        for (const spkId of speakerIds) {
          publishHomeTab(client, spkId, meetup.teamId, { onlyIfChanged: true }).catch(() => {});
        }

        // If in Just Chatting mode or Open Stopwatch mode, skip pacing DMs and formal exit ramp
        if (isChatting || isOpenEnded) continue;

        // 3. 1-Minute Early Warning
        if (status && status.module && status.remainingMinutes <= 1 && !this.moduleWarningsSent.has(status.module.id)) {
          this.moduleWarningsSent.add(status.module.id);
          const nextMod = status.nextModule;
          const warningText = formatOneMinuteWarningText(status.module.title, nextMod);

          const reminderDmEnabled = (meetup as any).reminderDmEnabled ?? false;
          if (reminderDmEnabled) {
            for (const speakerId of speakerIds) {
              try {
                const res = await client.chat.postMessage({
                  token: botToken,
                  channel: speakerId,
                  text: warningText,
                });
                if (res?.ts && res?.channel) {
                  await MeetupService.recordDmMessage(meetup.id, res.channel as string, res.ts as string);
                }
              } catch (err) {
                console.warn(`Failed to send 1-minute warning DM to speaker ${speakerId}:`, err);
              }
            }
          } else {
            try {
              await client.chat.postMessage({
                token: botToken,
                channel: meetup.channelId,
                thread_ts: meetup.threadTs || meetup.trackerMessageTs,
                text: warningText,
                blocks: [
                  {
                    type: "context",
                    elements: [
                      {
                        type: "mrkdwn",
                        text: warningText,
                      },
                    ],
                  },
                ],
              });
            } catch (err) {
              console.warn(`Failed to send 1-minute warning in thread for meetup ${meetup.id}:`, err);
            }
          }
        }

        // 4. Module Start / Transition
        if (status && status.module && !status.module.isNotified) {
          const messageText = formatModuleStartingText(status.module.title, status.module.durationMinutes);

          const reminderDmEnabled = (meetup as any).reminderDmEnabled ?? false;
          if (reminderDmEnabled) {
            for (const speakerId of speakerIds) {
              try {
                const res = await client.chat.postMessage({
                  token: botToken,
                  channel: speakerId,
                  text: messageText,
                });
                if (res?.ts && res?.channel) {
                  await MeetupService.recordDmMessage(meetup.id, res.channel as string, res.ts as string);
                }
              } catch (err) {
                console.warn(`Failed to send pacing DM to speaker ${speakerId}:`, err);
              }
            }
          } else {
            try {
              await client.chat.postMessage({
                token: botToken,
                channel: meetup.channelId,
                thread_ts: meetup.threadTs || meetup.trackerMessageTs,
                text: messageText,
                blocks: [
                  {
                    type: "context",
                    elements: [
                      {
                        type: "mrkdwn",
                        text: messageText,
                      },
                    ],
                  },
                ],
              });
            } catch (err) {
              console.warn(`Failed to send module transition in thread for meetup ${meetup.id}:`, err);
            }
          }

          try {
            await prisma.meetupModule.update({
              where: { id: status.module.id },
              data: { isNotified: true },
            });
          } catch (err) {
            console.warn(`Failed to mark module ${status.module.id} as notified:`, err);
          }
        }

        // 4.5 Friendly Non-Invasive Time Check Reminder in Thread
        // Fires once when remaining time reaches ~16.7% of total scheduled budget
        // (10 min remaining for 60m calls, 5 min for 30m, 3 min for 15m)
        const reminderRemainingMin = Math.max(2, Math.round(meetup.totalMinutes * 0.1667));
        const reminderTriggerElapsed = meetup.totalMinutes - reminderRemainingMin;

        if (
          elapsedMinutes >= reminderTriggerElapsed &&
          !isOvertime &&
          meetup.status === "ACTIVE" &&
          !this.healthyRemindersSent.has(meetup.id)
        ) {
          this.healthyRemindersSent.add(meetup.id);
          const reminderTextEnabled = (meetup as any).reminderTextEnabled ?? true;
          const reminderImageEnabled = (meetup as any).reminderImageEnabled ?? false;

          if (reminderTextEnabled || reminderImageEnabled) {
            const blocks: any[] = [];
            if (reminderImageEnabled) {
              blocks.push({
                type: "image",
                image_url: "https://huddlepace.com/assets/reminder-healthy.jpg",
                alt_text: "Healthy reminder: Approaching our scheduled finish line",
              });
            }
            if (reminderTextEnabled) {
              blocks.push({
                type: "context",
                elements: [
                  {
                    type: "mrkdwn",
                    text: `⏱️ *Healthy Reminder:* Approaching our scheduled finish line (~${reminderRemainingMin}m remaining). A natural moment to lock in action items and wrap up.`,
                  },
                ],
              });
            }

            try {
              await client.chat.postMessage({
                token: botToken,
                channel: meetup.channelId,
                thread_ts: meetup.threadTs || meetup.trackerMessageTs,
                text: `⏱️ *Healthy Reminder:* Approaching our scheduled finish line (~${reminderRemainingMin}m remaining).`,
                blocks,
              });
            } catch (err) {
              console.warn(`Failed to send healthy reminder in thread for meetup ${meetup.id}:`, err);
            }
          }
        }

        // 5. Timebox Reached Notification with Snooze & Just Chatting Options
        if (isOvertime && meetup.status === "ACTIVE" && !this.exitRampsSent.has(meetup.id)) {
          this.exitRampsSent.add(meetup.id);
          try {
            await client.chat.postMessage({
              token: botToken,
              channel: meetup.channelId,
              thread_ts: meetup.threadTs || meetup.trackerMessageTs,
              text: `⏱️ *Timebox Reached (${meetup.totalMinutes}m).* The scheduled agenda time has elapsed.`,
              blocks: [
                {
                  type: "section",
                  text: {
                    type: "mrkdwn",
                    text: `⏱️ *Timebox Reached:* The scheduled *${meetup.totalMinutes}m* budget for *"${meetup.title}"* has elapsed. Select an option below to extend time, transition to casual chat, or conclude:`,
                  },
                },
                {
                  type: "actions",
                  elements: [
                    {
                      type: "button",
                      text: { type: "plain_text", text: "+5m Snooze", emoji: true },
                      value: JSON.stringify({ meetupId: meetup.id, minutes: 5 }),
                      action_id: "snooze_meetup_action_5",
                    },
                    {
                      type: "button",
                      text: { type: "plain_text", text: "+10m Snooze", emoji: true },
                      value: JSON.stringify({ meetupId: meetup.id, minutes: 10 }),
                      action_id: "snooze_meetup_action_10",
                    },
                    {
                      type: "button",
                      text: { type: "plain_text", text: "+20m Snooze", emoji: true },
                      value: JSON.stringify({ meetupId: meetup.id, minutes: 20 }),
                      action_id: "snooze_meetup_action_20",
                    },
                    {
                      type: "button",
                      text: { type: "plain_text", text: "☕ Just Chatting", emoji: true },
                      value: meetup.id,
                      action_id: "switch_to_chatting_action",
                    },
                    {
                      type: "button",
                      text: { type: "plain_text", text: "⏹️ Conclude", emoji: true },
                      style: "danger",
                      value: meetup.id,
                      action_id: "conclude_meetup_action",
                    },
                  ],
                },
              ],
            });
          } catch (err) {
            console.warn(`Failed to post timebox alert for meetup ${meetup.id}:`, err);
          }

          const reminderDmEnabled = (meetup as any).reminderDmEnabled ?? false;
          if (reminderDmEnabled) {
            // Private nudge to the speakers, so the end of the scheduled time reaches them even when
            // the thread is busy. Just Chatting keeps the extra minutes out of the overtime stats.
            const timeUpText = `⏱️ *Time is up for "${meetup.title}".* The scheduled ${meetup.totalMinutes}m are over. If the conversation keeps going, switch to Just Chatting so the extra time stays out of your overtime stats.`;
            for (const speakerId of speakerIds) {
              try {
                const res = await client.chat.postMessage({
                  token: botToken,
                  channel: speakerId,
                  text: timeUpText,
                  blocks: [
                    { type: "section", text: { type: "mrkdwn", text: timeUpText } },
                    {
                      type: "actions",
                      elements: [
                        {
                          type: "button",
                          text: { type: "plain_text", text: "☕ Just Chatting", emoji: true },
                          value: meetup.id,
                          action_id: "switch_to_chatting_action",
                        },
                      ],
                    },
                  ],
                });
                if (res?.ts && res?.channel) {
                  await MeetupService.recordDmMessage(meetup.id, res.channel as string, res.ts as string);
                }
              } catch (err) {
                console.warn(`Failed to send time-is-up DM to speaker ${speakerId}:`, err);
              }
            }
          }
        }
      }
    } finally {
      this.isRunning = false;
    }
  }
}
