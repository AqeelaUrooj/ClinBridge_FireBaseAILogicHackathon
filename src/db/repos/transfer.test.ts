import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DowntimeDB } from '../db';
import { importPracticeSeed, PRACTICE_PIN } from '../seed';
import { clearVaultMode, getVaultMode, setVaultMode } from '../encryption';
import { verifyChain } from '../audit';
import { TABLE_NAMES, TRANSFER_TABLE_NAMES } from '../schema';
import { createEntry, EntryWriteError, listPatientEntries, markEnteredInError } from './entries';
import { clearNetwork, startPracticeOutageDrill } from './admin';
import { bedBoard, ensurePracticeAdmissionStaff, registerPatient, reviewIdentity, unitName } from './admission';
import {
  acceptPairRequest, applyImport, cancelPairing, confirmPairing, exportToPeer, listConflicts, originLabels, prepareImport, previewExport,
  readPairRequest, removePeer, reviewConflict,
} from './transfer';
import { installTrustedPeer } from './transferTesting';
import { b64u, derivePairKey, ecdhShared, fromB64u, generateDeviceKeyPair, verificationCode } from '../../lib/transfer/crypto';
import {
  buildPairFile, openDataFile, readPairFile, ROW_FIELDS, sealDataFile, TransferRefused, type RefuseReason, type Row, type TransferHeader, type TransferPayload,
} from '../../lib/transfer/protocol';
import { ACTIVE_CLINICAL_POLICY } from '../../config/clinicalPolicy';
import { IDENTITY_REVIEW_NOTES } from '../../config/admissionPolicy';
import { practiceClock } from '../../lib/time';

const V = JSON.parse(readFileSync('fixtures/transfer/v1-vectors.json', 'utf8')) as {
  devices: Record<'desktop' | 'android', { id: string; private_key: string; public_key: string }>; pairing_id: string; pair_key: string;
};
const DESK = V.devices.desktop.id;
const PHONE = V.devices.android.id;
const ADMIN = { userId: 'pr-ellis', deviceId: DESK };
const NURSE = { userId: 'pr-park', deviceId: DESK };
const ADMISSIONS = { userId: 'pr-marquez', deviceId: DESK };
const ME = { deviceId: DESK, label: 'Ward desk laptop (test)' };
const clock = practiceClock();
let db: DowntimeDB;
let UNIT = '';

beforeEach(async () => {
  db = new DowntimeDB('practice', `transfer-${crypto.randomUUID()}`);
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  setVaultMode(db.name, { mode: 'unlocked', key, allowPlain: false }); // transfer tables encrypted at rest like the rest
  await importPracticeSeed(db);
  await ensurePracticeAdmissionStaff(db, clock, DESK);
  UNIT = await unitName(db);
});
afterEach(() => { db.close(); clearVaultMode(db.name); });

async function refusal(p: Promise<unknown>): Promise<RefuseReason | 'ok'> {
  try { await p; return 'ok'; } catch (e) { if (e instanceof TransferRefused) return e.reason; throw e; }
}

const trust = () => installTrustedPeer(db, {
  pairingId: V.pairing_id, ownDeviceId: DESK, ownPrivateKey: V.devices.desktop.private_key, ownPublicKey: V.devices.desktop.public_key,
  peerDeviceId: PHONE, peerPublicKey: V.devices.android.public_key, peerLabel: 'Phone: test', unit: UNIT, at: clock.nowIso(), by: 'pr-ellis',
});

const records = (r: Partial<Record<'patient' | 'encounter' | 'allergy' | 'practitioner' | 'entry' | 'vital_sign', Row[]>>) => ({ patient: [], encounter: [], allergy: [], practitioner: [], entry: [], vital_sign: [], ...r });

/** A file written by the (simulated) phone with the test pair key: real sealed bytes, as the Android app writes them. */
async function phoneFile(r: Parameters<typeof records>[0], o: { seq: number; packageId?: string; downtime?: unknown; pairingId?: string } ) {
  const header: TransferHeader = {
    protocol: 1, kind: 'data', package_id: o.packageId ?? crypto.randomUUID(), pairing_id: o.pairingId ?? V.pairing_id, source_device_id: PHONE, source_label: 'Phone: test',
    source_platform: 'android', recipient_device_id: DESK, dataset: 'practice', unit: UNIT, created_at: '2026-11-30T15:00:00.000Z', seq: o.seq,
  };
  const payload = { protocol: 1, package_id: header.package_id, records: records(r), downtime: o.downtime ?? null, reconciliations: [], unsupported: { note: 1 } } as TransferPayload;
  return sealDataFile(fromB64u(V.pair_key), header, payload);
}

