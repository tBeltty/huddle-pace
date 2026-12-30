# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed
- Slack no longer rejects the card with the 15m and 25m buttons, posted when a Huddle starts without a scheduled pace or when someone mentions `@HuddlePace`.
- Slack no longer rejects the Timebox Reached message, which offers Snooze, Just Chatting and Conclude when the scheduled time is over.
- The website no longer scrolls sideways on phones, and the top bar keeps the Slack button inside it on screens narrower than 360 px.
- App Home shows the progress of a running pace to its speakers in every workspace. Slack was rejecting those updates.
- A scheduled pace also starts from the periodic Huddle check, which covers Huddles that Slack does not announce to HuddlePace.
- The missed Huddle message shows the time in each person's timezone when the workspace uses that setting.
- HuddlePace never uses the Slack access of one workspace to send the timed messages of another.

## [1.14.1] - 2026-10-17

### Changed
- The live tracker status badge uses Extra Time instead of Session Overtime and switches to an amber badge.
- The overtime companion alert drops the alarmist holding pattern label and redundant circle icon, reminding speakers to conclude or switch to Just Chatting.

## [1.14.0] - 2026-10-17

### Added
- Open Stopwatch mode when scheduling a pace or editing a template. It displays an elapsed timer without a fixed duration until the Huddle ends or someone concludes it.
- Fast launch with `/pace open` or `/pace untimed` to start an untimed session immediately.
- A workspace setting to default new paces to Open Stopwatch.

### Changed
- Untimed Open Stopwatch sessions stay out of timebox compliance percentages in reports and App Home so open discussions never lower team compliance rates.
- The live tracker hides countdown meters, upcoming topic indicators, and next-module controls during untimed sessions.

## [1.13.0] - 2026-10-17

### Added
- Freeform Session mode when scheduling a pace or saving a template. It runs a single countdown without topic percentage splits.
- A workspace setting to choose whether new paces default to Freeform Session or Structured Agenda.

### Changed
- Fast launch with `/pace 15m` starts a Freeform Session at full duration instead of dividing the time into three placeholder topics.
- The live tracker hides the upcoming topic line and next-module controls during freeform sessions.

## [1.12.2] - 2026-10-17

### Fixed
- Launching a pace sends no direct messages when direct message reminders are disabled.
- The destination picker in the schedule modal and manual start modal only lists currently active Huddles and ignores concluded ones.

## [1.12.1] - 2026-10-17

### Changed
- Pacing notifications in the Huddle thread and speaker direct messages use a shorter format. The one-minute warning names the active module and what comes next without extra guidance, and module transitions use a single line with the title and duration.

## [1.12.0] - 2026-10-17

### Added
- A toggle for direct message reminders when you schedule a pace, save a template or open Settings. When left off, module transitions and the one-minute warning post as quiet context notes directly in the Huddle thread. Checking the box sends them as private messages to speakers instead.

## [1.11.0] - 2026-10-07

### Added
- When the scheduled time of a pace is over, each speaker gets a private message with a Just Chatting button. It reminds them that switching to Just Chatting keeps the extra minutes out of their overtime stats. The Timebox Reached notice in the thread stays as it was.

## [1.10.2] - 2026-10-07

### Changed
- The hint Slack shows while you type `/pace` is shorter and lists only `15m` and `help`. The other commands still work and `/pace help` lists them all.

## [1.10.1] - 2026-10-07

### Fixed
- Scheduling a pace in a group message no longer asks you to invite a bot that is already in the conversation. HuddlePace now checks that it is a member before showing the invite notice, and the notice covers private channels and group messages.

## [1.10.0] - 2026-10-07

### Added
- A Cancel button for paces that have not started. App Home shows it to the speakers and the creator on scheduled paces, on paces saved for manual start and on missed paces. It asks for confirmation, then removes the pace from App Home and frees its time slot and its manual start code.

## [1.9.0] - 2026-10-07

### Added
- Group direct messages. Pick one as the target channel when you schedule a pace, and HuddlePace starts and concludes the pace from a Huddle in that conversation. The bot has to be a member of the group message, and it tells you when it is not.

## [1.8.2] - 2026-10-07

### Changed
- The Guide in App Home and `/pace help` now cover the buttons in App Home and the `/pace` commands side by side. They also say that a Huddle starts the scheduled pace on its own when it begins within 20 minutes of the scheduled time.
- The Guide lists `/pace 15m` and `/pace start`.

