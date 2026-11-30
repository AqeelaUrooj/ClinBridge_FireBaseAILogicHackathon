import { useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useApp, useSession } from '../../state/app';
import type { DowntimeDB } from '../../db/db';
import type { Practitioner, TransferConflict, TransferPeer } from '../../db/schema';
import {
  acceptPairRequest, applyImport, cancelPairing, confirmPairing, exportToPeer, listConflicts, listTransferLog, pairingBlocked, PLAIN_MODE_TEXT, prepareImport,
  previewExport, readPairRequest, removePeer, reviewConflict, REVIEW_DECISIONS,
  type ExportSummary, type ImportResult, type PairReply, type PairRequestInfo, type PreparedImport,
} from '../../db/repos/transfer';
import { MAX_FILE_BYTES, TransferRefused, type DowntimeState } from '../../lib/transfer/protocol';
import { formatCode } from '../../lib/transfer/crypto';
import { dateTimeLabel } from '../../lib/time';
import type { Clock } from '../../lib/time';
import { Badge, Button, EmptyState, Icon } from '../../components/ui';
import { Block, Counts, Err, Facts, Head, msg } from './adminUi';

/**
 * Admin -> Device transfer: MANUAL ENCRYPTED FILE TRANSFER with paired phones. A person saves a file here, carries it
 * (cable, card, shared folder) and imports it on the phone, or the other way round. Nothing is sent over a network,
 * nothing happens by itself. Every action is checked again in the database layer (admin only) and audited.
 */

export type SaveFile = (name: string, text: string) => void;

export const saveFile: SaveFile = (name, text) => {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/octet-stream' }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  URL.revokeObjectURL(url);
};

/** Read a picked file as text. Anything over 20 MB is refused before it is read (the most either app writes or reads). */
function readText(file: File): Promise<string> {
  if (file.size > MAX_FILE_BYTES) return Promise.reject(new TransferRefused('too_large'));
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result ?? ''));
    r.onerror = () => reject(new Error('The file could not be read.'));
    r.readAsText(file);
  });
}

const DOWNTIME_WORDS: Record<1 | 2 | 3, string> = { 1: 'System down', 2: 'Back online', 3: 'Downtime ended' };
export const downtimeText = (d: DowntimeState | null) => (d ? `${DOWNTIME_WORDS[d.revision]} (revision ${d.revision})` : 'None declared');

