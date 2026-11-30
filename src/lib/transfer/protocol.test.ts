import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  b64u, derivePackageKey, derivePairKey, ecdhShared, formatCode, fromB64u, pairInfo, privateJwkFromRaw, verificationCode,
} from './crypto';
import {
  buildPairFile, MAX_FILE_BYTES, openDataFile, parseFile, readPairFile, rowContent, sealDataFile, transferFileName, TransferRefused, validateHeader, validatePayload,
  validateRow, type RefuseReason, type TransferHeader, type TransferPayload,
} from './protocol';

interface Vectors {
  dataset: string;
  devices: Record<'desktop' | 'android' | 'other', { id: string; private_key: string; public_key: string }>;
  pairing_id: string;
  ecdh_shared: string;
  pair_info: string;
  pair_key: string;
  sas: string;
  package: { salt: string; iv: string; package_key: string; header: TransferHeader; payload: TransferPayload; file: string };
  negative: Record<string, string>;
}
const V = JSON.parse(readFileSync('fixtures/transfer/v1-vectors.json', 'utf8')) as Vectors;
const { desktop, android } = V.devices;
const jwk = (d: { private_key: string; public_key: string }) => privateJwkFromRaw(fromB64u(d.private_key), fromB64u(d.public_key));

/** The vectors' file is written by the desktop FOR the Android device, so the importer here plays the Android side. */
const asAndroid = { deviceId: android.id, dataset: 'practice' as const, unit: '4 West' };
const trusted = (key: Uint8Array) => (src: string, pairing: string) => (src === desktop.id && pairing === V.pairing_id ? key : null);

async function reason(p: Promise<unknown> | (() => unknown)): Promise<RefuseReason | 'ok'> {
  try {
    await (typeof p === 'function' ? p() : p);
    return 'ok';
  } catch (e) {
    if (e instanceof TransferRefused) return e.reason;
    throw e;
  }
}

describe('transfer protocol v1: shared test vectors', () => {
  it('ECDH gives the same 32-byte shared secret from both sides', async () => {
    const z1 = await ecdhShared(jwk(desktop), fromB64u(android.public_key));
    const z2 = await ecdhShared(jwk(android), fromB64u(desktop.public_key));
    expect(b64u(z1)).toBe(V.ecdh_shared);
    expect(b64u(z2)).toBe(V.ecdh_shared);
  });

  it('pair key, info string and verification code match', async () => {
    expect(pairInfo(V.dataset, desktop.id, android.id)).toBe(V.pair_info);
    expect(pairInfo(V.dataset, android.id, desktop.id)).toBe(V.pair_info);
    const pk = await derivePairKey(fromB64u(V.ecdh_shared), V.pairing_id, V.dataset, desktop.id, android.id);
    expect(b64u(pk)).toBe(V.pair_key);
    const code = await verificationCode(V.pairing_id, { id: desktop.id, publicRaw: fromB64u(desktop.public_key) }, { id: android.id, publicRaw: fromB64u(android.public_key) });
    expect(code).toBe(V.sas);
    expect(await verificationCode(V.pairing_id, { id: android.id, publicRaw: fromB64u(android.public_key) }, { id: desktop.id, publicRaw: fromB64u(desktop.public_key) })).toBe(V.sas);
    expect(formatCode(code)).toBe('015 883');
  });

  it('package key matches and the file decrypts to the payload', async () => {
    expect(b64u(await derivePackageKey(fromB64u(V.pair_key), fromB64u(V.package.salt)))).toBe(V.package.package_key);
    const { header, payload } = await openDataFile(V.package.file, { ...asAndroid, trustedPairKey: trusted(fromB64u(V.pair_key)) });
    expect(header).toEqual(V.package.header);
    expect(payload).toEqual(V.package.payload);
  });

  it('sealing the header and payload with the given salt and IV gives the identical file bytes', async () => {
    const file = await sealDataFile(fromB64u(V.pair_key), V.package.header, V.package.payload, { salt: fromB64u(V.package.salt), iv: fromB64u(V.package.iv) });
    expect(file).toBe(V.package.file);
    expect(JSON.parse(file).ct).toBe(JSON.parse(V.package.file).ct);
  });

  const expected: Record<string, RefuseReason> = {
    tampered_ciphertext: 'decrypt',
    tampered_header: 'wrong_unit', // the changed header names "4 East": refused before decryption
    truncated: 'malformed',
    wrong_key: 'decrypt',
    unsupported_protocol: 'protocol',
    wrong_recipient: 'wrong_recipient',
    wrong_dataset: 'wrong_dataset',
    wrong_unit: 'wrong_unit',
    malformed_json: 'malformed',
  };

  it('covers every negative case of the vectors', () => {
    expect(Object.keys(V.negative).sort()).toEqual(Object.keys(expected).sort());
  });

  for (const [name, why] of Object.entries(expected)) {
    it(`refuses ${name} (${why})`, async () => {
      expect(await reason(openDataFile(V.negative[name]!, { ...asAndroid, trustedPairKey: trusted(fromB64u(V.pair_key)) }))).toBe(why);
    });
  }

  it('a header changed to match the importer still fails to open (header is authenticated)', async () => {
    expect(await reason(openDataFile(V.negative.tampered_header!, { ...asAndroid, unit: '4 East', trustedPairKey: trusted(fromB64u(V.pair_key)) }))).toBe('decrypt');
  });

  it('a file from a peer that is not trusted is refused before decryption', async () => {
    expect(await reason(openDataFile(V.package.file, { ...asAndroid, trustedPairKey: () => null }))).toBe('untrusted_peer');
  });
});