let counter = 100;
function vital(id: string, patientId: string, encounterId: string, hr: number): { entry: Row; vital: Row } {
  return {
    entry: {
      id, type: 'vital_sign', patient_id: patientId, encounter_id: encounterId, care_time: '2026-11-14T13:05:00-05:00', entry_time: '2026-11-14T13:07:00-05:00', scheduled_time: null,
      counter: counter++, device_id: PHONE, performer_id: 'pr-park', enterer_id: null, raw_input_kind: 'typed', raw_input_ref: `typed:${id}`, ai_proposal: null, inference_source: null,
      confirmed: { heart_rate: hr }, confirmed_by: 'pr-park', confirmed_at: '2026-11-14T13:07:00-05:00', status: 'confirmed', supersedes_id: null, photo_check: null, change_reason: null,
    },
    vital: { id: `vs-${id}`, entry_id: id, temp_c: null, heart_rate: hr, resp_rate: null, bp_systolic: null, bp_diastolic: null, spo2: null, o2_device: null, o2_flow_lpm: null, pain_0_10: null, glucose_mgdl: null, consciousness: null, weight_kg: null, raw_text: null },
  };
}
const provisional = (id: string, bed: string, names = { given_name: 'Kofi', family_name: 'Thorne', birth_date: '1971-04-09' }) => ({
  patient: { id, mrn: 'TMP-ABC123', ...names, sex: 'male', wristband_barcode: null, origin: 'nurse_provisional', identifier_kind: 'local_temporary', identity_status: 'pending_verification', allergy_status: 'unknown' },
  encounter: { id: `enc-${id}`, patient_id: id, visit_number: 'LOCAL-TMP-ABC123', unit: UNIT, bed, admit_time: '2026-11-14T12:30:00-05:00', status: 'active', admit_reason: 'Practice reason', room: bed.replace(/\D/g, ''), location_history: null },
});

async function tableCounts() {
  const out: Record<string, number> = {};
  for (const t of [...TABLE_NAMES, ...TRANSFER_TABLE_NAMES]) out[t] = await db.table(t).count();
  return out;
}

/* ------------------------------ Pairing ------------------------------ */

describe('pairing (admin only, in person, codes on both screens)', () => {
  async function phoneRequest() {
    const kp = await generateDeviceKeyPair();
    const pairingId = crypto.randomUUID();
    const header: TransferHeader = { protocol: 1, kind: 'pair_request', package_id: crypto.randomUUID(), pairing_id: pairingId, source_device_id: 'dev-phone-x', source_label: 'Phone: realme test', source_platform: 'android', recipient_device_id: null, dataset: 'practice', unit: UNIT, created_at: '2026-11-30T14:00:00.000Z', public_key: b64u(kp.publicRaw) };
    return { kp, pairingId, text: buildPairFile(header) };
  }

  it('codes match: both sides derive the same pair key and code; trusted; private key deleted; audited', async () => {
    const phone = await phoneRequest();
    expect(await readPairRequest(db, DESK, phone.text)).toMatchObject({ deviceId: 'dev-phone-x', label: 'Phone: realme test' });
    await expect(acceptPairRequest(db, clock, NURSE, phone.text, ME)).rejects.toThrow(EntryWriteError);
    const reply = await acceptPairRequest(db, clock, ADMIN, phone.text, ME);
    expect(reply.code).toMatch(/^\d{6}$/);
    expect(reply.fileName).toMatch(/^clinbridge-\d{8}-\d{4}-[0-9a-f]{8}\.cbx$/);
    expect((await db.transfer_peer.get(phone.pairingId))!.status).toBe('pending');
    // The phone reads the reply and shows its own code.
    const h = readPairFile(reply.fileText, 'pair_reply', { deviceId: 'dev-phone-x', dataset: 'practice', unit: UNIT });
    const deskPub = fromB64u(h.public_key);
    expect(await verificationCode(phone.pairingId, { id: 'dev-phone-x', publicRaw: phone.kp.publicRaw }, { id: DESK, publicRaw: deskPub })).toBe(reply.code);
    const phoneKey = await derivePairKey(await ecdhShared(phone.kp.privateJwk, deskPub), phone.pairingId, 'practice', 'dev-phone-x', DESK);
    const peer = await confirmPairing(db, clock, ADMIN, phone.pairingId);
    expect(peer.status).toBe('trusted');
    expect(peer.own_private_jwk).toBeNull();
    expect(peer.pair_key).toBe(b64u(phoneKey));
    expect(JSON.stringify(reply.fileText)).not.toContain('pair_key');
    const actions = (await db.audit_log.orderBy('seq').toArray()).map((r) => r.action);
    expect(actions.slice(-2)).toEqual(['transfer_pair_reply', 'transfer_pair_confirmed']);
    expect((await verifyChain(await db.audit_log.toArray())).ok).toBe(true);
    await expect(readPairRequest(db, DESK, phone.text)).rejects.toThrow(/already used/);
  });

  it('codes differ: cancelled, keys deleted, and its files are refused; pending and removed peers are refused too', async () => {
    const phone = await phoneRequest();
    await acceptPairRequest(db, clock, ADMIN, phone.text, ME);
    const pending = await phoneFile({}, { seq: 1, pairingId: phone.pairingId });
    expect(await refusal(prepareImport(db, ADMIN, pending))).toBe('untrusted_peer');
    const c = await cancelPairing(db, clock, ADMIN, phone.pairingId);
    expect(c.status).toBe('cancelled');
    expect(c.pair_key).toBeNull();
    expect(c.own_private_jwk).toBeNull();
    await expect(confirmPairing(db, clock, ADMIN, phone.pairingId)).rejects.toThrow(/cancelled/);

    await trust();
    const ok = await phoneFile({}, { seq: 1 });
    expect((await prepareImport(db, ADMIN, ok)).summary.seq).toBe(1);
    await removePeer(db, clock, ADMIN, V.pairing_id);
    expect(await refusal(prepareImport(db, ADMIN, ok))).toBe('untrusted_peer');
    await expect(exportToPeer(db, clock, ADMIN, V.pairing_id, ME)).rejects.toThrow(/not paired/);
  });

  it('a file from an unknown device is refused', async () => {
    expect(await refusal(prepareImport(db, ADMIN, await phoneFile({}, { seq: 1 })))).toBe('untrusted_peer');
  });
});

