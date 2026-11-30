import type { DowntimeDB } from '../db';
import type { TransferPeer } from '../schema';
import { b64u, derivePairKey, ecdhShared, fromB64u, privateJwkFromRaw, verificationCode } from '../../lib/transfer/crypto';

/**
 * TEST ONLY (unit tests and the cross-platform end-to-end steps): install an already-trusted peer from fixed TEST keys
 * (fixtures/transfer/v1-vectors.json), so both sides exchange real sealed files without the in-person pairing step.
 * Never imported by the app; the keys it takes protect nothing.
 */
export async function installTrustedPeer(db: DowntimeDB, o: {
  pairingId: string;
  ownDeviceId: string;
  ownPrivateKey: string;
  ownPublicKey: string;
  peerDeviceId: string;
  peerPublicKey: string;
  peerLabel: string;
  unit: string;
  at: string;
  by: string;
}): Promise<TransferPeer> {
  if (!o.peerLabel.trim()) throw new Error('label');
  const own = privateJwkFromRaw(fromB64u(o.ownPrivateKey), fromB64u(o.ownPublicKey));
  const z = await ecdhShared(own, fromB64u(o.peerPublicKey));
  const pairKey = await derivePairKey(z, o.pairingId, db.dataset, o.ownDeviceId, o.peerDeviceId);
  const code = await verificationCode(o.pairingId, { id: o.ownDeviceId, publicRaw: fromB64u(o.ownPublicKey) }, { id: o.peerDeviceId, publicRaw: fromB64u(o.peerPublicKey) });
  const peer: TransferPeer = {
    id: o.pairingId, device_id: o.peerDeviceId, label: o.peerLabel, platform: 'android', dataset: db.dataset, unit: o.unit, status: 'trusted',
    peer_public_key: o.peerPublicKey, own_public_key: o.ownPublicKey, own_private_jwk: null, pair_key: b64u(pairKey), code,
    created_at: o.at, created_by: o.by, trusted_at: o.at, trusted_by: o.by, ended_at: null, ended_by: null, seq_out: 0, seq_in: 0, last_out_at: null, last_in_at: null,
  };
  await db.transfer_peer.put(peer);
  return peer;
}
