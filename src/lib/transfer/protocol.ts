/**
 * ClinBridge transfer protocol v1 (docs/TRANSFER_PROTOCOL.md): file format, header and payload validation, seal and
 * open. Manual encrypted file transfer only; nothing here touches a network or a database. Transport-independent:
 * the same files could be carried by any transport later.
 *
 * Validation is strict: exact field sets, types, enumerations, sizes. Any failure refuses the WHOLE file with a short
 * reason (TransferRefused) before anything is changed. Never log a file, a payload or a key.
 */
import {
  aesGcmOpen, aesGcmSeal, b64u, checkPublicKey, derivePackageKey, fromB64u, fromUtf8, OpenError, randomBytes, utf8,
} from './crypto';

export const PROTOCOL = 1;
export const FILE_FORMAT = 'clinbridge-transfer';
export const FILE_EXTENSION = '.cbx';
/** Largest file written or read (both apps): 20 MB. The phone reads at most this much. */
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_HEADER_BYTES = 4096;
export const MAX_ROWS = 50_000;
const MAX_STRING = 8000;
const MAX_ID = 128;
const MAX_LABEL = 120;

export type TransferKind = 'pair_request' | 'pair_reply' | 'data';
export type Platform = 'desktop' | 'android';
export type TransferDataset = 'practice' | 'live';

export interface TransferHeader {
  protocol: 1;
  kind: TransferKind;
  package_id: string;
  pairing_id: string;
  source_device_id: string;
  source_label: string;
  source_platform: Platform;
  recipient_device_id: string | null;
  dataset: TransferDataset;
  unit: string;
  created_at: string;
  seq?: number;
  public_key?: string;
}

export const RECORD_KINDS = ['patient', 'encounter', 'allergy', 'practitioner', 'entry', 'vital_sign'] as const;
export type RecordKind = (typeof RECORD_KINDS)[number];
export type Row = Record<string, unknown>;

export interface DowntimeState {
  incident_id: string;
  phase: 'down' | 'online' | 'ended';
  revision: 1 | 2 | 3;
  declared_at: string;
  declared_by: string;
  network_cleared_at: string | null;
  cleared_by: string | null;
  ended_at: string | null;
  changed_at: string;
  changed_by: string;
}

export interface Reconciliation {
  patient_id: string;
  identity_status: 'not_required' | 'pending_verification' | 'under_review' | 'reconciled';
  mrn: string;
  identifier_kind: 'hospital_mrn' | 'local_temporary';
  reviewed_by: string;
  reviewed_at: string;
}

export interface TransferPayload {
  protocol: 1;
  package_id: string;
  records: Record<RecordKind, Row[]>;
  downtime: DowntimeState | null;
  reconciliations: Reconciliation[];
  unsupported: Record<string, number>;
}

/* ------------------------------ Refusals ------------------------------ */

export type RefuseReason =
  | 'too_large' | 'malformed' | 'not_transfer_file' | 'protocol' | 'wrong_kind' | 'wrong_recipient' | 'wrong_dataset'
  | 'wrong_unit' | 'untrusted_peer' | 'decrypt' | 'invalid_payload' | 'downtime_from_phone' | 'already_imported';

const REFUSE_TEXT: Record<RefuseReason, string> = {
  too_large: 'This file is too large to be a ClinBridge transfer file (more than 20 MB).',
  malformed: 'This file is damaged or incomplete.',
  not_transfer_file: 'This is not a ClinBridge transfer file.',
  protocol: 'This file was made by a newer or older ClinBridge version.',
  wrong_kind: 'This is not the kind of file expected here.',
  wrong_recipient: 'This file was made for another device.',
  wrong_dataset: 'This file belongs to another dataset (Practice or Real records).',
  wrong_unit: 'This file belongs to another unit.',
  untrusted_peer: 'This file comes from a device that is not paired with this one.',
  decrypt: 'This file could not be opened. It was changed, damaged, or made with another pairing.',
  invalid_payload: 'This file contains records ClinBridge cannot accept.',
  downtime_from_phone: 'A phone file cannot carry a downtime state. Only the desktop administrator declares or clears downtime.',
  already_imported: 'This file was already imported.',
};

export class TransferRefused extends Error {
  constructor(public readonly reason: RefuseReason, detail?: string) {
    super(detail ? `${REFUSE_TEXT[reason]} ${detail}` : REFUSE_TEXT[reason]);
    this.name = 'TransferRefused';
  }
}

