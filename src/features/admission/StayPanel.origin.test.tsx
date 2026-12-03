import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { DowntimeDB } from '../../db/db';
import { importPracticeSeed } from '../../db/seed';
import { clearVaultMode, setVaultMode } from '../../db/encryption';
import { ensurePracticeAdmissionStaff, unitName } from '../../db/repos/admission';
import { applyImport, prepareImport, recordOrigin } from '../../db/repos/transfer';
import { installTrustedPeer } from '../../db/repos/transferTesting';
import type { Practitioner } from '../../db/schema';
import { fromB64u } from '../../lib/transfer/crypto';
import { sealDataFile, type Row, type TransferHeader, type TransferPayload } from '../../lib/transfer/protocol';
import { describeDevice } from '../../lib/deviceOrigin';
import { originLabel } from '../../lib/admission';
import { practiceClock } from '../../lib/time';

/*
 * Fault seen in the phone-and-desktop test, 30 Nov 2026: for a patient registered on the phone, the desktop admission
 * record said "The temporary ID was made on this laptop" and "This patient came from the patient list", and the entry
 * page called the phone's device id "Laptop · number". The wording now follows the stored transfer provenance.
 */

const V = JSON.parse(readFileSync('fixtures/transfer/v1-vectors.json', 'utf8')) as {
  devices: Record<'desktop' | 'android', { id: string; private_key: string; public_key: string }>; pairing_id: string; pair_key: string;
};
const DESK = V.devices.desktop.id;
const PHONE = V.devices.android.id;
const ADMIN = { userId: 'pr-ellis', deviceId: DESK };
const LABEL = 'Practice phone (test)';
const clock = practiceClock();

// StayPanel reads the app and the signed-in person from context; the test gives it this laptop's values directly.
const app = vi.hoisted(() => ({ value: {} as Record<string, unknown>, user: null as unknown }));
vi.mock('../../state/app', async (orig) => ({
  ...(await orig<typeof import('../../state/app')>()),
  useApp: () => app.value,
  useSession: () => ({ user: app.user }),
}));
const { StayPanel } = await import('./AdmissionPages');
const { DeviceRow } = await import('../entries/DeviceRow');

let db: DowntimeDB;
let unit = '';
beforeEach(async () => {
  db = new DowntimeDB('practice', `stay-origin-${crypto.randomUUID()}`);
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  setVaultMode(db.name, { mode: 'unlocked', key, allowPlain: false });
  await importPracticeSeed(db);
  await ensurePracticeAdmissionStaff(db, clock, DESK);
  unit = await unitName(db);
  app.value = { db, clock, deviceId: DESK, phase: 'down', dataset: 'practice' };
  app.user = (await db.practitioner.get('pr-ellis')) as Practitioner;
});
afterEach(() => { cleanup(); db.close(); clearVaultMode(db.name); });

/** A phone registers a provisional patient; the desktop imports the phone's sealed file. */
async function importPhonePatient(id = 'pt-0123456789abcdef') {
  await installTrustedPeer(db, {
    pairingId: V.pairing_id, ownDeviceId: DESK, ownPrivateKey: V.devices.desktop.private_key, ownPublicKey: V.devices.desktop.public_key,
    peerDeviceId: PHONE, peerPublicKey: V.devices.android.public_key, peerLabel: LABEL, unit, at: clock.nowIso(), by: 'pr-ellis',
  });
  const patient: Row = { id, mrn: 'TMP-3801EE', given_name: 'Priya', family_name: 'Delacroix-Hart', birth_date: '1990-06-12', sex: 'female', wristband_barcode: null, origin: 'nurse_provisional', identifier_kind: 'local_temporary', identity_status: 'pending_verification', allergy_status: 'none_known' };
  const encounter: Row = { id: `enc-${id}`, patient_id: id, visit_number: 'LOCAL-TMP-3801EE', unit, bed: '11C', admit_time: '2026-11-14T13:30:00-05:00', status: 'active', admit_reason: 'Practice reason', room: '11', location_history: null };
  const header: TransferHeader = {
    protocol: 1, kind: 'data', package_id: crypto.randomUUID(), pairing_id: V.pairing_id, source_device_id: PHONE, source_label: LABEL,
    source_platform: 'android', recipient_device_id: DESK, dataset: 'practice', unit, created_at: '2026-11-30T15:00:00.000Z', seq: 1,
  };
  const payload = { protocol: 1, package_id: header.package_id, records: { patient: [patient], encounter: [encounter], allergy: [], practitioner: [], entry: [], vital_sign: [] }, downtime: null, reconciliations: [], unsupported: { note: 1 } } as TransferPayload;
  await applyImport(db, clock, ADMIN, await prepareImport(db, ADMIN, await sealDataFile(fromB64u(V.pair_key), header, payload)));
  return id;
}

