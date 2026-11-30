# ClinBridge transfer protocol, version 1 (desktop ↔ Android)

Status: approved by the owner on 30 Nov 2026 (decisions 1–5). This is **manual encrypted file transfer**, not automatic or live synchronisation. A person saves a file on one device, carries it (USB cable, SD card, shared folder) and imports it on the other. Nothing is sent over a network by the apps; Android keeps no INTERNET permission. A future local-network or cloud transport could carry the same files unchanged, but none exists.

Shared test vectors: [`fixtures/transfer/v1-vectors.json`](../fixtures/transfer/v1-vectors.json), made by [`scripts/transfer-vectors.mjs`](../scripts/transfer-vectors.mjs). Both apps' tests must reproduce them byte for byte.

## 1. Files

One file = one UTF-8 JSON object, file extension `.cbx`, name `clinbridge-<yyyyMMdd-HHmm>-<first 8 chars of package_id>.cbx` (no patient or staff data in the name).

```json
{"format":"clinbridge-transfer","v":1,"header":"<base64url of header bytes>","salt":"<b64url 32 bytes>","iv":"<b64url 12 bytes>","ct":"<b64url ciphertext + 16-byte tag>"}
```

- Pairing files (`kind` `pair_request` / `pair_reply`) have only `format`, `v` and `header`. They hold public keys and labels only.
- `header` is base64url (no padding) of the exact header bytes. The header is **authenticated** (GCM associated data) but **not secret**. It holds no patient data.
- base64url everywhere is RFC 4648 §5 without padding. Readers accept input with or without padding.

### Header

| Field | Type | Meaning |
|---|---|---|
| `protocol` | int | `1`. Any other value: refused before decryption ("made by a newer/older version"). |
| `kind` | `pair_request` \| `pair_reply` \| `data` | |
| `package_id` | UUID v4 | Unique per file. Replay key. |
| `pairing_id` | UUID v4 | The pairing this file belongs to. |
| `source_device_id` | string | Device id of the writer (desktop `device` row id / Android `m_meta` device id). |
| `source_label` | string | Human label, e.g. "Ward desk laptop", "Phone: realme 5i". |
| `source_platform` | `desktop` \| `android` | |
| `recipient_device_id` | string \| null | Required for `pair_reply` and `data`; null for `pair_request`. |
| `dataset` | `practice` \| `live` | Must equal the importer's dataset. Android is Practice only. |
| `unit` | string | Unit name (e.g. "4 West"). Must equal the importer's unit. |
| `created_at` | ISO 8601 UTC | Writer's clock. Shown, never trusted for ordering. |
| `seq` | int ≥ 1 | `data` only: per (source → recipient) counter, +1 per file written. |
| `public_key` | b64url | `pair_*` only: P-256 public key, uncompressed point (65 bytes). |

## 2. Cryptography (standard algorithms only, no custom crypto)

Desktop: Web Crypto (`ECDH` P-256, `HKDF`, `AES-GCM`). Android: `pointycastle` (pure Dart, the same code in tests and on the phone).

1. **Key agreement:** ECDH on P-256. `Z` = the 32-byte x coordinate (Web Crypto `deriveBits(256)`).
2. **Pair key:** `pair_key = HKDF-SHA-256(ikm = Z, salt = UTF-8(pairing_id), info = UTF-8("clinbridge-transfer/v1/pair|" + dataset + "|" + lowId + "|" + highId), L = 32)`, where `lowId`/`highId` are the two device ids sorted by plain string order (code units).
3. **Verification code (shown on both screens):** `SHA-256( UTF-8("clinbridge-transfer/v1/sas") ‖ 0x00 ‖ pub(lowId) ‖ pub(highId) ‖ UTF-8(pairing_id) )`, first 4 bytes as unsigned big-endian integer, mod 1 000 000, zero-padded to 6 digits, shown as `015 883`.
4. **Package key:** `HKDF-SHA-256(ikm = pair_key, salt = salt (32 random bytes per file), info = UTF-8("clinbridge-transfer/v1/data"), L = 32)`.
5. **Encryption:** AES-256-GCM, 12-byte random IV per file, 128-bit tag appended to `ct`, **AAD = the raw header bytes**. A changed header, ciphertext, IV or salt fails to open.

Keys at rest: the pair key is stored in the existing encrypted stores (desktop: encrypted Dexie table under the vault key; Android: SQLCipher). The desktop never stores its ECDH private key (it derives the pair key and code while making the reply); the phone keeps its private key only until it imports the reply (see section 5, Pairing keys). Pair keys never leave the device. Database keys, PINs, PIN hashes, passphrases and recovery codes are never in any file.

## 3. Pairing (in person, both sides confirm)

The Practice PIN and the Practice passphrase are not part of pairing.

