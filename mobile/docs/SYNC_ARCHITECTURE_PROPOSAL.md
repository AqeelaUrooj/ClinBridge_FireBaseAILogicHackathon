# ClinBridge desktop ↔ Android: sync proposal (design only, not built)

Status 30 Nov 2026: **proposal for the owner's approval. Nothing here is implemented.** No network permission, cloud storage, billing or new security model was added.

## 1. What is wrong, and why (verified in the code)

| Symptom | Root cause | Evidence |
|---|---|---|
| Hana Penrose (registered on the desktop) is not on the phone | The two apps have **separate local databases** and **no sync feature**. A patient registered on the desktop is written only to that browser's IndexedDB. | Desktop: Dexie database `downtimekit-practice`, `DB_VERSION = 3` (IndexedDB shows 30 because Dexie multiplies by 10), `src/db/db.ts`. Registration writes `patient`, `encounter`, `allergy` rows with a random local id `pt-xxxxxxxx` and a temporary MRN, `src/db/repos/admission.ts` `registerPatient`. "Penrose" comes from the fictional name list `FICTIONAL_FAMILY`, `src/config/admissionPolicy.ts`. Android: own SQLCipher file, filled from the bundled seed `assets/seed/downtimekit-seed.json` (`lib/data/seed.dart`). The Android app has no registration screen and no import of desktop rows. |
| Downtime status differs | Each app keeps its **own** `downtime_event` row, declared and cleared by a person on that device. | Desktop `declareDowntime` / `clearNetwork`, `src/db/repos/admin.ts`. Android `lib/data/repos/ops.dart` (`derivePhase`: no event = Normal, event without `network_cleared_at` = System down, cleared = Back online). |
| "Sync is broken" | There is nothing to break: Android **removes the INTERNET permission** in its manifest (`tools:node="remove"`); the code has no HTTP or socket client. The desktop uses Firebase **only** for the optional AI feature (`src/lib/ai/firebase.ts`, `service.ts`); no Firestore, no Storage, no sync. | `mobile/android/app/src/main/AndroidManifest.xml`; `grep` of `mobile/lib` and `src/` |

So both apps behave as designed: two separate offline Practice devices. Showing the same patients and the same downtime state needs a **new feature**.

## 2. Three options

| | A. Local direct sync (Wi-Fi LAN / Wi-Fi Direct / Bluetooth) | B. Cloud-assisted sync (Firebase) | C. Encrypted offline transfer package (file / QR) |
|---|---|---|---|
| How | Devices find each other on the ward network and exchange changes | Each device uploads its changes to Firestore; others download them | One device writes an encrypted file of changes; the other imports it (USB, SD card, shared folder, QR for small sets) |
| Works during a real network downtime | Only if the local Wi-Fi still works | **No.** Needs internet, which is exactly what is missing in a downtime | **Yes**, needs nothing |
| Android permission change | INTERNET (local), maybe NEARBY_WIFI_DEVICES / Bluetooth | INTERNET | **None** (file picker and save dialog already exist) |
| Browser support (desktop PWA) | Hard: a browser cannot open a server or raw sockets; needs WebRTC + a signalling step | Easy | Easy (file download / upload) |
| Effort for this hackathon | High | Medium | **Low–medium** |
| Running cost | 0 | Firestore free tier is enough for a demo (50k reads, 20k writes per day); paid above that, needs billing on the project | 0 |
| Main risk | Pairing, discovery and firewall problems on hospital Wi-Fi | Contradicts the offline story; clinical data in a cloud; needs App Check, rules, auth per device | Manual step; a file can be lost or imported twice (handled by idempotency) |

**Recommendation: C first** (encrypted transfer package), designed so that A or B can later carry the same package unchanged. It fits the downtime story, needs no new permission, no cloud and no billing, and the same data contract is reused if the owner later approves B or A.

## 3. Data contract (shared by all three options)

- **Package** = `{format: "clinbridge-sync", version: 1, dataset: "practice", source_device_id, created_at, base_cursor, operations: [...]}`, then encrypted (section 6).
- **Operation** = one change, append-only: `{op_id, device_id, device_seq, entity, entity_id, kind, payload, actor_id, recorded_at, prev_hash}`.
  - `op_id` = UUID v4, made once when the change is saved; never re-made on retry.
  - `device_seq` = counter per device (the Android app already keeps a unique `(device_id, counter)` per entry).
  - `kind` examples: `patient_registered`, `bed_assigned`, `allergy_recorded`, `entry_created`, `entry_corrected`, `downtime_declared`, `network_cleared`, `downtime_ended`.