const show = (patientId: string) => render(<MemoryRouter><StayPanel patientId={patientId} context="admission" /></MemoryRouter>);

describe('admission record of a patient registered on a paired phone', () => {
  it('names the paired phone as the place of registration; never "this laptop" or "the patient list"', async () => {
    const id = await importPhonePatient();
    expect(await recordOrigin(db, 'patient', id)).toMatchObject({ deviceId: PHONE, label: LABEL, platform: 'android' });
    show(id);
    expect(await screen.findByText(`Provisional, registered by a nurse on the paired phone (${LABEL}) during downtime`)).toBeInTheDocument();
    expect(screen.getByText(new RegExp(`^Transfer file from the paired phone \\(${LABEL.replace(/[()]/g, '\\$&')}\\), imported `))).toBeInTheDocument();
    expect(screen.getByText(/^The temporary ID was made on the paired phone \(Practice phone \(test\)\), not on this laptop\. It is not a hospital MRN\./)).toBeInTheDocument();
    expect(screen.getByText(`This patient was registered on the paired phone (${LABEL}) and came to this laptop in a transfer file. Transfer files do not carry the phone's admission records, so none is shown here.`)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/temporary ID was made on this laptop|came from the patient list/);
  });

  it('a patient of the patient list and one registered on this laptop keep their wording', async () => {
    show('pt-01');
    expect(await screen.findByText('This patient came from the patient list; no admission record was written on this laptop.')).toBeInTheDocument();
    expect(screen.queryByText('Came from')).toBeNull();
    cleanup();
    await db.patient.add({ id: 'pt-here-0001', mrn: 'PX-000099', given_name: 'Ada', family_name: 'Quill', birth_date: '1980-01-01', sex: 'female', origin: 'admission_registered', identifier_kind: 'local_temporary', identity_status: 'pending_verification', allergy_status: 'none_known' } as never);
    show('pt-here-0001');
    expect(await screen.findByText('Registered here by admissions')).toBeInTheDocument();
    expect(screen.getByText(/^The temporary ID was made on this laptop\. It is not a hospital MRN\./)).toBeInTheDocument();
  });
});

describe('device of an entry', () => {
  it('a phone\'s device id reads "Phone · number" with the phone\'s name; this laptop\'s stays "Laptop · number"', async () => {
    await importPhonePatient();
    render(<dl><DeviceRow entry={{ device_id: PHONE, counter: 1 }} /></dl>);
    expect(await screen.findByText('Phone · number')).toBeInTheDocument();
    expect(screen.getByText(LABEL)).toBeInTheDocument();
    expect(screen.getByText(`${PHONE} · #1`)).toBeInTheDocument();
    expect(screen.queryByText('Laptop · number')).toBeNull();
    cleanup();
    render(<dl><DeviceRow entry={{ device_id: DESK, counter: 7 }} /></dl>);
    expect(await screen.findByText('Laptop · number')).toBeInTheDocument();
  });

  it('describeDevice and originLabel (pure)', () => {
    const peers = [{ device_id: 'dev-a3184e', platform: 'android' as const, label: 'Practice phone (realme RMX2030, Android 10)' }];
    expect(describeDevice('dev-a3184e', peers)).toEqual({ rowLabel: 'Phone · number', name: 'Practice phone (realme RMX2030, Android 10)' });
    expect(describeDevice('dev-laptop', peers)).toEqual({ rowLabel: 'Laptop · number', name: null });
    expect(describeDevice('dev-desk-2', [{ device_id: 'dev-desk-2', platform: 'desktop', label: 'Desk 2' }])).toEqual({ rowLabel: 'Laptop · number', name: 'Desk 2' });
    expect(originLabel({ origin: 'nurse_provisional' })).toBe('Provisional, registered by a nurse during downtime');
    expect(originLabel({ origin: 'admission_registered' }, 'the paired laptop (Desk 2)')).toBe('Registered by admissions on the paired laptop (Desk 2)');
    expect(originLabel({ origin: 'practice_seed' }, 'the paired phone (x)')).toBe('Practice patient list');
  });
});
