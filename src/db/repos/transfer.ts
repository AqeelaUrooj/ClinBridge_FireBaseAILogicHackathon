import type { DowntimeDB } from '../db';
import type {
  AuditLog, Entry, Patient, Practitioner, TransferConflict, TransferConflictKind, TransferCounts, TransferLog, TransferOrigin, TransferPeer,
} from '../schema';
import { buildAuditRow, canonicalJson } from '../audit';
import { guardStorage } from '../errors';
import { getVaultMode } from '../encryption';
import { loadSeedJson } from '../seed';
import { EntryWriteError, type Actor } from './entries';
import { requireAdmin } from './admin';
import { unitName } from './admission';
import { currentEvent } from '../../lib/phase';
import { isActiveStay, isLocallyRegistered } from '../../lib/admission';
import type { Clock } from '../../lib/time';
import type { RecordOrigin } from '../../lib/deviceOrigin';
import {
  b64u, derivePairKey, ecdhShared, fromB64u, generateDeviceKeyPair, verificationCode,
} from '../../lib/transfer/crypto';
import {
  buildPairFile, MAX_FILE_BYTES, newPackageId, openDataFile, readPairFile, ROW_FIELDS, rowContent, sealDataFile, transferFileName, TransferRefused,
  utcIso, type DowntimeState, type Importer, type Reconciliation, type RecordKind, type Row, type TransferHeader, type TransferPayload,
} from '../../lib/transfer/protocol';

/**
 * Desktop side of the manual encrypted file transfer (docs/TRANSFER_PROTOCOL.md). Admin only: pairing, export, import
 * and review re-read the signed-in account from the database (requireAdmin), so a nurse can never pair a device, send
 * the downtime state or import a file. Every step writes one audit row in the same transaction as its rows.
 *
 * The desktop administrator is the authority for the downtime incident: files carry it from here to phones, a phone
 * file with a downtime state is refused, and nothing here ever changes downtime_event.
 * Import never overwrites a local row: differences become review items; the incoming rows are kept with them.
 */

class Retry extends Error {}

export interface ThisDevice {
  deviceId: string;
  /** Shown to the other device. Default: this laptop's device row label. */
  label?: string;
}

async function labelOf(db: DowntimeDB, me: ThisDevice): Promise<string> {
  return (me.label ?? (await db.device.get(me.deviceId))?.label ?? 'ClinBridge desktop').slice(0, 120);
}

export async function importerFor(db: DowntimeDB, deviceId: string): Promise<Importer> {
  return { deviceId, dataset: db.dataset, unit: await unitName(db) };
}

async function auditChain(db: DowntimeDB, clock: Clock, actor: Actor, items: [action: string, entity: string, after: unknown, before?: unknown][]) {
  const last = await db.audit_log.orderBy('seq').last();
  const rows: AuditLog[] = [];
  for (const [action, entity, after, before] of items) {
    rows.push(await buildAuditRow({ last: rows[rows.length - 1] ?? last, time: clock.nowIso(), userId: actor.userId, deviceId: actor.deviceId, action, entity, after, before }));
  }
  return { rows, headSeq: last?.seq ?? 0 };
}

/** Repeat an attempt when another write moved the audit head meanwhile. */
async function attempt<T>(work: () => Promise<T>): Promise<T> {
  for (let i = 0; i < 5; i++) {
    try { return await guardStorage(work, (m) => new EntryWriteError(m)); } catch (e) { if (!(e instanceof Retry)) throw e; }
  }
  throw new EntryWriteError('Another change was saved at the same moment several times. Try again.');
}

const checkHead = async (db: DowntimeDB, headSeq: number) => {
  if (((await db.audit_log.orderBy('seq').last())?.seq ?? 0) !== headSeq) throw new Retry();
};

/* ------------------------------ Peers and pairing ------------------------------ */

export const listPeers = (db: DowntimeDB) => db.transfer_peer.toArray();

async function trustedPairKey(db: DowntimeDB, sourceDeviceId: string, pairingId: string): Promise<Uint8Array | null> {
  const p = await db.transfer_peer.get(pairingId);
  return p && p.status === 'trusted' && p.device_id === sourceDeviceId && p.pair_key ? fromB64u(p.pair_key) : null;
}

export interface PairRequestInfo { pairingId: string; deviceId: string; label: string; platform: string; createdAt: string }

export const PLAIN_MODE_TEXT = 'Finish encryption setup first. Pairing keys are never stored unencrypted.';

/** True while Real records still run without encryption (before the encryption migration): no pairing then. */
export const pairingBlocked = (db: DowntimeDB) => getVaultMode(db.name)?.mode === 'plain';

/** Read a phone's pairing request (no change). Refuses a request already used here, and any pairing in plain mode. */
export async function readPairRequest(db: DowntimeDB, deviceId: string, text: string): Promise<PairRequestInfo> {
  if (pairingBlocked(db)) throw new EntryWriteError(PLAIN_MODE_TEXT);
  const h = readPairFile(text, 'pair_request', await importerFor(db, deviceId));
  if (h.source_platform !== 'android') throw new TransferRefused('wrong_kind', 'This laptop pairs with phones only.');
  if (await db.transfer_peer.get(h.pairing_id)) throw new TransferRefused('wrong_kind', 'This pairing request was already used. Start a new pairing on the phone.');
  return { pairingId: h.pairing_id, deviceId: h.source_device_id, label: h.source_label, platform: h.source_platform, createdAt: h.created_at };
}

export interface PairReply { peer: TransferPeer; code: string; fileName: string; fileText: string }