1. **Phone** (Admin signed in) → Device transfer → Pair: creates a key pair and a `pairing_id`, saves `pair_request`.
2. **Desktop** (Admin signed in) → Admin → Device transfer → Import pairing request: shows the phone's label and device id, creates its own key pair, saves `pair_reply`, shows the **6-digit code**. The peer is `pending`.
3. **Phone** imports `pair_reply` and shows the same 6-digit code.
4. The admin compares the codes **on both screens**. Only if they match: "Codes match" on the phone, then on the desktop. Each side marks the peer `trusted` and writes an audit row. A mismatch: "Codes differ" cancels on both sides.

A peer can be removed by an admin (audited). Data files are accepted only from a `trusted` peer.

## 4. Data payload (inside `ct`)

```json
{
  "protocol": 1,
  "package_id": "<same as header>",
  "records": { "patient": [], "encounter": [], "allergy": [], "practitioner": [], "entry": [], "vital_sign": [] },
  "downtime": null,
  "reconciliations": [],
  "unsupported": { "note": 3, "med_admin": 2 }
}
```

- Rows use the shared schema field names exactly (`src/db/schema.ts` = Android `lib/data/schema.dart`). Ids are never renumbered. A writer sends only the shared schema fields of each table (unset optional fields may be absent or `null`); a reader refuses the whole file if a row has a field outside them (e.g. `pin_hash`, checked as own properties, so names like `constructor` or `__proto__` are unknown fields), a required field is missing or has the wrong type, an id appears twice, an unknown record kind, an `entry` whose `device_id` is not `source_device_id`, an `entry` without exactly one `vital_sign` child (or a `vital_sign` without its entry), a downtime state whose phase, revision and times do not match (down = 1, online = 2, ended = 3), a reconciliation with unknown values, or more than 50 000 rows. Files are at most **20 MB** (writers refuse to write a larger one; readers refuse to read it).
- `practitioner` rows carry only `id`, `name`, `initials`, `role`, `active`. **Never `pin_hash`.** An imported practitioner who is unknown locally is stored **inactive, with an empty PIN hash**, so they can be shown as an author but cannot sign in.
- `entry` + `vital_sign`: only `type = "vital_sign"` entries **recorded on the source device** (`entry.device_id` = `source_device_id`) whose status is not `draft` (confirmed, corrected, entered-in-error), with their child row. A correction refers to the entry it replaces by `supersedes_id`. Entries that came from somewhere else (seed, an earlier import) are not sent back.
- `unsupported`: per record type, how many records in scope were **not** included because v1 has no mapping (notes, med_admin, intake_output, lab_event, handoff, body map, photos, drafts…). Both apps show this before saving and after importing. Nothing is dropped silently.

### Scope

| Direction | Contents |
|---|---|
| Desktop → Android | Patients with an **active** encounter on the unit, their encounters, allergies, the practitioners referenced, non-draft vital-sign entries of those patients, the **authoritative downtime state**, identity reconciliations. |
| Android → Desktop | Patients the phone registered (`origin = nurse_provisional`) with their encounter and allergies, the practitioners referenced, non-draft vital-sign entries of in-scope patients. **Never a downtime state.** |

### Downtime state (desktop only)

```json
{ "incident_id": "dt-…", "phase": "down" | "online" | "ended", "revision": 1 | 2 | 3,
  "declared_at": "…", "declared_by": "pr-…", "network_cleared_at": null, "cleared_by": null, "ended_at": null,
  "changed_at": "…", "changed_by": "pr-…" }
```

`revision`: 1 = System down (declared), 2 = Back online / recovery (network cleared by the admin checklist + PIN), 3 = downtime ended. `null` = the desktop has never declared one.

### Reconciliations (desktop only)

`{ "patient_id", "identity_status", "mrn", "identifier_kind", "reviewed_by", "reviewed_at" }`: the desktop's identity review result for a provisional patient. The importer applies it to the patient with **that id only**.

## 5. Import rules (both apps)

Order: parse → check `format`/`v`/`protocol` → check `kind`, `recipient_device_id` = this device, `dataset`, `unit` → find the **trusted** peer for `source_device_id` + `pairing_id` → decrypt → validate the payload → show the **summary** → the person presses Import → apply in **one transaction** → write one audit row → show the **result**.

Any check failing before the summary refuses the whole file with a short reason. Nothing is changed.

