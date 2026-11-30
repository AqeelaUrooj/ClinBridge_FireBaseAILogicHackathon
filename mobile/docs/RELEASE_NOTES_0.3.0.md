# ClinBridge for Android 0.3.0 (draft, not published)

**Draft. Not signed, not published, not released.** Publishing needs the owner's approval and the owner's own signing step ([SIGNING_AND_RELEASE.md](SIGNING_AND_RELEASE.md)).

Practice mode only. Fictional patients only. Not approved for real patients. Real Records is not available on Android.

## What changed since 0.2.0

- **Manual encrypted transfer with the desktop app** (More → Device transfer). A person saves a file on one device, carries it (USB cable, SD card, shared folder) and imports it on the other, with the Android file picker and save screen. It is **not** synchronisation and never live: nothing is sent over a network, and the app still has **no internet permission**. Protocol: [docs/TRANSFER_PROTOCOL.md](../../docs/TRANSFER_PROTOCOL.md).
  - **Pairing** (admin, in person): save a request, import the desktop's reply, compare the 6-digit code on both screens. Files from a desktop that is not paired, or whose pairing was removed, are refused.
  - **Import**: a summary first (source device, unit, time, patients, observations, downtime change, conflicts), nothing saved until **Import** is pressed, then one transaction. Records on this phone are never overwritten; differences, possible duplicates, bed conflicts and rejected records are listed for review. A file already imported, a file for another phone or a changed file is refused with one sentence; nothing is changed.
  - **Export**: patients registered on this phone and this phone's vital signs, with their original authors and times. Never a downtime status, never PINs.
  - **Desktop downtime status**: the desktop admin decides downtime. The phone shows the last status received by file, with its time ("as of 14:05, 30 Nov", "may be outdated" after an hour). An older file never replaces a newer status. A downtime incident from the desktop cannot be cleared on the phone, also not by an admin; the phone's own practice downtime is labelled as the phone's own. Network connectivity never clears anything.
- **Provisional registration** (RN only, only while the system is down): a fictional patient from the generated name lists, birth date, sex, admission reason, a free bed and the allergy status (unknown, none known, or one listed substance). Possible duplicates and taken beds need an explicit confirmation. The patient carries a **PROVISIONAL** badge and still needs the two-identifier check before charting. When the desktop reconciles the identity, the same patient id is updated and the observations stay linked.
- **Data**: database version 2 adds the `m_transfer_*` tables only. Existing records are kept unchanged; nothing is reset or deleted. Version 0.2.0 refuses to open a version-2 database instead of damaging it. Version code 3 (0.2.0 was 2). It installs over 0.2.0 with the same package and signing key.

## Requirements

- A ClinBridge desktop version with transfer protocol 1 (desktop database version 4). Older desktop versions cannot read or write these files.
- Both devices on the same Practice unit ("4 West (Medical-Surgical)").

## Not carried by a transfer file

These stay on the device where they were recorded:

- notes, medication events, fluids (intake/output), lab results;
- body map marks, handovers (SBAR), paper photos;
- drafts and unfinished forms (only confirmed vital signs are carried);
- PINs, PIN state, sessions, audit rows of the other device (each device keeps its own change log).

The import summary shows how many records of these types the file says were left out.

## Not in this version

- No automatic, local-network or cloud transfer.
- Still no internet permission.