const refuse = (reason: RefuseReason, detail?: string): never => { throw new TransferRefused(reason, detail); };

/* ------------------------------ Small checks ------------------------------ */

const isObj = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/**
 * JSON.parse that refuses a "__proto__" key at any depth, so no parsed object can carry one into a later copy or
 * assignment that would change a prototype. Other names ("constructor", "toString") stay plain own keys and are
 * rejected by the field checks (own-property checks only).
 */
export function parseJsonSafe(text: string, reason: RefuseReason = 'malformed'): unknown {
  try {
    return JSON.parse(text, (k, v: unknown) => { if (k === '__proto__') throw new TransferRefused(reason, 'It contains a forbidden field name.'); return v; });
  } catch (e) {
    if (e instanceof TransferRefused) throw e;
    return refuse(reason);
  }
}
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const isIso = (v: unknown) => typeof v === 'string' && v.length <= 40 && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v) && !Number.isNaN(Date.parse(v));
const isDate = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const str = (v: unknown, max = MAX_STRING) => typeof v === 'string' && v.length <= max;
const nonEmpty = (v: unknown, max: number) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const exactKeys = (o: Row, required: readonly string[], optional: readonly string[] = []) => {
  const allowed = new Set([...required, ...optional]);
  return required.every((k) => has(o, k)) && Object.keys(o).every((k) => allowed.has(k));
};

/* ------------------------------ Header ------------------------------ */

const HEADER_COMMON = ['protocol', 'kind', 'package_id', 'pairing_id', 'source_device_id', 'source_label', 'source_platform', 'recipient_device_id', 'dataset', 'unit', 'created_at'] as const;

/** Header checks that need no local state. The protocol number is checked first, so a newer file says so. */
export function validateHeader(h: unknown): TransferHeader {
  if (!isObj(h)) return refuse('malformed');
  if (!has(h, 'protocol')) return refuse('malformed');
  if (h.protocol !== PROTOCOL) return refuse('protocol');
  if (!['pair_request', 'pair_reply', 'data'].includes(h.kind as string)) return refuse('wrong_kind');
  const kind = h.kind as TransferKind;
  const extra = kind === 'data' ? ['seq'] : ['public_key'];
  if (!exactKeys(h, [...HEADER_COMMON, ...extra])) return refuse('malformed', 'Unexpected or missing header fields.');
  const ok =
    typeof h.package_id === 'string' && UUID_V4.test(h.package_id)
    && typeof h.pairing_id === 'string' && UUID_V4.test(h.pairing_id)
    && nonEmpty(h.source_device_id, MAX_ID) && nonEmpty(h.source_label, MAX_LABEL)
    && (h.source_platform === 'desktop' || h.source_platform === 'android')
    && (kind === 'pair_request' ? h.recipient_device_id === null : nonEmpty(h.recipient_device_id, MAX_ID))
    && (h.dataset === 'practice' || h.dataset === 'live')
    && nonEmpty(h.unit, MAX_LABEL) && isIso(h.created_at);
  if (!ok) return refuse('malformed', 'A header field is not valid.');
  if (kind === 'data') {
    if (!Number.isInteger(h.seq) || (h.seq as number) < 1 || (h.seq as number) > 2_147_483_647) return refuse('malformed', 'Bad sequence number.');
  } else {
    try { checkPublicKey(fromB64u(h.public_key as string)); } catch { return refuse('malformed', 'Bad public key.'); }
  }
  return h as unknown as TransferHeader;
}

/** Checks against the importing device, in the order of the spec (kind, recipient, dataset, unit). */
export interface Importer { deviceId: string; dataset: TransferDataset; unit: string }

export function checkHeaderFor(h: TransferHeader, kind: TransferKind, me: Importer): void {
  if (h.kind !== kind) refuse('wrong_kind');
  if (kind !== 'pair_request' && h.recipient_device_id !== me.deviceId) refuse('wrong_recipient');
  if (h.source_device_id === me.deviceId) refuse('wrong_recipient', 'It was made on this device.');
  if (h.dataset !== me.dataset) refuse('wrong_dataset');
  if (h.unit !== me.unit) refuse('wrong_unit');
}

/* ------------------------------ File envelope ------------------------------ */

