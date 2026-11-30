import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DowntimeDB } from '../db';
import { setVaultMode } from '../encryption';
import { importPracticeSeed, PRACTICE_PIN } from '../seed';
import { verifyChain } from '../audit';
import { latestRecordedTime } from '../practiceTime';
import { listPatientEntries } from './entries';
import { clearNetwork, startPracticeOutageDrill } from './admin';
import { bedBoard, ensurePracticeAdmissionStaff, registerPatient, reviewIdentity, unitName } from './admission';
import { applyImport, downtimeState, exportToPeer, prepareImport } from './transfer';
import { installTrustedPeer } from './transferTesting';
import { fromB64u } from '../../lib/transfer/crypto';
import { openDataFile, rowContent, TransferRefused, type Row } from '../../lib/transfer/protocol';
import { canonicalJson } from '../audit';
import { needsReconciliation } from '../../lib/admission';
import { derivePhase } from '../../lib/phase';
import { ACTIVE_CLINICAL_POLICY } from '../../config/clinicalPolicy';
import { ADMISSION_REASONS, IDENTITY_REVIEW_NOTES } from '../../config/admissionPolicy';
import { practiceClock } from '../../lib/time';

/**
 * Cross-platform end-to-end steps, DESKTOP side (run by scripts/transfer-e2e.mjs; skipped in a normal `npm test`).
 *   TRANSFER_E2E_DIR   absolute exchange directory (fixtures/transfer/e2e/out)
 *   TRANSFER_E2E_STEP  D1 or D2
 * Real sealed files with the TEST keys of fixtures/transfer/v1-vectors.json; the Android side is never mocked here:
 * its files are read exactly as the phone wrote them. Fictional Practice data only.
 */
const OUT = process.env.TRANSFER_E2E_DIR;
const STEP = process.env.TRANSFER_E2E_STEP;
const V = JSON.parse(readFileSync('fixtures/transfer/v1-vectors.json', 'utf8')) as {
  devices: Record<'desktop' | 'android', { id: string; private_key: string; public_key: string }>; pairing_id: string; pair_key: string;
  package: { payload: { records: { patient: { id: string }[] } } };
};
const DESK = 'dev-desktop-test';
const PHONE = 'dev-android-test';
const ADMIN = { userId: 'pr-ellis', deviceId: DESK };
const ADMISSIONS = { userId: 'pr-marquez', deviceId: DESK };
const ME = { deviceId: DESK, label: 'Ward desk laptop (e2e test)' };
const out = (f: string) => join(OUT!, f);

async function freshDb(): Promise<DowntimeDB> {
  const db = new DowntimeDB('practice', `e2e-desktop-${crypto.randomUUID()}`);
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  setVaultMode(db.name, { mode: 'unlocked', key, allowPlain: false }); // encrypted at rest, as in the app
  return db;
}

async function saveState(db: DowntimeDB) {
  const tables: Record<string, unknown[]> = {};
  for (const t of db.tables) if (t.name !== 'key_store') tables[t.name] = await t.toArray();
  writeFileSync(out('desktop-state.json'), JSON.stringify({ note: 'Fictional Practice data and TEST keys only (transfer e2e).', db_version: db.verno, tables }));
}

async function loadState(): Promise<DowntimeDB> {
  const state = JSON.parse(readFileSync(out('desktop-state.json'), 'utf8')) as { tables: Record<string, object[]> };
  const db = await freshDb();
  await db.open();
  await db.transaction('rw', db.tables, async () => {
    for (const [name, rows] of Object.entries(state.tables)) if (rows.length) await db.table(name).bulkAdd(rows);
  });
  return db;
}

/** A Practice clock that continues after the latest saved time (each step is a new process). */
async function clockAfter(db: DowntimeDB) {
  const clock = practiceClock();
  clock.advanceTo!((await latestRecordedTime(db)) + 60_000);
  return clock;
}

const desktopView = (db: DowntimeDB) => unitName(db).then((unit) => ({ deviceId: DESK, dataset: 'practice' as const, unit, trustedPairKey: () => fromB64u(V.pair_key) }));
const phoneView = (unit: string) => ({ deviceId: PHONE, dataset: 'practice' as const, unit, trustedPairKey: () => fromB64u(V.pair_key) });