/* ------------------------------ Export ------------------------------ */

describe('export to a phone (scope, no secrets, no patient data outside the encryption)', () => {
  const asPhone = () => ({ deviceId: PHONE, dataset: 'practice' as const, unit: UNIT, trustedPairKey: () => fromB64u(V.pair_key) });

  it('patients with an active stay, practitioners without pin_hash, non-draft vitals made here, unsupported counts, downtime revision', async () => {
    await trust();
    await startPracticeOutageDrill(db, clock, ADMIN); // fresh downtime: revision 1
    const free = (await bedBoard(db)).beds.find((b) => !b.patientId)!;
    const { patient } = await registerPatient(db, clock, ADMISSIONS, {
      kind: 'admission', identity: { given: 'Hana', family: 'Penrose', birthDate: '1988-03-14', sex: 'female' }, admitTime: clock.nowIso(), admissionType: 'Emergency',
      admitReason: (await import('../../config/admissionPolicy')).ADMISSION_REASONS[0], bed: free.bed, responsibleNurseId: 'pr-park', allergyStatus: 'none_known', allergies: [], scenario: 'none',
    });
    const vit = { temp_c: 37, heart_rate: 77, resp_rate: 16, bp_systolic: 120, bp_diastolic: 80, spo2: 97, o2_device: null, o2_flow_lpm: null, pain_0_10: 0, glucose_mgdl: null, consciousness: null, weight_kg: null, raw_text: null };
    const sent = await createEntry(db, clock, NURSE, { type: 'vital_sign', patientId: patient.id, careTime: clock.nowIso(), values: vit });
    await createEntry(db, clock, NURSE, { type: 'vital_sign', patientId: patient.id, careTime: clock.nowIso(), values: vit, status: 'draft' });

    const preview = await previewExport(db, ADMIN, V.pairing_id);
    await expect(previewExport(db, NURSE, V.pairing_id)).rejects.toThrow(EntryWriteError);
    expect(preview.observations).toBe(1);
    expect(preview.downtime?.revision).toBe(1);
    expect(preview.unsupported).toMatchObject({ draft: 1, note: 1 }); // the admission note is not mapped in v1
    const out = await exportToPeer(db, clock, ADMIN, V.pairing_id, ME);
    expect(out.header.seq).toBe(1);
    expect(out.fileName).toMatch(/^clinbridge-\d{8}-\d{4}-[0-9a-f]{8}\.cbx$/);
    // Outside the ciphertext: nothing about patients or staff.
    const outer = JSON.parse(out.fileText) as { header: string };
    const visible = new TextDecoder().decode(fromB64u(outer.header)) + out.fileName;
    for (const s of ['Hana', 'Penrose', patient.mrn, patient.id, 'Rivera', 'pt-01', 'pr-']) expect(visible).not.toContain(s);

    const { payload } = await openDataFile(out.fileText, asPhone());
    expect(payload.records.practitioner.length).toBeGreaterThan(0);
    for (const p of payload.records.practitioner) expect(Object.keys(p).sort()).toEqual(['active', 'id', 'initials', 'name', 'role']);
    expect(payload.records.patient.map((p) => p.id)).toContain(patient.id);
    expect(payload.records.entry.map((e) => e.id)).toEqual([sent.id]);
    expect(payload.records.entry.every((e) => e.status !== 'draft' && e.device_id === DESK)).toBe(true);
    expect(payload.downtime).toMatchObject({ phase: 'down', revision: 1 });
    expect(payload.unsupported.draft).toBe(1);
    expect(JSON.stringify(payload)).not.toContain('pin_hash');
    expect(JSON.stringify(payload)).not.toContain('pbkdf2$');

    await clearNetwork(db, clock, ADMIN, ACTIVE_CLINICAL_POLICY.recovery.networkChecklist, PRACTICE_PIN);
    const second = await exportToPeer(db, clock, ADMIN, V.pairing_id, ME);
    expect(second.header.seq).toBe(2);
    expect((await openDataFile(second.fileText, asPhone())).payload.downtime).toMatchObject({ phase: 'online', revision: 2 });
    const log = await db.audit_log.orderBy('seq').toArray();
    expect(log.filter((r) => r.action === 'transfer_export')).toHaveLength(2);
    expect((await db.transfer_peer.get(V.pairing_id))!.seq_out).toBe(2);
  });

  it('seed records of the practice laptop are never sent back as if made here', async () => {
    await trust();
    const out = await exportToPeer(db, clock, { userId: 'pr-ellis', deviceId: 'dev-01' }, V.pairing_id, { deviceId: 'dev-01' });
    const { payload } = await openDataFile(out.fileText, asPhone());
    expect(payload.records.entry).toHaveLength(0);
    expect(payload.records.vital_sign).toHaveLength(0);
    expect(out.summary.observations).toBe(0);
    expect(out.summary.patients).toBe(10);
  });
});