export interface ParsedFile {
  header: TransferHeader;
  headerBytes: Uint8Array;
  salt?: Uint8Array;
  iv?: Uint8Array;
  ct?: Uint8Array;
}

/** Parse the outer JSON and the header (format, v, protocol, header fields). No local state, no decryption. */
export function parseFile(text: string): ParsedFile {
  if (typeof text !== 'string') return refuse('malformed');
  if (text.length > MAX_FILE_BYTES) return refuse('too_large');
  const o = parseJsonSafe(text);
  if (!isObj(o)) return refuse('not_transfer_file');
  if (o.format !== FILE_FORMAT) return refuse('not_transfer_file');
  if (o.v !== 1) return refuse('protocol');
  if (typeof o.header !== 'string') return refuse('malformed');
  let headerBytes: Uint8Array;
  let header: unknown;
  try {
    headerBytes = fromB64u(o.header);
    if (headerBytes.length > MAX_HEADER_BYTES) return refuse('malformed', 'The header is too large.');
    header = parseJsonSafe(fromUtf8(headerBytes));
  } catch (e) {
    if (e instanceof TransferRefused) throw e;
    return refuse('malformed');
  }
  const h = validateHeader(header);
  if (h.kind !== 'data') {
    if (!exactKeys(o, ['format', 'v', 'header'])) return refuse('malformed');
    return { header: h, headerBytes };
  }
  if (!exactKeys(o, ['format', 'v', 'header', 'salt', 'iv', 'ct'])) return refuse('malformed');
  try {
    const salt = fromB64u(o.salt as string), iv = fromB64u(o.iv as string), ct = fromB64u(o.ct as string);
    if (salt.length !== 32 || iv.length !== 12 || ct.length < 16) return refuse('malformed');
    return { header: h, headerBytes, salt, iv, ct };
  } catch (e) {
    if (e instanceof TransferRefused) throw e;
    return refuse('malformed');
  }
}

/* ------------------------------ Rows ------------------------------ */

type F = 'id' | 'str' | 'str?' | 'num?' | 'int' | 'bool' | 'obj?' | 'arr?' | 'iso' | 'iso?' | 'date' | readonly string[] | { opt: readonly string[] };

const ROLE = ['RN', 'LPN', 'admin', 'admission'] as const;
const IDENTITY = ['not_required', 'pending_verification', 'under_review', 'reconciled'] as const;

/** Shared schema fields per record kind (src/db/schema.ts = Android lib/data/schema.dart). `?` = may be absent or null. */
export const ROW_FIELDS: Record<RecordKind, Record<string, F>> = {
  patient: {
    id: 'id', mrn: 'str', family_name: 'str', given_name: 'str', birth_date: 'date', sex: ['male', 'female', 'other', 'unknown'],
    wristband_barcode: 'str?', origin: { opt: ['hospital_list', 'practice_seed', 'admission_registered', 'nurse_provisional'] },
    identifier_kind: { opt: ['hospital_mrn', 'local_temporary'] }, identity_status: { opt: IDENTITY },
    allergy_status: { opt: ['documented', 'none_known', 'unknown', 'not_assessed'] },
  },
  encounter: {
    id: 'id', patient_id: 'id', visit_number: 'str', unit: 'str', bed: 'str?', admit_time: 'iso', attending: 'str?', code_status: 'str?',
    diet: 'str?', isolation: 'str?', height_cm: 'num?', weight_kg: 'num?', status: { opt: ['active', 'discharged'] }, admission_type: 'str?',
    admit_reason: 'str?', room: 'str?', responsible_nurse_id: 'str?', location_history: 'arr?', discharge_time: 'iso?',
    discharge_destination: 'str?', discharge_reason: 'str?',
  },
  allergy: { id: 'id', patient_id: 'id', substance: 'str', reaction: 'str?', severity: { opt: ['mild', 'moderate', 'severe'] }, status: ['active', 'inactive', 'resolved'] },
  // Never pin_hash: a practitioner row carries only these five fields.
  practitioner: { id: 'id', name: 'str', initials: 'str', role: ROLE, active: 'bool' },
  entry: {
    id: 'id', type: ['vital_sign'], patient_id: 'id', encounter_id: 'id', care_time: 'iso', entry_time: 'iso', scheduled_time: 'iso?', counter: 'int',
    device_id: 'id', performer_id: 'id', enterer_id: 'str?', raw_input_kind: ['typed', 'photo'], raw_input_ref: 'str', ai_proposal: 'obj?',
    inference_source: { opt: ['on_device', 'in_cloud'] }, confirmed: 'obj?', confirmed_by: 'str?', confirmed_at: 'iso?',
    status: ['confirmed', 'corrected', 'entered-in-error'], supersedes_id: 'str?', photo_check: 'obj?', change_reason: 'str?',
  },
  vital_sign: {
    id: 'id', entry_id: 'id', temp_c: 'num?', heart_rate: 'num?', resp_rate: 'num?', bp_systolic: 'num?', bp_diastolic: 'num?', spo2: 'num?',
    o2_device: 'str?', o2_flow_lpm: 'num?', pain_0_10: 'num?', glucose_mgdl: 'num?', consciousness: 'str?', weight_kg: 'num?', raw_text: 'str?',
  },
};

