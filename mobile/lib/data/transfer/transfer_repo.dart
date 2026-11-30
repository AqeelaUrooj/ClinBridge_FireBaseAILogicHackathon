import 'dart:convert';

import 'package:flutter/foundation.dart';

import '../../core/clock.dart';
import '../../core/util.dart';
import '../ctx.dart';
import '../schema.dart';
import '../store.dart';
import 'crypto.dart';
import 'protocol.dart';

/// Manual encrypted file transfer between this phone and a paired desktop (docs/TRANSFER_PROTOCOL.md).
/// It is not live and not automatic: a person saves a file on one device and imports it on the other.
///
/// Roles: pairing and peer removal are admin only (protocol §3). Import and export: an admin or an RN. An RN is the role
/// that registers provisional patients during downtime and may be the second checker (kSecondCheckerRoles), so it may
/// carry its own records to the desktop and bring the desktop's admission data back; an LPN records care but does not
/// move records between devices.

const String kPracticeDataset = 'practice';

/* ------------------------------ Shared schema fields (src/db/schema.ts) ------------------------------ */

const Map<String, List<String>> kSharedFields = {
  'patient': ['id', 'mrn', 'family_name', 'given_name', 'birth_date', 'sex', 'wristband_barcode', 'origin', 'identifier_kind', 'identity_status', 'allergy_status'],
  'encounter': [
    'id', 'patient_id', 'visit_number', 'unit', 'bed', 'admit_time', 'attending', 'code_status', 'diet', 'isolation', 'height_cm', 'weight_kg', 'status',
    'admission_type', 'admit_reason', 'room', 'responsible_nurse_id', 'location_history', 'discharge_time', 'discharge_destination', 'discharge_reason',
  ],
  'allergy': ['id', 'patient_id', 'substance', 'reaction', 'severity', 'status'],
  'practitioner': ['id', 'name', 'initials', 'role', 'active'],
  'entry': [
    'id', 'type', 'patient_id', 'encounter_id', 'care_time', 'entry_time', 'scheduled_time', 'counter', 'device_id', 'performer_id', 'enterer_id',
    'raw_input_kind', 'raw_input_ref', 'ai_proposal', 'inference_source', 'confirmed', 'confirmed_by', 'confirmed_at', 'status', 'supersedes_id', 'photo_check', 'change_reason',
  ],
  'vital_sign': ['id', 'entry_id', 'temp_c', 'heart_rate', 'resp_rate', 'bp_systolic', 'bp_diastolic', 'spo2', 'o2_device', 'o2_flow_lpm', 'pain_0_10', 'glucose_mgdl', 'consciousness', 'weight_kg', 'raw_text'],
};

const List<String> kRecordTables = ['patient', 'encounter', 'allergy', 'practitioner', 'entry', 'vital_sign'];

Object? _dropNulls(Object? v) {
  if (v is Map) return {for (final e in v.entries) if (e.value != null) e.key as String: _dropNulls(e.value)};
  if (v is List) return [for (final x in v) _dropNulls(x)];
  return v;
}

/// Content of a row for "same or different": canonical JSON of the shared schema fields. A missing field and null are the same.
String rowContent(String table, Doc row) => canonicalJson({for (final k in kSharedFields[table]!) if (row[k] != null) k: _dropNulls(row[k])});

/// Only the shared schema fields (what a file carries).
Doc sharedRow(String table, Doc row) => {for (final k in kSharedFields[table]!) if (row.containsKey(k)) k: row[k]};

/* ------------------------------ Who may do what ------------------------------ */

Practitioner transferStaff(Ctx c) {
  final p = c.person();
  if (!p.isAdmin && p.role != 'RN') throw const NotAllowedError('Only an admin or an RN can import or export transfer files.');
  return p;
}

bool canTransfer(Practitioner? p) => p != null && (p.isAdmin || p.role == 'RN');

/* ------------------------------ Peers and pairing (§3) ------------------------------ */

/// Peer statuses: requested (pair_request saved) → pending (reply imported, code shown) → trusted | cancelled; trusted → removed.
extension type Peer(Doc m) {
  String get id => m['id'] as String;
  String get pairingId => m['id'] as String;
  String? get deviceId => m['device_id'] as String?;
  String get label => (m['label'] as String?) ?? 'Desktop';
  String get status => m['status'] as String;
  String? get sas => m['sas'] as String?;
  int get seqOut => (m['seq_out'] as num?)?.toInt() ?? 0;
  int get seqIn => (m['seq_in'] as num?)?.toInt() ?? 0;
  bool get trusted => status == 'trusted';
}

List<Peer> listPeers(Store s) => s.all('m_transfer_peer').map(Peer.new).toList();
Peer? trustedPeer(Store s) => listPeers(s).where((p) => p.trusted).lastOrNull;
Peer? openPairing(Store s) => listPeers(s).where((p) => p.status == 'requested' || p.status == 'pending').lastOrNull;

String _label(Store s, String deviceId) => (s.get('device', deviceId)?['label'] as String?) ?? 'Practice phone';

/// Step 1: the phone saves a pair_request (public key and labels only). Any open pairing is cancelled first.
class PairRequest {
  final String pairingId, fileName, text;
  const PairRequest(this.pairingId, this.fileName, this.text);
}

