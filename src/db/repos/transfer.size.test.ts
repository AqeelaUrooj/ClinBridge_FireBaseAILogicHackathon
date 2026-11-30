import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DowntimeDB } from '../db';
import { importPracticeSeed } from '../seed';
import { unitName } from './admission';
import { exportToPeer } from './transfer';
import { installTrustedPeer } from './transferTesting';
import { practiceClock } from '../../lib/time';

// A tiny limit stands in for 20 MB, so the refusal is tested without building a 20 MB file.
vi.mock('../../lib/transfer/protocol', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../lib/transfer/protocol')>()), MAX_FILE_BYTES: 2048 }));

const V = JSON.parse(readFileSync('fixtures/transfer/v1-vectors.json', 'utf8')) as {
  devices: Record<'desktop' | 'android', { id: string; private_key: string; public_key: string }>; pairing_id: string;
};
const DESK = V.devices.desktop.id;
const clock = practiceClock();
let db: DowntimeDB;

beforeEach(async () => {
  db = new DowntimeDB('practice', `transfer-size-${crypto.randomUUID()}`);
  await importPracticeSeed(db);
  await installTrustedPeer(db, {
    pairingId: V.pairing_id, ownDeviceId: DESK, ownPrivateKey: V.devices.desktop.private_key, ownPublicKey: V.devices.desktop.public_key,
    peerDeviceId: V.devices.android.id, peerPublicKey: V.devices.android.public_key, peerLabel: 'Phone: test', unit: await unitName(db), at: clock.nowIso(), by: 'pr-ellis',
  });
});
afterEach(() => { db.close(); });

describe('export size limit (R11)', () => {
  it('a file over the limit a phone can read is not saved: clear message, no log, no audit row, file count unchanged', async () => {
    const audit = await db.audit_log.count();
    await expect(exportToPeer(db, clock, { userId: 'pr-ellis', deviceId: DESK }, V.pairing_id, { deviceId: DESK })).rejects.toThrow(/a phone reads at most .* MB\. Nothing was saved\./);
    expect(await db.transfer_log.count()).toBe(0);
    expect(await db.audit_log.count()).toBe(audit);
    expect((await db.transfer_peer.get(V.pairing_id))!.seq_out).toBe(0);
  });
});
