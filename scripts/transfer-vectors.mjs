// Writes fixtures/transfer/v1-vectors.json: fixed, fictional test vectors for the ClinBridge transfer protocol v1.
// Both the desktop (Vitest) and the Android app (flutter test) check their own code against these bytes.
// TEST KEYS ONLY. They are derived from public strings and protect nothing. Run: node scripts/transfer-vectors.mjs
import { createECDH, createHash, createCipheriv, hkdfSync } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';

const b64u = (b) => Buffer.from(b).toString('base64url');
const sha = (s) => createHash('sha256').update(s).digest();
const P256_N = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');

function testKey(label) {
  const d = BigInt('0x' + sha(`clinbridge-transfer test key ${label}`).toString('hex')) % (P256_N - 1n) + 1n;
  const priv = Buffer.from(d.toString(16).padStart(64, '0'), 'hex');
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(priv);
  return { priv, pub: ecdh.getPublicKey(), ecdh };
}

const DESKTOP = 'dev-desktop-test';
const ANDROID = 'dev-android-test';
const OTHER = 'dev-other-test';
const PAIRING_ID = '6f1c2a54-9d3e-4b7a-8c21-5e0f9a7b3d10';
const DATASET = 'practice';
const a = testKey('desktop');
const b = testKey('android');
const c = testKey('other');

const [lo, hi] = [DESKTOP, ANDROID].sort();
const pubOf = { [DESKTOP]: a.pub, [ANDROID]: b.pub };
const z = a.ecdh.computeSecret(b.pub); // 32-byte x coordinate
const zCheck = b.ecdh.computeSecret(a.pub);
if (!z.equals(zCheck)) throw new Error('ECDH mismatch');
const pairInfo = `clinbridge-transfer/v1/pair|${DATASET}|${lo}|${hi}`;
const pairKey = Buffer.from(hkdfSync('sha256', z, Buffer.from(PAIRING_ID, 'utf8'), Buffer.from(pairInfo, 'utf8'), 32));
const sasInput = Buffer.concat([Buffer.from('clinbridge-transfer/v1/sas', 'utf8'), Buffer.from([0]), pubOf[lo], pubOf[hi], Buffer.from(PAIRING_ID, 'utf8')]);
const sasNum = sha(sasInput).readUInt32BE(0) % 1_000_000;
const sas = String(sasNum).padStart(6, '0');

// A wrong pair key (DESKTOP paired with OTHER) for the "wrong key" case.
const zOther = a.ecdh.computeSecret(c.pub);
const [lo2, hi2] = [DESKTOP, OTHER].sort();
const otherPairKey = Buffer.from(hkdfSync('sha256', zOther, Buffer.from(PAIRING_ID, 'utf8'), Buffer.from(`clinbridge-transfer/v1/pair|${DATASET}|${lo2}|${hi2}`, 'utf8'), 32));

function seal(pk, headerObj, payloadObj, salt, iv) {
  const header = Buffer.from(JSON.stringify(headerObj), 'utf8');
  const key = Buffer.from(hkdfSync('sha256', pk, salt, Buffer.from('clinbridge-transfer/v1/data', 'utf8'), 32));
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(header);
  const ct = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(payloadObj), 'utf8')), cipher.final(), cipher.getAuthTag()]);
  const file = JSON.stringify({ format: 'clinbridge-transfer', v: 1, header: b64u(header), salt: b64u(salt), iv: b64u(iv), ct: b64u(ct) });
  return { file, packageKey: key };
}

const salt = sha('vector salt'); // 32 bytes
const iv = sha('vector iv').subarray(0, 12);
const header = {
  protocol: 1, kind: 'data', package_id: '0b9d7e7c-3f4a-4c1e-9f62-1a2b3c4d5e6f', pairing_id: PAIRING_ID,
  source_device_id: DESKTOP, source_label: 'Test desk laptop', source_platform: 'desktop',
  recipient_device_id: ANDROID, dataset: DATASET, unit: '4 West', created_at: '2026-11-30T14:05:00.000Z', seq: 1,
};
const payload = {
  protocol: 1, package_id: header.package_id,
  records: {
    patient: [{ id: 'pt-vector01', mrn: 'TMP-VEC1', family_name: 'Vector', given_name: 'Testa', birth_date: '1980-01-02', sex: 'female', origin: 'admission_registered', identifier_kind: 'local_temporary', identity_status: 'pending_verification', allergy_status: 'none_known' }],
    encounter: [{ id: 'enc-vector01', patient_id: 'pt-vector01', visit_number: 'V-VEC1', unit: '4 West', bed: '12', admit_time: '2026-11-30T13:00:00.000Z', status: 'active', admit_reason: 'Test vector' }],
    allergy: [], practitioner: [], entry: [], vital_sign: [],
  },
  downtime: null, reconciliations: [], unsupported: {},
};
const good = seal(pairKey, header, payload, salt, iv);
const goodObj = JSON.parse(good.file);

const flip = (s) => { const buf = Buffer.from(s, 'base64url'); buf[buf.length - 20] ^= 0x01; return b64u(buf); };
const negative = {
  tampered_ciphertext: JSON.stringify({ ...goodObj, ct: flip(goodObj.ct) }),
  tampered_header: JSON.stringify({ ...goodObj, header: b64u(Buffer.from(JSON.stringify({ ...header, unit: '4 East' }), 'utf8')) }),
  truncated: good.file.slice(0, Math.floor(good.file.length / 2)),
  wrong_key: seal(otherPairKey, header, payload, salt, iv).file,
  unsupported_protocol: seal(pairKey, { ...header, protocol: 2 }, payload, salt, iv).file,
  wrong_recipient: seal(pairKey, { ...header, recipient_device_id: OTHER }, payload, salt, iv).file,
  wrong_dataset: seal(pairKey, { ...header, dataset: 'live' }, payload, salt, iv).file,
  wrong_unit: seal(pairKey, { ...header, unit: '9 North' }, payload, salt, iv).file,
  malformed_json: '{"format":"clinbridge-transfer","v":1,"header":',
};

const out = {
  note: 'Fictional TEST vectors for ClinBridge transfer protocol v1. Keys are derived from public strings and protect nothing. Generated by scripts/transfer-vectors.mjs.',
  dataset: DATASET,
  devices: {
    desktop: { id: DESKTOP, private_key: b64u(a.priv), public_key: b64u(a.pub) },
    android: { id: ANDROID, private_key: b64u(b.priv), public_key: b64u(b.pub) },
    other: { id: OTHER, private_key: b64u(c.priv), public_key: b64u(c.pub) },
  },
  pairing_id: PAIRING_ID,
  ecdh_shared: b64u(z),
  pair_info: pairInfo,
  pair_key: b64u(pairKey),
  sas,
  package: { salt: b64u(salt), iv: b64u(iv), package_key: b64u(good.packageKey), header, payload, file: good.file },
  negative,
};
mkdirSync('fixtures/transfer', { recursive: true });
writeFileSync('fixtures/transfer/v1-vectors.json', JSON.stringify(out, null, 2) + '\n');
console.log('wrote fixtures/transfer/v1-vectors.json; sas', sas);
