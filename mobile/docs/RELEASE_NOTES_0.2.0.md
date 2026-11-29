# ClinBridge for Android 0.2.0 (draft, not published)

**Draft. Not signed, not published, not released.** Publishing needs the owner's approval and the owner's own signing step ([SIGNING_AND_RELEASE.md](SIGNING_AND_RELEASE.md)).

Practice mode only. Fictional patients only. Not approved for real patients. Real Records is not available on Android.

## What changed since 0.1.0

- **Name:** the app is now called **ClinBridge**. Practice stays visible as a mode (PRACTICE badge on every entry screen and in About). Package `org.clinbridge.practice` and the signing key are unchanged, so it installs **over** 0.1.0 and keeps the records on the phone.
- **Splash:** ClinBridge logo, name and "Care continues." on navy, from the first moment Android starts the app. No added wait: the app goes on as soon as it has checked the encrypted records. The prototype facts are now on the first-time setup page and in More → About.
- **PIN:** the fourth digit signs in at once. No "Sign in" button. One check per PIN; keys are off while it is checked. Backspace and Clear work. Wrong tries, the 5-try limit and the 1-minute lockout are the same and still survive a restart. The PIN page fits a 360 dp phone without scrolling, also with large text.
- **Shorter text:** opening, setup, unlock, staff list and PIN pages, and repeated notes on other pages. Safety information stays: patient name, ID, bed, allergies, identity check, drafts, downtime state, failures, lockout, Practice mode.
- **No data change:** no new tables, no migration, no reset. Version code 2 (0.1.0 was 1).

## Not in this version

- No synchronisation with the desktop app. Why, and a proposal: [SYNC_ARCHITECTURE_PROPOSAL.md](SYNC_ARCHITECTURE_PROPOSAL.md).
- Still no internet permission.