## [1.8.1] - 2026-10-07

### Changed
- The Missed notice goes to the person who created the pace, not to its speakers. Paces created before creators were recorded still notify their speakers.
- The creator of a pace, its speakers and workspace managers can edit and reschedule it. Before, only speakers could.
- App Home shows the Reschedule button to the creator of a missed pace.

## [1.8.0] - 2026-10-07

### Added
- Scheduling asks for the exact date and time of the Huddle. HuddlePace watches for a Huddle from 20 minutes before to 20 minutes after that time and starts the pace in the first one it finds.
- A scheduling timezone in Settings. It defaults to Pacific Time and can follow each scheduler's own timezone or a fixed zone. Summaries show the time with its zone, for example 10:00 AM PT.
- Manual start. When another pace in the channel is within 20 minutes of the time you picked, the form says so. You can pick another time or save the pace for manual start under a code like `m1`, then run `/pace start m1` inside the Huddle. Speakers, the pace creator and workspace managers can start it.
- Paces saved for manual start show in App Home and on the standby card HuddlePace posts when a Huddle begins.
- A pace whose Huddle never started is marked Missed. Its speakers get a DM with a Reschedule button, and App Home lists it under Missed while there is one. Pick a new date and time and HuddlePace watches for a Huddle again.

### Changed
- Several paces on the same day no longer all start with the first Huddle. Each Huddle starts only the pace nearest its time.
- A pace starts once, even when two of its speakers join the same Huddle together.
- `/pace start` and an @HuddlePace mention still start the nearest scheduled pace at any time.
- Paces scheduled before this version use the time they were created as their start time, so they show as Missed once that window has passed. Reschedule them from App Home.

## [1.7.0] - 2026-10-07

### Added
- A Templates button in App Home opens a manager with two views. My templates lists yours and Community lists what teammates shared, with the author's name on each.
- From the manager you can schedule a pace from any template, edit your own, share or stop sharing them, duplicate a teammate's template into your list, and delete with a confirmation.
- Workspace admins and bot managers can unpublish any shared template.

### Changed
- Sharing moved out of the Schedule Meetup modal. "Save as template" there always saves to My templates.
- Scheduling from a teammate's template keeps its agenda and makes you the speaker. You pick the channel.
- Saving a shared template again under the same name no longer makes it private.

## [1.6.0] - 2026-10-07

### Added
- A "Share with workspace" checkbox next to "Save as template". Shared templates show up for every teammate in the template picker.

### Changed
- The template picker groups templates into "My templates" and "Shared by teammates". Templates stay private unless you share them.
- Only the owner can delete or overwrite a shared template. Teammates can start sessions from it.

## [1.5.0] - 2026-10-07

### Added
- A "Private huddle" checkbox in the Schedule Meetup modal. Private huddles run and post their tracker as usual and only appear in the analytics of their speakers and creator.

### Changed
- Analytics are private by default. Workspace admins, owners and bot managers see the workspace report. Everyone else sees only the huddles they spoke in or created.
- The pacing report says whether you are looking at your own numbers or the workspace.

### Notes
- Huddles scheduled before this release have no recorded creator. They stay visible to their speakers and to admins and managers, and the creator rule applies from now on.

## [1.4.0] - 2026-10-06

### Added
- **Edit Scheduled Meetups**: Speakers get an `✏️ Edit` button on their upcoming meetups in App Home. It opens the schedule modal prefilled (title, channel, speakers, duration, destination, reminders, modules) with a `Save Changes` action.
- **Edit Guardrails**: Only designated speakers can edit, and only while the meetup is still `SCHEDULED`. The update runs in a transaction that replaces the modules atomically, so a session that starts mid-edit is never altered.

### Fixed
- Meetups with a non-standard duration (for example 25 minutes from `/pace`) keep that value when reopened in the modal instead of falling back to 60.

## [1.3.1] - 2026-10-06

### Changed
- **Time Budget Fields Hold Real Values**: The agenda modal now starts with 15 / 60 / 25 as actual values (previously placeholders), so the default split can be scheduled as-is.
- **Auto-Balanced Percentages**: Editing a module's % and pressing Enter splits the remainder evenly across the other modules so the total stays at 100. Adding a module gives it an equal share and shrinks the others proportionally.