const UNSUPPORTED_WORDS: Record<string, string> = {
  note: 'notes', med_admin: 'medication records', intake_output: 'intake and output', lab_event: 'lab events', draft: 'drafts',
  handoff: 'handovers', active_order: 'orders', photo: 'paper photos (values sent, photo kept here)', vital_sign_without_values: 'vital signs without values',
};
const unsupportedText = (u: Record<string, number>) => {
  const parts = Object.entries(u).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${UNSUPPORTED_WORDS[k] ?? k.replace(/_/g, ' ')}`);
  return parts.length ? parts.join(', ') : 'Nothing';
};
const STATUS_TONE: Record<TransferPeer['status'], 'green' | 'amber' | 'neutral' | 'red'> = { trusted: 'green', pending: 'amber', cancelled: 'neutral', removed: 'red' };
const STATUS_WORD: Record<TransferPeer['status'], string> = { trusted: 'Paired', pending: 'Waiting for codes', cancelled: 'Cancelled', removed: 'Removed' };
const KIND_WORD: Record<TransferConflict['kind'], string> = { row_conflict: 'Different record', possible_duplicate: 'Possible duplicate', bed_conflict: 'Bed conflict', rejected: 'Not imported', status_applied: 'Status change applied' };
const when = (iso?: string | null) => (iso ? dateTimeLabel(iso) : 'Never');

function FileField({ label, onFile, disabled }: { label: string; onFile: (file: File) => void; disabled?: boolean }) {
  return (
    <label className="flex flex-col gap-1 font-body-md text-body-md text-on-surface-variant">
      {label}
      <input type="file" accept=".cbx,application/json" aria-label={label} disabled={disabled}
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onFile(f); }} />
    </label>
  );
}

export function TransferPage() {
  const { db, clock, deviceId } = useApp();
  const { user } = useSession();
  if (!user) return <EmptyState icon="lock" text="Sign in again." />;
  return <DeviceTransfer db={db} clock={clock} deviceId={deviceId} user={user} />;
}

export function DeviceTransfer({ db, clock, deviceId, user, save = saveFile }: { db: DowntimeDB; clock: Clock; deviceId: string; user: Practitioner; save?: SaveFile }) {
  const actor = { userId: user.id, deviceId };
  const data = useLiveQuery(async () => ({ peers: await db.transfer_peer.toArray(), log: await listTransferLog(db), conflicts: await listConflicts(db) }), [db]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [request, setRequest] = useState<{ text: string; info: PairRequestInfo } | null>(null);
  const [reply, setReply] = useState<PairReply | null>(null);
  const [paired, setPaired] = useState<string | null>(null);
  const [target, setTarget] = useState<string>('');
  const [preview, setPreview] = useState<ExportSummary | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [incoming, setIncoming] = useState<PreparedImport | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await work(); } catch (e) { setError(msg(e)); } finally { setBusy(false); }
  };
  if (!data) return <p role="status">Loading…</p>;
  const trusted = data.peers.filter((p) => p.status === 'trusted');
  const chosen = trusted.find((p) => p.id === target) ?? trusted[0];
  const open = data.conflicts.filter((c) => c.status === 'open');
  const lastIn = data.log.find((l) => l.direction === 'in' && l.kind === 'data');
  const blocked = pairingBlocked(db);

  return (
    <div className="flex flex-col gap-space-md">
      <Head label="Device transfer" title="Device transfer"
        badges={<><Badge icon="lock">Manual encrypted file transfer</Badge><Badge icon="wifi_off">No network</Badge></>}
        text="Move records between this laptop and a paired phone with an encrypted file. Save the file, carry it (cable, card or shared folder) and import it on the other device. Nothing is sent or changed by itself." />
      <Err e={error} />

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-space-md items-start">
        <Block title="Paired devices" icon="phonelink_lock" badge={<Badge>{trusted.length} paired</Badge>}>
          {data.peers.length === 0 ? <p className="font-body-md text-on-surface-variant">No phone is paired yet.</p> : (
            <ul aria-label="Paired devices" className="flex flex-col gap-2">
              {data.peers.map((p) => (
                <li key={p.id} className="rounded-lg bg-surface-container-low p-space-sm flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-body-md font-semibold text-primary [overflow-wrap:anywhere]">{p.label}</p>
                    <p className="font-body-sm text-on-surface-variant [overflow-wrap:anywhere]">{p.device_id} · last transfer: {when([p.last_in_at, p.last_out_at].filter(Boolean).sort().at(-1))}</p>
                  </div>
                  <span className="flex items-center gap-2">
                    <Badge tone={STATUS_TONE[p.status]}>{STATUS_WORD[p.status]}</Badge>
                    {p.status === 'trusted' && <Button variant="ghost" disabled={busy} onClick={() => void run(async () => { await removePeer(db, clock, actor, p.id); })}>Remove</Button>}
                  </span>
                  {p.status === 'pending' && reply?.peer.id !== p.id && (
                    <div className="w-full flex flex-col gap-2">
                      <p className="font-body-sm text-on-surface-variant">Compare this code with the phone. Are they the same?</p>
                      <p aria-label={`Verification code for ${p.label}`} className="font-code-tabular text-[28px] leading-none font-bold text-primary tracking-widest">{formatCode(p.code)}</p>
                      <div className="flex flex-wrap gap-2">
                        <Button disabled={busy} onClick={() => void run(async () => { await confirmPairing(db, clock, actor, p.id); setPaired(`${p.label} is paired.`); })}><Icon name="check" />Confirm (codes match)</Button>
                        <Button variant="secondary" disabled={busy} onClick={() => void run(async () => { await cancelPairing(db, clock, actor, p.id); setPaired('Pairing cancelled. Cancel it on the phone too.'); })}>Codes differ</Button>
                        <Button variant="ghost" disabled={busy} onClick={() => void run(async () => { await removePeer(db, clock, actor, p.id); })}>Remove</Button>
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Block>

        <Block title="Pair a phone" icon="phonelink_setup" text="On the phone: Device transfer → Pair. Import its pairing request here, save the reply for the phone, then compare the 6-digit codes on both screens.">
          {blocked ? <p role="status" className="font-body-md text-on-surface-variant">{PLAIN_MODE_TEXT}</p> : !reply ? (
            <>
              <FileField label="Pairing request file" disabled={busy} onFile={(f) => void run(async () => { setPaired(null); const text = await readText(f); setRequest({ text, info: await readPairRequest(db, deviceId, text) }); })} />
              {request && (
                <>
                  <Facts rows={[['Phone', request.info.label], ['Device id', request.info.deviceId], ['Made', when(request.info.createdAt)]]} />
                  <Button className="self-start" disabled={busy} onClick={() => void run(async () => {
                    const r = await acceptPairRequest(db, clock, actor, request.text, { deviceId });
                    setReply(r);
                    setRequest(null);
                    save(r.fileName, r.fileText);
                  })}><Icon name="key" />Create and save reply</Button>
                </>
              )}
              {paired && <p role="status" className="font-body-md text-primary">{paired}</p>}
            </>
          ) : (
            <>
              <p className="font-body-md text-on-surface-variant">Import the reply on {reply.peer.label}. The phone shows a code. Is it the same as this one?</p>
              <p aria-label="Verification code" className="font-code-tabular text-[40px] leading-none font-bold text-primary tracking-widest">{formatCode(reply.code)}</p>
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" disabled={busy} onClick={() => save(reply.fileName, reply.fileText)}><Icon name="download" />Save reply file again</Button>
                <Button disabled={busy} onClick={() => void run(async () => { await confirmPairing(db, clock, actor, reply.peer.id); setPaired(`${reply.peer.label} is paired.`); setReply(null); })}><Icon name="check" />Codes match</Button>
                <Button variant="ghost" disabled={busy} onClick={() => void run(async () => { await cancelPairing(db, clock, actor, reply.peer.id); setPaired('Pairing cancelled. Cancel it on the phone too.'); setReply(null); })}>Codes differ</Button>
              </div>
            </>
          )}
        </Block>

        <Block title="Export to a device" icon="upload_file" text="Patients on this unit, their stays and allergies, vital signs recorded on this laptop and the downtime state. Saved as one encrypted file for one paired phone.">
          {trusted.length === 0 ? <p className="font-body-md text-on-surface-variant">Pair a phone first.</p> : (
            <>
              {trusted.length > 1 && (
                <label className="flex flex-col gap-1 font-body-md text-on-surface-variant">Device
                  <select aria-label="Device" value={chosen?.id} onChange={(e) => { setTarget(e.target.value); setPreview(null); }} className="min-h-11 rounded-lg border border-card-border px-2">
                    {trusted.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                  </select>
                </label>
              )}
              {!preview ? (
                <Button className="self-start" variant="secondary" disabled={busy} onClick={() => void run(async () => { setSaved(null); setPreview(await previewExport(db, actor, chosen!.id)); })}><Icon name="fact_check" />Check what goes in</Button>
              ) : (
                <>
                  <Counts items={[['Patients', preview.patients], ['Vital signs', preview.observations], ['Staff names', preview.practitioners], ['Identity results', preview.reconciliations]]} />
                  <Facts rows={[['For', `${preview.peer.label} (file ${preview.seq})`], ['Downtime state', downtimeText(preview.downtime)], ['Not included (no mapping yet)', unsupportedText(preview.unsupported)]]} />
                  <div className="flex flex-wrap gap-2">
                    <Button disabled={busy} onClick={() => void run(async () => {
                      const r = await exportToPeer(db, clock, actor, preview.peer.id, { deviceId });
                      save(r.fileName, r.fileText);
                      setSaved(`Saved ${r.fileName} for ${r.summary.peer.label}.`);
                      setPreview(null);
                    })}><Icon name="download" />Save file</Button>
                    <Button variant="ghost" disabled={busy} onClick={() => setPreview(null)}>Cancel</Button>
                  </div>
                </>
              )}
              {saved && <p role="status" className="font-body-md text-primary">{saved}</p>}
            </>
          )}
        </Block>

        <Block title="Import a file" icon="download" text="A file saved on a paired phone for this laptop. You see what it holds before anything is imported.">
          {!incoming ? (
            <FileField label="Transfer file" disabled={busy} onFile={(f) => void run(async () => { setResult(null); setIncoming(await prepareImport(db, actor, await readText(f))); })} />
          ) : (
            <>
              <Facts rows={[
                ['Source device', `${incoming.summary.sourceLabel} (${incoming.summary.sourceDeviceId})`],
                ['Unit', incoming.summary.unit],
                ['Made', when(incoming.summary.createdAt)],
                ['Patient records', incoming.summary.patients],
                ['Observations', incoming.summary.observations],
                ['Downtime change', 'None (phones never send one)'],
                ['Conflicts for review', incoming.summary.conflicts + incoming.summary.duplicates + incoming.summary.bedConflicts],
                ['Will be rejected', incoming.summary.rejected],
                ['Status changes by the phone (its own records)', incoming.summary.statusChanges],
                ['Not included by the phone', unsupportedText(incoming.summary.unsupported)],
                ...(incoming.summary.older ? [['Older file', 'Yes: only new records are added'] as [string, ReactNode]] : []),
              ]} />
              <div className="flex flex-wrap gap-2">
                <Button disabled={busy} onClick={() => void run(async () => { setResult(await applyImport(db, clock, actor, incoming)); setIncoming(null); })}><Icon name="download_done" />Import</Button>
                <Button variant="ghost" disabled={busy} onClick={() => setIncoming(null)}>Cancel</Button>
              </div>
            </>
          )}
          {result && (
            <section aria-label="Import result" className="flex flex-col gap-2">
              <Counts items={[['Imported', result.imported], ['Already here', result.alreadyHere], ['Conflicts', result.conflicts + result.duplicates + result.bedConflicts], ['Rejected', result.rejected], ['Status changes', result.statusChanges]]} />
              {result.older && <p className="font-body-sm text-on-surface-variant">Older file: {result.olderSkipped} changed records were not applied.</p>}
            </section>
          )}
          <p className="font-body-sm text-secondary">Last successful transfer: {lastIn ? `${when(lastIn.at)} from ${lastIn.peer_label}` : 'none yet'}</p>
        </Block>
      </div>

      <Block title="Conflicts for review" icon="rule" badge={<Badge tone={open.length ? 'amber' : 'neutral'}>{open.length} open</Badge>} text="Records on this laptop are never overwritten by a file. The one change applied: a phone marking a record it made as corrected or entered in error (listed here with the earlier status). What differs is kept here for a person to check. Possible duplicates go to identity reconciliation; nothing is merged.">
          {data.conflicts.length === 0 ? <p className="font-body-md text-on-surface-variant">Nothing to review.</p> : (
            <ul aria-label="Conflicts for review" className="flex flex-col gap-2">
              {data.conflicts.map((c) => (
                <li key={c.id} className="rounded-lg bg-surface-container-low p-space-sm flex flex-col gap-1">
                  <p className="flex flex-wrap items-center gap-2"><Badge tone={c.status === 'open' ? 'amber' : 'neutral'}>{KIND_WORD[c.kind]}</Badge><span className="font-body-sm text-on-surface-variant">from {c.peer_label} · {when(c.created_at)}</span></p>
                  <p className="font-body-md text-primary">{c.text}</p>
                  {c.status === 'open' ? (
                    <div className="flex flex-wrap gap-2">
                      {REVIEW_DECISIONS[c.kind].map((d) => <Button key={d} variant="secondary" disabled={busy} onClick={() => void run(async () => { await reviewConflict(db, clock, actor, c.id, d); })}>{d}</Button>)}
                    </div>
                  ) : <p className="font-body-sm text-on-surface-variant">Reviewed: {c.decision} ({when(c.reviewed_at)})</p>}
                </li>
              ))}
            </ul>
          )}
      </Block>

      <Block title="History" icon="history" text="Files saved and imported on this laptop. File contents are not kept.">
        {data.log.length === 0 ? <p className="font-body-md text-on-surface-variant">No transfers yet.</p> : (
          <ul aria-label="Transfer history" className="flex flex-col">
            {data.log.map((l) => (
              <li key={l.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-space-sm py-1.5 border-b border-card-border last:border-0 font-body-md">
                <span className="min-w-0 [overflow-wrap:anywhere]">{l.direction === 'in' ? 'Imported from' : l.kind === 'pair_reply' ? 'Pairing reply for' : 'Saved for'} {l.peer_label}{l.seq ? ` · file ${l.seq}` : ''}{l.older ? ' · older file' : ''}</span>
                <span className="font-code-tabular text-on-surface-variant">{when(l.at)}</span>
              </li>
            ))}
          </ul>
        )}
      </Block>
    </div>
  );
}