/* ------------------------------ Import ------------------------------ */

describe('import from a phone (summary first, one transaction, never overwrite)', () => {
  it('imports vitals into the desktop history with original performer, times and device; same file again is refused', async () => {
    await trust();
    const v = vital('e-phone-1', 'pt-01', 'enc-01', 82);
    const p = provisional('pt-0123456789abcdef', '11C');
    const text = await phoneFile({ patient: [p.patient], encounter: [p.encounter], practitioner: [{ id: 'pr-park', name: 'Jordan Park', initials: 'JP', role: 'RN', active: true }, { id: 'pr-phone-only', name: 'Phone Only', initials: 'PO', role: 'RN', active: true }], entry: [v.entry], vital_sign: [v.vital] }, { seq: 1 });
    await expect(prepareImport(db, NURSE, text)).rejects.toThrow(EntryWriteError);
    const prepared = await prepareImport(db, ADMIN, text);
    expect(prepared.summary).toMatchObject({ sourceDeviceId: PHONE, unit: UNIT, patients: 1, observations: 1, downtime: 'none', older: false, toImport: 3, conflicts: 0 });
    const before = await tableCounts();
    expect(before.entry).toBe(await db.entry.count()); // summary wrote nothing
    const res = await applyImport(db, clock, ADMIN, prepared);
    expect(res).toMatchObject({ imported: 3, conflicts: 0, rejected: 0, practitionersAdded: 1 });

    const hist = await listPatientEntries(db, 'pt-01');
    const got = hist.find((x) => x.entry.id === 'e-phone-1')!;
    expect(got.entry).toMatchObject({ performer_id: 'pr-park', care_time: v.entry.care_time, entry_time: v.entry.entry_time, device_id: PHONE, confirmed_at: v.entry.confirmed_at, counter: v.entry.counter });
    expect(got.child).toMatchObject({ heart_rate: 82 });
    expect((await originLabels(db, 'entry', ['e-phone-1'])).get('e-phone-1')).toBe('Phone: test');
    const added = (await db.practitioner.get('pr-phone-only'))!;
    expect(added).toMatchObject({ active: false, pin_hash: '' });
    expect((await db.practitioner.get('pr-park'))!.pin_hash).toMatch(/^pbkdf2\$/); // known: left unchanged
    expect((await db.patient.get(p.patient.id as string))!.identity_status).toBe('pending_verification');
    const audit = await db.audit_log.orderBy('seq').toArray();
    expect(audit.at(-1)!.action).toBe('transfer_import');
    expect(audit.at(-1)!.entity).toBe(`transfer/${prepared.header.package_id}`);
    expect((await verifyChain(audit)).ok).toBe(true);

    const after = await tableCounts();
    expect(await refusal(prepareImport(db, ADMIN, text))).toBe('already_imported');
    await expect(applyImport(db, clock, ADMIN, prepared)).rejects.toThrow(/Already imported/);
    expect(await tableCounts()).toEqual(after);
  });

  it('an older file (seq not above the last one) adds new rows only; a changed vital is never overwritten', async () => {
    await trust();
    const a = vital('e-a', 'pt-02', 'enc-02', 90);
    await applyImport(db, clock, ADMIN, await prepareImport(db, ADMIN, await phoneFile({ entry: [a.entry], vital_sign: [a.vital] }, { seq: 2 })));
    const changed = { entry: { ...a.entry, confirmed: { heart_rate: 120 } }, vital: { ...a.vital, heart_rate: 120 } };
    const b = vital('e-b', 'pt-02', 'enc-02', 91);
    const older = await prepareImport(db, ADMIN, await phoneFile({ entry: [changed.entry, b.entry], vital_sign: [changed.vital, b.vital] }, { seq: 1 }));
    expect(older.summary).toMatchObject({ older: true, toImport: 1, olderSkipped: 1, conflicts: 0 });
    await applyImport(db, clock, ADMIN, older);
    expect((await db.vital_sign.get('vs-e-a'))!.heart_rate).toBe(90);
    expect(await db.entry.get('e-b')).toBeTruthy();
    expect((await db.transfer_peer.get(V.pairing_id))!.seq_in).toBe(2);

    // Newer file with the changed vital: a conflict item, the laptop's row kept.
    const newer = await prepareImport(db, ADMIN, await phoneFile({ entry: [changed.entry], vital_sign: [changed.vital] }, { seq: 3 }));
    expect(newer.summary).toMatchObject({ older: false, conflicts: 1, toImport: 0 });
    await applyImport(db, clock, ADMIN, newer);
    expect((await db.vital_sign.get('vs-e-a'))!.heart_rate).toBe(90);
    const items = await listConflicts(db);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'row_conflict', table: 'entry', row_id: 'e-a', status: 'open' });
    expect(items[0]!.incoming[1]).toMatchObject({ heart_rate: 120 });
    const reviewed = await reviewConflict(db, clock, ADMIN, items[0]!.id, 'Checked: the laptop record stays');
    expect(reviewed.status).toBe('reviewed');
    expect((await db.audit_log.orderBy('seq').last())!.action).toBe('transfer_review');
    await expect(reviewConflict(db, clock, NURSE, items[0]!.id, 'x')).rejects.toThrow(EntryWriteError);
  });

  it('possible duplicate, bed conflict and an orphan record: both patients kept, stay imported, orphan rejected and listed', async () => {
    await trust();
    const sam = (await db.patient.get('pt-01'))!;
    const twin = provisional('pt-twin00000000001', '4B', { given_name: sam.given_name, family_name: sam.family_name, birth_date: sam.birth_date }); // bed 4B = pt-01's bed
    const orphan = vital('e-orphan', 'pt-nowhere', 'enc-nowhere', 70);
    const good = vital('e-good', 'pt-03', 'enc-03', 71);
    const prepared = await prepareImport(db, ADMIN, await phoneFile({ patient: [twin.patient], encounter: [twin.encounter], entry: [orphan.entry, good.entry], vital_sign: [orphan.vital, good.vital] }, { seq: 1 }));
    expect(prepared.summary).toMatchObject({ duplicates: 1, bedConflicts: 1, rejected: 1, toImport: 3 });
    await applyImport(db, clock, ADMIN, prepared);
    expect(await db.patient.get('pt-01')).toEqual(sam);
    expect(await db.patient.get('pt-twin00000000001')).toBeTruthy();
    expect(await db.entry.get('e-orphan')).toBeUndefined();
    expect(await db.vital_sign.get('vs-e-orphan')).toBeUndefined();
    expect(await db.entry.get('e-good')).toBeTruthy();
    const kinds = (await listConflicts(db)).map((c) => c.kind).sort();
    expect(kinds).toEqual(['bed_conflict', 'possible_duplicate', 'rejected']);
    const dup = (await listConflicts(db)).find((c) => c.kind === 'possible_duplicate')!;
    expect(dup.local_ids).toEqual(['pt-01']);
    const rejected = (await listConflicts(db)).find((c) => c.kind === 'rejected')!;
    expect(rejected.incoming.map((r) => r.id)).toEqual(['e-orphan', 'vs-e-orphan']);
  });

  it('a storage failure in the middle of an import rolls everything back; the same file then imports', async () => {
    await trust();
    const p = provisional('pt-roll000000000001', '11B');
    const v = vital('e-roll', 'pt-04', 'enc-04', 66);
    const text = await phoneFile({ patient: [p.patient], encounter: [p.encounter], entry: [v.entry], vital_sign: [v.vital] }, { seq: 1 });
    const before = await tableCounts();
    const audit = await db.audit_log.count();
    const prepared = await prepareImport(db, ADMIN, text);
    await expect(applyImport(db, clock, ADMIN, prepared, { failAfterWrites: 2 })).rejects.toThrow(/Simulated storage failure/);
    expect(await tableCounts()).toEqual(before);
    expect(await db.audit_log.count()).toBe(audit);
    expect((await db.transfer_peer.get(V.pairing_id))!.seq_in).toBe(0);
    const res = await applyImport(db, clock, ADMIN, await prepareImport(db, ADMIN, text));
    expect(res.imported).toBe(3);
  });

  it('a phone file carrying a downtime state is refused and nothing changes', async () => {
    await trust();
    const before = await db.downtime_event.toArray();
    const dt = { incident_id: 'dt-phone', phase: 'online', revision: 2, declared_at: '2026-11-14T03:40:00-05:00', declared_by: 'pr-ellis', network_cleared_at: '2026-11-14T04:00:00-05:00', cleared_by: 'pr-park', ended_at: null, changed_at: '2026-11-14T04:00:00-05:00', changed_by: 'pr-park' };
    expect(await refusal(prepareImport(db, ADMIN, await phoneFile({}, { seq: 1, downtime: dt })))).toBe('downtime_from_phone');
    expect(await db.downtime_event.toArray()).toEqual(before);
    expect(await db.transfer_log.count()).toBe(0);
  });

  it('a provisional patient reconciled here: the phone\'s older provisional version is "already here (reconciled)", never a conflict', async () => {
    await trust();
    const p = provisional('pt-recon00000000001', '10C');
    await applyImport(db, clock, ADMIN, await prepareImport(db, ADMIN, await phoneFile({ patient: [p.patient], encounter: [p.encounter] }, { seq: 1 })));
    // The existing identity review path; seed phase is Back online, so "reconciled" may be recorded.
    await reviewIdentity(db, clock, ADMISSIONS, { patientId: p.patient.id as string, status: 'reconciled', note: IDENTITY_REVIEW_NOTES[2] });
    expect((await db.patient.get(p.patient.id as string))!.identity_status).toBe('reconciled');
    const again = await prepareImport(db, ADMIN, await phoneFile({ patient: [p.patient], encounter: [p.encounter] }, { seq: 2 }));
    expect(again.summary).toMatchObject({ conflicts: 0, alreadyHere: 2 });
    const exp = await exportToPeer(db, clock, ADMIN, V.pairing_id, ME);
    const { payload } = await openDataFile(exp.fileText, { deviceId: PHONE, dataset: 'practice', unit: UNIT, trustedPairKey: () => fromB64u(V.pair_key) });
    expect(payload.reconciliations).toEqual([expect.objectContaining({ patient_id: p.patient.id, identity_status: 'reconciled', reviewed_by: 'pr-marquez' })]);
  });
});