describe('transfer protocol v1: strict validation', () => {
  const H = V.package.header;
  const P = V.package.payload;
  it('header: unknown fields, unknown kinds, bad ids and missing seq are refused', async () => {
    expect(await reason(() => validateHeader({ ...H, extra: 1 }))).toBe('malformed');
    expect(await reason(() => validateHeader({ ...H, kind: 'sync' }))).toBe('wrong_kind');
    expect(await reason(() => validateHeader({ ...H, package_id: 'not-a-uuid' }))).toBe('malformed');
    expect(await reason(() => validateHeader({ ...H, seq: 0 }))).toBe('malformed');
    const noSeq: Record<string, unknown> = { ...H };
    delete noSeq.seq;
    expect(await reason(() => validateHeader(noSeq))).toBe('malformed');
    expect(await reason(() => validateHeader({ ...H, protocol: 2, kind: 'whatever' }))).toBe('protocol');
    expect(await reason(() => validateHeader(H))).toBe('ok');
  });

  it('payload: unknown record kinds, unknown row fields, pin_hash, drafts and orphan vitals are refused', async () => {
    const r = (p: unknown, h: TransferHeader = H) => reason(() => validatePayload(p, h));
    expect(await r({ ...P, records: { ...P.records, note: [] } })).toBe('invalid_payload');
    expect(await r({ ...P, records: { ...P.records, patient: [{ ...P.records.patient[0], nickname: 'x' }] } })).toBe('invalid_payload');
    expect(await r({ ...P, records: { ...P.records, practitioner: [{ id: 'pr-x', name: 'X', initials: 'X', role: 'RN', active: true, pin_hash: 'h' }] } })).toBe('invalid_payload');
    const entry = { id: 'e-1', type: 'vital_sign', patient_id: 'pt-vector01', encounter_id: 'enc-vector01', care_time: '2026-11-30T13:10:00.000Z', entry_time: '2026-11-30T13:11:00.000Z', counter: 1, device_id: H.source_device_id, performer_id: 'pr-park', raw_input_kind: 'typed', raw_input_ref: 'typed:e-1', status: 'draft' };
    expect(await r({ ...P, records: { ...P.records, entry: [entry], vital_sign: [{ id: 'v-1', entry_id: 'e-1', heart_rate: 80 }] } })).toBe('invalid_payload');
    expect(await r({ ...P, records: { ...P.records, entry: [{ ...entry, status: 'confirmed' }], vital_sign: [] } })).toBe('invalid_payload');
    expect(await r({ ...P, records: { ...P.records, entry: [], vital_sign: [{ id: 'v-1', entry_id: 'e-1' }] } })).toBe('invalid_payload');
    expect(await r({ ...P, records: { ...P.records, entry: [{ ...entry, status: 'confirmed', device_id: 'dev-elsewhere' }], vital_sign: [{ id: 'v-1', entry_id: 'e-1' }] } })).toBe('invalid_payload');
    expect(await r({ ...P, records: { ...P.records, entry: [{ ...entry, status: 'confirmed' }], vital_sign: [{ id: 'v-1', entry_id: 'e-1', heart_rate: 80 }] } })).toBe('ok');
    expect(await r({ ...P, package_id: '00000000-0000-4000-8000-000000000000' })).toBe('invalid_payload');
    expect(await r({ ...P, unsupported: { note: -1 } })).toBe('invalid_payload');
  });

  it('a phone file with a downtime state is refused; a desktop one must be consistent', async () => {
    const dt = { incident_id: 'dt-1', phase: 'down', revision: 1, declared_at: '2026-11-30T10:00:00.000Z', declared_by: 'pr-ellis', network_cleared_at: null, cleared_by: null, ended_at: null, changed_at: '2026-11-30T10:00:00.000Z', changed_by: 'pr-ellis' };
    const phone = { ...H, source_platform: 'android' as const };
    expect(await reason(() => validatePayload({ ...P, downtime: dt }, phone))).toBe('downtime_from_phone');
    expect(await reason(() => validatePayload({ ...P, downtime: dt }, H))).toBe('ok');
    expect(await reason(() => validatePayload({ ...P, downtime: { ...dt, revision: 2 } }, H))).toBe('invalid_payload');
    expect(await reason(() => validatePayload({ ...P, reconciliations: [{ patient_id: 'pt-1', identity_status: 'reconciled', mrn: 'M1', identifier_kind: 'hospital_mrn', reviewed_by: 'pr-x', reviewed_at: '2026-11-30T10:00:00.000Z' }] }, phone))).toBe('invalid_payload');
  });

  it('pairing files carry only the header; a data file name has no patient data', () => {
    const req: TransferHeader = { protocol: 1, kind: 'pair_request', package_id: crypto.randomUUID(), pairing_id: V.pairing_id, source_device_id: android.id, source_label: 'Phone: test', source_platform: 'android', recipient_device_id: null, dataset: 'practice', unit: '4 West', created_at: '2026-11-30T14:00:00.000Z', public_key: android.public_key };
    const text = buildPairFile(req);
    expect(Object.keys(JSON.parse(text))).toEqual(['format', 'v', 'header']);
    expect(readPairFile(text, 'pair_request', { deviceId: desktop.id, dataset: 'practice', unit: '4 West' }).public_key).toBe(android.public_key);
    expect(parseFile(text).header.kind).toBe('pair_request');
    expect(transferFileName('2026-11-30T14:05:00.000Z', V.package.header.package_id)).toBe('clinbridge-20261130-1405-0b9d7e7c.cbx');
  });
});

