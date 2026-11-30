import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DowntimeDB } from '../../db/db';
import { importPracticeSeed } from '../../db/seed';
import { unitName } from '../../db/repos/admission';
import type { Practitioner } from '../../db/schema';
import { clearVaultMode, setVaultMode } from '../../db/encryption';
import { acceptPairRequest } from '../../db/repos/transfer';
import { DeviceTransfer } from './TransferPage';
import { b64u, derivePairKey, ecdhShared, fromB64u, generateDeviceKeyPair } from '../../lib/transfer/crypto';
import { buildPairFile, readPairFile, sealDataFile, type TransferHeader, type TransferPayload } from '../../lib/transfer/protocol';
import { practiceClock } from '../../lib/time';

const DESK = 'dev-desktop-test';
const PHONE = 'dev-phone-ui';
const clock = practiceClock();
let db: DowntimeDB;
let admin: Practitioner;
let unit: string;
beforeEach(async () => {
  db = new DowntimeDB('practice', `transfer-ui-${crypto.randomUUID()}`);
  await importPracticeSeed(db);
  admin = (await db.practitioner.get('pr-ellis'))!;
  unit = await unitName(db);
});
afterEach(() => { cleanup(); db.close(); });

describe('Admin → Device transfer page', () => {
  it('pairs a phone with matching codes, saves an export, imports a phone file and shows the result', { timeout: 30_000 }, async () => {
    const user = userEvent.setup();
    const saved: { name: string; text: string }[] = [];
    render(<DeviceTransfer db={db} clock={clock} deviceId={DESK} user={admin} save={(name, text) => saved.push({ name, text })} />);
    expect(await screen.findByText('Manual encrypted file transfer')).toBeInTheDocument();
    expect(screen.getByText('No phone is paired yet.')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\bsync|\blive\b/i);

    // 1. Pair: the phone's request file
    const kp = await generateDeviceKeyPair();
    const pairingId = crypto.randomUUID();
    const req: TransferHeader = { protocol: 1, kind: 'pair_request', package_id: crypto.randomUUID(), pairing_id: pairingId, source_device_id: PHONE, source_label: 'Phone: UI test', source_platform: 'android', recipient_device_id: null, dataset: 'practice', unit, created_at: '2026-11-30T14:00:00.000Z', public_key: b64u(kp.publicRaw) };
    await user.upload(screen.getByLabelText('Pairing request file'), new File([buildPairFile(req)], 'request.cbx'));
    expect(await screen.findByText('Phone: UI test')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Create and save reply/ }));
    const code = await screen.findByLabelText('Verification code');
    expect(code.textContent).toMatch(/^\d{3} \d{3}$/);
    expect(saved[0]!.name).toMatch(/^clinbridge-\d{8}-\d{4}-[0-9a-f]{8}\.cbx$/);
    await user.click(screen.getByRole('button', { name: /Codes match/ }));
    expect(await screen.findByText('Phone: UI test is paired.')).toBeInTheDocument();
    const peers = screen.getByRole('list', { name: 'Paired devices' });
    expect(await within(peers).findByText('Paired')).toBeInTheDocument();
    expect(within(peers).getByText(/dev-phone-ui/)).toBeInTheDocument();

    // 2. Export: summary first, then Save file
    await user.click(screen.getByRole('button', { name: /Check what goes in/ }));
    expect(await screen.findByText('Downtime state')).toBeInTheDocument();
    expect(screen.getByText(/Back online \(revision 2\)/)).toBeInTheDocument(); // the seed's incident: network cleared
    await user.click(screen.getByRole('button', { name: /Save file/ }));
    await waitFor(() => expect(saved).toHaveLength(2));
    expect(saved[1]!.name).toMatch(/\.cbx$/);
    expect(await screen.findByText(/^Saved clinbridge-.*for Phone: UI test\.$/)).toBeInTheDocument();

    // 3. Import a file the phone made (real sealed bytes with the key the phone derives)
    const deskPub = fromB64u(readPairFile(saved[0]!.text, 'pair_reply', { deviceId: PHONE, dataset: 'practice', unit }).public_key);
    const pairKey = await derivePairKey(await ecdhShared(kp.privateJwk, deskPub), pairingId, 'practice', PHONE, DESK);
    const header: TransferHeader = { protocol: 1, kind: 'data', package_id: crypto.randomUUID(), pairing_id: pairingId, source_device_id: PHONE, source_label: 'Phone: UI test', source_platform: 'android', recipient_device_id: DESK, dataset: 'practice', unit, created_at: '2026-11-30T15:00:00.000Z', seq: 1 };
    const entry = { id: 'e-ui-1', type: 'vital_sign', patient_id: 'pt-01', encounter_id: 'enc-01', care_time: '2026-11-14T13:05:00-05:00', entry_time: '2026-11-14T13:06:00-05:00', counter: 1, device_id: PHONE, performer_id: 'pr-park', raw_input_kind: 'typed', raw_input_ref: 'typed:e-ui-1', status: 'confirmed', confirmed_by: 'pr-park', confirmed_at: '2026-11-14T13:06:00-05:00' };
    const payload = { protocol: 1, package_id: header.package_id, records: { patient: [], encounter: [], allergy: [], practitioner: [], entry: [entry], vital_sign: [{ id: 'vs-ui-1', entry_id: 'e-ui-1', heart_rate: 82 }] }, downtime: null, reconciliations: [], unsupported: { note: 2 } } as unknown as TransferPayload;
    await user.upload(screen.getByLabelText('Transfer file'), new File([await sealDataFile(pairKey, header, payload)], 'phone.cbx'));
    expect(await screen.findByText('Phone: UI test (dev-phone-ui)')).toBeInTheDocument();
    expect(screen.getByText('None (phones never send one)')).toBeInTheDocument();
    expect(screen.getByText('2 notes')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Import$/ }));
    const result = await screen.findByRole('region', { name: 'Import result' });
    expect(within(result).getByText('Imported').nextSibling?.textContent).toBe('1');
    expect(await db.vital_sign.get('vs-ui-1')).toMatchObject({ heart_rate: 82 });
    expect(await screen.findByText(/Last successful transfer: .* from Phone: UI test/)).toBeInTheDocument();
    const history = screen.getByRole('list', { name: 'Transfer history' });
    await waitFor(() => expect(within(history).getAllByRole('listitem')).toHaveLength(3)); // reply, export, import

    // The same file again: refused with a short reason, nothing imported twice.
    await user.upload(screen.getByLabelText('Transfer file'), new File([await sealDataFile(pairKey, header, payload)], 'phone.cbx'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/already imported/i);
  });

  it('a damaged file shows a short reason and changes nothing', async () => {
    const user = userEvent.setup();
    render(<DeviceTransfer db={db} clock={clock} deviceId={DESK} user={admin} save={() => undefined} />);
    await user.upload(await screen.findByLabelText('Transfer file'), new File(['{"format":"clinbridge-transfer","v":1,"header":'], 'bad.cbx'));
    expect(await screen.findByRole('alert')).toHaveTextContent('This file is damaged or incomplete.');
    expect(await db.transfer_log.count()).toBe(0);
  });
});

