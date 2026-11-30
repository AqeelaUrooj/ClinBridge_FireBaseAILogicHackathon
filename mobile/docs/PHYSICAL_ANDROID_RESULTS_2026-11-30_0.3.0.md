# Phone and desktop results, 30 Nov 2026 (Android 0.3.0, device transfer)

Phone: realme 5i (RMX2030), Android 10, connected by USB with adb; the owner's own phone with its existing Practice records. Desktop: the release build `ca3f665` (the same files that are live on the website) served on `localhost` in a separate browser storage, fresh Practice data. Fictional Practice data only. Phone checks were read from the accessibility tree with adb (the app blocks screenshots). **These are device results, separate from the automated tests.**

The owner approved that this test leaves its fictional records on the phone (Hana Penrose, pulse 82, a provisional patient) and that the phone's downtime then follows the paired desktop.

## Update in place

| Check | Result |
|---|---|
| Signed file | `clinbridge-android-practice.apk`, 50,088,448 bytes, SHA-256 `0ed245f01edc505e0380792472f0ecfe98acdcf5678c2a6076f28ac68f85e9c3`, signed by the owner with `tool/sign-release.ps1`; content identical to the tested APK `f2e9876f…` |
| Certificate | `061f988b60f72e02f18d4199b1c65de4d37d02443d3e8632f13f4120c7fe8c83` = 0.1.0 and 0.2.0 |
| APK | label ClinBridge, 0.3.0 (3), target SDK 35, permissions CAMERA and ACCESS_NETWORK_STATE, **no INTERNET** |
| Before | 0.2.0 (2), first installed 03:34 |
| Install | `adb install -r` (no uninstall, no data clear): Success. First install time unchanged (03:34) |
| Records kept | Unlocked with the Practice passphrase (same SQLCipher key, database upgraded to version 2); 49 records, 10 beds, 1 pending vitals, 2 drafts, 34 recovery items not signed, Back online: local review, all as before |
| Device transfer | More → Device transfer: "Not paired", Import and Export disabled until pairing |

## Transfer between the phone and the desktop

| Step | Result |
|---|---|
| Pairing | Phone (Kim Ellis, admin) saved a 704-byte request; desktop (Kim Ellis) imported it and saved a 689-byte reply; both screens showed **053 552**; Codes match on the phone, then on the desktop. Both list the other device as paired |
| Desktop | Practice outage started (System down, revision 1); Hana Penrose registered (generated name, born 10 Apr 1979, PX-000001, bed 4A, responsible nurse Jordan Park) |
| Desktop → phone, file 1 | Phone summary: 11 patients (1 new), 0 observations, downtime System down (rev 1), 0 conflicts. Imported 3, already here 33, 0 conflicts, 0 rejected. Phone banner System down, "Desktop status by file" |
| Hana on the phone | Bed 4A, PX-000001, no known allergies; two-identifier check required before the chart |
| Pulse 82 | Jordan Park, RN recorded heart rate 82 for Hana on the phone (record `e-398a78d9…`, 14:06), other fields Not assessed |
| Provisional patient | Jordan Park, RN registered Priya Delacroix-Hart (generated), born 12 Jun 1990, bed 5B (4A no longer offered), no known allergies: TMP-3801EE, "Provisional patient, identity not reconciled" |
| Phone → desktop | 4,053-byte file. Desktop summary: 1 patient, 1 observation, downtime change none (phones never send one), 0 conflicts, 0 rejected. Imported 4 |
| Pulse on the desktop | Hana's chart: "14:06 Jordan Park · Vitals · Pulse 82 · Confirmed"; record `e-398a78d9…`, measured and typed 14:06, by Jordan Park, device `dev-a3184e` #1; vitals page: "1 from Practice phone (realme RMX2030, Android 10) (imported by manual encrypted file transfer; original nurse, times and device kept)" |
| Same file again on the desktop | "This file was already imported … Nothing changed." |
| Desktop | Network cleared with the checklist and admin PIN (Back online, revision 2); Priya reconciled in admissions ("Matched to a hospital record by admissions (practice)") |
| Desktop → phone, file 3 | Phone summary: 12 patients (0 new), downtime Back online (rev 2). Imported 1, already here 39, 0 conflicts. Priya keeps TMP-3801EE; the provisional line is gone |
| Older file 2 on the phone | "Older file: only new records are added." "System down (rev 1) · older file, ignored". Imported 0; the phone stays **Back online** |
| File 3 again on the phone | "Not imported / Already imported … Nothing was changed." |
| Downtime on the phone | "Downtime is managed on the paired desktop." under DESKTOP STATUS (BY FILE) |
| End | Phone app locked; still 0.3.0 with first install time 03:34 |

## Seen during the test (not blocking, listed in the release notes)

- The two devices show times on their own Practice clocks (desktop 14 Nov, phone 29 Nov), so one transfer shows different practice times.
- Desktop admission record of the phone-registered patient says "The temporary ID was made on this laptop" and "This patient came from the patient list"; the entry page labels the phone's device id as "Laptop · number".
- The phone's verification sheet shows "FROM SNAPSHOT 03:00, 14 NOV 2026" also for transferred and provisional patients.
- After saving a provisional patient, Back shows the filled form again.
- Test tooling only: Android's file picker on this phone ignores taps sent by adb on its file rows; keyboard navigation was used to pick files.

## Not checked on the phone

- Removing a pairing, codes that differ, a file for another device, a changed file, the 20 MB limit, status changes (entered in error) across devices: automated tests only.
- Lockout after 5 wrong tries: not done on purpose on the owner's phone.
