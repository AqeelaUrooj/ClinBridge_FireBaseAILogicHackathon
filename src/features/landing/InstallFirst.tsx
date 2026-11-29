import { Icon } from '../../components/ui';
import { browserKind, CANNOT_INSTALL, chooseBrowserTab, INSTALL_STEPS } from '../../lib/install';
import { useOfflineReady } from '../../lib/offlineCopy';
import { APP_NAME, InstallHelp, RESULT, useInstall } from './InstallPractice';
import './landing.css';

/**
 * Public website builds only, in a browser tab (not the installed app's window): the app is meant to be installed first.
 * Nothing is redirected, so the address stays and the installed app (which starts at /sign-in) is never affected.
 * Display mode is not a security boundary: someone who cannot install may use the same app in this tab.
 */
export function InstallFirst({ onContinue }: { onContinue: () => void }) {
  const { state, help, click } = useInstall(true);
  const offline = useOfflineReady();
  const kind = browserKind();
  const cannot = CANNOT_INSTALL.includes(kind);
  const result = RESULT[state];
  return (
    <div className="landing lp-first">
      <main className="lp-first-card" aria-labelledby="first-title">
        <a className="lp-brand" href="/"><img src="/icon.svg" alt="" /><span>ClinBridge<small>Offline nursing documentation</small></span></a>
        <p className="lp-label">Install first</p>
        <h1 id="first-title">Use {APP_NAME} as an installed app</h1>
        <p>{APP_NAME} runs in its own window on your laptop and opens without internet once it is installed. Install it, then open it from the Start menu or desktop.</p>
        {cannot
          ? <p role="note" aria-label="This browser cannot install" className="lp-install-help">{INSTALL_STEPS[kind]}</p>
          : <button type="button" className="lp-button" onClick={() => void click()}><Icon name="install_desktop" /> Install {APP_NAME}</button>}
        {result && <p role="status" className="lp-install-result">{result}</p>}
        {help && <InstallHelp tabLink={false} />}
        <div className="lp-first-note">
          <h2>Already installed?</h2>
          <p>Open {APP_NAME} from the Start menu, the desktop or your browser’s app list. In Chrome or Edge you can also choose “Open in app” in the address bar.</p>
        </div>
        <p role="status" className="lp-install-offline"><Icon name={offline ? 'offline_pin' : 'downloading'} /> {offline ? 'Saved in this browser. It now opens without internet.' : 'Saving the app for offline use. Stay online until this is done.'}</p>
        <p className="lp-first-safety"><Icon name="school" /> Prototype. Demonstrations use Practice mode with fictional patients. Never enter real patient details.</p>
        <details className="lp-first-more" open={cannot}>
          <summary>Cannot install on this computer?<Icon name="expand_more" /></summary>
          <p>You can use the same app in this browser tab. It is not the installed app: it keeps its records in this browser, and this browser remembers the choice.</p>
          <button type="button" className="lp-secondary" onClick={() => { chooseBrowserTab(); onContinue(); }}>Continue in this browser tab</button>
        </details>
        <a className="lp-first-back" href="/">Back to the ClinBridge website</a>
      </main>
    </div>
  );
}