describe('Admin → Device transfer page: pending pairings and limits (review fixes)', () => {
  async function pendingPeer(label: string, phoneId: string) {
    const kp = await generateDeviceKeyPair();
    const pairingId = crypto.randomUUID();
    const req: TransferHeader = { protocol: 1, kind: 'pair_request', package_id: crypto.randomUUID(), pairing_id: pairingId, source_device_id: phoneId, source_label: label, source_platform: 'android', recipient_device_id: null, dataset: 'practice', unit, created_at: '2026-11-30T14:00:00.000Z', public_key: b64u(kp.publicRaw) };
    const reply = await acceptPairRequest(db, clock, { userId: admin.id, deviceId: DESK }, buildPairFile(req), { deviceId: DESK });
    return { pairingId, code: reply.code };
  }

  it('after leaving the page, a pending pairing still offers Confirm (codes match), Codes differ and Remove', { timeout: 30_000 }, async () => {
    const user = userEvent.setup();
    const a = await pendingPeer('Phone: A', 'dev-phone-a');
    const b = await pendingPeer('Phone: B', 'dev-phone-b');
    const c = await pendingPeer('Phone: C', 'dev-phone-c');
    render(<DeviceTransfer db={db} clock={clock} deviceId={DESK} user={admin} save={() => undefined} />);
    const peers = await screen.findByRole('list', { name: 'Paired devices' });
    expect(within(peers).getAllByText('Waiting for codes')).toHaveLength(3);
    expect(within(peers).getByLabelText('Verification code for Phone: A').textContent).toBe(`${a.code.slice(0, 3)} ${a.code.slice(3)}`);

    const row = (label: string) => within(peers).getByText(label).closest('li') as HTMLElement;
    await user.click(within(row('Phone: A')).getByRole('button', { name: /Confirm \(codes match\)/ }));
    expect(await screen.findByText('Phone: A is paired.')).toBeInTheDocument();
    await waitFor(async () => expect((await db.transfer_peer.get(a.pairingId))!.status).toBe('trusted'));

    await user.click(within(row('Phone: B')).getByRole('button', { name: 'Codes differ' }));
    await waitFor(async () => expect((await db.transfer_peer.get(b.pairingId))).toMatchObject({ status: 'cancelled', pair_key: null }));

    await user.click(within(row('Phone: C')).getByRole('button', { name: 'Remove' }));
    await waitFor(async () => expect((await db.transfer_peer.get(c.pairingId))).toMatchObject({ status: 'removed', pair_key: null }));
    expect(await within(peers).findByText('Paired')).toBeInTheDocument();
    expect(within(peers).queryByText('Waiting for codes')).toBeNull();
  });

  it('Real records not yet encrypted: pairing is not offered ("Finish encryption setup first")', async () => {
    setVaultMode(db.name, { mode: 'plain' });
    try {
      render(<DeviceTransfer db={db} clock={clock} deviceId={DESK} user={admin} save={() => undefined} />);
      expect(await screen.findByText(/^Finish encryption setup first\./)).toBeInTheDocument();
      expect(screen.queryByLabelText('Pairing request file')).toBeNull();
    } finally {
      clearVaultMode(db.name);
    }
  });

  it('a picked file over 20 MB is refused before it is read', async () => {
    const user = userEvent.setup();
    render(<DeviceTransfer db={db} clock={clock} deviceId={DESK} user={admin} save={() => undefined} />);
    const big = new File(['x'], 'big.cbx');
    Object.defineProperty(big, 'size', { value: 20 * 1024 * 1024 + 1 });
    await user.upload(await screen.findByLabelText('Transfer file'), big);
    expect(await screen.findByRole('alert')).toHaveTextContent(/too large .*more than 20 MB/);
  });
});