## [1.3.0] - 2026-10-06

### Added
- **Session Templates**: Tick "Save as template" in the Schedule Meetup modal to store the title, channel, speakers, duration, Huddle destination, reminder toggles, and agenda modules. Saving the same title again updates the template.
- **Start from a Template**: A new template picker at the top of the modal (available from `/pace`, the App Home button, and the global shortcut) prefills every field so a recurring call only needs `Schedule & Ready`.
- **Template Deletion**: A confirmed `Delete template` button appears when a template is selected.
- **Database Schema Support**: Added the `MeetupTemplate` model, private to its creator within the workspace.

### Changed
- Schedule modal inputs now carry a revision suffix in their `block_id` so Slack applies prefilled values, and handlers read inputs by `action_id`.

### Removed
- Dead `custom_duration_block` lookups in the schedule modal handlers (the block was never rendered).

## [1.2.0] - 2026-09-30

### Added
- **Role-Based Settings Access Control**: Implemented multi-tier authorization hierarchy restricting workspace settings mutation to Slack Workspace Admins & Owners, the app installer, and delegated "Bot Managers".
- **Delegated Bot Manager Role**: Added multi-user select block (`multi_users_select`) allowing authorized managers to delegate settings configuration to specific teammates without requiring Slack workspace admin privileges.
- **Read-Only Settings Modal View**: Regular workspace members opening Settings see an informational read-only modal (`🔒 Read-Only View`) with active reminder preferences, grace margin buffer, and designated managers without a Save button.
- **Backend Settings Security Interceptor**: Enforced server-side permission validation in `submit_settings_modal` to prevent unauthorized database updates.
- **Database Schema Support**: Added `managerUserIds` column to `WorkspaceSettings` for storing comma-separated delegated manager IDs.

### Added
- **Unified Workspace Settings Modal**: Added interactive Settings modal accessible via App Home and `/pace settings` allowing workspace-wide configuration of reminder formats and pacing flexibility.
- **Independent Finish-Line Reminder Toggles**: Configurable thread checkpoints with separate toggles for text message (`reminderTextEnabled`, active by default for subtle updates) and visual Vector illustration banner (`reminderImageEnabled`, optional for teams preferring a high-visibility, expressive visual prompt).
- **Configurable Pacing Flexibility Modes**: Added workspace grace margin controls (`Standard` [15%], `Relaxed` [25%], `Strict` [0%]) directly integrated into the settings modal and compliance analytics.
- **Per-Session Reminder Overrides**: Added finish-line reminder preference checkboxes to the agenda scheduler modal (`buildScheduleModal`) for granular meeting control.

## [1.1.0] - 2026-09-30

### Added
- **Pacing Analytics Flexibility (Grace Period)**: Integrated smart grace margin (`calculateGraceMinutes`: 10m buffer for 60m calls, 5m for 30m, 3m for 15m) ensuring meetings wrapping up 3–5 minutes after scheduled budgets maintain team compliance (`isWithinGrace = true`) and display clear three-state status indicators (`✅ On Time`, `⏳ Flexible`, `⚠️ Overtime`).
- **Single Non-Invasive Time Check Reminder**: Added automated gentle thread check dispatched once per session when ~16.7% of timebox remains (10m before close on 1-hour sessions), pairing concise contextual guidance with canonical Vector artwork (`reminder-healthy.jpg`).

### Fixed
- **In-Thread Ephemeral Permission Routing**: Routed all `Access Denied` ephemeral notifications into the active Huddle thread (`thread_ts`) instead of the main channel root when unauthorized spectators interact with session controls.

## [1.0.1] - 2026-09-30

### Changed
- **Slack App Home Role-Gating**: Restricted interactive control buttons strictly to authorized speakers:
  - Omitted the "Start in Huddle" button from "Workspace Meetups" for non-speakers.
  - Omitted the "Conclude" button from "Active Sessions" for spectators.

### Fixed
- **Package Manifest Resolution**: Removed redundant `main` property from `package.json` for application service, resolving Linux runner symlink collision on optional dependencies (`fsevents`) during automated CI tests.

## [1.0.0] - 2026-09-22