describe('transfer protocol v1: review fixes (own properties, prototype safety, size, content parity)', () => {
  const H = V.package.header;
  const P = V.package.payload;
  const staff = { id: 'pr-x', name: 'X', initials: 'X', role: 'RN', active: true };

  it('names inherited from Object.prototype are unknown fields (own-property checks only)', async () => {
    for (const k of ['constructor', 'toString', 'hasOwnProperty', 'valueOf']) {
      expect(await reason(() => validateRow('practitioner', { ...staff, [k]: 'x' }))).toBe('invalid_payload');
    }
    // A "__proto__" key as JSON.parse makes it (an own key), not as an object literal (which sets the prototype).
    const own = JSON.parse('{"id":"pr-x","name":"X","initials":"X","role":"RN","active":true,"__proto__":{"polluted":1}}') as Record<string, unknown>;
    expect(Object.keys(own)).toContain('__proto__');
    expect(await reason(() => validateRow('practitioner', own))).toBe('invalid_payload');
    // A required field is never satisfied by the prototype chain.
    const inherited = Object.create({ active: true }) as Record<string, unknown>;
    Object.assign(inherited, { id: 'pr-x', name: 'X', initials: 'X', role: 'RN' });
    expect(await reason(() => validateRow('practitioner', inherited))).toBe('invalid_payload');
    // The checked row is a fresh copy with only its own known fields.
    const copy = validateRow('practitioner', staff);
    expect(copy).toEqual(staff);
    expect(copy).not.toBe(staff);
  });

  it('a "__proto__" key anywhere in a file or payload is refused, and nothing gets polluted', async () => {
    const outer = JSON.parse(V.package.file) as Record<string, unknown>;
    const text = JSON.stringify(outer).replace('{', '{"__proto__":{"polluted":1},');
    expect(await reason(() => parseFile(text))).toBe('malformed');
    const entry = { id: 'e-1', type: 'vital_sign', patient_id: 'pt-vector01', encounter_id: 'enc-vector01', care_time: '2026-11-30T13:10:00.000Z', entry_time: '2026-11-30T13:11:00.000Z', counter: 1, device_id: H.source_device_id, performer_id: 'pr-park', raw_input_kind: 'typed', raw_input_ref: 'typed:e-1', status: 'confirmed', ai_proposal: { a: 1 } };
    const payload = { ...P, records: { ...P.records, entry: [entry], vital_sign: [{ id: 'v-1', entry_id: 'e-1', heart_rate: 80 }] } } as unknown as TransferPayload;
    const sealed = await sealDataFile(fromB64u(V.pair_key), H, payload);
    expect(await reason(openDataFile(sealed, { ...asAndroid, trustedPairKey: trusted(fromB64u(V.pair_key)) }))).toBe('ok');
    // The same file with a nested "__proto__" inside ai_proposal: refused after decryption.
    const bad = JSON.stringify(payload).replace('"ai_proposal":{"a":1}', '"ai_proposal":{"__proto__":{"polluted":1}}');
    expect(bad).toContain('__proto__');
    const badSealed = await sealDataFile(fromB64u(V.pair_key), H, JSON.parse(bad) as TransferPayload);
    expect(await reason(openDataFile(badSealed, { ...asAndroid, trustedPairKey: trusted(fromB64u(V.pair_key)) }))).toBe('invalid_payload');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('files over 20 MB are refused before parsing (the phone reads at most 20 MB)', async () => {
    expect(MAX_FILE_BYTES).toBe(20 * 1024 * 1024);
    expect(await reason(() => parseFile(' '.repeat(MAX_FILE_BYTES + 1)))).toBe('too_large');
  });

  it('content comparison: a top-level field absent equals null; nested values are compared as they are', () => {
    const base = { id: 'v-1', entry_id: 'e-1', heart_rate: 80 };
    expect(JSON.stringify(rowContent('vital_sign', base))).toBe(JSON.stringify(rowContent('vital_sign', { ...base, spo2: null, raw_text: null })));
    const e = (confirmed: unknown) => rowContent('entry', { id: 'e-1', confirmed } as Record<string, unknown>);
    expect(JSON.stringify(e({ heart_rate: 80 }))).not.toBe(JSON.stringify(e({ heart_rate: 80, spo2: null }))); // nested null is a value
    expect(JSON.stringify(e(undefined))).toBe(JSON.stringify(e(null)));
    expect(rowContent('entry', { id: 'e-1', confirmed: { a: 1 }, extra: 'x' } as Record<string, unknown>)).not.toHaveProperty('extra');
  });
});
