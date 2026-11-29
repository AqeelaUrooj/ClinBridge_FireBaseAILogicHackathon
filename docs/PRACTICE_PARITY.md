# Local Practice and the installed public app: one application

ClinBridge has one codebase. The public website (`npm run build:judge`, Firebase Hosting) and a local build run the same
pages, roles, repository rules and seed data. No page or business rule exists only for the installed app.

## Checked on 29 Nov 2026

- The local development server (Practice) and the judge build (served locally, installed display mode) were opened with
  fresh browser profiles, the same fictional seed and the same 1440 × 900 window. For four roles (admin, RN, LPN,
  admission staff) and 28 role/page pairs, the menu, the page headings and the buttons were identical.
- The judge build was also opened in a real Chrome app window (display mode standalone, throwaway profile, no OS install):
  admission dashboard and registration, RN vitals, Body Map, admin pending drafts with the nurse author, downtime check,
  recovery, and reopening with no network (the saved pulse was still there).

## Differences that are intentional

| Difference | Local build | Public judge build | Where |
|---|---|---|---|
| Records | Practice and Real records | Practice only; the database layer refuses Real records; no first-time setup | `src/config/publicDemo.ts`, `src/db/db.ts` |
| Sign-in and unlock | "Which records" choice | Public demo note, Practice PIN shown | `SignIn.tsx`, `UnlockVault.tsx` |
| Top banner and paper photo | Practice banner | Adds "Public demo: never enter real patient details" and "use a made-up sheet only" | `AppShell.tsx`, `CapturePages.tsx` |
| Opened in a normal browser tab | Opens the app (developer access, tests) | Install-first screen at the same address; "Continue in this browser tab" for browsers that cannot install | `Root.tsx`, `InstallFirst.tsx` |
| App Check debug provider | Development server only | Always off | `src/lib/ai/firebase.ts`, `vite.config.ts` |
| Firebase configuration | `.env.local` | `hosting/.env.local` only | `vite.config.ts` |
| Manifest name | ClinBridge | ClinBridge Practice (same `id: '/'`, `start_url: '/sign-in'`, `scope: '/'`) | `vite.config.ts` |
| Offline copy (service worker) | Not in the development server; on in `npm run preview` | On | `src/main.tsx` |
| License file | Not built | `third-party-licenses.txt` | `vite.config.ts` |

The install-first screen reads the display mode only to decide what to show. It is not a security boundary: anyone can
build the full app from the public source. Practice-only is enforced in the database layer, and nurse-only confirmation
in the repository layer.

## Why the installed app can look older than localhost

The installed app runs the version on Firebase Hosting, not the local branch. A change appears there only after it is
merged and deployed. After a deployment:

1. Open the installed app once while online. It downloads the new version in the background.
2. The sign-in screen says "A newer version of ClinBridge is ready". Close every ClinBridge window and tab.
3. Open the app again: the new version runs. Records, staff, passphrase, PINs, audit history and drafts stay. Nothing
   has to be uninstalled, cleared or reset.

A new version never reloads an open window by itself, so typing that is not saved yet is never lost.
