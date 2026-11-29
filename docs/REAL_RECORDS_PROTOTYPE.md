# Real records on the public website: a prototype, and what protects it

From 29 Nov 2026 the public website (https://clinbridge-hackathon.web.app) publishes the **unified ClinBridge**
(`npm run build:release`): the same app as a local build, with **Practice** (fictional patients) and the original
**Real records** setup. Practice is a mode of ClinBridge, not a separate product. The Practice-only build still exists
as a fallback (`npm run build:judge`).

**Real records is an unvalidated prototype.** Its availability does not mean hospital approval, clinical certification,
regulatory or HIPAA compliance, a production EHR connection, or permission to store real patient information. All
development, demonstrations and tests use made-up data only.

## What the Real records setup is (existing code, unchanged)

| Part | How it works | Where |
|---|---|---|
| Who sets it up | The first admin, on the laptop itself. No account on a server; ClinBridge has no server that receives records. | `src/features/admin/AdminPages.tsx` (`SetupPage`), `src/db/repos/admin.ts` (`firstTimeSetup`) |
| Unit passphrase | Chosen by the admin, typed twice, strength checked (`checkPassphrase`). **No default passphrase** for Real records; the public Practice passphrase opens Practice only. | `src/lib/vaultCrypto.ts`, `src/config/securityPolicy.ts` |
| Recovery key | Shown once, confirmed by typing its last group. Without passphrase and key nobody can open the records. | `RecoveryCodeConfirm` in `src/features/auth/UnlockVault.tsx` |
| Encryption | AES-256-GCM in the browser (IndexedDB), key from the passphrase; records are locked after idle time. | `src/db/vault.ts`, `src/db/encryption.ts` |
| Staff | Each person has a 4-digit PIN, 5 wrong tries then a wait; roles decide what can be done, and the database layer checks the role again. | `src/state/app.tsx`, `src/db/repos/*.ts` |
| Separation from Practice | Practice and Real records are two different IndexedDB databases with their own vault, staff, patients, audit log. Switching mode closes one and opens the other. | `src/db/db.ts` (`getDb(dataset)`) |
| Backup and restore | Encrypted backup file with its own backup passphrase; restore asks for it and sets a new unit passphrase. | `src/db/encryptedBackup.ts` |
| Audit | Every change writes a change-log row in the same transaction; rows are not edited. | `src/db/audit.ts` |

## What the unified public build adds (29 Nov 2026)

- **Prototype notice before setup** (`src/features/admin/RealRecordsPrototype.tsx`): what Real records is and is not,
  a tick "I understand that Real records is an unvalidated prototype. I will use made-up data only", and "Use Practice
  instead". New setup, joining a unit and restoring a backup all start with it, in every build.
- **Prototype banner** in Real records: "PROTOTYPE · REAL RECORDS MODE IS NOT VALIDATED · NOT APPROVED FOR REAL PATIENT
  INFORMATION" (`src/components/AppShell.tsx`), and a prototype note on the sign-in screen of the public website.
- **No cloud AI for Real records on the public website** (`src/lib/cloud.ts`, `practiceOnly` on in every public
  build): no photo and no value of a Real record is sent to a cloud model, also after the network is cleared. The
  on-device model and typing by hand still work. Local builds keep the original rule (cloud second look only after an
  admin clears the network). Device vs Cloud stays Practice only in every build.
- **Release checks** (`npm run check:release`, runs before every deploy): the setup and its notice, the banner and the
  cloud refusal must be in the build; no keys, no source maps, App Check debug off, manifest `ClinBridge` with the
  same `id`, `start_url` and `scope`.

## Limits that stay

- A web page runs on the visitor's own computer, and the source is public: none of this is a security boundary against
  a person who wants to misuse the prototype. It prevents mistakes and states the truth.
- The browser's storage can be cleared by the person or the browser. A forgotten passphrase and lost recovery key mean
  the records cannot be read (by design).
- Not reviewed by a hospital's clinical, security, privacy or legal teams; no managed laptops, no disk encryption
  policy, no EHR connection, no approved clinical rules. A hospital deployment would need all of that first.
