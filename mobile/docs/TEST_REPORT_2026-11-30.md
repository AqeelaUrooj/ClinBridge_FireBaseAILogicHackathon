# Test report, 30 Nov 2026 (Android 0.2.0, branch fix/mobile-ux-pin-splash)

Flutter 3.29.0 on the Windows PC, real SQLCipher (host DLL). Same commands as before: `dart analyze lib test`, `flutter test`.

## Automated

| | Before (main d019506) | After |
|---|---|---|
| `dart analyze lib test` | no issues | no issues |
| Unit (core, FHIR parity) | — | 48 passed, 1 skipped (needs `WEB_FHIR`) |
| Widget: screens | — | 139 passed (12 of them new PIN tests) |
| Widget: visual | — | 43 passed |
| Integration journeys | — | 19 passed |
| **Total** | **237 passed, 1 skipped, 0 failed** | **249 passed, 1 skipped, 0 failed** |

New PIN tests (`test/screens/pin_auto_test.dart`): fourth digit signs in without a button; exactly one check when keys are tapped again during a slow check, and keys are ignored while checking; backspace and Clear; masked PIN (no digits in text or TalkBack labels); no PIN in the debug log or the change log; 5 wrong tries lock out, keys stay off, the lockout survives a restart; switched-off account; lock screen re-sign-in; no scrolling and keys ≥ 48 dp at 360×640 (text 1.0 and 1.3), 360×728 (1.5) and 390×844, with semantics on and the Android tap-target and label guidelines.

## Build

`flutter build apk --release --target-platform android-arm,android-arm64`: `clinbridge-0.2.0-TEST.apk`, 48,786,848 bytes, SHA-256 `67e495f4ba44f77cd4f2e68c0b23429c4ffa8bbb174e893f2c8c99cc835f07e4`. Package `org.clinbridge.practice`, version 0.2.0 (2), label "ClinBridge", permissions CAMERA and ACCESS_NETWORK_STATE, **no INTERNET**. Signed with the PC's debug key (test build). The owner signs it with the release key using `tool/sign-release.ps1`; only that signed file can update the installed app.

## Not done

- **Physical phone:** the realme 5i was not connected (`adb devices` empty). No phone results.
- **Emulator:** none installed on this PC. No emulator results.
- Real TalkBack and real Android large-font settings were not tried on a device; only the test framework's semantics and text scale.
