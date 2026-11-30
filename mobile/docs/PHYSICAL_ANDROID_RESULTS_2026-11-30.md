# Phone results, 30 Nov 2026 (Android 0.2.0, in-place update)

Phone: realme 5i (RMX2030), Android 10, 720×1600, connected by USB with adb. Fictional Practice data only. Checks were made by reading the screen's accessibility tree with adb (Android does not allow screenshots of this app: it sets FLAG_SECURE on Android 12 and older). The text dumps are kept outside the repository (`evidence-0.2.0/phone/` in the mobile worktree). **These are phone results, separate from the automated tests.**

## Before the update

| Check | Result |
|---|---|
| Installed app | `org.clinbridge.practice` 0.1.0 (1), installed 30 Nov 03:34 |
| Installed file | pulled from the phone: SHA-256 `b8a40f80…` = the published android-v0.1.0 asset, certificate `061f988b…` |
| Records | Unlocked with the Practice passphrase; ward "On This Phone: 49 records", 10 beds, 1 pending vitals; Local review: 2 drafts (Rosa Santos vitals, Daniel Okoye hydromorphone), 34 recovery items not signed |
| Downtime state | Back online: local review |

## Update

| Check | Result |
|---|---|
| Signed file | `clinbridge-android-practice.apk`, 48,790,016 bytes, SHA-256 `07638809fe3b948ef1da5991479427cdafca5bc23235fa494eca3d371e8b56f4`, signed by the owner with `tool/sign-release.ps1`; content identical to the tested APK `67e495f4…` |
| Certificate | `061f988b60f72e02f18d4199b1c65de4d37d02443d3e8632f13f4120c7fe8c83` = published 0.1.0 = installed app |
| APK | label ClinBridge, 0.2.0 (2), target SDK 35, permissions CAMERA and ACCESS_NETWORK_STATE, **no INTERNET**, no key files inside |
| Install | `adb install -r` (no uninstall, no data clear): Success. First install time unchanged (03:34), last update 06:28 |

## After the update

| Check | Result |
|---|---|
| Cold start | `am start -W`: 1.5 s to the first screen; the app went straight to "Records are locked" (no added wait). The opening screen passed faster than an accessibility dump; the logo splash still needs a check by eye |
| Unlock | Existing encrypted records opened with the Practice passphrase (same SQLCipher key, nothing reset) |
| Staff list | "Who is signing in?", 6 staff, Jordan Park shown as signed in earlier |
| PIN page | All 12 keys on screen without scrolling (keys 213×128 px) |
| Wrong PIN | Test account Ana Reyes (not the main account), one wrong PIN: "Wrong PIN · 4 tries left", digits cleared, no button press needed |
| Backspace | 2, 4, Delete last digit, 4, 6: "3 of 4 digits entered" |
| Automatic sign-in | Fourth digit (8) signed in without a button; ward opened |
| Records kept | 49 records, 10 beds, 1 pending vitals; same patients (Sam Rivera 4B, Lena Ortiz 4C…); 2 drafts and 34 recovery items unchanged |
| Restart | Force-stop, start, unlock, Jordan Park PIN: signed in automatically, still 49 records |
| Charting | Sam Rivera: identity check (name and MRN switches) required before the vitals form; form opened with "Last 134/80" from the existing records. Left without saving, so no new record was added to the phone |
| Offline | The app has no internet permission, so it cannot use a network. The phone was on Wi-Fi; flight mode was not switched (adb cannot change that setting on this phone) |

## Not checked on the phone

- Duplicate PIN submission (tapping fast during the check): automated tests only.
- Lockout after 5 wrong tries: not done on purpose on the owner's phone; automated tests only.
- TalkBack and the largest system font size.
- Saving a new observation (avoided so the owner's Practice records stay as they were).