PairRequest createPairRequest(Ctx c, {required String unit, required DateTime wallUtc}) => c.store.tx(() {
      c.admin();
      final s = c.store;
      for (final p in listPeers(s).where((p) => p.status == 'requested' || p.status == 'pending')) {
        s.put('m_transfer_peer', {...p.m, 'status': 'cancelled', 'own_private_key': null, 'pair_key': null, 'closed_at': c.clock.nowIso()});
      }
      final keys = newKeyPair();
      final pairingId = uuid(), packageId = uuid();
      final header = <String, Object?>{
        'protocol': kTransferProtocol, 'kind': 'pair_request', 'package_id': packageId, 'pairing_id': pairingId, 'source_device_id': c.deviceId,
        'source_label': _label(s, c.deviceId), 'source_platform': 'android', 'recipient_device_id': null, 'dataset': kPracticeDataset, 'unit': unit,
        'created_at': wallUtc.toUtc().toIso8601String(), 'public_key': b64u(keys.publicKey),
      };
      s.insert('m_transfer_peer', {
        'id': pairingId, 'status': 'requested', 'own_public_key': b64u(keys.publicKey), 'own_private_key': b64u(keys.privateKey), 'device_id': null, 'label': null,
        'peer_public_key': null, 'pair_key': null, 'sas': null, 'created_at': c.clock.nowIso(), 'created_by': c.userId, 'seq_out': 0, 'seq_in': 0,
      });
      c.audit('transfer_pair_request', 'transfer/$pairingId', {'pairing_id': pairingId, 'package_id': packageId, 'public_key': header['public_key']});
      return PairRequest(pairingId, transferFileName(packageId, wallUtc), pairingFile(header));
    });

/// Step 3: the phone imports the desktop's pair_reply and shows the same 6-digit code. The private key is deleted here,
/// as soon as the pair key exists. The peer is not trusted until a person confirms that the codes match.
Peer importPairReply(Ctx c, String text, {required String unit}) {
  final f = parseTransferFile(text);
  checkAddressedToMe(f.header, expectKind: 'pair_reply', deviceId: c.deviceId, dataset: kPracticeDataset, unit: unit);
  if (f.header.sourcePlatform != 'desktop') throw TransferRefused(Refusal.wrongKind, 'This phone pairs with a desktop only. Nothing was changed.');
  return c.store.tx(() {
    c.admin();
    final s = c.store;
    final row = s.get('m_transfer_peer', f.header.pairingId);
    if (row == null || Peer(row).status != 'requested') throw TransferRefused(Refusal.untrusted, 'This reply is not for the pairing started on this phone. Nothing was changed.');
    final peerPub = unb64u(f.header.publicKey!), ownPriv = unb64u(row['own_private_key'] as String), ownPub = unb64u(row['own_public_key'] as String);
    final key = pairKey(ecdhShared(ownPriv, peerPub), pairingId: f.header.pairingId, dataset: kPracticeDataset, deviceA: c.deviceId, deviceB: f.header.sourceDeviceId);
    final sas = sasCode(pairingId: f.header.pairingId, deviceA: c.deviceId, pubA: ownPub, deviceB: f.header.sourceDeviceId, pubB: peerPub);
    final updated = {
      ...row, 'status': 'pending', 'device_id': f.header.sourceDeviceId, 'label': f.header.sourceLabel, 'platform': 'desktop', 'peer_public_key': f.header.publicKey,
      'pair_key': b64u(key), 'own_private_key': null, 'sas': sas, 'reply_at': c.clock.nowIso(),
    };
    s.put('m_transfer_peer', updated);
    c.audit('transfer_pair_reply', 'transfer/${f.header.pairingId}', {'peer_device_id': f.header.sourceDeviceId, 'peer_label': f.header.sourceLabel, 'package_id': f.header.packageId});
    return Peer(updated);
  });
}

/// Step 4: "Codes match" trusts the desktop; "Codes differ" cancels. A newly trusted desktop replaces an earlier one.
void confirmPairing(Ctx c, String pairingId, {required bool match}) => c.store.tx(() {
      c.admin();
      final s = c.store;
      final row = s.get('m_transfer_peer', pairingId);
      if (row == null || Peer(row).status != 'pending') throw const AppError('There is no pairing waiting for the code check.');
      final now = c.clock.nowIso();
      if (!match) {
        s.put('m_transfer_peer', {...row, 'status': 'cancelled', 'pair_key': null, 'closed_at': now});
        c.audit('transfer_pair_cancelled', 'transfer/$pairingId', {'reason': 'codes_differ'});
        return;
      }
      for (final p in listPeers(s).where((p) => p.trusted)) {
        s.put('m_transfer_peer', {...p.m, 'status': 'removed', 'pair_key': null, 'closed_at': now});
        c.audit('transfer_peer_removed', 'transfer/${p.id}', {'reason': 'replaced', 'peer_device_id': p.deviceId});
      }
      s.put('m_transfer_peer', {...row, 'status': 'trusted', 'trusted_at': now, 'trusted_by': c.userId});
      c.audit('transfer_pair_trusted', 'transfer/$pairingId', {'peer_device_id': row['device_id'], 'peer_label': row['label'], 'sas_compared': true});
    });

