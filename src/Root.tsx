import { lazy, Suspense, useState } from 'react';
import { Route, Routes, useLocation } from 'react-router-dom';
import { LandingPage } from './features/landing/LandingPage';
import { InstallFirst } from './features/landing/InstallFirst';
import { PUBLIC_DEMO } from './config/publicDemo';
import { browserTabChosen, isStandalone } from './lib/install';
import { NewerVersion } from './components/NewerVersion';
import { useSignedIn } from './state/signedIn';

const ClinicalApplication = lazy(() => import('./ClinicalApplication'));

/**
 * `/` is the public page for everyone who is not signed in. For a signed-in person the clinical app stays mounted
 * (the session is only in its memory) and its own rules decide: /ward, /admin, or /lock while the screen is locked.
 * The public demo opened in a browser tab first asks to install the app (InstallFirst); the installed app, local
 * builds and someone who chose the browser tab go straight in. Nothing is redirected.
 */
function Entry() {
  const { pathname } = useLocation();
  const signedIn = useSignedIn();
  const [, rerender] = useState(0);
  if (pathname === '/' && !signedIn) return <LandingPage />;
  // Read on every render: the choice can also be made on the public page (InstallHelp), before this address.
  const installFirst = PUBLIC_DEMO && !isStandalone() && !browserTabChosen();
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
