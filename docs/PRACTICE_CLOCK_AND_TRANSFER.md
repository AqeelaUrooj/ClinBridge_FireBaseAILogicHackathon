# Practice clock and device transfer: why the two screens differ, and a proposed fix

Status: **proposal, not implemented.** Seen in the 30 Nov 2026 phone-and-desktop test
(`mobile/docs/PHYSICAL_ANDROID_RESULTS_2026-11-30_0.3.0.md`, "Seen during the test"): for the same transfer the desktop
showed Practice times on 14 Nov and the phone on 29 Nov. The owner decides whether to build the fix below. Real records
are not affected: they use the device's real clock (`liveClock` on the desktop), never the Practice clock.

## What happens

Each app has its **own** Practice clock and nothing ties the two together.

| | Desktop (`src/lib/time.ts`, `src/state/app.tsx`) | Phone (`mobile/lib/core/clock.dart`, `mobile/lib/state/app_state.dart`) |
|---|---|---|
| Start | 14 Nov 2026 13:20 (UTC-05:00) at every page load | 14 Nov 2026 13:20 at every app start |
| Runs | with real time while the page is open | with real time while the app process is alive |
| After opening the records | moves forward to the latest saved time (`latestRecordedTime`: last change-log row, downtime times) | the same (`latestRecordedTime` in `mobile/lib/data/seed.dart`) |
| After importing a file | **does not move** | moves forward to the latest received time (`latestIncomingTime`: care, entry and admit times, downtime times) |
| Never | goes back | goes back |

So each device's Practice time is "14 Nov 13:20 + the time its own app has been in use with these records". A desktop
with fresh Practice data is near 14 Nov; a phone that has carried the same Practice records through days of testing is
further ahead. The transfer itself is correct: records keep their original `care_time`, `entry_time`, performer and
device (protocol section 5: "ordering uses `seq` and `revision`, never wall-clock times").

The visible effects:

1. **Phone → desktop:** the phone's pulse (care time on the phone's clock, 29 Nov) lands on a desktop whose clock is at
   14 Nov. The desktop does not move forward, so the imported record is "in the future" for the desktop, and records
   the desktop writes next get earlier times than it.
2. **Desktop → phone:** desktop times (14 Nov) are earlier than the phone's clock. The phone only moves forward, so
   nothing changes; the received records simply look old.
3. Times on the two screens never match for the same moment.

Not traced: why this phone's clock had reached 29 Nov exactly. Nothing in the code takes the phone's wall clock into a
Practice time (checked: audit rows, downtime rows, transfer rows; `wallIso` is only used for the transfer log's own
`at` field and for lockout timers). The phone's latest saved Practice time can be read on the phone under
More → Audit (admin) if the owner wants the exact source; it does not change the proposal.

## Options

| | What | Needs | Effect | Downside |
|---|---|---|---|---|
| **A** | Desktop: after an import, move the Practice clock **forward** to the latest received time, as the phone already does; write the import's change-log row after moving, so a reload keeps the new time | Code only (no schema, no protocol change) | After one file each way, both clocks are at the later of the two; new records on either device come after the received ones | A large gap moves the desktop far forward at once (e.g. 15 days): "since down" timers and "… ago" texts jump |
| **B** | Both sides: also move forward to the file's `created_at` (header field, protocol v1 already has it: the writer's clock in UTC), forward only | Code only (the field exists; its meaning "shown, never trusted for ordering" is unchanged: it would only move the Practice clock, never order records) | Clocks meet even when a file carries no records | Same jump as A |
| **C** | Show the gap: the import summary on both sides says "The other device's Practice clock is N days ahead / behind this one" when the gap is over an hour | Code only | People understand the different times | Does not remove the gap |
| **D** | A shared Practice time base agreed at pairing (e.g. a `practice_epoch` header field the phone adopts) | **Protocol change** (v2) and owner approval | Both devices show the same Practice time | Larger change; v1 files stay as they are |
| **E** | Procedure only: reset Practice on both devices before a paired demo | Nothing | Both start at 14 Nov 13:20 | Drifts again with use; resets the phone's Practice records |

## Recommendation

**A + B + C**, Practice only, no schema or protocol change: after any import, each device moves its Practice clock
forward (never back) to the latest of the received record times and the file's `created_at`, and the import summary
names a gap of more than an hour. Tests to add: a phone file with a later care time moves the desktop clock past it and a
reload keeps it; a desktop file never moves the phone back; the summary line appears only above the threshold.

Keep the protocol unchanged; D only if the owner wants identical clocks on both screens.

Owner decision needed before any of this is built: yes/no to A + B + C, and whether a large forward jump on the desktop
(open outage timers) is acceptable or should be capped and only explained (C alone).