void removePeer(Ctx c, String pairingId) => c.store.tx(() {
      c.admin();
      final row = c.store.get('m_transfer_peer', pairingId);
      if (row == null || !Peer(row).trusted) throw const AppError('This desktop is not paired.');
      c.store.put('m_transfer_peer', {...row, 'status': 'removed', 'pair_key': null, 'closed_at': c.clock.nowIso()});
      c.audit('transfer_peer_removed', 'transfer/$pairingId', {'reason': 'removed_by_admin', 'peer_device_id': row['device_id']});
    });

/// Tests only: a peer that is already trusted, made from known TEST keys (fixtures/transfer/v1-vectors.json).
@visibleForTesting
void debugInstallTrustedPeer(Store s, {required String pairingId, required String ownDeviceId, required List<int> ownPrivateKey, required String peerDeviceId, required List<int> peerPublicKey, String label = 'Test desk laptop'}) {
  final own = keyPairOf(ownPrivateKey);
  final key = pairKey(ecdhShared(ownPrivateKey, peerPublicKey), pairingId: pairingId, dataset: kPracticeDataset, deviceA: ownDeviceId, deviceB: peerDeviceId);
  s.tx(() => s.put('m_transfer_peer', {
        'id': pairingId, 'status': 'trusted', 'own_public_key': b64u(own.publicKey), 'own_private_key': null, 'device_id': peerDeviceId, 'label': label, 'platform': 'desktop',
        'peer_public_key': b64u(peerPublicKey), 'pair_key': b64u(key), 'sas': sasCode(pairingId: pairingId, deviceA: ownDeviceId, pubA: own.publicKey, deviceB: peerDeviceId, pubB: peerPublicKey),
        'created_at': '2026-11-30T00:00:00.000Z', 'created_by': 'test', 'trusted_at': '2026-11-30T00:00:00.000Z', 'trusted_by': 'test', 'seq_out': 0, 'seq_in': 0,
      }));
}

/// Tests only: give this phone a fixed device id (the e2e steps use dev-android-test).
@visibleForTesting
void debugSetDeviceId(Store s, String id) => s.tx(() {
      final old = s.meta('device_id');
      final row = old == null ? null : s.get('device', old);
      s.put('device', {...?row, 'id': id});
      s.setMeta('device_id', id);
    });

/* ------------------------------ Received desktop status (§4 downtime) ------------------------------ */

const Map<String, String> kDesktopPhase = {'down': 'System down', 'online': 'Back online', 'ended': 'Downtime ended'};

/// The last downtime status received from the desktop, with its receive time. Not live: a file brought it.
Doc? receivedStatus(Store s) => s.get('m_transfer_status', 'desktop');

/// "System down · rev 1 · as of 14:05, 30 Nov 2026" (+ "may be outdated" after one hour).
String receivedStatusLine(Doc st, DateTime wallNow) {
  final at = st['received_at'] as String;
  final old = wallNow.toUtc().difference(DateTime.parse(at)).inMinutes > 60;
  return '${kDesktopPhase[st['phase']] ?? st['phase']} · as of ${asOfText(at)}${old ? ' · may be outdated' : ''}';
}

/// A UTC time shown in the Practice time zone: "14:05, 30 Nov".
String asOfText(String iso) {
  final local = PracticeClock.toIso(ms(iso));
  return '${hm(local)}, ${dayLabel(local).replaceFirst(RegExp(r' \d{4}$'), '')}';
}

/* ------------------------------ Import (§5) ------------------------------ */

class ImportOutcome {
  int patientsNew = 0, patientsUpdated = 0, encountersNew = 0, encountersUpdated = 0, allergiesNew = 0, allergiesUpdated = 0;
  int practitionersNew = 0, observationsNew = 0, already = 0, notApplied = 0, reconciled = 0;

  /// none | applied | not_newer | older_file
  String downtime = 'none';
  Doc? downtimeState;
  final List<Doc> items = [];

  int get conflicts => items.where((i) => i['kind'] != 'rejected').length;
  int get rejected => items.where((i) => i['kind'] == 'rejected').length;
  int get imported => patientsNew + patientsUpdated + encountersNew + encountersUpdated + allergiesNew + allergiesUpdated + practitionersNew + observationsNew + reconciled;

  Doc toJson() => {
        'patients_new': patientsNew, 'patients_updated': patientsUpdated, 'encounters_new': encountersNew, 'encounters_updated': encountersUpdated,
        'allergies_new': allergiesNew, 'allergies_updated': allergiesUpdated, 'practitioners_new': practitionersNew, 'observations_new': observationsNew,
        'already': already, 'not_applied': notApplied, 'reconciled': reconciled, 'conflicts': conflicts, 'rejected': rejected, 'downtime': downtime,
      };
}

/// A file that passed every check, ready for the person to press Import. Nothing was written to make it.
class ImportPreview {
  final TransferHeader header;
  final Doc payload;
  final Peer peer;
  final bool older;
  final ImportOutcome plan;
  final Map<String, int> unsupported;
  const ImportPreview(this.header, this.payload, this.peer, this.older, this.plan, this.unsupported);
  int get patients => (payload['records'] as Map)['patient'].length as int;
  int get observations => (payload['records'] as Map)['entry'].length as int;
}