describe.skipIf(!OUT || STEP !== 'D1')('transfer e2e D1 (desktop): Hana Penrose, downtime declared, files d2a-1 and d2a-2', () => {
  it('builds the desktop state and writes two sealed files for the phone', { timeout: 120_000 }, async () => {
    if (!existsSync(OUT!)) mkdirSync(OUT!, { recursive: true });
    const db = await freshDb();
    await importPracticeSeed(db);
    let clock = await clockAfter(db);
    await ensurePracticeAdmissionStaff(db, clock, DESK);
    const unit = await unitName(db);
    expect(unit).toBe('4 West (Medical-Surgical)');

    // Downtime declared by the desktop administrator: revision 1 (the seed's older incident is closed first).
    await startPracticeOutageDrill(db, clock, ADMIN);
    expect(derivePhase(await db.downtime_event.toArray())).toBe('down');
    expect((await downtimeState(db))?.revision).toBe(1);

    // Hana Penrose through the real admission registration path, in a free bed.
    clock = await clockAfter(db);
    const bed = (await bedBoard(db)).beds.find((b) => !b.patientId)!;
    const { patient, encounter } = await registerPatient(db, clock, ADMISSIONS, {
      kind: 'admission', identity: { given: 'Hana', family: 'Penrose', birthDate: '1988-03-14', sex: 'female' }, admitTime: clock.nowIso(),
      admissionType: 'Emergency', admitReason: ADMISSION_REASONS[0], bed: bed.bed, responsibleNurseId: 'pr-park', allergyStatus: 'none_known', allergies: [], scenario: 'none',
    });
    // Hana is new: not in the vectors and not in the Android seed (by id and by name).
    const androidSeed = JSON.parse(readFileSync('mobile/assets/seed/downtimekit-seed.json', 'utf8')) as { patient: { id: string; given_name: string; family_name: string }[] };
    expect(androidSeed.patient.map((p) => p.id)).not.toContain(patient.id);
    expect(androidSeed.patient.some((p) => p.given_name === 'Hana' && p.family_name === 'Penrose')).toBe(false);
    expect(V.package.payload.records.patient.map((p) => p.id)).not.toContain(patient.id);

    await installTrustedPeer(db, {
      pairingId: V.pairing_id, ownDeviceId: DESK, ownPrivateKey: V.devices.desktop.private_key, ownPublicKey: V.devices.desktop.public_key,
      peerDeviceId: PHONE, peerPublicKey: V.devices.android.public_key, peerLabel: 'Phone: e2e test', unit, at: clock.nowIso(), by: 'pr-ellis',
    });
    const first = await exportToPeer(db, clock, ADMIN, V.pairing_id, ME);
    const second = await exportToPeer(db, clock, ADMIN, V.pairing_id, ME);
    expect([first.header.seq, second.header.seq]).toEqual([1, 2]);
    for (const f of [first, second]) {
      const { payload } = await openDataFile(f.fileText, phoneView(unit)); // what the phone will open
      expect(payload.records.patient.map((p) => p.id)).toContain(patient.id);
      expect(payload.downtime).toMatchObject({ phase: 'down', revision: 1 });
      expect(JSON.stringify(payload)).not.toContain('pin_hash');
    }
    writeFileSync(out('d2a-1.cbx'), first.fileText);
    writeFileSync(out('d2a-2.cbx'), second.fileText);
    writeFileSync(out('hana.json'), JSON.stringify({
      patient_id: patient.id, encounter_id: encounter.id, mrn: patient.mrn, given_name: patient.given_name, family_name: patient.family_name, birth_date: patient.birth_date,
      bed: encounter.bed, unit, downtime_incident_id: (await downtimeState(db))!.incident_id, files: { 'd2a-1.cbx': 1, 'd2a-2.cbx': 2 },
    }, null, 2));
    expect((await verifyChain(await db.audit_log.toArray())).ok).toBe(true);
    await saveState(db);
    db.close();
  });
});

