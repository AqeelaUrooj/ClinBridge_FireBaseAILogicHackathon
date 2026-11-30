# ClinBridge for Android 0.3.0

Manual encrypted file transfer between the desktop app and this Android app, and provisional patient registration on the phone. **This is not synchronisation**: nothing is sent over a network, nothing happens by itself, and a phone never knows the desktop's state live.

**Separate Practice-only offline prototype. Fictional patients only. Not approved for real patients.** Real Records is not available on Android. No clinical certification or regulatory compliance is claimed.

| | |
|---|---|
| File | `clinbridge-android-practice.apk` |
| Version | 0.3.0 (3), package `org.clinbridge.practice` |
| Size | 50,088,448 bytes (47.8 MB) |
| SHA-256 | `0ed245f01edc505e0380792472f0ecfe98acdcf5678c2a6076f28ac68f85e9c3` |
| Signing certificate SHA-256 | `061f988b60f72e02f18d4199b1c65de4d37d02443d3e8632f13f4120c7fe8c83` (same key as 0.1.0 and 0.2.0) |
| Built from | `ca3f665` (main after PR #67); content identical to the tested APK `f2e9876f…`, only the signature is new |
| Supported Android | 8.0 (API 26) or newer, ARM phones (arm64-v8a, armeabi-v7a) |
| Tested on | realme 5i, Android 10 (one phone), updated in place from 0.2.0 |
| Permissions | camera (asked for when used), network state. **No internet permission** |
| Works with | the ClinBridge desktop app with **Admin → Device transfer** (desktop database version 4, live on the website since 30 Nov 2026) |

## Update from 0.2.0

Install it over 0.2.0. **Do not uninstall first**: uninstalling deletes the records on the phone. The same signing key means Android keeps the app's data. The phone's database moves to version 2 (six new transfer tables, nothing rewritten); 0.2.0 cannot open it afterwards, so the app cannot be downgraded without uninstalling.

## What changed since 0.2.0

- **Device transfer** (More → Device transfer). A person saves a file on one device, carries it (USB cable, SD card, shared folder) and imports it on the other.
  - **Pairing** (an admin on both devices, in person): the phone saves a request, the desktop makes a reply, both screens show a 6-digit code; both confirm **Codes match**. The Practice PIN and passphrase are not part of pairing. Files from a device that is not paired, or whose pairing was removed, are refused.
  - **Files** are encrypted (AES-256-GCM) with a key only the two paired devices share (P-256 key agreement, HKDF). The readable part holds device ids, labels, unit, time and a counter: no patient or staff data. File names hold only a date and a random id. Files over 20 MB are refused.
  - **Import** shows a summary first (source, unit, time, patients, observations, downtime change, conflicts); nothing is saved until **Import**, then in one step. Records on the phone are never overwritten: differences, possible duplicates and bed conflicts are kept for review, records of unknown patients are rejected and listed. The same file twice, a file for another device or a changed file is refused and nothing changes. An older file adds only new records; it never sets the downtime state back.
  - **Export**: patients registered on this phone, their stays and allergies, and the vital signs recorded on this phone, with the original nurse, care time, entry time and device. Never a downtime state, never PINs.
  - A vital sign this phone marks **corrected** or **entered in error** reaches the desktop as that status change (forward only, only from the device that recorded it).
- **Downtime follows the desktop.** The desktop administrator is the authority for the shared downtime incident. The phone shows **DESKTOP STATUS (BY FILE)** with the time of that file. Once the phone is paired with a desktop or has received a desktop status, its own downtime buttons are refused: "Downtime is managed on the paired desktop." A working network never clears a downtime.
- **Provisional registration** (an RN, only while the phone shows System down): a fictional patient from the generated name lists, birth date, sex, admission reason, a free bed and the allergy status. Possible duplicates and taken beds need a second confirmation. The patient is marked provisional with a temporary number; the two-identifier check is still required before charting. Reconciliation happens only on the desktop; the next desktop file carries the result to the same patient on the phone.

## Not carried by a transfer file

Notes, medication events, intake/output, lab results, body map, SBAR handovers, drafts, paper photos and the worklist stay on the device that recorded them. The summary counts them as "not carried". Each device keeps its own change log; audit entries of the other device are never copied.

## Tested

- **Automated, Android**: 315 passed, 3 skipped, 0 failed (`flutter test`, including the transfer, pairing, downtime, registration and screen tests).
- **Automated, desktop**: CI green on PR #67 (typecheck, lint, unit and page tests, release build and release check, FHIR validation).
- **Cross-platform**: the real desktop code and the real Android code exchange real files in one chain (desktop → phone → desktop → phone): Hana Penrose, pulse 82 by Jordan Park, provisional patient, reconciliation, replay and stale-file refusal. Shared crypto vectors pass on both sides.
- **On the phone and the desktop together** (30 Nov 2026): in-place update from 0.2.0 with the existing records kept, then pairing with code 053 552 on both screens, Hana Penrose to the phone, pulse 82 back to the desktop with the original nurse and time, re-import refused, desktop downtime by file, provisional registration and reconciliation, older file ignored. [Phone results](PHYSICAL_ANDROID_RESULTS_2026-11-30_0.3.0.md).

## Known limitations

- Manual transfer only: no automatic, local-network or cloud transfer.
- Tested on one phone model only.
- Each device shows times on its own Practice clock, so the same transfer shows different practice times on the two screens.
- A few desktop labels still read as if a record came from the laptop for records that came from a phone (the admission record of a phone-registered patient, and the "Laptop · number" line of an entry). The data and its provenance are correct; the wording is not.
- After saving a provisional patient, going back on the phone shows the filled form again. Saving it a second time first shows the possible-duplicate and taken-bed warnings (covered by automated tests, not tried on the phone).