/// Latest time the file carries (admissions, record times, downtime changes). The Practice clock is moved past it on import,
/// so a person never charts before an imported admission. Validated times only (validatePayload ran before).
int latestIncomingTime(ImportPreview p) {
  var max = 0;
  void take(Object? iso) {
    if (iso is! String || iso.isEmpty) return;
    final t = DateTime.tryParse(iso)?.millisecondsSinceEpoch;
    if (t != null && t > max) max = t;
  }

  final r = p.payload['records'] as Map;
  for (final e in r['encounter'] as List) {
    take((e as Map)['admit_time']);
  }
  for (final e in r['entry'] as List) {
    take((e as Map)['care_time']);
    take(e['entry_time']);
  }
  final d = p.payload['downtime'];
  if (d is Map) {
    for (final k in const ['declared_at', 'network_cleared_at', 'ended_at', 'changed_at']) {
      take(d[k]);
    }
  }
  return max;
}

class _Rollback implements Exception {
  final ImportOutcome outcome;
  const _Rollback(this.outcome);
}

/// Every step of §5 up to the summary. Refusals throw [TransferRefused] and change nothing.
ImportPreview inspectImport(Store s, String text, {required String deviceId, required String unit, required String userId, required String nowIso, required String wallIso}) {
  final f = parseTransferFile(text);
  checkAddressedToMe(f.header, expectKind: 'data', deviceId: deviceId, dataset: kPracticeDataset, unit: unit);
  final h = f.header;
  final row = s.get('m_transfer_peer', h.pairingId);
  if (row == null || !Peer(row).trusted || Peer(row).deviceId != h.sourceDeviceId) throw TransferRefused(Refusal.untrusted);
  final peer = Peer(row);
  final payload = openPayload(f, unb64u(row['pair_key'] as String));
  validatePayload(h, payload);
  final done = s.get('m_transfer_log', 'in/${h.packageId}');
  if (done != null) throw TransferRefused(Refusal.alreadyImported, 'Already imported on ${asOfText(done['at'] as String)}. Nothing was changed.');
  if (h.sourcePlatform != 'desktop' && payload['downtime'] != null) throw TransferRefused(Refusal.notAuthority);
  final older = h.seq! <= peer.seqIn;
  // The summary is the real import inside a transaction that is always rolled back: what is shown is what will happen.
  late final ImportOutcome plan;
  try {
    s.tx<void>(() => throw _Rollback(_apply(s, h, payload, older: older, userId: userId, nowIso: nowIso, wallIso: wallIso)));
  } on _Rollback catch (r) {
    plan = r.outcome;
  }
  final unsupported = {for (final e in ((payload['unsupported'] as Map?) ?? const {}).entries) if (e.value is int && (e.value as int) > 0) e.key as String: e.value as int};
  return ImportPreview(h, payload, peer, older, plan, unsupported);
}

/// The person pressed Import: everything in one transaction with one audit row. A failure rolls all of it back.
ImportOutcome applyImport(Ctx c, ImportPreview p, {required String wallIso}) => c.store.tx(() {
      transferStaff(c);
      final s = c.store;
      final h = p.header;
      final row = s.get('m_transfer_peer', h.pairingId);
      if (row == null || !Peer(row).trusted || Peer(row).deviceId != h.sourceDeviceId) throw TransferRefused(Refusal.untrusted);
      final done = s.get('m_transfer_log', 'in/${h.packageId}');
      if (done != null) throw TransferRefused(Refusal.alreadyImported, 'Already imported on ${asOfText(done['at'] as String)}. Nothing was changed.');
      final peer = Peer(row);
      final older = h.seq! <= peer.seqIn;
      final out = _apply(s, h, p.payload, older: older, userId: c.userId, nowIso: c.clock.nowIso(), wallIso: wallIso);
      for (final i in out.items) {
        s.insert('m_transfer_conflict', {
          'id': newId('tc'), 'package_id': h.packageId, 'kind': i['kind'], 'table': i['table'], 'row_id': i['row_id'], 'text': i['text'], 'incoming': i['incoming'],
          'local_id': i['local_id'], 'status': i['kind'] == 'rejected' ? 'listed' : 'open', 'created_at': c.clock.nowIso(),
        });
      }
      s.put('m_transfer_peer', {...row, 'seq_in': older ? peer.seqIn : h.seq, 'last_import_at': wallIso});
      s.insert('m_transfer_log', {
        'id': 'in/${h.packageId}', 'direction': 'in', 'package_id': h.packageId, 'peer_id': h.pairingId, 'peer_device_id': h.sourceDeviceId, 'peer_label': h.sourceLabel,
        'seq': h.seq, 'file_created_at': h.createdAt, 'unit': h.unit, 'at': wallIso, 'practice_at': c.clock.nowIso(), 'by': c.userId, 'older': older, 'counts': out.toJson(),
        'unsupported': p.unsupported,
      });
      c.audit('transfer_import', 'transfer/${h.packageId}', {'peer_device_id': h.sourceDeviceId, 'seq': h.seq, 'older': older, ...out.toJson()});
      return out;
    });