/* ------------------------------ Review fixes ------------------------------ */

const sharedOf = (kind: keyof typeof ROW_FIELDS, row: object): Row =>
  Object.fromEntries(Object.keys(ROW_FIELDS[kind]).filter((k) => (row as Row)[k] !== undefined).map((k) => [k, (row as Row)[k]]));
const noVitals = { temp_c: null, resp_rate: null, bp_systolic: null, bp_diastolic: null, spo2: null, o2_device: null, o2_flow_lpm: null, pain_0_10: null, glucose_mgdl: null, consciousness: null, weight_kg: null, raw_text: null };

describe('status changes of existing records (R3: forward only, by the device that made the record)', () => {
  it('the phone marks its own transferred vital entered in error: applied here, old values kept, audited, shown in the history', async () => {
    await trust();
    const v = vital('e-mistake', 'pt-01', 'enc-01', 88);
    await applyImport(db, clock, ADMIN, await prepareImport(db, ADMIN, await phoneFile({ entry: [v.entry], vital_sign: [v.vital] }, { seq: 1 })));
    const marked = { ...v.entry, status: 'entered-in-error', change_reason: 'Wrong patient' };
    const prepared = await prepareImport(db, ADMIN, await phoneFile({ entry: [marked], vital_sign: [v.vital] }, { seq: 2 }));
    expect(prepared.summary).toMatchObject({ statusChanges: 1, conflicts: 0, toImport: 0, rejected: 0 });
    const res = await applyImport(db, clock, ADMIN, prepared);
    expect(res).toMatchObject({ statusChanges: 1, conflicts: 0 });

    const row = (await db.entry.get('e-mistake'))!;
    expect(row).toMatchObject({ status: 'entered-in-error', change_reason: 'Wrong patient', device_id: PHONE, performer_id: 'pr-park', care_time: v.entry.care_time });
    expect((await db.vital_sign.get('vs-e-mistake'))!.heart_rate).toBe(88);
    const hist = (await listPatientEntries(db, 'pt-01')).find((x) => x.entry.id === 'e-mistake')!;
    expect(hist.entry.status).toBe('entered-in-error');
    const item = (await listConflicts(db)).find((c) => c.row_id === 'e-mistake')!;
    expect(item).toMatchObject({ kind: 'status_applied', status: 'open', previous: { status: 'confirmed', change_reason: null } });
    expect(item.text).toMatch(/entered in error/);
    const audit = await db.audit_log.orderBy('seq').toArray();
    const applied = audit.filter((r) => r.action === 'transfer_status_applied');
    expect(applied).toHaveLength(1);
    expect(applied[0]).toMatchObject({ entity: 'entry/e-mistake' });
    expect(applied[0]!.before_hash).toBeTruthy(); // the audit row keeps hashes; the old values are in the review item
    expect((await verifyChain(audit)).ok).toBe(true);

    // The same status again: already here. Back to confirmed (never backwards): a conflict, the laptop keeps its status.
    expect((await prepareImport(db, ADMIN, await phoneFile({ entry: [marked], vital_sign: [v.vital] }, { seq: 3 }))).summary).toMatchObject({ alreadyHere: 1, statusChanges: 0 });
    const back = await prepareImport(db, ADMIN, await phoneFile({ entry: [{ ...v.entry }], vital_sign: [v.vital] }, { seq: 4 }));
    expect(back.summary).toMatchObject({ statusChanges: 0, conflicts: 1 });
    await applyImport(db, clock, ADMIN, back);
    expect((await db.entry.get('e-mistake'))!.status).toBe('entered-in-error');
  });

  it('a status change that also changes a value, or comes in an older file, is not applied', async () => {
    await trust();
    const v = vital('e-mixed', 'pt-02', 'enc-02', 70);
    await applyImport(db, clock, ADMIN, await prepareImport(db, ADMIN, await phoneFile({ entry: [v.entry], vital_sign: [v.vital] }, { seq: 5 })));
    const corrected = { ...v.entry, status: 'corrected', change_reason: 'Typo' };
    const withValue = await prepareImport(db, ADMIN, await phoneFile({ entry: [corrected], vital_sign: [{ ...v.vital, heart_rate: 71 }] }, { seq: 6 }));
    expect(withValue.summary).toMatchObject({ statusChanges: 0, conflicts: 1 });
    const older = await prepareImport(db, ADMIN, await phoneFile({ entry: [corrected], vital_sign: [v.vital] }, { seq: 4 }));
    expect(older.summary).toMatchObject({ older: true, statusChanges: 0, olderSkipped: 1 });
    await applyImport(db, clock, ADMIN, older);
    expect((await db.entry.get('e-mixed'))!.status).toBe('confirmed');
    const ok = await prepareImport(db, ADMIN, await phoneFile({ entry: [corrected], vital_sign: [v.vital] }, { seq: 7 }));
    expect(ok.summary.statusChanges).toBe(1);
  });

  it('a file trying to change the status of a record made on this laptop: refused or a conflict, never applied', async () => {
    await trust();
    const mine = await createEntry(db, clock, NURSE, { type: 'vital_sign', patientId: 'pt-01', careTime: clock.nowIso(), values: { ...noVitals, heart_rate: 77 } });
    const local = (await db.entry.get(mine.id))!;
    const child = (await db.vital_sign.where('entry_id').equals(mine.id).first())!;
    const asIs = { ...sharedOf('entry', local), status: 'entered-in-error', change_reason: 'Not mine' };
    // As made here (device = this laptop): the whole file is refused.
    expect(await refusal(prepareImport(db, ADMIN, await phoneFile({ entry: [asIs], vital_sign: [sharedOf('vital_sign', child)] }, { seq: 1 })))).toBe('invalid_payload');
    // Claiming the phone made it: a conflict for review; the laptop's record keeps its status.
    const claimed = await prepareImport(db, ADMIN, await phoneFile({ entry: [{ ...asIs, device_id: PHONE }], vital_sign: [sharedOf('vital_sign', child)] }, { seq: 1 }));
    expect(claimed.summary).toMatchObject({ statusChanges: 0, conflicts: 1 });
    await applyImport(db, clock, ADMIN, claimed);
    expect((await db.entry.get(mine.id))!.status).toBe('confirmed');
    expect((await db.audit_log.toArray()).some((r) => r.action === 'transfer_status_applied')).toBe(false);
  });

  it('a record this laptop marked entered in error is in the next export with its new status', async () => {
    await trust();
    const mine = await createEntry(db, clock, NURSE, { type: 'vital_sign', patientId: 'pt-01', careTime: clock.nowIso(), values: { ...noVitals, heart_rate: 64 } });
    await markEnteredInError(db, clock, NURSE, mine.id, 'Wrong patient');
    const out = await exportToPeer(db, clock, ADMIN, V.pairing_id, ME);
    const { payload } = await openDataFile(out.fileText, { deviceId: PHONE, dataset: 'practice', unit: UNIT, trustedPairKey: () => fromB64u(V.pair_key) });
    expect(payload.records.entry.find((e) => e.id === mine.id)).toMatchObject({ status: 'entered-in-error', change_reason: 'Wrong patient', device_id: DESK });
  });
});

