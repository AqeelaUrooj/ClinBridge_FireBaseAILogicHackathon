import { useState } from 'react';
import { useNewerVersion, applyNewerVersion } from '../lib/offlineCopy';
import { releaseLabel } from '../lib/release';
import { Icon } from './ui';

/**
 * A newer version is stored and waits. It is shown only while nobody is signed in in this window (Root.tsx), so
 * "Update now" never throws away typing; it also refuses while someone is signed in in another ClinBridge window.
 * Otherwise the browser uses the new version once every ClinBridge window is closed. Records are never touched.
 */
export function NewerVersion() {
  const newer = useNewerVersion();
  const [why, setWhy] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!newer) return null;
  const now = async () => { setBusy(true); setWhy(await applyNewerVersion()); setBusy(false); };
  return (
    <div role="status" className="fixed bottom-0 inset-x-0 z-50 bg-primary text-on-primary px-space-md py-2 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 font-body-sm text-body-sm print:hidden">
      <span className="flex items-center gap-2"><Icon name="update" className="text-[18px]" />A newer version of ClinBridge is ready. Your records stay.</span>
      <button type="button" disabled={busy} onClick={() => void now()} className="min-h-9 px-3 rounded bg-white/15 hover:bg-white/25 font-semibold disabled:opacity-60">{busy ? 'Updating…' : 'Update now'}</button>
      <span>or close every ClinBridge window and tab, then open it again.</span>
      {why && <span role="alert" className="font-semibold">{why}</span>}
      <span className="opacity-80">Now running: {releaseLabel()}</span>
    </div>
  );
}