/// Structure of the decrypted payload (§4). A broken structure refuses the whole file; a bad single row is rejected and listed.
void validatePayload(TransferHeader h, Doc p) {
  Never bad() => throw TransferRefused(Refusal.invalidPayload);
  if (p['protocol'] != kTransferProtocol || p['package_id'] != h.packageId) bad();
  final records = p['records'];
  if (records is! Map) bad();
  for (final t in kRecordTables) {
    final list = records[t];
    if (list is! List) bad();
    for (final r in list) {
      if (r is! Map || r['id'] is! String || (r['id'] as String).isEmpty) bad();
    }
  }
  if (p['reconciliations'] != null && p['reconciliations'] is! List) bad();
  for (final r in (p['reconciliations'] as List?) ?? const []) {
    if (r is! Map || r['patient_id'] is! String) bad();
  }
  if (p['unsupported'] != null && p['unsupported'] is! Map) bad();
  final d = p['downtime'];
  if (d != null) {
    if (d is! Map || d['incident_id'] is! String || d['revision'] is! int || !kDesktopPhase.containsKey(d['phase']) || d['declared_at'] is! String) bad();
    if (DateTime.tryParse(d['declared_at'] as String) == null) bad();
  }
}

List<Doc> _list(Doc payload, String t) => [for (final r in ((payload['records'] as Map)[t] as List)) (r as Map).cast<String, Object?>()];

bool _str(Doc r, List<String> keys) => keys.every((k) => r[k] is String && (r[k] as String).isNotEmpty);

bool _active(Doc enc) => (enc['status'] == null || enc['status'] == 'active') && enc['discharge_time'] == null;

String _norm(Object? s) => '${s ?? ''}'.trim().toLowerCase();