describe('scope of a phone file (R4: provisional registrations only)', () => {
  it('a new patient that is not a provisional registration is rejected with everything of it, and listed', async () => {
    await trust();
    const p = provisional('pt-notprov000000001', '11D');
    const registered = { ...p.patient, origin: 'admission_registered', identifier_kind: 'hospital_mrn', identity_status: 'not_required', mrn: 'MRN-PHONE-1' };
    const allergy = { id: 'al-phone-1', patient_id: p.patient.id, substance: 'Penicillin', status: 'active' };
    const v = vital('e-notprov', p.patient.id, p.encounter.id, 80);
    const underReview = provisional('pt-review000000001', '11E');
    const prepared = await prepareImport(db, ADMIN, await phoneFile({
      patient: [registered, { ...underReview.patient, identity_status: 'under_review' }], encounter: [p.encounter, underReview.encounter], allergy: [allergy], entry: [v.entry], vital_sign: [v.vital],
    }, { seq: 1 }));
    expect(prepared.summary).toMatchObject({ toImport: 0, rejected: 6 });
    const before = await tableCounts();
    await applyImport(db, clock, ADMIN, prepared);
    const after = await tableCounts();
    for (const t of ['patient', 'encounter', 'allergy', 'entry', 'vital_sign'] as const) expect(after[t]).toBe(before[t]);
    const rejected = (await listConflicts(db)).filter((c) => c.kind === 'rejected');
    expect(rejected.map((c) => `${c.table}:${c.row_id}`).sort()).toEqual([
      'allergy:al-phone-1', `encounter:${p.encounter.id}`, `encounter:${underReview.encounter.id}`, 'entry:e-notprov', `patient:${p.patient.id}`, `patient:${underReview.patient.id}`,
    ].sort());
  });

  it('new stays and allergies only for provisional patients; never for a patient registered on this laptop', async () => {
    await trust();
    const p = provisional('pt-okprov0000000001', '11F');
    const allergyProv = { id: 'al-prov-1', patient_id: p.patient.id, substance: 'Latex', status: 'active' };
    const allergySeed = { id: 'al-seed-x', patient_id: 'pt-05', substance: 'Latex', status: 'active' };
    const stay = { ...p.encounter, id: 'enc-seed-x', patient_id: 'pt-05', bed: null };
    const prepared = await prepareImport(db, ADMIN, await phoneFile({ patient: [p.patient], encounter: [p.encounter, stay], allergy: [allergyProv, allergySeed] }, { seq: 1 }));
    expect(prepared.summary).toMatchObject({ toImport: 3, rejected: 2 });
    await applyImport(db, clock, ADMIN, prepared);
    expect(await db.allergy.get('al-prov-1')).toBeTruthy();
    expect(await db.allergy.get('al-seed-x')).toBeUndefined();
    expect(await db.encounter.get('enc-seed-x')).toBeUndefined();
    // Later file: an allergy for the provisional patient already on this laptop is accepted.
    const later = await prepareImport(db, ADMIN, await phoneFile({ allergy: [{ ...allergyProv, id: 'al-prov-2', substance: 'Iodine' }] }, { seq: 2 }));
    expect(later.summary).toMatchObject({ toImport: 1, rejected: 0 });
  });
});