/**
 * Step 2 of pairing: answer a phone's request. The pair key and the code are derived here, and this laptop's private
 * key is dropped at once (never stored). The peer stays `pending` (pair key + code only) until the admin confirms the
 * codes match; "Codes differ" or Remove deletes the pair key.
 */
export async function acceptPairRequest(db: DowntimeDB, clock: Clock, actor: Actor, text: string, me: ThisDevice): Promise<PairReply> {
  if (pairingBlocked(db)) throw new EntryWriteError(PLAIN_MODE_TEXT);
  await requireAdmin(db, actor);
  const info = await readPairRequest(db, me.deviceId, text);
  const req = readPairFile(text, 'pair_request', await importerFor(db, me.deviceId));
  const phonePub = fromB64u(req.public_key);
  const kp = await generateDeviceKeyPair();
  const z = await ecdhShared(kp.privateJwk, phonePub);
  const pairKey = await derivePairKey(z, info.pairingId, db.dataset, me.deviceId, info.deviceId);
  const code = await verificationCode(info.pairingId, { id: me.deviceId, publicRaw: kp.publicRaw }, { id: info.deviceId, publicRaw: phonePub });
  const now = clock.nowIso();
  const header: TransferHeader = {
    protocol: 1, kind: 'pair_reply', package_id: newPackageId(), pairing_id: info.pairingId, source_device_id: me.deviceId, source_label: await labelOf(db, me),
    source_platform: 'desktop', recipient_device_id: info.deviceId, dataset: db.dataset, unit: req.unit, created_at: utcIso(clock.now()), public_key: b64u(kp.publicRaw),
  };
  const fileName = transferFileName(header.created_at, header.package_id);
  const peer: TransferPeer = {
    id: info.pairingId, device_id: info.deviceId, label: info.label, platform: 'android', dataset: db.dataset, unit: req.unit, status: 'pending',
    peer_public_key: req.public_key, own_public_key: b64u(kp.publicRaw), pair_key: b64u(pairKey), code,
    created_at: now, created_by: actor.userId, trusted_at: null, trusted_by: null, ended_at: null, ended_by: null, seq_out: 0, seq_in: 0, last_out_at: null, last_in_at: null,
  };
  const log: TransferLog = {
    id: header.package_id, direction: 'out', kind: 'pair_reply', peer_id: peer.id, peer_device_id: peer.device_id, peer_label: peer.label, seq: null,
    created_at: header.created_at, at: now, by: actor.userId, file_name: fileName, older: false, counts: {},
  };
  await attempt(async () => {
    const { rows, headSeq } = await auditChain(db, clock, actor, [['transfer_pair_reply', `transfer_peer/${peer.id}`, { device_id: peer.device_id, label: peer.label, status: 'pending' }]]);
    await db.transaction('rw', db.tables, async () => {
      await checkHead(db, headSeq);
      if (await db.transfer_peer.get(peer.id)) throw new EntryWriteError('This pairing request was already used.');
      await db.transfer_peer.add(peer);
      await db.transfer_log.add(log);
      await db.audit_log.bulkAdd(rows);
    });
  });
  return { peer, code, fileName, fileText: buildPairFile(header) };
}

async function changePeer(db: DowntimeDB, clock: Clock, actor: Actor, pairingId: string, action: string, allowed: TransferPeer['status'][], change: (p: TransferPeer) => Partial<TransferPeer>, also?: (p: TransferPeer) => Promise<TransferPeer[]>) {
  await requireAdmin(db, actor);
  return attempt(async () => {
    const p = await db.transfer_peer.get(pairingId);
    if (!p) throw new EntryWriteError('Device not found.');
    if (!allowed.includes(p.status)) throw new EntryWriteError(`This device is ${p.status}.`);
    const updated = { ...p, ...change(p) };
    const others = also ? await also(p) : [];
    const { rows, headSeq } = await auditChain(db, clock, actor, [
      [action, `transfer_peer/${p.id}`, { device_id: p.device_id, status: updated.status, replaced: others.map((o) => o.id) }, { status: p.status }],
    ]);
    await db.transaction('rw', db.tables, async () => {
      await checkHead(db, headSeq);
      if ((await db.transfer_peer.get(p.id))?.status !== p.status) throw new Retry();
      await db.transfer_peer.put(updated);
      for (const o of others) await db.transfer_peer.put(o);
      await db.audit_log.bulkAdd(rows);
    });
    return updated;
  });
}

/** "Codes match" (after the phone): trusted. An older trusted pairing of the same phone is retired (its key deleted). */
export function confirmPairing(db: DowntimeDB, clock: Clock, actor: Actor, pairingId: string): Promise<TransferPeer> {
  const now = clock.nowIso();
  return changePeer(db, clock, actor, pairingId, 'transfer_pair_confirmed', ['pending'], () => ({ status: 'trusted', own_private_jwk: null, trusted_at: now, trusted_by: actor.userId }),
    async (p) => (await db.transfer_peer.where('device_id').equals(p.device_id).toArray())
      .filter((o) => o.id !== p.id && o.status === 'trusted')
      .map((o) => ({ ...o, status: 'removed' as const, pair_key: null, own_private_jwk: null, ended_at: now, ended_by: actor.userId })));
}

/** "Codes differ": the pairing is cancelled and its keys deleted. */
export function cancelPairing(db: DowntimeDB, clock: Clock, actor: Actor, pairingId: string): Promise<TransferPeer> {
  const now = clock.nowIso();
  return changePeer(db, clock, actor, pairingId, 'transfer_pair_cancelled', ['pending'], () => ({ status: 'cancelled', own_private_jwk: null, pair_key: null, ended_at: now, ended_by: actor.userId }));
}