ImportOutcome _apply(Store s, TransferHeader h, Doc payload, {required bool older, required String userId, required String nowIso, required String wallIso}) {
  final out = ImportOutcome();
  final pkg = h.packageId;
  void origin(String table, String id, String how) => s.insert('m_transfer_origin', {
        'id': '$pkg/$table/$id', 'table': table, 'row_id': id, 'package_id': pkg, 'source_device_id': h.sourceDeviceId, 'imported_by': userId, 'imported_at': wallIso, 'how': how,
      });
  void change(String table, String id, Doc before, Doc after) => s.insert('m_transfer_change', {
        'id': '$pkg/$table/$id', 'table': table, 'row_id': id, 'package_id': pkg, 'before': before, 'after': after, 'by': userId, 'at': wallIso, 'practice_at': nowIso,
      });
  void item(String kind, String table, String id, String text, {Object? incoming, String? localId}) =>
      out.items.add({'kind': kind, 'table': table, 'row_id': id, 'text': text, 'incoming': incoming, 'local_id': localId});

  /// Desktop is the authority for admission data on the phone: the row is updated and the old values are kept.
  String upsert(String table, Doc row) {
    final id = row['id'] as String;
    final cur = s.get(table, id);
    if (cur == null) {
      s.insert(table, row);
      origin(table, id, 'inserted');
      return 'new';
    }
    if (rowContent(table, cur) == rowContent(table, row)) {
      out.already++;
      return 'same';
    }
    if (older) {
      out.notApplied++;
      return 'older';
    }
    final next = {...cur, ...row};
    s.put(table, next);
    change(table, id, cur, next);
    origin(table, id, 'updated');
    return 'updated';
  }

  // Practitioners: unknown = inactive with an empty PIN hash (shown as author, cannot sign in). Known: unchanged.
  for (final r in _list(payload, 'practitioner')) {
    if (!_str(r, ['name', 'initials', 'role'])) {
      item('rejected', 'practitioner', r['id'] as String, 'Staff row without a name or role');
      continue;
    }
    if (s.get('practitioner', r['id'] as String) != null) {
      out.already++;
      continue;
    }
    s.insert('practitioner', {'id': r['id'], 'name': r['name'], 'initials': r['initials'], 'role': r['role'], 'pin_hash': '', 'active': false});
    origin('practitioner', r['id'] as String, 'inserted');
    out.practitionersNew++;
  }

  // Patients.
  for (final r in _list(payload, 'patient')) {
    final id = r['id'] as String;
    if (!_str(r, ['mrn', 'family_name', 'given_name', 'birth_date', 'sex'])) {
      item('rejected', 'patient', id, 'Patient row without name, birth date or identifier');
      continue;
    }
    final isNew = s.get('patient', id) == null;
    if (isNew) {
      final twin = s.all('patient').where((p) => p['id'] != id && _norm(p['family_name']) == _norm(r['family_name']) && _norm(p['given_name']) == _norm(r['given_name']) && p['birth_date'] == r['birth_date']).firstOrNull;
      if (twin != null) item('duplicate', 'patient', id, 'Possible duplicate: ${r['given_name']} ${r['family_name']}, ${r['birth_date']}', incoming: r, localId: twin['id'] as String);
    }
    switch (upsert('patient', r)) {
      case 'new':
        out.patientsNew++;
      case 'updated':
        out.patientsUpdated++;
    }
  }

  // Encounters and allergies: the patient must be here (or have arrived with this file).
  for (final r in _list(payload, 'encounter')) {
    final id = r['id'] as String;
    if (!_str(r, ['patient_id', 'visit_number', 'unit', 'admit_time']) || s.get('patient', r['patient_id'] as String) == null) {
      item('rejected', 'encounter', id, 'Stay of a patient who is not on this phone or in the file', incoming: r);
      continue;
    }
    final res = upsert('encounter', r);
    if (res == 'new') out.encountersNew++;
    if (res == 'updated') out.encountersUpdated++;
    if ((res == 'new' || res == 'updated') && _active(r) && r['bed'] != null) {
      final other = s.all('encounter').where((e) => e['id'] != id && e['patient_id'] != r['patient_id'] && _active(e) && e['unit'] == r['unit'] && e['bed'] == r['bed']).firstOrNull;
      if (other != null) item('bed', 'encounter', id, 'Bed ${r['bed']} has another patient on this phone', incoming: r, localId: other['id'] as String);
    }
  }
  for (final r in _list(payload, 'allergy')) {
    final id = r['id'] as String;
    if (!_str(r, ['patient_id', 'substance', 'status']) || s.get('patient', r['patient_id'] as String) == null) {
      item('rejected', 'allergy', id, 'Allergy of a patient who is not on this phone or in the file', incoming: r);
      continue;
    }
    final res = upsert('allergy', r);
    if (res == 'new') out.allergiesNew++;
    if (res == 'updated') out.allergiesUpdated++;
  }

  // Vital-sign entries: never overwritten. A different version goes to the conflict list.
  final vitals = <String, List<Doc>>{};
  for (final v in _list(payload, 'vital_sign')) {
    vitals.putIfAbsent('${v['entry_id']}', () => []).add(v);
  }
  final entryIds = <String>{};
  for (final e in _list(payload, 'entry')) {
    final id = e['id'] as String;
    entryIds.add(id);
    final kids = vitals[id] ?? const [];
    final enc = e['encounter_id'] is String ? s.get('encounter', e['encounter_id'] as String) : null;
    String? why;
    if (e['type'] != 'vital_sign') {
      why = 'Not a vital-sign record (not supported in this version)';
    } else if (e['status'] == 'draft' || !const ['confirmed', 'corrected', 'entered-in-error'].contains(e['status'])) {
      why = 'Not a confirmed record';
    } else if (!_str(e, ['patient_id', 'encounter_id', 'care_time', 'entry_time', 'device_id', 'performer_id', 'raw_input_kind', 'raw_input_ref']) || e['counter'] is! int) {
      why = 'Record with missing fields';
    } else if (s.get('patient', e['patient_id'] as String) == null || enc == null || enc['patient_id'] != e['patient_id']) {
      why = 'Observation of a patient or stay that is not on this phone or in the file';
    } else if (kids.length != 1) {
      why = 'Observation without its values';
    }
    if (why != null) {
      item('rejected', 'entry', id, why, incoming: {'entry': e, 'vital_sign': kids});
      continue;
    }
    final child = kids.single;
    final cur = s.get('entry', id);
    if (cur != null) {
      final curChild = s.where('vital_sign', 'entry_id', id).firstOrNull;
      if (rowContent('entry', cur) == rowContent('entry', e) && curChild != null && rowContent('vital_sign', curChild) == rowContent('vital_sign', child)) {
        out.already++;
      } else if (older) {
        out.notApplied++;
      } else {
        item('conflict', 'entry', id, 'Observation differs from the one on this phone. The phone keeps its own.', incoming: {'entry': e, 'vital_sign': child}, localId: id);
      }
      continue;
    }
    final clash = s.all('entry').where((x) => x['device_id'] == e['device_id'] && x['counter'] == e['counter']).firstOrNull;
    if (clash != null || s.get('vital_sign', child['id'] as String) != null) {
      item('conflict', 'entry', id, 'Observation number is already used by another record on this phone', incoming: {'entry': e, 'vital_sign': child}, localId: clash?['id'] as String?);
      continue;
    }
    s.insert('entry', e);
    s.insert('vital_sign', child);
    origin('entry', id, 'inserted');
    origin('vital_sign', child['id'] as String, 'inserted');
    out.observationsNew++;
  }
  for (final v in _list(payload, 'vital_sign')) {
    if (!entryIds.contains(v['entry_id'])) item('rejected', 'vital_sign', v['id'] as String, 'Values without their observation', incoming: v);
  }

  // Identity reconciliations of the desktop: identity fields of that same patient id only.
  for (final r in ((payload['reconciliations'] as List?) ?? const []).map((x) => (x as Map).cast<String, Object?>())) {
    final id = r['patient_id'] as String;
    final cur = s.get('patient', id);
    if (cur == null) {
      item('rejected', 'patient', id, 'Identity review of a patient who is not on this phone');
      continue;
    }
    final next = {
      ...cur,
      for (final k in ['identity_status', 'mrn', 'identifier_kind'])
        if (r[k] is String && (r[k] as String).isNotEmpty) k: r[k],
    };
    if (rowContent('patient', next) == rowContent('patient', cur)) {
      out.already++;
      continue;
    }
    if (older) {
      out.notApplied++;
      continue;
    }
    s.put('patient', next);
    change('patient', '$id#reconciliation', cur, {...next, '_reviewed_by': r['reviewed_by'], '_reviewed_at': r['reviewed_at']});
    origin('patient', '$id#reconciliation', 'reconciled');
    out.reconciled++;
  }

  // Authoritative downtime state (desktop files only).
  final d = (payload['downtime'] as Map?)?.cast<String, Object?>();
  if (d != null) {
    out.downtimeState = d;
    if (older) {
      out.downtime = 'older_file';
    } else if (!_newerStatus(receivedStatus(s), d)) {
      out.downtime = 'not_newer';
    } else {
      _mirror(s, h, d, change: change, wallIso: wallIso);
      out.downtime = 'applied';
    }
  }
  return out;
}