describe('pairing keys (R9)', () => {
  async function request() {
    const kp = await generateDeviceKeyPair();
    const pairingId = crypto.randomUUID();
    const header: TransferHeader = { protocol: 1, kind: 'pair_request', package_id: crypto.randomUUID(), pairing_id: pairingId, source_device_id: 'dev-phone-r9', source_label: 'Phone: R9', source_platform: 'android', recipient_device_id: null, dataset: 'practice', unit: UNIT, created_at: '2026-11-30T14:00:00.000Z', public_key: b64u(kp.publicRaw) };
    return { pairingId, text: buildPairFile(header) };
  }

  it('the private key is never stored; a pending pairing keeps only the pair key and code; Remove deletes them', async () => {
    const r = await request();
    const reply = await acceptPairRequest(db, clock, ADMIN, r.text, ME);
    const pending = (await db.transfer_peer.get(r.pairingId))!;
    expect(pending.status).toBe('pending');
    expect(pending).not.toHaveProperty('own_private_jwk');
    expect(JSON.stringify(pending)).not.toMatch(/"d":/);
    expect(pending.code).toBe(reply.code);
    expect(pending.pair_key).toBeTruthy();
    const removed = await removePeer(db, clock, ADMIN, r.pairingId);
    expect(removed).toMatchObject({ status: 'removed', pair_key: null });
  });

  it('Real records not yet encrypted ("plain" mode): pairing is refused and nothing is stored', async () => {
    const r = await request();
    const mode = getVaultMode(db.name)!;
    setVaultMode(db.name, { mode: 'plain' });
    try {
      await expect(readPairRequest(db, DESK, r.text)).rejects.toThrow(/Finish encryption setup first/);
      await expect(acceptPairRequest(db, clock, ADMIN, r.text, ME)).rejects.toThrow(/Finish encryption setup first/);
    } finally {
      setVaultMode(db.name, mode);
    }
    expect(await db.transfer_peer.count()).toBe(0);
  });
});