| Case | Rule |
|---|---|
| Same `package_id` imported again | Refused: "Already imported on <date>". Nothing changes. |
| `seq` ≤ highest `seq` already imported from that peer | Imported as **older**: new rows are added; changed rows and downtime from it are **not** applied. Shown as "Older file". |
| Row id not present | Inserted as is. |
| Row id present, same content | "Already here". Nothing changes. Content = canonical JSON of the shared schema fields; an absent top-level field counts as `null`; nested values are compared exactly as they are. |
| `entry` id present, only `status` (and `change_reason`) differ, file from the entry's **authoring device** (`entry.device_id` = `source_device_id`), forward change only (`confirmed` → `corrected` or `confirmed` → `entered-in-error`), not older | **Status change applied** (the author device is the authority for its own records' status). Old values kept in the change/provenance record; audit `transfer_status_applied`. The correcting record arrives as a new entry with `supersedes_id`. |
| `entry` / `vital_sign` id present, any other difference (another device, backwards, from draft, other fields changed) | **Never overwritten.** Local row kept; the incoming row is stored in the conflict list for review. |
| `patient` / `encounter` / `allergy` id present, different content, on **Android**, file from the desktop, not older | Desktop is the authority for admission data: the shared fields of the local row are **replaced** (a field absent in the incoming row is removed locally) and the old values are kept in the change record (`m_transfer_change`). |
| Same on the **desktop**, file from a phone | Never overwritten. If the desktop row is reconciled and the phone's row is the older provisional version of the same patient, "Already here (reconciled)". Otherwise a conflict for review. |
| New patient in a file from a **phone** | Accepted only with `origin = nurse_provisional`, `identifier_kind = local_temporary`, `identity_status = pending_verification`; otherwise that patient and its dependants are rejected and listed. New encounters and allergies from a phone are accepted only for such provisional patients. |
| New patient id whose family name + given name + birth date match a different local patient | Both kept. A **possible duplicate** item is added for review. Never merged automatically. |
| Active encounter in a bed that another active local patient occupies | Imported. A **bed conflict** item is added for review. |
| `entry` whose patient or encounter is neither local nor in the file | That row and its `vital_sign` are rejected and listed; the rest is imported. |
| Practitioner unknown locally | Added inactive with an empty PIN hash (author display only). Known: left unchanged. |
| Downtime state on Android | Applied only if newer: a different incident with a later `declared_at`, or the same incident with a higher `revision`. Older or equal: ignored and shown. Stored as the **received desktop status** with its receive time; mirrored into `downtime_event` with the desktop's incident id and `source = "desktop"`. If a local incident already has that id without `source = "desktop"` (both apps start from the same Practice seed), it is the same incident: it is **taken over** as desktop-mirrored, old values kept in the change record. Once any desktop status was received, the phone's phase comes **only** from the latest desktop incident (revision 3 = Normal); the phone's own incidents are history. While a desktop is paired or a status was received, declaring, clearing, ending or starting a practice outage on the phone is refused ("Downtime is managed on the paired desktop."). Connectivity never changes anything. |
| Downtime state in a file from a phone | Refused (phones are not an authority). |
| Interrupted import (crash, storage error) | The transaction rolls back. Nothing is half-applied. The file can be imported again. |

Clock differences: ordering uses `seq` and `revision`, never wall-clock times. Original `care_time`, `entry_time`, `performer_id`, `device_id` and `confirmed_*` are kept unchanged.

### Sequence numbers

A writer reserves the next `seq` **before** writing the file; a file that was not saved leaves a gap. Gaps are allowed; only a lower or equal `seq` makes a file "older".

### Pairing keys

The ECDH private key exists only until the pair key is derived (desktop: when the reply is made; phone: when the reply is imported). Cancelling, "codes differ", removing or replacing a pairing deletes its keys. A pending pairing can be confirmed or cancelled later. The desktop refuses pairing while a Real dataset has not finished its encryption setup, so keys are never stored unencrypted.

## 6. Provenance and audit

- Each imported row gets a provenance record `(table, row id, package_id, source_device_id, imported_by, imported_at)` (desktop table `transfer_origin`, Android `m_transfer_origin`). The row itself is not altered, so its content hash stays the same.
- One audit row per import (`transfer_import`, entity `transfer/<package_id>`), per export (`transfer_export`), per pairing step (`transfer_pair_*`), per peer removal, and per review decision. **Audit rows of the other device are never copied**; each device's chain stays valid on its own. The source device's own chain is the proof of what it recorded.

## 7. Provisional registration on Android

RN only, and only while the phone shows System down (same rule as the desktop's `register_provisional`). Patient id `pt-` + 16 random hex characters (64 bits), encounter id `enc-` + 16 hex, temporary MRN `TMP-` + 6 characters. `origin = nurse_provisional`, `identifier_kind = local_temporary`, `identity_status = pending_verification`. Duplicate check (name + birth date, bed) before saving. Shown as **Provisional** until the desktop's reconciliation is imported. Identity check before charting stays required.

## 8. Not supported in v1

Notes, medication administration, intake/output, lab events, body map findings, SBAR handovers, drafts, paper photos, worklist items. They stay on the device that recorded them and are counted under `unsupported`. Real Records on Android. Any network transport.

## 9. Compatibility

Desktop app with protocol 1 ↔ Android 0.3.0 or later. Android 0.2.0 and older have no transfer screen. Desktop database version 4 adds the transfer tables; Android database version 2 adds the `m_transfer_*` tables. Both migrations only add tables: no row is rewritten.