/** Remove a paired device: its files are refused from now on; its pair key is deleted. */
export function removePeer(db: DowntimeDB, clock: Clock, actor: Actor, pairingId: string): Promise<TransferPeer> {
  const now = clock.nowIso();
  return changePeer(db, clock, actor, pairingId, 'transfer_peer_removed', ['trusted', 'pending'], () => ({ status: 'removed', own_private_jwk: null, pair_key: null, ended_at: now, ended_by: actor.userId }));
}

/* ------------------------------ Export (desktop -> phone) ------------------------------ */

/** Copy only the shared schema fields that are set (practitioners: the five public fields, never pin_hash). */
function shared(kind: RecordKind, row: object): Row {
  const out: Row = {};
  const r = row as Row;
  for (const k of Object.keys(ROW_FIELDS[kind])) if (r[k] !== undefined) out[k] = r[k];
  return out;
}

async function seedIds(db: DowntimeDB): Promise<Set<string>> {
  if (db.dataset !== 'practice') return new Set();
  const seed = await loadSeedJson();
  const ids = new Set<string>();
  for (const t of ['entry', 'handoff', 'active_order'] as const) for (const r of (seed[t] as { id: string }[] | undefined) ?? []) ids.add(r.id);
  return ids;
}

/** The authoritative downtime state of this desktop: the open incident, else the latest one; null if none was declared. */
export async function downtimeState(db: DowntimeDB): Promise<DowntimeState | null> {
  const events = await db.downtime_event.toArray();
  const ev = currentEvent(events) ?? [...events].sort((a, b) => b.declared_at.localeCompare(a.declared_at))[0];
  if (!ev) return null;
  const revision = ev.ended_at ? 3 : ev.network_cleared_at ? 2 : 1;
  let changedBy = revision === 1 ? ev.declared_by : ev.cleared_by ?? ev.declared_by;
  if (revision === 3) {
    const rows = (await db.audit_log.toArray()).filter((r) => r.entity === `downtime_event/${ev.id}` && (r.action === 'downtime_ended' || r.action === 'practice_drill_closed'));
    changedBy = rows.sort((a, b) => b.seq - a.seq)[0]?.user_id ?? changedBy;
  }
  return {
    incident_id: ev.id, phase: revision === 1 ? 'down' : revision === 2 ? 'online' : 'ended', revision, declared_at: ev.declared_at, declared_by: ev.declared_by,
    network_cleared_at: ev.network_cleared_at ?? null, cleared_by: ev.cleared_by ?? null, ended_at: ev.ended_at ?? null,
    changed_at: ev.ended_at ?? ev.network_cleared_at ?? ev.declared_at, changed_by: changedBy,
  };
}

export interface ExportContent {
  records: Record<RecordKind, Row[]>;
  downtime: DowntimeState | null;
  reconciliations: Reconciliation[];
  unsupported: Record<string, number>;
}

/** What a file from this desktop holds (section 4, Desktop -> Android). */
export async function exportContent(db: DowntimeDB, deviceId: string): Promise<ExportContent> {
  const unit = await unitName(db);
  const [patients, encounters, allergies, entries, staff, origins, handoffs, orders, audit, seed] = await Promise.all([
    db.patient.toArray(), db.encounter.toArray(), db.allergy.toArray(), db.entry.toArray(), db.practitioner.toArray(), db.transfer_origin.toArray(),
    db.handoff.toArray(), db.active_order.toArray(), db.audit_log.toArray(), seedIds(db),
  ]);
  const inScope = new Set(encounters.filter((e) => isActiveStay(e) && e.unit === unit).map((e) => e.patient_id));
  const pts = patients.filter((p) => inScope.has(p.id));
  const encs = encounters.filter((e) => inScope.has(e.patient_id));
  const encIds = new Set(encs.map((e) => e.id));
  const imported = new Set(origins.map((o) => o.id));
  // Records made here: this device, not from the seed, not received by an earlier import.
  const mine = entries.filter((e) => inScope.has(e.patient_id) && e.device_id === deviceId && !seed.has(e.id) && !imported.has(`entry:${e.id}`));
  const sent = mine.filter((e) => e.type === 'vital_sign' && e.status !== 'draft');
  const vitals = sent.length ? await db.vital_sign.where('entry_id').anyOf(sent.map((e) => e.id)).toArray() : [];
  const withChild = new Set(vitals.map((v) => v.entry_id));
  const sentEntries = sent.filter((e) => withChild.has(e.id));

  const unsupported: Record<string, number> = {};
  const add = (k: string, n = 1) => { if (n > 0) unsupported[k] = (unsupported[k] ?? 0) + n; };
  for (const e of mine) {
    if (e.status === 'draft') add('draft');
    else if (e.type !== 'vital_sign') add(e.type);
    else if (!withChild.has(e.id)) add('vital_sign_without_values');
  }
  add('photo', sentEntries.filter((e) => e.raw_input_kind === 'photo').length);
  add('handoff', handoffs.filter((h) => inScope.has(h.patient_id) && !seed.has(h.id)).length);
  add('active_order', orders.filter((o) => encIds.has(o.encounter_id) && !seed.has(o.id)).length);

  const reconciliations: Reconciliation[] = [];
  for (const p of pts) {
    if (!isLocallyRegistered(p) || !p.identity_status || p.identity_status === 'not_required') continue;
    const review = audit.filter((r) => r.action === 'identity_reviewed' && r.entity === `patient/${p.id}`).sort((a, b) => b.seq - a.seq)[0];
    if (!review) continue;
    reconciliations.push({
      patient_id: p.id, identity_status: p.identity_status, mrn: p.mrn, identifier_kind: p.identifier_kind ?? 'local_temporary', reviewed_by: review.user_id, reviewed_at: review.time,
    });
  }
  const downtime = await downtimeState(db);
  const who = new Set<string>();
  for (const e of sentEntries) for (const id of [e.performer_id, e.enterer_id, e.confirmed_by]) if (id) who.add(id);
  for (const e of encs) if (e.responsible_nurse_id) who.add(e.responsible_nurse_id);
  for (const r of reconciliations) who.add(r.reviewed_by);
  if (downtime) for (const id of [downtime.declared_by, downtime.cleared_by, downtime.changed_by]) if (id) who.add(id);
  return {
    records: {
      patient: pts.map((p) => shared('patient', p)),
      encounter: encs.map((e) => shared('encounter', e)),
      allergy: allergies.filter((a) => inScope.has(a.patient_id)).map((a) => shared('allergy', a)),
      practitioner: staff.filter((s) => who.has(s.id)).map((s) => shared('practitioner', s)),
      entry: sentEntries.map((e) => shared('entry', e)),
      vital_sign: vitals.filter((v) => sentEntries.some((e) => e.id === v.entry_id)).map((v) => shared('vital_sign', v)),
    },
    downtime, reconciliations, unsupported,
  };
}