function fieldOk(t: F, v: unknown): boolean {
  if (Array.isArray(t)) return t.includes(v as string);
  if (typeof t === 'object') return v === undefined || v === null || (t as { opt: readonly string[] }).opt.includes(v as string);
  switch (t) {
    case 'id': return nonEmpty(v, MAX_ID);
    case 'str': return str(v);
    case 'str?': return v == null || str(v);
    case 'num?': return v == null || (typeof v === 'number' && Number.isFinite(v));
    case 'int': return Number.isInteger(v) && (v as number) >= 0;
    case 'bool': return typeof v === 'boolean';
    case 'obj?': return v == null || (isObj(v) && JSON.stringify(v).length <= MAX_STRING * 4);
    case 'arr?': return v == null || (Array.isArray(v) && v.length <= 200 && v.every(isObj));
    case 'iso': return isIso(v);
    case 'iso?': return v == null || isIso(v);
    case 'date': return isDate(v);
  }
}

const optional = (t: F) => typeof t === 'string' ? t.endsWith('?') : !Array.isArray(t);

const FIELD_NAMES = Object.fromEntries(RECORD_KINDS.map((k) => [k, new Set(Object.keys(ROW_FIELDS[k]))])) as Record<RecordKind, Set<string>>;

/**
 * Check one incoming row and return a fresh copy holding only its own, known fields. Own-property checks only: a
 * name inherited from Object.prototype ("constructor", "toString", "__proto__") is an unknown field.
 */
export function validateRow(kind: RecordKind, row: unknown): Row {
  if (!isObj(row)) return refuse('invalid_payload', `A ${kind} row is not an object.`);
  const names = FIELD_NAMES[kind];
  for (const k of Object.keys(row)) {
    if (!names.has(k)) return refuse('invalid_payload', k === 'pin_hash' ? 'A staff row carries a PIN hash.' : `Unknown field "${k}" in a ${kind} row.`);
  }
  const out: Row = {};
  for (const [k, t] of Object.entries(ROW_FIELDS[kind])) {
    const present = has(row, k);
    if (!present && !optional(t)) return refuse('invalid_payload', `A ${kind} row has no "${k}".`);
    const v = present ? row[k] : undefined;
    if (!fieldOk(t, v)) return refuse('invalid_payload', `Field "${k}" of a ${kind} row is not valid.`);
    if (present) out[k] = v;
  }
  return out;
}

/** A nested value as it travels in a file (JSON): keys with undefined dropped, nothing else changed. */
const asSent = (v: unknown): unknown => (v !== null && typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v);

/**
 * Content of a row for comparison: the shared schema fields only. A top-level field that is absent counts as null;
 * nested values (objects, lists) are compared as they are, nulls included (same rule as the Android reader).
 */
export function rowContent(kind: RecordKind, row: Row): Row {
  const out: Row = {};
  for (const k of FIELD_NAMES[kind]) out[k] = has(row, k) && row[k] != null ? asSent(row[k]) : null;
  return out;
}

/* ------------------------------ Payload ------------------------------ */

const DOWNTIME_KEYS = ['incident_id', 'phase', 'revision', 'declared_at', 'declared_by', 'network_cleared_at', 'cleared_by', 'ended_at', 'changed_at', 'changed_by'] as const;
const RECON_KEYS = ['patient_id', 'identity_status', 'mrn', 'identifier_kind', 'reviewed_by', 'reviewed_at'] as const;