/// Newer = no status yet, a different incident declared later, or the same incident with a higher revision.
bool _newerStatus(Doc? cur, Doc d) {
  if (cur == null) return true;
  if (cur['incident_id'] == d['incident_id']) return (d['revision'] as int) > (cur['revision'] as int);
  return ms(d['declared_at'] as String) > ms(cur['declared_at'] as String);
}

void _mirror(Store s, TransferHeader h, Doc d, {required void Function(String, String, Doc, Doc) change, required String wallIso}) {
  final id = d['incident_id'] as String, phase = d['phase'] as String;
  final changedAt = (d['changed_at'] as String?) ?? d['declared_at'] as String;
  final status = {
    'id': 'desktop', 'incident_id': id, 'phase': phase, 'revision': d['revision'], 'declared_at': d['declared_at'], 'declared_by': d['declared_by'],
    'network_cleared_at': d['network_cleared_at'], 'cleared_by': d['cleared_by'], 'ended_at': d['ended_at'], 'changed_at': d['changed_at'], 'changed_by': d['changed_by'],
    'received_at': wallIso, 'package_id': h.packageId, 'source_device_id': h.sourceDeviceId, 'source_label': h.sourceLabel,
  };
  final before = s.get('m_transfer_status', 'desktop');
  s.put('m_transfer_status', status);
  if (before != null) change('m_transfer_status', 'desktop', before, status);

  final cur = s.get('downtime_event', id);
  if (cur != null && cur['source'] != 'desktop') throw TransferRefused(Refusal.invalidPayload, 'The desktop incident id is already used by this phone. Nothing was changed.');
  final row = <String, Object?>{
    ...?cur,
    'id': id, 'declared_at': d['declared_at'], 'declared_by': d['declared_by'] ?? 'desktop',
    'network_cleared_at': phase == 'down' ? null : (d['network_cleared_at'] ?? changedAt), 'cleared_by': phase == 'down' ? null : (d['cleared_by'] ?? d['changed_by']),
    'ended_at': phase == 'ended' ? (d['ended_at'] ?? changedAt) : null, 'source': 'desktop', 'revision': d['revision'], 'package_id': h.packageId,
  };
  s.put('downtime_event', row);
  if (cur != null) change('downtime_event', id, cur, row);
  // An earlier desktop incident that is still open on the phone was replaced by this one on the desktop.
  for (final old in s.all('downtime_event').where((e) => e['source'] == 'desktop' && e['id'] != id && e['ended_at'] == null)) {
    final next = {...old, 'ended_at': d['declared_at'], 'replaced_by': id};
    s.put('downtime_event', next);
    change('downtime_event', old['id'] as String, old, next);
  }
}

/* ------------------------------ Export (§4 Android → desktop) ------------------------------ */

class ExportPackage {
  final String packageId, fileName, text;
  final int seq;
  final String pairingId;
  final Map<String, int> counts;
  final Map<String, int> unsupported;

  /// entry id → content hash of the entry and its values, to know later what is still pending.
  final Map<String, String> entryHashes;
  const ExportPackage(this.packageId, this.fileName, this.text, this.seq, this.pairingId, this.counts, this.unsupported, this.entryHashes);
}

/// Patients registered on THIS phone (its own audit row says so) that are provisional.
Set<String> registeredHere(Store s) => {
      for (final a in s.where('audit_log', 'action', 'patient_registered_provisional'))
        if (s.get('patient', (a['entity'] as String).replaceFirst('patient/', ''))?['origin'] == 'nurse_provisional') (a['entity'] as String).replaceFirst('patient/', ''),
    };

/// Non-draft vital-sign entries recorded on this phone, with their values.
List<(Doc, Doc)> exportableVitals(Store s, String deviceId) => [
      for (final e in s.where('entry', 'device_id', deviceId))
        if (e['type'] == 'vital_sign' && e['status'] != 'draft')
          if (s.where('vital_sign', 'entry_id', e['id'] as String).firstOrNull case final v?) (e, v),
    ];

String _entryHash(Doc e, Doc v) => sha256Text('${rowContent('entry', e)}|${rowContent('vital_sign', v)}');

/// Records in scope that v1 cannot carry. Shown before saving; nothing is dropped silently.
Map<String, int> unsupportedHere(Store s, String deviceId) {
  final m = <String, int>{};
  void add(String k, int n) {
    if (n > 0) m[k] = (m[k] ?? 0) + n;
  }

  for (final e in s.where('entry', 'device_id', deviceId)) {
    if (e['status'] == 'draft') {
      add('draft', 1);
    } else if (e['type'] != 'vital_sign') {
      add(e['type'] as String, 1);
    }
  }
  add('draft', s.count('m_draft'));
  add('photo', s.count('m_photo'));
  add('body_map', s.count('m_body_finding'));
  add('handoff', s.where('audit_log', 'action', 'handoff_saved').where((a) => a['device_id'] == deviceId).length);
  return m;
}

/// This phone's vital-sign records not yet in any file saved for the paired desktop.
int recordsPending(Store s, String deviceId) {
  final peer = trustedPeer(s);
  final sent = <String>{};
  for (final l in s.all('m_transfer_log')) {
    if (l['direction'] == 'out' && (peer == null || l['peer_id'] == peer.id)) sent.addAll(((l['entry_hashes'] as Map?) ?? const {}).values.cast<String>());
  }
  return exportableVitals(s, deviceId).where((x) => !sent.contains(_entryHash(x.$1, x.$2))).length;
}