export interface ExportSummary {
  peer: TransferPeer;
  patients: number;
  encounters: number;
  allergies: number;
  practitioners: number;
  observations: number;
  downtime: DowntimeState | null;
  reconciliations: number;
  unsupported: Record<string, number>;
  seq: number;
}

function requireTrusted(p: TransferPeer | undefined): TransferPeer {
  if (!p) throw new EntryWriteError('Device not found.');
  if (p.status !== 'trusted' || !p.pair_key) throw new EntryWriteError('This device is not paired. Pair it first.');
  return p;
}

const summarize = (peer: TransferPeer, c: ExportContent): ExportSummary => ({
  peer, patients: c.records.patient.length, encounters: c.records.encounter.length, allergies: c.records.allergy.length, practitioners: c.records.practitioner.length,
  observations: c.records.entry.length, downtime: c.downtime, reconciliations: c.reconciliations.length, unsupported: c.unsupported, seq: peer.seq_out + 1,
});

export async function previewExport(db: DowntimeDB, actor: Actor, pairingId: string): Promise<ExportSummary> {
  await requireAdmin(db, actor);
  const peer = requireTrusted(await db.transfer_peer.get(pairingId));
  return summarize(peer, await exportContent(db, actor.deviceId));
}

export interface ExportResult { fileName: string; fileText: string; header: TransferHeader; summary: ExportSummary }

/** Seal a data file for a trusted phone: next seq, one log row, one audit row. The file is returned only if all were saved. */
export async function exportToPeer(db: DowntimeDB, clock: Clock, actor: Actor, pairingId: string, me: ThisDevice): Promise<ExportResult> {
  await requireAdmin(db, actor);
  if (me.deviceId !== actor.deviceId) throw new EntryWriteError('Device mismatch.');
  const label = await labelOf(db, me);
  return attempt(async () => {
    const peer = requireTrusted(await db.transfer_peer.get(pairingId));
    const content = await exportContent(db, me.deviceId);
    const summary = summarize(peer, content);
    const header: TransferHeader = {
      protocol: 1, kind: 'data', package_id: newPackageId(), pairing_id: peer.id, source_device_id: me.deviceId, source_label: label, source_platform: 'desktop',
      recipient_device_id: peer.device_id, dataset: db.dataset, unit: await unitName(db), created_at: utcIso(clock.now()), seq: summary.seq,
    };
    const payload: TransferPayload = { protocol: 1, package_id: header.package_id, records: content.records, downtime: content.downtime, reconciliations: content.reconciliations, unsupported: content.unsupported };
    const fileText = await sealDataFile(fromB64u(peer.pair_key!), header, payload);
    if (fileText.length > MAX_FILE_BYTES) {
      throw new EntryWriteError(`This file would be ${(fileText.length / 1024 / 1024).toFixed(1)} MB; a phone reads at most ${MAX_FILE_BYTES / 1024 / 1024} MB. Nothing was saved.`);
    }
    const fileName = transferFileName(header.created_at, header.package_id);
    const now = clock.nowIso();
    const counts: TransferCounts = {
      patients: summary.patients, encounters: summary.encounters, allergies: summary.allergies, practitioners: summary.practitioners, observations: summary.observations,
      reconciliations: summary.reconciliations, downtime_revision: content.downtime?.revision ?? 0,
      ...Object.fromEntries(Object.entries(content.unsupported).map(([k, v]) => [`unsupported_${k}`, v])),
    };
    const log: TransferLog = { id: header.package_id, direction: 'out', kind: 'data', peer_id: peer.id, peer_device_id: peer.device_id, peer_label: peer.label, seq: header.seq!, created_at: header.created_at, at: now, by: actor.userId, file_name: fileName, older: false, counts };
    const { rows, headSeq } = await auditChain(db, clock, actor, [['transfer_export', `transfer/${header.package_id}`, { peer: peer.id, device_id: peer.device_id, seq: header.seq, counts }]]);
    await db.transaction('rw', db.tables, async () => {
      await checkHead(db, headSeq);
      const cur = await db.transfer_peer.get(peer.id);
      if (!cur || cur.status !== 'trusted' || cur.seq_out !== peer.seq_out) throw new Retry();
      await db.transfer_peer.put({ ...cur, seq_out: header.seq!, last_out_at: now });
      await db.transfer_log.add(log);
      await db.audit_log.bulkAdd(rows);
    });
    return { fileName, fileText, header, summary };
  });
}

