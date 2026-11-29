import { useState, useSyncExternalStore, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '../../components/ui';
import { askToInstall, browserKind, CANNOT_INSTALL, chooseBrowserTab, INSTALL_STEPS, useInstallState, type InstallState } from '../../lib/install';
import { useOfflineReady } from '../../lib/offlineCopy';

/** The installed app's name, the same in every build (vite.config.ts manifest). Practice is a mode inside it. */
export const APP_NAME = 'ClinBridge';

export const RESULT: Partial<Record<InstallState, string>> = {
  standalone: 'You are using the installed app.',
  installed: `Your browser installed ${APP_NAME}. Open it from the Start menu or your app list.`,
  accepted: `You accepted. Your browser is installing ${APP_NAME} and opens it in its own window.`,
  dismissed: 'Not installed. You can install it later with the same button.',
};

/** "Show the install instructions": one switch for every install button of the page, shown in the #install box. */
let helpOn = false;
const helpListeners = new Set<() => void>();
const setHelp = (on: boolean) => { helpOn = on; helpListeners.forEach((l) => l()); };
const useHelpOn = () => useSyncExternalStore((l) => { helpListeners.add(l); return () => { helpListeners.delete(l); }; }, () => helpOn);

/** The browser's install dialog if it has one; otherwise its instructions. */
export function useInstall(local = false) {
  const state = useInstallState();
  const [own, setOwn] = useState(false);
  const shared = useHelpOn();
  const help = (local ? own : shared) && state !== 'standalone' && state !== 'installed';
  const click = async () => {
    const shown = await askToInstall();
    if (local) setOwn(!shown);
    else setHelp(!shown);
    if (!shown && !local) document.getElementById('install')?.scrollIntoView({ block: 'center' });
  };
  return { state, help, click };
}

export function InstallHelp({ tabLink = true }: { tabLink?: boolean }) {
  const kind = browserKind();
  return (
    <div className="lp-install-help" role="note" aria-label="How to install">
      <p>{INSTALL_STEPS[kind]}</p>
      {tabLink && CANNOT_INSTALL.includes(kind) && <p><Link to="/sign-in?demo=practice" onClick={chooseBrowserTab}>Use the Practice demo in this browser tab instead</Link></p>}
      <p>No install option? {APP_NAME} may already be installed: open it from the Start menu or desktop, or choose “Open in app” in the address bar. Private (Incognito) windows cannot install apps.</p>
    </div>
  );
}

/**
 * The landing page's main action: install the app. Inside the installed app's own window (someone went back to the
 * public page) it opens the app instead, so nobody is stuck there.
 */
export function InstallCta({ className = 'lp-button' }: { className?: string }) {
  const { state, click } = useInstall();
  if (state === 'standalone') return <Link className={className} to="/sign-in?demo=practice">Open {APP_NAME} <span aria-hidden="true">→</span></Link>;
  return <button type="button" className={className} aria-controls="install" onClick={() => void click()}><Icon name="install_desktop" /> Install {APP_NAME}</button>;
}

/** The same installation in the "Desktop application" card, with its result and instructions there. */
export function InstallButton() {
  const { state, help, click } = useInstall(true);
  return (
    <>
      {RESULT[state] && <p className="lp-install-result">{RESULT[state]}</p>}
      {help && <InstallHelp />}
      {state === 'standalone'
        ? <Link className="lp-button" to="/sign-in?demo=practice">Open {APP_NAME} <span aria-hidden="true">→</span></Link>
        : <button type="button" className="lp-button" onClick={() => void click()}><Icon name="install_desktop" /> Install {APP_NAME}</button>}
    </>
  );
}

/** The hero's actions and the #install box with the result, the instructions and the offline state. */
export function InstallPractice({ children }: { children: ReactNode }) {
  const { state, help } = useInstall();
  const offline = useOfflineReady();
  const result = RESULT[state];
  return (
    <>
      <div className="lp-actions">
        <InstallCta />
        {children}
      </div>
      <section id="install" tabIndex={-1} className="lp-install" aria-label="About the ClinBridge app">
        <p>Install ClinBridge on your laptop, then open it from the Start menu. Its Practice mode has the fictional nursing downtime demonstration, including offline charting.</p>
        {result && <p role="status" className="lp-install-result">{result}</p>}
        {help && <InstallHelp />}
        {import.meta.env.PROD && <p role="status" className="lp-install-offline"><Icon name={offline ? 'offline_pin' : 'downloading'} /> {offline ? 'Saved in this browser. It now opens without internet.' : 'Saving the app for offline use. Stay online until this is done.'}</p>}
        <p>This is a web app that your browser installs. There is no .exe file. It is a prototype: demonstrations use fictional Practice patients, and real patient details must never be entered.</p>
      </section>
    </>
  );
}