/// Builds the encrypted file for the paired desktop. Nothing is recorded until the file was really saved ([recordExport]).
ExportPackage buildExport(Ctx c, {required String unit, required DateTime wallUtc}) {
  transferStaff(c);
  final s = c.store;
  final peer = trustedPeer(s);
  if (peer == null) throw const AppError('Pair this phone with the desktop first.');
  final patients = registeredHere(s);
  final vit = exportableVitals(s, c.deviceId);
  final people = <String>{};
  for (final (e, _) in vit) {
    for (final k in ['performer_id', 'confirmed_by', 'enterer_id']) {
      if (e[k] is String) people.add(e[k] as String);
    }
  }
  final records = <String, Object?>{
    'patient': [for (final id in patients) sharedRow('patient', s.get('patient', id)!)],
    'encounter': [for (final id in patients) for (final e in s.where('encounter', 'patient_id', id)) sharedRow('encounter', e)],
    'allergy': [for (final id in patients) for (final a in s.where('allergy', 'patient_id', id)) sharedRow('allergy', a)],
    // Never the PIN hash.
    'practitioner': [for (final id in people) if (s.get('practitioner', id) case final p?) sharedRow('practitioner', p)],
    'entry': [for (final (e, _) in vit) sharedRow('entry', e)],
    'vital_sign': [for (final (_, v) in vit) sharedRow('vital_sign', v)],
  };
  final unsupported = unsupportedHere(s, c.deviceId);
  final packageId = uuid(), seq = peer.seqOut + 1;
  final header = <String, Object?>{
    'protocol': kTransferProtocol, 'kind': 'data', 'package_id': packageId, 'pairing_id': peer.id, 'source_device_id': c.deviceId, 'source_label': _label(s, c.deviceId),
    'source_platform': 'android', 'recipient_device_id': peer.deviceId, 'dataset': kPracticeDataset, 'unit': unit, 'created_at': wallUtc.toUtc().toIso8601String(), 'seq': seq,
  };
  // A phone file never holds a downtime state or reconciliations.
  final payload = <String, Object?>{'protocol': kTransferProtocol, 'package_id': packageId, 'records': records, 'downtime': null, 'reconciliations': const [], 'unsupported': unsupported};
  final text = sealDataFile(header, payload, unb64u(peer.m['pair_key'] as String));
  return ExportPackage(packageId, transferFileName(packageId, wallUtc), text, seq, peer.id, {for (final t in kRecordTables) t: (records[t] as List).length}, unsupported,
      {for (final (e, v) in vit) e['id'] as String: _entryHash(e, v)});
}

/// The file was saved by the person: seq, history and the audit row, in one transaction.
void recordExport(Ctx c, ExportPackage p, {required String wallIso}) => c.store.tx(() {
      transferStaff(c);
      final s = c.store;
      final row = s.get('m_transfer_peer', p.pairingId);
      if (row == null || !Peer(row).trusted) throw const AppError('The desktop is not paired any more. Make the file again.');
      final peer = Peer(row);
      if (peer.seqOut >= p.seq) throw const AppError('A newer file was saved meanwhile. Make the file again.');
      s.put('m_transfer_peer', {...row, 'seq_out': p.seq, 'last_export_at': wallIso});
      s.insert('m_transfer_log', {
        'id': 'out/${p.packageId}', 'direction': 'out', 'package_id': p.packageId, 'peer_id': p.pairingId, 'peer_device_id': peer.deviceId, 'peer_label': peer.label, 'seq': p.seq,
        'file': p.fileName, 'at': wallIso, 'practice_at': c.clock.nowIso(), 'by': c.userId, 'counts': p.counts, 'unsupported': p.unsupported, 'entry_hashes': p.entryHashes,
      });
      c.audit('transfer_export', 'transfer/${p.packageId}', {'peer_device_id': peer.deviceId, 'seq': p.seq, 'sha256': sha256Text(p.text), 'counts': p.counts, 'unsupported': p.unsupported});
    });

/* ------------------------------ History and review ------------------------------ */

List<Doc> transferLog(Store s) => s.all('m_transfer_log')..sort((a, b) => '${b['at']}'.compareTo('${a['at']}'));

String? lastTransferAt(Store s) => transferLog(s).firstOrNull?['at'] as String?;

List<Doc> openConflicts(Store s) => [for (final r in s.all('m_transfer_conflict')) if (r['status'] == 'open') r];

/// A person looked at one conflict item. The records themselves stay as they are.
void markReviewed(Ctx c, String itemId) => c.store.tx(() {
      transferStaff(c);
      final row = c.store.get('m_transfer_conflict', itemId);
      if (row == null || row['status'] != 'open') throw const AppError('This item was already reviewed.');
      c.store.put('m_transfer_conflict', {...row, 'status': 'reviewed', 'reviewed_by': c.userId, 'reviewed_at': c.clock.nowIso()});
      c.audit('transfer_review', 'transfer_conflict/$itemId', {'kind': row['kind'], 'row_id': row['row_id'], 'decision': 'reviewed'});
    });

/// Pretty JSON of a stored payload part, for the details sheet.
String prettyJson(Object? v) => const JsonEncoder.withIndent('  ').convert(v);