/* ------------------------------ Import (phone -> desktop) ------------------------------ */

type ItemDraft = Pick<TransferConflict, 'kind' | 'table' | 'row_id' | 'incoming' | 'local_ids' | 'text'> & { previous?: Record<string, unknown> };

export interface StatusUpdate { id: string; status: Entry['status']; change_reason: string | null; before: { status: Entry['status']; change_reason: string | null } }

export interface ImportPlan {
  older: boolean;
  inserts: { table: RecordKind; row: Row }[];
  /** Status changes of existing records by the device that made them (confirmed -> corrected / entered-in-error). */
  statusUpdates: StatusUpdate[];
  same: number;
  sameReconciled: number;
  olderSkipped: number;
  practitionersKnown: number;
  items: ItemDraft[];
}

const same = (kind: RecordKind, a: Row, b: object) => canonicalJson(rowContent(kind, a)) === canonicalJson(rowContent(kind, b as Row));
const personKey = (p: { family_name: string; given_name: string; birth_date: string }) => `${p.family_name.trim().toLowerCase()}|${p.given_name.trim().toLowerCase()}|${p.birth_date}`;
const nameOf = (p: Row) => `${String(p.given_name ?? '')} ${String(p.family_name ?? '')}`.trim();

/** The only patient a phone may add: a provisional registration with a temporary number, identity pending verification. */
const phoneMayAdd = (p: Row) => p.origin === 'nurse_provisional' && p.identifier_kind === 'local_temporary' && p.identity_status === 'pending_verification';

const FORWARD_STATUS = new Set<unknown>(['corrected', 'entered-in-error']);
const STATUS_WORDS: Record<string, string> = { corrected: 'corrected', 'entered-in-error': 'entered in error' };

/**
 * A status change of an existing record that is applied (patient safety: a mistake marked on the device that made the
 * record must reach this laptop): the file comes from the record's own device, the change is forward only
 * (confirmed -> corrected / entered-in-error) and nothing else differs but status and change_reason.
 */
function isOwnStatusChange(sourceDeviceId: string, incoming: Row, local: Entry): boolean {
  if (local.device_id !== sourceDeviceId || incoming.device_id !== sourceDeviceId) return false;
  if (local.status !== 'confirmed' || !FORWARD_STATUS.has(incoming.status)) return false;
  const a = rowContent('entry', incoming), b = rowContent('entry', local as unknown as Row);
  for (const k of ['status', 'change_reason']) { delete a[k]; delete b[k]; }
  return canonicalJson(a) === canonicalJson(b);
}