export function validateDowntime(d: unknown): DowntimeState {
  if (!isObj(d) || !exactKeys(d, DOWNTIME_KEYS)) return refuse('invalid_payload', 'The downtime state is not valid.');
  const phaseFor = { 1: 'down', 2: 'online', 3: 'ended' } as const;
  const ok = nonEmpty(d.incident_id, MAX_ID) && [1, 2, 3].includes(d.revision as number) && d.phase === phaseFor[d.revision as 1 | 2 | 3]
    && isIso(d.declared_at) && nonEmpty(d.declared_by, MAX_ID) && isIso(d.changed_at) && nonEmpty(d.changed_by, MAX_ID)
    && (d.network_cleared_at === null || isIso(d.network_cleared_at)) && (d.cleared_by === null || nonEmpty(d.cleared_by, MAX_ID))
    && (d.ended_at === null || isIso(d.ended_at))
    && (d.revision === 1 ? d.network_cleared_at === null && d.ended_at === null : true)
    && (d.revision === 2 ? d.network_cleared_at !== null && d.ended_at === null : true)
    && (d.revision === 3 ? d.ended_at !== null : true);
  if (!ok) return refuse('invalid_payload', 'The downtime state is not valid.');
  return d as unknown as DowntimeState;
}

function validateReconciliation(r: unknown): Reconciliation {
  const ok = isObj(r) && exactKeys(r, RECON_KEYS) && nonEmpty(r.patient_id, MAX_ID) && IDENTITY.includes(r.identity_status as never)
    && str(r.mrn, MAX_ID) && (r.identifier_kind === 'hospital_mrn' || r.identifier_kind === 'local_temporary')
    && nonEmpty(r.reviewed_by, MAX_ID) && isIso(r.reviewed_at);
  if (!ok) return refuse('invalid_payload', 'An identity review result is not valid.');
  return r as unknown as Reconciliation;
}

/** Payload checks (after decryption). Source-platform rules: a phone never sends a downtime state or identity reviews. */
export function validatePayload(p: unknown, header: TransferHeader): TransferPayload {
  if (!isObj(p) || !exactKeys(p, ['protocol', 'package_id', 'records', 'downtime', 'reconciliations', 'unsupported'])) return refuse('invalid_payload');
  if (p.protocol !== PROTOCOL) return refuse('protocol');
  if (p.package_id !== header.package_id) return refuse('invalid_payload', 'The package id does not match the header.');
  if (!isObj(p.records) || !exactKeys(p.records, RECORD_KINDS)) return refuse('invalid_payload', 'Unknown or missing record kinds.');
  const records = p.records as Record<string, unknown>;
  let total = 0;
  for (const k of RECORD_KINDS) {
    if (!Array.isArray(records[k])) return refuse('invalid_payload', `"${k}" is not a list.`);
    total += (records[k] as unknown[]).length;
    const seen = new Set<string>();
    records[k] = (records[k] as unknown[]).map((row) => validateRow(k, row));
    for (const r of records[k] as Row[]) {
      if (seen.has(r.id as string)) return refuse('invalid_payload', `A ${k} id appears twice.`);
      seen.add(r.id as string);
    }
  }
  if (total > MAX_ROWS) return refuse('too_large');
  const entries = records.entry as Row[], vitals = records.vital_sign as Row[];
  const entryIds = new Set(entries.map((e) => e.id));
  const childOf = new Map<unknown, number>();
  for (const v of vitals) {
    if (!entryIds.has(v.entry_id)) return refuse('invalid_payload', 'A vital sign row has no record.');
    childOf.set(v.entry_id, (childOf.get(v.entry_id) ?? 0) + 1);
  }
  for (const e of entries) {
    if (childOf.get(e.id) !== 1) return refuse('invalid_payload', 'A record has no vital sign row, or more than one.');
    if (e.device_id !== header.source_device_id) return refuse('invalid_payload', 'A record was not made on the device that wrote the file.');
  }
  if (p.downtime !== null) {
    if (header.source_platform !== 'desktop') return refuse('downtime_from_phone');
    validateDowntime(p.downtime);
  }
  if (!Array.isArray(p.reconciliations)) return refuse('invalid_payload');
  if (header.source_platform !== 'desktop' && p.reconciliations.length) return refuse('invalid_payload', 'A phone file cannot carry identity review results.');
  p.reconciliations.forEach(validateReconciliation);
  if (!isObj(p.unsupported) || !Object.entries(p.unsupported).every(([k, v]) => /^[a-z_]{1,40}$/.test(k) && Number.isInteger(v) && (v as number) >= 0)) {
    return refuse('invalid_payload', 'The list of records not included is not valid.');
  }
  return p as unknown as TransferPayload;
}

