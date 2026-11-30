import { useLiveQuery } from 'dexie-react-hooks';
import type { Entry } from '../../db/schema';
import { useApp } from '../../state/app';
import { describeDevice } from '../../lib/deviceOrigin';

/** The "Laptop · number" row of an entry (a <dt>/<dd> pair). An entry written on a paired phone reads "Phone · number". */
export function DeviceRow({ entry }: { entry: Pick<Entry, 'device_id' | 'counter'> }) {
  const { db } = useApp();
  const peers = useLiveQuery(() => db.transfer_peer.toArray(), [db]);
  const d = describeDevice(entry.device_id, peers ?? []);
  return (
    <>
      <dt className="text-secondary">{d.rowLabel}</dt>
      <dd><span className="font-code-tabular">{entry.device_id} · #{entry.counter}</span>{d.name && <span className="block text-secondary [overflow-wrap:anywhere]">{d.name}</span>}</dd>
    </>
  );
}