/** Classify every incoming row against this laptop (reads only). Runs again inside the import transaction. */
export async function planImport(db: DowntimeDB, header: TransferHeader, payload: TransferPayload, older: boolean): Promise<ImportPlan> {
  const r = payload.records;
  const plan: ImportPlan = { older, inserts: [], statusUpdates: [], same: 0, sameReconciled: 0, olderSkipped: 0, practitionersKnown: 0, items: [] };
  const item = (kind: TransferConflictKind, table: string, row_id: string, incoming: Row[], local_ids: string[], text: string) => plan.items.push({ kind, table, row_id, incoming, local_ids, text });
  const changed = (kind: RecordKind, row: Row) => {
    if (older) plan.olderSkipped++;
    else item('row_conflict', kind, row.id as string, [row], [row.id as string], `A ${kind === 'entry' ? 'record' : kind} with this id is different on this laptop. The laptop's version was kept.`);
  };

  // Scope of a phone file: new patients only as provisional registrations; new stays and allergies only for them.
  const fromPhone = header.source_platform !== 'desktop';
  const allPatients = await db.patient.toArray();
  const localPatients = new Map(allPatients.map((p) => [p.id, p]));
  const knownPatients = new Set(localPatients.keys());
  const provisional = new Set(allPatients.filter((p) => p.origin === 'nurse_provisional').map((p) => p.id));
  const notImported = new Set<string>();
  for (const p of r.patient) {
    const local = localPatients.get(p.id as string);
    if (!local) {
      if (fromPhone && !phoneMayAdd(p)) {
        notImported.add(p.id as string);
        item('rejected', 'patient', p.id as string, [p], [], `${nameOf(p) || 'A patient'}: a phone can add only a provisional registration (temporary number, identity pending verification). Not imported, nor anything of this patient in the file.`);
        continue;
      }
      plan.inserts.push({ table: 'patient', row: p });
      if (p.origin === 'nurse_provisional') provisional.add(p.id as string);
      knownPatients.add(p.id as string);
      const twins = allPatients.filter((x) => personKey(x) === personKey(p as unknown as Patient));
      if (twins.length) item('possible_duplicate', 'patient', p.id as string, [p], twins.map((x) => x.id), `Possible duplicate: ${nameOf(p)} has the same name and date of birth as a patient on this laptop. Both were kept. Check in identity reconciliation; nothing was merged.`);
    } else if (same('patient', p, local)) plan.same++;
    else if (older) plan.olderSkipped++;
    else if (local.identity_status === 'reconciled' && p.origin === 'nurse_provisional' && (p.identity_status === 'pending_verification' || p.identity_status === 'under_review')) plan.sameReconciled++;
    else changed('patient', p);
  }

  const allEncounters = await db.encounter.toArray();
  const localEnc = new Map(allEncounters.map((e) => [e.id, e]));
  const encPatient = new Map(allEncounters.map((e) => [e.id, e.patient_id]));
  for (const e of r.encounter) {
    const local = localEnc.get(e.id as string);
    if (local) { if (same('encounter', e, local)) plan.same++; else changed('encounter', e); continue; }
    if (notImported.has(e.patient_id as string)) { item('rejected', 'encounter', e.id as string, [e], [], 'A stay of a patient from this file who was not imported. Not imported.'); continue; }
    if (!knownPatients.has(e.patient_id as string)) { item('rejected', 'encounter', e.id as string, [e], [], 'A stay for a patient who is neither on this laptop nor in the file. Not imported.'); continue; }
    if (fromPhone && !provisional.has(e.patient_id as string)) { item('rejected', 'encounter', e.id as string, [e], [e.patient_id as string], 'A phone can add a stay only for a provisional patient registered on a phone. Not imported.'); continue; }
    plan.inserts.push({ table: 'encounter', row: e });
    encPatient.set(e.id as string, e.patient_id as string);
    if (isActiveStay(e as never) && e.bed) {
      const taken = allEncounters.find((x) => isActiveStay(x) && x.unit === e.unit && x.bed === e.bed && x.patient_id !== e.patient_id);
      if (taken) item('bed_conflict', 'encounter', e.id as string, [e], [taken.id, taken.patient_id], `Bed ${String(e.bed)} is also taken by another patient on this laptop. Both stays were kept. Check the bed with the ward.`);
    }
  }

  const localAllergy = new Map((await db.allergy.bulkGet(r.allergy.map((a) => a.id as string))).filter((a) => !!a).map((a) => [a!.id, a!]));
  for (const a of r.allergy) {
    const local = localAllergy.get(a.id as string);
    if (local) { if (same('allergy', a, local)) plan.same++; else changed('allergy', a); continue; }
    if (notImported.has(a.patient_id as string)) { item('rejected', 'allergy', a.id as string, [a], [], 'An allergy of a patient from this file who was not imported. Not imported.'); continue; }
    if (!knownPatients.has(a.patient_id as string)) { item('rejected', 'allergy', a.id as string, [a], [], 'An allergy for a patient who is neither on this laptop nor in the file. Not imported.'); continue; }
    if (fromPhone && !provisional.has(a.patient_id as string)) { item('rejected', 'allergy', a.id as string, [a], [a.patient_id as string], 'A phone can add an allergy only for a provisional patient registered on a phone. Not imported.'); continue; }
    plan.inserts.push({ table: 'allergy', row: a });
  }

  const localStaff = new Set((await db.practitioner.bulkGet(r.practitioner.map((p) => p.id as string))).filter((p) => !!p).map((p) => p!.id));
  for (const p of r.practitioner) {
    if (localStaff.has(p.id as string)) { plan.practitionersKnown++; continue; }
    // Author display only: inactive and without a PIN hash, so this account cannot sign in.
    const row: Practitioner = { id: p.id as string, name: p.name as string, initials: p.initials as string, role: p.role as Practitioner['role'], active: false, pin_hash: '' };
    plan.inserts.push({ table: 'practitioner', row: row as unknown as Row });
  }

  const vitalOf = new Map(r.vital_sign.map((v) => [v.entry_id as string, v]));
  const localEntries = new Map((await db.entry.bulkGet(r.entry.map((e) => e.id as string))).filter((e) => !!e).map((e) => [e!.id, e!]));
  const localVitals = new Map((await db.vital_sign.bulkGet(r.vital_sign.map((v) => v.id as string))).filter((v) => !!v).map((v) => [v!.id, v!]));
  for (const e of r.entry) {
    const v = vitalOf.get(e.id as string)!;
    const localE = localEntries.get(e.id as string);
    const localV = localVitals.get(v.id as string);
    if (localE || localV) {
      if (localE && localV && same('entry', e, localE) && same('vital_sign', v, localV)) { plan.same++; continue; }
      if (older) { plan.olderSkipped++; continue; }
      if (localE && localV && same('vital_sign', v, localV) && isOwnStatusChange(header.source_device_id, e, localE)) {
        const before = { status: localE.status, change_reason: localE.change_reason ?? null };
        const upd: StatusUpdate = { id: localE.id, status: e.status as Entry['status'], change_reason: (e.change_reason as string | null | undefined) ?? null, before };
        plan.statusUpdates.push(upd);
        plan.items.push({
          kind: 'status_applied', table: 'entry', row_id: localE.id, incoming: [e, v], local_ids: [localE.id], previous: before,
          text: `A vital-signs record made on ${header.source_label} was marked ${STATUS_WORDS[upd.status]} on that device. The change was applied here; the earlier status (${before.status}) is kept with this item.`,
        });
        continue;
      }
      item('row_conflict', 'entry', e.id as string, [e, v], [localE?.id ?? '', localV?.id ?? ''].filter(Boolean), 'A vital-signs record with this id is different on this laptop. It was never overwritten; the laptop\'s version was kept.');
      continue;
    }
    const encOwner = encPatient.get(e.encounter_id as string);
    if (notImported.has(e.patient_id as string)) {
      item('rejected', 'entry', e.id as string, [e, v], [], 'A vital-signs record of a patient from this file who was not imported. Not imported.');
      continue;
    }
    if (!knownPatients.has(e.patient_id as string) || encOwner !== e.patient_id) {
      item('rejected', 'entry', e.id as string, [e, v], [], 'A vital-signs record whose patient or stay is neither on this laptop nor in the file. Not imported.');
      continue;
    }
    plan.inserts.push({ table: 'entry', row: e }, { table: 'vital_sign', row: v });
  }
  return plan;
}

