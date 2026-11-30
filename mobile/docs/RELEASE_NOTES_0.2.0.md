# ClinBridge for Android 0.2.0

Mobile usability release of the native Android application. **No synchronisation with the desktop app in this version.**

**Separate Practice-only offline prototype. Fictional patients only. Not approved for real patients.** Real Records is not available on Android. Firebase AI features are available in the [web application](https://clinbridge-hackathon.web.app), not in the Android application.

| | |
|---|---|
| File | `clinbridge-android-practice.apk` |
| Version | 0.2.0 (2), package `org.clinbridge.practice` |
| Size | 48,790,016 bytes (46.5 MB) |
| SHA-256 | `07638809fe3b948ef1da5991479427cdafca5bc23235fa494eca3d371e8b56f4` |
| Signing certificate SHA-256 | `061f988b60f72e02f18d4199b1c65de4d37d02443d3e8632f13f4120c7fe8c83` (same key as 0.1.0) |
| Supported Android | 8.0 (API 26) or newer, ARM phones (arm64-v8a, armeabi-v7a) |
| Tested on | realme 5i, Android 10 (one phone), updated in place from 0.1.0 |
| Permissions | camera (asked for when used), network state. **No internet permission** |

## Update from 0.1.0

Install it over 0.1.0. **Do not uninstall 0.1.0 first**: uninstalling deletes the records on the phone. The same signing key means Android keeps the app's data. A debug-signed test build cannot update this app.

## What changed since 0.1.0

- **Name:** the app is now called **ClinBridge**. Practice stays visible as a mode (PRACTICE badge on every entry screen and in About).
- **Splash:** ClinBridge logo on navy from the first moment Android starts the app, then "ClinBridge" and "Care continues.". No added wait. The prototype facts moved to first-time setup and More → About.
- **PIN:** the fourth digit signs in at once; no "Sign in" button. One check per PIN; keys are off while it is checked. Backspace and Clear work. Wrong tries, the 5-try limit and the 1-minute lockout are unchanged and still survive a restart. The PIN page fits a 360 dp phone without scrolling, also with large text.
- **Shorter text** on the entry screens and repeated notes elsewhere. Safety information stays: patient name, ID, bed, allergies, identity check, drafts, downtime state, failures, lockout, Practice mode.
- **No data change:** no new tables, no migration, no reset.

## Practice sign-in (public on purpose)

PIN `2468`, passphrase `practice only fake patients`.

## Tested

- 249 automated tests passed, 1 skipped (needs the web FHIR validator), 0 failed: 48 unit, 182 screen and visual (12 new PIN tests), 19 whole-app journeys. [Test report](TEST_REPORT_2026-11-30.md).
- On the phone: in-place update from the published 0.1.0 with the existing records (49 records, 2 drafts, 34 recovery items kept), unlock, wrong PIN, backspace, automatic sign-in, restart. [Phone results](PHYSICAL_ANDROID_RESULTS_2026-11-30.md).

## Known limitations

- No desktop ↔ Android transfer in this version (planned for 0.3.0 with a compatible desktop version).
- Tested on one phone model only.
- The opening screen is too short to capture with Android's accessibility dump; the logo splash is confirmed by automated tests and still needs a check by eye on the phone.