/* ------------------------------ Seal and open ------------------------------ */

export const headerBytesOf = (h: TransferHeader) => utf8(JSON.stringify(h));

/** Seal a data file. `salt`/`iv` only for test vectors; normally fresh random values per file. */
export async function sealDataFile(pairKey: Uint8Array, header: TransferHeader, payload: TransferPayload, fixed?: { salt: Uint8Array; iv: Uint8Array }): Promise<string> {
  if (header.kind !== 'data') throw new Error('Only data files are sealed.');
  const headerBytes = headerBytesOf(header);
  const salt = fixed?.salt ?? randomBytes(32);
  const iv = fixed?.iv ?? randomBytes(12);
  const key = await derivePackageKey(pairKey, salt);
  const ct = await aesGcmSeal(key, iv, utf8(JSON.stringify(payload)), headerBytes);
  return JSON.stringify({ format: FILE_FORMAT, v: 1, header: b64u(headerBytes), salt: b64u(salt), iv: b64u(iv), ct: b64u(ct) });
}

export function buildPairFile(header: TransferHeader): string {
  if (header.kind === 'data') throw new Error('Not a pairing file.');
  return JSON.stringify({ format: FILE_FORMAT, v: 1, header: b64u(headerBytesOf(header)) });
}

/** Decrypt a parsed data file with a pair key. Throws TransferRefused('decrypt') if anything does not belong together. */
export async function openPayload(parsed: ParsedFile, pairKey: Uint8Array): Promise<TransferPayload> {
  if (!parsed.salt || !parsed.iv || !parsed.ct) return refuse('malformed');
  let plain: Uint8Array;
  try {
    const key = await derivePackageKey(pairKey, parsed.salt);
    plain = await aesGcmOpen(key, parsed.iv, parsed.ct, parsed.headerBytes);
  } catch (e) {
    if (e instanceof OpenError || e instanceof Error) return refuse('decrypt');
    throw e;
  }
  let text: string;
  try { text = fromUtf8(plain); } catch { return refuse('invalid_payload'); }
  return validatePayload(parseJsonSafe(text, 'invalid_payload'), parsed.header);
}

export interface OpenContext extends Importer {
  /** The pair key of the TRUSTED peer with this device id and pairing id, or null. */
  trustedPairKey: (sourceDeviceId: string, pairingId: string) => Promise<Uint8Array | null> | Uint8Array | null;
}

/** The whole order of section 5 up to the summary: parse, protocol, kind/recipient/dataset/unit, trusted peer, decrypt, validate. */
export async function openDataFile(text: string, ctx: OpenContext): Promise<{ header: TransferHeader; payload: TransferPayload }> {
  const parsed = parseFile(text);
  checkHeaderFor(parsed.header, 'data', ctx);
  const key = await ctx.trustedPairKey(parsed.header.source_device_id, parsed.header.pairing_id);
  if (!key) return refuse('untrusted_peer');
  return { header: parsed.header, payload: await openPayload(parsed, key) };
}

/** Read a pairing file (request or reply) for this device. */
export function readPairFile(text: string, kind: 'pair_request' | 'pair_reply', me: Importer): TransferHeader & { public_key: string } {
  const parsed = parseFile(text);
  checkHeaderFor(parsed.header, kind, me);
  return parsed.header as TransferHeader & { public_key: string };
}

/* ------------------------------ Names and times ------------------------------ */

/** `clinbridge-<yyyyMMdd-HHmm>-<first 8 chars of package_id>.cbx`, UTC. No patient or staff data. */
export function transferFileName(createdAtIso: string, packageId: string): string {
  const d = new Date(createdAtIso).toISOString();
  return `clinbridge-${d.slice(0, 4)}${d.slice(5, 7)}${d.slice(8, 10)}-${d.slice(11, 13)}${d.slice(14, 16)}-${packageId.slice(0, 8)}${FILE_EXTENSION}`;
}

/** ISO 8601 UTC with milliseconds, from any ISO string or epoch ms. */
export const utcIso = (t: string | number) => new Date(t).toISOString();

export const newPackageId = () => crypto.randomUUID();