const fingerprint = (p: ImportPlan) => canonicalJson({
  older: p.older, inserts: p.inserts.map((i) => `${i.table}:${String(i.row.id)}`), status: p.statusUpdates.map((u) => `${u.id}:${u.before.status}>${u.status}`), same: p.same, rec: p.sameReconciled, skipped: p.olderSkipped,
  known: p.practitionersKnown, items: p.items.map((i) => `${i.kind}:${i.table}:${i.row_id}`),
});

export interface ImportSummary {
  packageId: string;
  sourceDeviceId: string;
  sourceLabel: string;
  unit: string;
  createdAt: string;
  seq: number;
  older: boolean;
  patients: number;
  encounters: number;
  allergies: number;
  practitioners: number;
  observations: number;
  /** Phones never send a downtime state (a file with one is refused). */
  downtime: 'none';
  toImport: number;
  alreadyHere: number;
  conflicts: number;
  duplicates: number;
  bedConflicts: number;
  rejected: number;
  /** Status changes of records made on that phone (corrected / entered in error), applied on import. */
  statusChanges: number;
  olderSkipped: number;
  unsupported: Record<string, number>;
}

export interface PreparedImport { header: TransferHeader; payload: TransferPayload; summary: ImportSummary }

function countPlan(p: ImportPlan) {
  const k = (kind: TransferConflictKind) => p.items.filter((i) => i.kind === kind).length;
  return {
    toImport: p.inserts.filter((i) => i.table !== 'vital_sign' && i.table !== 'practitioner').length,
    alreadyHere: p.same + p.sameReconciled,
    conflicts: k('row_conflict'), duplicates: k('possible_duplicate'), bedConflicts: k('bed_conflict'), rejected: k('rejected'), statusChanges: p.statusUpdates.length, olderSkipped: p.olderSkipped,
  };
}

async function alreadyImported(db: DowntimeDB, packageId: string): Promise<void> {
  const log = await db.transfer_log.get(packageId);
  if (log) throw new TransferRefused('already_imported', `Already imported on ${log.at.slice(0, 16).replace('T', ' ')}. Nothing changed.`);
}

/** Steps of section 5 up to the summary. Nothing is written. */
export async function prepareImport(db: DowntimeDB, actor: Actor, text: string): Promise<PreparedImport> {
  await requireAdmin(db, actor);
  const { header, payload } = await openDataFile(text, { ...(await importerFor(db, actor.deviceId)), trustedPairKey: (src, pairing) => trustedPairKey(db, src, pairing) });
  await alreadyImported(db, header.package_id);
  const peer = (await db.transfer_peer.get(header.pairing_id))!;
  const plan = await planImport(db, header, payload, header.seq! <= peer.seq_in);
  return {
    header, payload,
    summary: {
      packageId: header.package_id, sourceDeviceId: header.source_device_id, sourceLabel: header.source_label, unit: header.unit, createdAt: header.created_at, seq: header.seq!,
      older: plan.older, patients: payload.records.patient.length, encounters: payload.records.encounter.length, allergies: payload.records.allergy.length,
      practitioners: payload.records.practitioner.length, observations: payload.records.entry.length, downtime: 'none', unsupported: payload.unsupported, ...countPlan(plan),
    },
  };
}

export interface ImportResult {
  packageId: string;
  older: boolean;
  imported: number;
  alreadyHere: number;
  conflicts: number;
  duplicates: number;
  bedConflicts: number;
  rejected: number;
  statusChanges: number;
  olderSkipped: number;
  practitionersAdded: number;
  at: string;
}

const INSERT_ORDER: RecordKind[] = ['practitioner', 'patient', 'encounter', 'allergy', 'entry', 'vital_sign'];

/**
 * Apply a prepared import in ONE transaction: rows, provenance, review items, peer sequence, log and audit row. Any
 * failure rolls everything back; the file can be imported again. `failAfterWrites` exists only for tests.
 */
