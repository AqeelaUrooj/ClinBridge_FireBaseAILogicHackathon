import Dexie from 'dexie';
import { describe, expect, it } from 'vitest';
import { ALL_STORES, DB_VERSION, DowntimeDB, V1_STORES, V4_STORES } from './db';
import { TABLE_NAMES, TRANSFER_TABLE_NAMES } from './schema';
import { NewerDatabaseError, openWithMigration, refuseNewerDatabase } from './backup';
import { verifyChain } from './audit';
import { importPracticeSeed } from './seed';
import { clearVaultMode, isEncryptedRow, setVaultMode } from './encryption';
import { readAll } from './backup';
import { practiceClock } from '../lib/time';

const clock = practiceClock();

async function seededTables(name: string): Promise<Record<string, unknown[]>> {
  const seeded = new DowntimeDB('practice', `${name}-src`);
  await importPracticeSeed(seeded);
  const tables: Record<string, unknown[]> = {};
  for (const t of TABLE_NAMES) tables[t] = await seeded.table(t).toArray();
  seeded.close();
  return tables;
}

/** A database exactly as a build of version `v` (1, 2 or 3) left it: the 19 tables, no transfer tables. */
async function makeOld(name: string, v: 1 | 2 | 3, tables: Record<string, unknown[]>) {
  const old = new Dexie(name);
  old.version(v).stores(V1_STORES);
  await old.open();
  await old.transaction('rw', old.tables, async () => { for (const t of TABLE_NAMES) await old.table(t).bulkAdd(tables[t]!); });
  old.close();
}

describe('DB v4: transfer tables (new tables only)', () => {
  it('adds exactly four transfer tables and keeps the 19 clinical tables', () => {
    expect(DB_VERSION).toBe(4);
    expect(Object.keys(V4_STORES).sort()).toEqual([...TRANSFER_TABLE_NAMES].sort());
    expect(Object.keys(ALL_STORES)).toHaveLength(23);
    for (const t of TABLE_NAMES) expect(ALL_STORES[t]).toBe(V1_STORES[t]); // no existing index changed
  });

  for (const v of [1, 2, 3] as const) {
    it(`v${v} → v4: backup first, every row preserved, transfer tables empty, one audit row, chain valid`, async () => {
      const name = `mig4-v${v}-${crypto.randomUUID()}`;
      const tables = await seededTables(name);
      await makeOld(name, v, tables);
      const db = new DowntimeDB('practice', name);
      const res = await openWithMigration(db, clock, 'dev-01');
      expect(res.migrated).toBe(true);
      expect(res.backupId).not.toBeNull();
      expect(db.verno).toBe(4);
      for (const t of TABLE_NAMES) {
        const rows = await db.table(t).toArray();
        if (t === 'audit_log') expect(rows, t).toEqual([...tables[t]!, expect.objectContaining({ action: 'schema_migrated' })]);
        else if (t === 'entry' && v === 1) {
          // v1 → v2 adds change_reason (null when no legacy reason); every other field unchanged
          const strip = (xs: unknown[]) => (xs as Record<string, unknown>[]).map((r) => { const c = { ...r }; delete c.change_reason; return c; });
          expect(strip(rows), t).toEqual(strip(tables[t]!));
        } else expect(rows, t).toEqual(tables[t]);
      }
      for (const t of TRANSFER_TABLE_NAMES) expect(await db.table(t).count(), t).toBe(0);
      expect((await verifyChain(await db.audit_log.toArray())).ok).toBe(true);
      db.close();
    });
  }

  it('a version-3 build refuses a version-4 database (fail closed); a version-4 build opens it', async () => {
    const name = `mig4-guard-${crypto.randomUUID()}`;
    const db = new DowntimeDB('practice', name);
    await importPracticeSeed(db);
    await db.transfer_log.add({ id: 'pkg-1', direction: 'out', kind: 'data', peer_id: 'pair-1', peer_device_id: 'dev-x', peer_label: 'Phone', seq: 1, created_at: clock.nowIso(), at: clock.nowIso(), by: 'pr-ellis', file_name: 'f.cbx', older: false, counts: {} });
    const patients = await db.patient.count();
    db.close();

    const v3Build = new Dexie(name); // what a version-3 build declares
    v3Build.version(1).stores(V1_STORES);
    v3Build.version(2).stores({});
    v3Build.version(3).stores({});
    await v3Build.open(); // Dexie 4 alone opens a newer database...
    expect(() => refuseNewerDatabase(v3Build, 3)).toThrow(NewerDatabaseError); // ...the guard of a version-3 build refuses it
    expect(v3Build.isOpen()).toBe(false);

    const again = new DowntimeDB('practice', name);
    await expect(openWithMigration(again, clock, 'dev-01')).resolves.toEqual({ backupId: null, migrated: false });
    expect(await again.patient.count()).toBe(patients);
    expect(await again.transfer_log.count()).toBe(1);
    again.close();
  });

  it('transfer rows are encrypted at rest: only index fields stay plain', async () => {
    const name = `mig4-enc-${crypto.randomUUID()}`;
    const db = new DowntimeDB('practice', name);
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    setVaultMode(db.name, { mode: 'unlocked', key, allowPlain: false });
    try {
      await db.transfer_peer.add({
        id: 'pair-1', device_id: 'dev-phone', label: 'Phone: test', platform: 'android', dataset: 'practice', unit: '4 West', status: 'pending',
        peer_public_key: 'PUB', own_public_key: 'OWN', own_private_jwk: { kty: 'EC', d: 'SECRET-D' }, pair_key: 'SECRET-PAIR-KEY', code: '123456',
        created_at: clock.nowIso(), created_by: 'pr-ellis', seq_out: 0, seq_in: 0,
      });
      await db.transfer_origin.add({ id: 'entry:e-1', table: 'entry', row_id: 'e-1', package_id: 'pkg', source_device_id: 'dev-phone', source_label: 'Phone', imported_by: 'pr-ellis', imported_at: clock.nowIso() });
      const raw = await readAll(db.backendDB());
      const peer = raw.transfer_peer![0] as Record<string, unknown>;
      expect(isEncryptedRow(peer)).toBe(true);
      expect(Object.keys(peer).sort()).toEqual(['_enc', 'device_id', 'id', 'status']);
      expect(JSON.stringify(raw.transfer_peer)).not.toContain('SECRET');
      expect(isEncryptedRow(raw.transfer_origin![0])).toBe(true);
      expect((await db.transfer_peer.get('pair-1'))!.pair_key).toBe('SECRET-PAIR-KEY');
    } finally {
      db.close();
      clearVaultMode(db.name);
    }
  });
});
