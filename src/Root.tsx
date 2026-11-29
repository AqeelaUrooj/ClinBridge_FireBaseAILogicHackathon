import { lazy, Suspense, useState } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { LandingPage } from './features/landing/LandingPage';
import { InstallFirst } from './features/landing/InstallFirst';
import { HOSTED } from './config/publicDemo';
import { browserTabChosen, useInstallState } from './lib/install';
import { NewerVersion } from './components/NewerVersion';
import { useSignedIn } from './state/signedIn';

const ClinicalApplication = lazy(() => import('./ClinicalApplication'));

/**
 * `/` is the public page for everyone who is not signed in, in a browser tab. The installed app's own window never
 * shows it: there `/` goes to the sign-in (the app's start address), which then asks for the unit passphrase or a staff
 * PIN as usual. That window can reach `/` when the app was installed from the public page (Chromium moves that tab into
 * the new window), when Chrome restores a window, or by a link. For a signed-in person the clinical app stays mounted
 * (the session is only in its memory) and its own rules decide: /ward, /admin, or /lock while the screen is locked.
 * A public build opened in a browser tab first asks to install the app (InstallFirst); the installed app, local
 * builds and someone who chose the browser tab go straight in. /landing always shows the public page.
 */
function Entry() {
  const { pathname } = useLocation();
  const signedIn = useSignedIn();
  const standalone = useInstallState() === 'standalone'; // follows the window: changes when a tab becomes the app
  const [, rerender] = useState(0);
  if (pathname === '/' && !signedIn) return standalone ? <Navigate to="/sign-in" replace /> : <LandingPage />;
  // Read on every render: the choice can also be made on the public page (InstallHelp), before this address.
  const installFirst = HOSTED && !standalone && !browserTabChosen();
  if (installFirst && !signedIn) return <InstallFirst onContinue={() => rerender((n) => n + 1)} />;
  return <Suspense fallback={<p role="status">Opening ClinBridge…</p>}><ClinicalApplication /></Suspense>;
}

export function Root() {
  const signedIn = useSignedIn();
  return (
    <>
      <Routes>
        <Route path="/landing" element={<LandingPage />} />
        <Route path="*" element={<Entry />} />
      </Routes>
      {!signedIn && <NewerVersion />}
    </>
  );
}