### Added
- **Multi-Tenant OAuth 2.0 & Installation Store**: Dual-mode transport (Socket Mode for development, HTTP OAuth for multi-workspace production) backed by Prisma and SQLite WAL.
- **Dynamic Modular Pacing**: Schedule meetings with customizable agenda modules (percentages totaling 100%) and automatic minute allocation with rounding reconciliation.
- **In-Huddle Live Progress Tracker**: Interactive Block Kit flight tracker attached to Slack Huddles with real-time progress bars, module status, and speaker alerts.
- **Midpoint and 1-Minute Transition Alerts**: Private speaker DMs dispatched at key pacing milestones without interrupting audio feeds.
- **Interactive Session Controls**:
  - `⏭️ Next Module`: Early advance with saved minutes transferred directly to the immediate next topic.
  - `☕ Just Chatting`: Switch to post-agenda casual chat mode when formal discussion concludes early.
  - `⏱️ Snooze / Extend`: Add 5, 10, or 20 minutes to accommodate deep architectural discussions.
  - `⏹️ Conclude`: Finalize meeting and generate summary pacing reports.
- **Slash Commands**:
  - `/pace`: Open the modular agenda scheduler modal.
  - `/pace status`: Check running sessions in the current channel.
  - `/pace report [days]`: Generate workspace pacing compliance metrics.
  - `/pace clear`: Clean up bot direct messages.
  - `/pace help`: Interactive command and tips reference.
- **Personalized Slack App Home**: Minimalist agenda dashboard partitioned into personal scheduled meetups, workspace sessions, and active pacing tracks.
- **Live Support Chat Widget**: Embedded bi-directional support chat on `huddlepace.com` integrating with the customer support backend.
- **Multi-Lingual Landing Page**: High-performance SSR landing page in English and Spanish with automated language negotiation (`Accept-Language`, query param, and cookie fallback).

[Unreleased]: https://github.com/tBeltty/huddle-pace/compare/v1.14.1...HEAD
[1.14.1]: https://github.com/tBeltty/huddle-pace/compare/v1.14.0...v1.14.1
[1.14.0]: https://github.com/tBeltty/huddle-pace/compare/v1.13.0...v1.14.0
[1.13.0]: https://github.com/tBeltty/huddle-pace/compare/v1.12.2...v1.13.0
[1.12.2]: https://github.com/tBeltty/huddle-pace/compare/v1.12.1...v1.12.2
[1.12.1]: https://github.com/tBeltty/huddle-pace/compare/v1.12.0...v1.12.1
[1.12.0]: https://github.com/tBeltty/huddle-pace/compare/v1.11.0...v1.12.0
[1.11.0]: https://github.com/tBeltty/huddle-pace/compare/v1.10.2...v1.11.0
[1.10.2]: https://github.com/tBeltty/huddle-pace/compare/v1.10.1...v1.10.2
[1.10.1]: https://github.com/tBeltty/huddle-pace/compare/v1.10.0...v1.10.1
[1.10.0]: https://github.com/tBeltty/huddle-pace/compare/v1.9.0...v1.10.0
[1.9.0]: https://github.com/tBeltty/huddle-pace/compare/v1.8.2...v1.9.0
[1.8.2]: https://github.com/tBeltty/huddle-pace/compare/v1.8.1...v1.8.2
[1.8.1]: https://github.com/tBeltty/huddle-pace/compare/v1.8.0...v1.8.1
[1.8.0]: https://github.com/tBeltty/huddle-pace/compare/v1.7.0...v1.8.0
[1.7.0]: https://github.com/tBeltty/huddle-pace/compare/v1.6.0...v1.7.0
[1.6.0]: https://github.com/tBeltty/huddle-pace/compare/v1.5.0...v1.6.0
[1.5.0]: https://github.com/tBeltty/huddle-pace/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/tBeltty/huddle-pace/compare/v1.3.1...v1.4.0
[1.3.1]: https://github.com/tBeltty/huddle-pace/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/tBeltty/huddle-pace/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/tBeltty/huddle-pace/compare/v1.1.1...v1.2.0
[1.1.1]: https://github.com/tBeltty/huddle-pace/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/tBeltty/huddle-pace/compare/v1.0.1...v1.1.0
[1.0.1]: https://github.com/tBeltty/huddle-pace/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/tBeltty/huddle-pace/releases/tag/v1.0.0
