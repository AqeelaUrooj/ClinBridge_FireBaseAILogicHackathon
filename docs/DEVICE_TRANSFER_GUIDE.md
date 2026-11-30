# Device transfer guide (desktop ↔ Android)

**Manual encrypted file transfer, not automatic or live synchronisation.** A person saves a file on one device, carries it to the other (USB cable, SD card, shared folder) and imports it there. The apps send nothing over a network. Between two transfers each device works on its own; a phone never knows the desktop's state "live". Fictional Practice data only. Not approved for real patients; no clinical certification or regulatory compliance is claimed.

Technical rules: [TRANSFER_PROTOCOL.md](TRANSFER_PROTOCOL.md).

## What you need

| | Version |
|---|---|
| Desktop | The ClinBridge website or installed PWA with **Admin → Device transfer** (database version 4) |
| Android | ClinBridge for Android **0.3.0 or later** (More → Device transfer). 0.2.0 and older have no transfer |
| Protocol | Both show transfer protocol 1. A file from another protocol version is refused |

**Install or update Android:** see [mobile/docs/INSTALL_ANDROID.md](../mobile/docs/INSTALL_ANDROID.md). Always install over the existing app; never uninstall first (that deletes the phone's records). Only the owner-signed APK from the GitHub release can update it.

## 1. Pair once (in person, an admin on both devices)

1. **Phone** (admin signed in): More → Device transfer → **Pair desktop** → **Save pairing request**. Copy the file to the laptop.
2. **Desktop** (admin signed in): Admin → Device transfer → **Pair a phone** → choose the request file → **Create and save reply**. The desktop shows a 6-digit **verification code**. Copy the reply file to the phone.
3. **Phone:** **Import desktop reply**. The phone shows its code.
4. Compare the two codes **on both screens**. Same code: **Codes match** on the phone, then on the desktop. Different: **Codes differ** on both; nothing is paired.

The Practice PIN and passphrase are not part of pairing. A phone can be removed on the desktop (Paired devices) or on the phone (**Remove pairing**); files from a removed device are refused.

## 2. Desktop → phone (patients and downtime state)

1. Desktop: **Export to a device** → pick the phone → **Check what goes in** (patients with an active stay on the unit, vital signs recorded on this laptop, the downtime state, identity results, and what is *not included* yet) → **Save file**.
2. Phone (admin or RN): Device transfer → **Import** → pick the file → read the summary (source device, unit, time, patients, observations, downtime change, conflicts) → **Import**.
3. The result shows: imported, already here, conflicts, rejected, and the time of the last successful transfer.

Imported patients keep the desktop's patient id. The bedside identity check is still required before charting.

## 3. Phone → desktop (vital signs and provisional patients)

1. Phone: Device transfer → **Export** → save the file (vital signs recorded on this phone, and patients registered on this phone).
2. Desktop: **Import a file** → summary → **Import**.

The desktop accepts only patients registered on the phone as provisional (and their stays and allergies); other patient changes from a phone are rejected and listed. Imported vital signs appear in the patient's normal vitals history with the original nurse, care time, entry time and device, plus a note "from <phone>". Importing the same file again is refused; nothing is duplicated.

## 4. Downtime state

- The **desktop administrator** is the authority for the shared downtime incident: declare (System down, revision 1), clear the network with the checklist and PIN (Back online / recovery, revision 2), end (revision 3).
- The phone shows **DESKTOP STATUS (BY FILE)** with the time it was received. It is the state **as of that file**, not a live connection.
- A newer file updates it; an older file can never set it back.
- On the phone nobody can clear an incident that came from the desktop. Once a phone is paired with a desktop or has received a desktop status, its own downtime buttons are refused ("Downtime is managed on the paired desktop."). Wi-Fi or a working network never clears a downtime.
- Both apps start with the same Practice incident; the first desktop file takes it over on the phone instead of creating a second one.
- Phones never send a downtime state.

## 5. Provisional registration on the phone

- Who and when: an **RN**, only while the phone shows System down (LPNs and admins cannot).
- Ward → **Register patient**: fictional names, birth date, sex, admission reason, a free bed, allergy status. The phone warns about a possible duplicate (same name and birth date, or the bed is taken) and asks again before saving.
- The patient shows **PROVISIONAL** until the desktop's identity result arrives. The identity check before charting is still required.
- Reconciliation happens only on the desktop, through the existing admissions identity review, after the patient was imported there. The next desktop → phone file carries the result to the phone, for that same patient id. Observations stay with the patient.

## 6. Conflicts and review

Nothing is merged or overwritten silently:

| Situation | What happens |
|---|---|
| Same file again | Refused, nothing changes |
| Older file | Only new records are added; changes and downtime from it are not applied |
| A vital sign marked corrected or entered-in-error on the device that recorded it | The status change is applied on the other device (only forward, only from that device); the old status is kept in the record of changes |
| A vital sign with the same id but any other difference | Local record kept; the other one goes to **Conflicts for review** |
| Possible duplicate patient | Both kept; review item. Never merged automatically |
| Two active patients in one bed | Both kept; bed conflict review item |
| A record whose patient is unknown | Rejected and listed |
| The import stops halfway (crash, full storage) | Nothing is applied; import the file again |

Each import, export, pairing step and review decision is in the device's own audit log. Audit entries of the other device are never copied.

## 7. Supported and not supported (protocol 1)

| Supported | Not supported yet (stays on the device that recorded it, counted as "not included") |
|---|---|
| Patients, stays (bed), allergies, staff names (never PINs), vital signs, downtime state, identity results | Notes, medication administration, intake/output, lab results, body map, SBAR handover, drafts, paper photos, worklist |

## 8. Security boundaries and limits

- Files are encrypted (AES-256-GCM) with a key only the two paired devices share (P-256 key agreement, HKDF). A changed, cut or foreign file does not open.
- The readable part of a file (header) contains device ids, labels, unit, time and a counter. No patient or staff data; file names contain only a date and a random id.
- Pair keys stay in each device's encrypted store. They are not in desktop encrypted backups.
- Anyone who has an unlocked paired device can export from it; protect devices as today (vault, PIN, lock).
- Files are at most 20 MB; both apps refuse larger files.
- A saved transfer file is the user's responsibility, like a FHIR export: delete it after import.
- Practice and Real records never mix: the dataset is checked; Android is Practice only.

## Compatibility and rollback

- Desktop database 4 adds four encrypted transfer tables; no record is rewritten. A website build from before database 4 refuses to open it, so the website must never be rolled back to such a build.
- Android database 2 adds six transfer tables; an older app refuses to open it. Android cannot be downgraded over 0.3.0 without uninstalling, which deletes the phone's records.
