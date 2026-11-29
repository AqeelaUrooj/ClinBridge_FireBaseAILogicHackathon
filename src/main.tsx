import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { registerSW } from 'virtual:pwa-register';
import './index.css';
import { Root } from './Root';
import { watchInstall } from './lib/install';
import { newerVersionSaved, setUpdater, watchWindows } from './lib/offlineCopy';
import { isSignedInNow } from './state/signedIn';

// Offline: the service worker caches the whole app shell so it opens with no network.
// A newer version waits until every window is closed, or until someone presses "Update now" while nobody is signed in
// (NewerVersion.tsx): an automatic reload would lose typing that is not saved yet. An app window left open for days
// still looks for a new version every hour while online (the browser also looks at each start).
if (import.meta.env.PROD) {
  const updateSW = registerSW({
    immediate: true,
    onNeedRefresh: newerVersionSaved,
    onRegisteredSW: (_url, reg) => { if (reg) setInterval(() => { if (navigator.onLine) void reg.update().catch(() => undefined); }, 60 * 60_000); },
  });
  setUpdater(updateSW);
  watchWindows(isSignedInNow);
}
watchInstall(); // the landing page's install buttons, in every build

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Root />
    </BrowserRouter>
  </StrictMode>,
);
