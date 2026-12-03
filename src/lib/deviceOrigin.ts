import type { TransferPeer } from '../db/schema';

/**
 * Words for the device a record was made on. A record made on this laptop (or seeded) keeps the laptop wording; a record
 * that came in a transfer file is named after the paired device that wrote it (its platform comes from the pairing).
 */
export type DevicePlatform = TransferPeer['platform'];

export interface RecordOrigin {
  deviceId: string;
  /** The source device's own label from the file header, e.g. "Practice phone (realme RMX2030, Android 10)". */
  label: string;
  /** From the pairing; null if the pairing row is missing. */
  platform: DevicePlatform | null;
  /** This laptop's (Practice) time of the import. */
  importedAt: string;
  packageId: string;
}

/** "phone" / "laptop" / "device" (pairing unknown). */
export const deviceNoun = (platform: DevicePlatform | null | undefined) => (platform === 'android' ? 'phone' : platform === 'desktop' ? 'laptop' : 'device');

/** "the paired phone (Practice phone (realme …))". */
export const pairedDeviceText = (o: Pick<RecordOrigin, 'label' | 'platform'>) => `the paired ${deviceNoun(o.platform)} (${o.label})`;

export interface DeviceName {
  /** Label of the "… · number" row. */
  rowLabel: 'Laptop · number' | 'Phone · number' | 'Device · number';
  /** The paired device's label, or null for this laptop and seeded records. */
  name: string | null;
}

/** How to label the device id of an entry: a paired phone's id is never called a laptop. */
export function describeDevice(deviceId: string, peers: Pick<TransferPeer, 'device_id' | 'platform' | 'label'>[]): DeviceName {
  const peer = peers.find((p) => p.device_id === deviceId);
  if (!peer) return { rowLabel: 'Laptop · number', name: null };
  return { rowLabel: peer.platform === 'android' ? 'Phone · number' : 'Laptop · number', name: peer.label };
}
