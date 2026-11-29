import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { HOSTED } from '../../config/publicDemo';
import { useApp } from '../../state/app';
import { Button, Icon } from '../../components/ui';

/**
 * Shown before the first-time setup of Real records, in every build (docs/REAL_RECORDS_PROTOTYPE.md). The setup itself
 * is the original one (admin, laptop, unit passphrase chosen by the admin, recovery key): this only states what Real
 * records is and is not, and asks for a tick before it opens. Nothing is stored; nothing is sent.
 */
export function RealRecordsPrototypeNotice({ onAccept }: { onAccept: () => void }) {
  const [ticked, setTicked] = useState(false);
  const { setDataset } = useApp();
  const navigate = useNavigate();
  return (
    <section role="region" aria-label="Real records is a prototype" className="rounded-lg border border-downtime-amber-border bg-downtime-amber-bg p-space-md flex flex-col gap-space-sm text-[#5c400c]">
      <h2 className="font-headline-sm text-headline-sm flex items-center gap-2"><Icon name="science" />Real records is a prototype</h2>
      <ul className="list-disc pl-5 flex flex-col gap-1 font-body-md text-body-md">
        <li>ClinBridge is a hackathon prototype. It is not approved by a hospital, not clinically certified, and not shown to meet HIPAA or any other regulation.</li>
        <li>It is not connected to an EHR. Records stay encrypted on this laptop; ClinBridge has no server that receives them.</li>
        {HOSTED && <li>On this public website cloud AI is off for Real records: no photo and no value is sent to a cloud model.</li>}
        <li>Do not store real patient information. For demonstrations and tests use made-up data only, or use Practice mode.</li>
        <li>The admin chooses the unit passphrase. There is no default passphrase. Without the passphrase or the recovery key nobody can open these records, not even ClinBridge.</li>
      </ul>
      <label className="flex items-start gap-2 font-body-md text-body-md font-semibold">
        <input type="checkbox" className="mt-1 w-5 h-5" checked={ticked} onChange={(e) => setTicked(e.target.checked)} />
        I understand that Real records is an unvalidated prototype. I will use made-up data only.
      </label>
      <div className="flex flex-wrap gap-space-sm">
        <Button disabled={!ticked} onClick={onAccept}><Icon name="arrow_forward" />Continue to setup</Button>
        <Button variant="secondary" onClick={() => { setDataset('practice'); navigate('/sign-in'); }}><Icon name="school" />Use Practice instead</Button>
      </div>
    </section>
  );
}