- **Stable identifiers**: every row keeps the id made on the device that created it (`pt-…`, `enc-…`, `al-…`, entry ids). An id is never re-used or re-numbered on import. The temporary MRN stays a label, never a key.
- Both apps already use the same table names (`patient`, `encounter`, `allergy`, `entry`, `downtime_event`, `audit_log` …); Android's are a port of the desktop schema, so the mapping is one-to-one. Android-only tables (`m_*`) are not shared except where listed above.

## 4. Idempotent import

- A table `sync_applied(op_id PRIMARY KEY)` on each device. Importing an operation whose `op_id` is already there does nothing. Importing the same file twice changes nothing.
- Per source device, the importer remembers the highest `device_seq` applied; a gap (missing operations) is shown as "Missing changes from <device>, import the earlier file first", and nothing after the gap is applied.
- Every applied operation writes one audit row on the receiving device (`sync_imported`, with source device and op_id).
- Import runs in one database transaction: all or nothing.

## 5. Conflict policy (no blind last-write-wins, no name-based merge)

- **Append-only facts never conflict**: entries, vitals, notes, med events and audit rows are added, never overwritten. Two devices charting the same patient give two entries, both kept, each with its author and device.
- **Corrections** reference the id of the entry they correct. If two devices correct the same entry, both corrections are kept and the entry is marked **"Conflicting corrections – review"** for a nurse; nothing is picked automatically.
- **Patients are matched only by id.** Two patients with the same name, birth date or bed are **never merged** automatically. If an imported patient looks like an existing one (same name + birth date, or same bed), both are kept and a **"Possible duplicate – verify identity"** item goes to the review list; only a person can link them, with two identifiers, and the link is an audited operation.
- **Bed conflicts** (two active patients in one bed) are shown as a review item, never resolved by time.
- **Allergies**: union of both sides; a removal on one side and an addition on the other both stay visible until a nurse reviews.

## 6. Downtime state authority

- One **downtime lead device** per unit (chosen by an admin, stored as an operation). Only operations from that device, signed by an admin PIN, can **declare**, **clear the network** or **end** a downtime.
- Other devices show the lead's state with its time: "System down since 14:05 (from Ward desk laptop, imported 14:40)".
- A device that receives no package keeps its last known state and shows its age; it never assumes "Normal".
- **Connectivity alone never clears a downtime**: having Wi-Fi or a working import is not a clearance. Clearance stays the existing admin checklist + PIN step, and only on the lead device.
- If two devices declared separate downtimes before they met, both events are kept and shown; the lead decides which one stays open.

## 7. Security

- **Device authorization**: pairing once, in person. The admin shows a QR code on the lead device (device id + a one-time pairing secret); the other device scans it with an admin PIN. Each paired device gets an entry in a `trusted_device` table (audited). Packages from unpaired devices are refused.
- **Encryption**: package = AES-256-GCM with a per-package random key, wrapped with a key derived from the pairing secret (HKDF). The header (format, version, source device, created_at) is authenticated but not secret. Tampered or truncated files fail to open and change nothing.
- **Integrity**: operations carry `prev_hash` (hash chain per device, like the existing audit chain); a broken chain is refused.
- **Practice / Real isolation**: the `dataset` field is inside the authenticated header. A Practice device refuses a Real package and the other way round. Android stays Practice-only; Real Records is not enabled on Android by this work.
- **At rest**: imported rows go into the existing encrypted stores (SQLCipher on Android, the desktop's existing IndexedDB store with its current protections). The package file is deleted from the app's own storage after import; the copy the person saved is their responsibility (same rule as the existing FHIR export).
- **Fictional data only** in all tests and demos.

## 8. Cost

| | Money | Work (estimate) |
|---|---|---|
| C. Transfer package | 0 | Shared contract + desktop export/import + Android export/import + review list: about 3–5 days with tests |
| B. Firebase on top of C | Free tier for a demo; billing account needed beyond it; App Check + security rules work | +3–5 days, plus a privacy review |
| A. Local direct on top of C | 0 | +5–10 days, unreliable on hospital Wi-Fi; browser side needs WebRTC |

## 9. What needs the owner's decision

1. Approve option C (transfer package) as the first step? (Recommended.)
2. Which device is the downtime lead by default: the desktop or a chosen phone?
3. Is a schema change on both apps approved (new tables `sync_applied`, `trusted_device`, operation log; non-destructive migration on both)?
4. Should Android get a patient registration screen, or only receive patients registered on the desktop?
5. Later: is a cloud (B) ever acceptable for Practice data, given it does not work during a real downtime?

Until these are answered, nothing in this document is built.