export async function applyImport(db: DowntimeDB, clock: Clock, actor: Actor, prepared: PreparedImport, opts: { failAfterWrites?: number } = {}): Promise<ImportResult> {
  await requireAdmin(db, actor);
  const { header, payload } = prepared;
  return attempt(async () => {
    await alreadyImported(db, header.package_id);
    const peer0 = await db.transfer_peer.get(header.pairing_id);
    if (!peer0 || peer0.status !== 'trusted' || peer0.device_id !== header.source_device_id) throw new TransferRefused('untrusted_peer');
    const plan0 = await planImport(db, header, payload, header.seq! <= peer0.seq_in);
    const counts = countPlan(plan0);
    const practitionersAdded = plan0.inserts.filter((i) => i.table === 'practitioner').length;
    const now = clock.nowIso();
    const logCounts: TransferCounts = { ...counts, practitioners_added: practitionersAdded, ...Object.fromEntries(Object.entries(payload.unsupported).map(([k, v]) => [`unsupported_${k}`, v])) };
    const { rows, headSeq } = await auditChain(db, clock, actor, [
      ['transfer_import', `transfer/${header.package_id}`, { source_device_id: header.source_device_id, seq: header.seq, older: plan0.older, counts: logCounts }],
      ...plan0.statusUpdates.map((u) => ['transfer_status_applied', `entry/${u.id}`, { status: u.status, change_reason: u.change_reason, package_id: header.package_id, source_device_id: header.source_device_id }, u.before] as [string, string, unknown, unknown]),
    ]);
    let writes = 0;
    const tick = () => { if (opts.failAfterWrites !== undefined && ++writes > opts.failAfterWrites) throw new Error('Simulated storage failure during import'); };
    await db.transaction('rw', db.tables, async () => {
      await checkHead(db, headSeq);
      if (await db.transfer_log.get(header.package_id)) throw new TransferRefused('already_imported');
      const peer = await db.transfer_peer.get(header.pairing_id);
      if (!peer || peer.status !== 'trusted' || peer.seq_in !== peer0.seq_in) throw new Retry();
      const plan = await planImport(db, header, payload, plan0.older);
      if (fingerprint(plan) !== fingerprint(plan0)) throw new Retry();
      const origins: TransferOrigin[] = [];
      for (const t of INSERT_ORDER) {
        for (const ins of plan.inserts.filter((i) => i.table === t)) {
          tick();
          await db.table(t).add(ins.row); // add, never put: an existing row is never overwritten
          origins.push({ id: `${t}:${String(ins.row.id)}`, table: t, row_id: String(ins.row.id), package_id: header.package_id, source_device_id: header.source_device_id, source_label: header.source_label, imported_by: actor.userId, imported_at: now });
        }
      }
      for (const u of plan.statusUpdates) {
        tick();
        await db.entry.update(u.id, { status: u.status, change_reason: u.change_reason }); // only these two fields; old values kept in the review item and audit row
      }
      tick();
      if (origins.length) await db.transfer_origin.bulkAdd(origins);
      const items: TransferConflict[] = plan.items.map((i) => ({ ...i, id: `tc-${crypto.randomUUID()}`, package_id: header.package_id, peer_device_id: header.source_device_id, peer_label: header.source_label, status: 'open', created_at: now, reviewed_by: null, reviewed_at: null, decision: null }));
      tick();
      if (items.length) await db.transfer_conflict.bulkAdd(items);
      await db.transfer_peer.put({ ...peer, seq_in: Math.max(peer.seq_in, header.seq!), last_in_at: now, label: peer.label });
      tick();
      await db.transfer_log.add({
        id: header.package_id, direction: 'in', kind: 'data', peer_id: peer.id, peer_device_id: peer.device_id, peer_label: header.source_label, seq: header.seq!,
        created_at: header.created_at, at: now, by: actor.userId, file_name: null, older: plan.older, counts: logCounts,
      });
      await db.audit_log.bulkAdd(rows);
    });
    return { packageId: header.package_id, older: plan0.older, imported: counts.toImport, alreadyHere: counts.alreadyHere, conflicts: counts.conflicts, duplicates: counts.duplicates, bedConflicts: counts.bedConflicts, rejected: counts.rejected, statusChanges: counts.statusChanges, olderSkipped: counts.olderSkipped, practitionersAdded, at: now };
  });
}

/* ------------------------------ Review, history, provenance ------------------------------ */

export const REVIEW_DECISIONS: Record<TransferConflictKind, string[]> = {
  row_conflict: ['Checked: the laptop record stays'],
  possible_duplicate: ['Different people: both kept', 'Sent to admissions for identity reconciliation'],
  bed_conflict: ['Bed checked with the ward'],
  rejected: ['Checked: not imported'],
  status_applied: ['Checked: the change is right'],
};

/** An admin records that a review item was checked. Nothing in the clinical records changes. */
export async function reviewConflict(db: DowntimeDB, clock: Clock, actor: Actor, id: string, decision: string): Promise<TransferConflict> {
  await requireAdmin(db, actor);
  return attempt(async () => {
    const c = await db.transfer_conflict.get(id);
    if (!c) throw new EntryWriteError('Review item not found.');
    if (c.status !== 'open') throw new EntryWriteError('This item was already reviewed.');
    if (!REVIEW_DECISIONS[c.kind].includes(decision)) throw new EntryWriteError('Pick what was checked.');
    const now = clock.nowIso();
    const updated: TransferConflict = { ...c, status: 'reviewed', reviewed_by: actor.userId, reviewed_at: now, decision };
    const { rows, headSeq } = await auditChain(db, clock, actor, [['transfer_review', `transfer_conflict/${c.id}`, { kind: c.kind, table: c.table, row_id: c.row_id, decision }, { status: 'open' }]]);
    await db.transaction('rw', db.tables, async () => {
      await checkHead(db, headSeq);
      if ((await db.transfer_conflict.get(c.id))?.status !== 'open') throw new Retry();
      await db.transfer_conflict.put(updated);
      await db.audit_log.bulkAdd(rows);
    });
    return updated;
  });
}

export const listTransferLog = async (db: DowntimeDB) => (await db.transfer_log.toArray()).sort((a, b) => b.at.localeCompare(a.at));
export const listConflicts = async (db: DowntimeDB) => (await db.transfer_conflict.toArray()).sort((a, b) => b.created_at.localeCompare(a.created_at));

/**
 * Where one imported row came from: the stored provenance (transfer_origin) and the platform of the pairing that wrote
 * it. Null for a row made on this laptop or seeded. Read only.
 */
export async function recordOrigin(db: DowntimeDB, table: string, id: string): Promise<RecordOrigin | null> {
  const o = await db.transfer_origin.get(`${table}:${id}`);
  if (!o) return null;
  const peer = (await db.transfer_peer.toArray()).find((p) => p.device_id === o.source_device_id);
  return { deviceId: o.source_device_id, label: o.source_label, platform: peer?.platform ?? null, importedAt: o.imported_at, packageId: o.package_id };
}

/** Source device label of each imported row among `ids` of `table` ("From <device>" notes). */
export async function originLabels(db: DowntimeDB, table: string, ids: string[]): Promise<Map<string, string>> {
  const rows = ids.length ? await db.transfer_origin.bulkGet(ids.map((id) => `${table}:${id}`)) : [];
  return new Map(rows.filter((r): r is TransferOrigin => !!r).map((r) => [r.row_id, r.source_label]));
}