describe.skipIf(!OUT || STEP !== 'D2')('transfer e2e D2 (desktop): import a2d-1, reconcile, clear the network, write d2a-3', () => {
  it('imports the phone file with original authorship, refuses a replay, reconciles the provisional patient and exports Back online', { timeout: 120_000 }, async () => {
    const hana = JSON.parse(readFileSync(out('hana.json'), 'utf8')) as { patient_id: string; encounter_id: string; downtime_incident_id: string };
    const db = await loadState();
    let clock = await clockAfter(db);
    const view = await desktopView(db);
    const text = readFileSync(out('a2d-1.cbx'), 'utf8');
    const { header, payload } = await openDataFile(text, view);
    expect(header).toMatchObject({ source_device_id: PHONE, source_platform: 'android', recipient_device_id: DESK, seq: 1 });
    expect(payload.downtime).toBeNull();

    const prepared = await prepareImport(db, ADMIN, text);
    expect(prepared.summary).toMatchObject({ sourceDeviceId: PHONE, downtime: 'none', conflicts: 0, rejected: 0 });
    const entriesBefore = await db.entry.count();
    const res = await applyImport(db, clock, ADMIN, prepared);
    expect(res.imported).toBeGreaterThan(0);

    // Pulse 82 in Hana's desktop history, exactly as recorded on the phone.
    const pulse = (await listPatientEntries(db, hana.patient_id)).filter((x) => x.entry.device_id === PHONE && x.child && (x.child as unknown as Row).heart_rate === 82);
    expect(pulse).toHaveLength(1);
    const sent = payload.records.entry.find((e) => e.id === pulse[0]!.entry.id)!;
    const sentVital = payload.records.vital_sign.find((v) => v.entry_id === sent.id)!;
    expect(pulse[0]!.entry).toMatchObject({ performer_id: 'pr-park', device_id: PHONE, care_time: sent.care_time, entry_time: sent.entry_time, encounter_id: hana.encounter_id });
    expect((await db.practitioner.get('pr-park'))!.name).toBe('Jordan Park');
    expect(canonicalJson(rowContent('entry', pulse[0]!.entry as unknown as Row))).toBe(canonicalJson(rowContent('entry', sent)));
    expect(canonicalJson(rowContent('vital_sign', pulse[0]!.child as unknown as Row))).toBe(canonicalJson(rowContent('vital_sign', sentVital)));
    expect(await db.transfer_origin.get(`entry:${sent.id}`)).toMatchObject({ source_device_id: PHONE, package_id: header.package_id });

    // The same file again: refused, no duplicate row.
    const entriesAfter = await db.entry.count();
    expect(entriesAfter).toBe(entriesBefore + payload.records.entry.length);
    await expect(prepareImport(db, ADMIN, text)).rejects.toThrow(TransferRefused);
    await expect(prepareImport(db, ADMIN, text)).rejects.toThrow(/already imported/i);
    expect(await db.entry.count()).toBe(entriesAfter);

    // The phone's provisional patient: present, pending, waiting for the existing identity review.
    const provisional = (await db.patient.toArray()).filter((p) => p.origin === 'nurse_provisional' && payload.records.patient.some((x) => x.id === p.id));
    expect(provisional).toHaveLength(1);
    const prov = provisional[0]!;
    expect(prov.identity_status).toBe('pending_verification');
    expect(needsReconciliation(prov)).toBe(true);
    expect((await listPatientEntries(db, prov.id)).some((x) => x.entry.device_id === PHONE && x.entry.type === 'vital_sign')).toBe(true);

    // Back online: checklist + the admin's PIN (revision 2). Then admissions records the reconciliation.
    clock = await clockAfter(db);
    await clearNetwork(db, clock, ADMIN, ACTIVE_CLINICAL_POLICY.recovery.networkChecklist, PRACTICE_PIN);
    expect((await downtimeState(db))).toMatchObject({ incident_id: hana.downtime_incident_id, revision: 2, phase: 'online' });
    clock = await clockAfter(db);
    await reviewIdentity(db, clock, ADMISSIONS, { patientId: prov.id, status: 'reconciled', note: IDENTITY_REVIEW_NOTES[2] });
    expect((await db.patient.get(prov.id))!.identity_status).toBe('reconciled');

    clock = await clockAfter(db);
    const third = await exportToPeer(db, clock, ADMIN, V.pairing_id, ME);
    expect(third.header.seq).toBe(3);
    const opened = await openDataFile(third.fileText, phoneView(view.unit));
    expect(opened.payload.downtime).toMatchObject({ incident_id: hana.downtime_incident_id, phase: 'online', revision: 2 });
    expect(opened.payload.reconciliations).toEqual([expect.objectContaining({ patient_id: prov.id, identity_status: 'reconciled' })]);
    expect(opened.payload.records.entry.filter((e) => e.device_id === PHONE)).toEqual([]); // the phone's records are not sent back
    writeFileSync(out('d2a-3.cbx'), third.fileText);
    writeFileSync(out('provisional.json'), JSON.stringify({ patient_id: prov.id, identity_status: 'reconciled', pulse_entry_id: sent.id }, null, 2));
    expect((await verifyChain(await db.audit_log.toArray())).ok).toBe(true);
    await saveState(db);
    db.close();
  });
});
