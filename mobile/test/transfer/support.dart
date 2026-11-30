import 'dart:convert';
import 'dart:io';

import 'package:clinbridge_practice/core/util.dart';
import 'package:clinbridge_practice/data/transfer/crypto.dart';
import 'package:clinbridge_practice/data/transfer/protocol.dart';
import 'package:clinbridge_practice/data/transfer/transfer_repo.dart';

import '../support/host.dart';

/// Shared, fictional TEST vectors of protocol v1 (fixtures/transfer/v1-vectors.json). Keys protect nothing.
final Map<String, dynamic> vectors = jsonDecode(File('../fixtures/transfer/v1-vectors.json').readAsStringSync()) as Map<String, dynamic>;

const androidId = 'dev-android-test', desktopId = 'dev-desktop-test', otherId = 'dev-other-test';
const seedUnit = '4 West (Medical-Surgical)';
String get pairingId => vectors['pairing_id'] as String;
List<int> keyOf(String device, String which) => unb64u(vectors['devices'][device][which] as String);

/// The pair key both sides derive from the TEST keys.
List<int> get testPairKey => unb64u(vectors['pair_key'] as String);

/// A Practice phone with the TEST device id and the TEST desktop already trusted.
Future<Harness> pairedPhone({String? fixture}) async {
  final h = await Harness.make(fixture: fixture).ready();
  debugSetDeviceId(h.app.store, androidId);
  debugInstallTrustedPeer(h.app.store, pairingId: pairingId, ownDeviceId: androidId, ownPrivateKey: keyOf('android', 'private_key'), peerDeviceId: desktopId, peerPublicKey: keyOf('desktop', 'public_key'));
  return h;
}

/// A sealed data file as the desktop writes it (same algorithms as the vectors; checked against them in vectors_test).
String desktopFile({required int seq, Doc? records, Object? downtime, List<Doc> reconciliations = const [], Map<String, int> unsupported = const {}, Doc headerChanges = const {}, String? packageId, List<int>? key}) {
  final id = packageId ?? uuid();
  final header = <String, Object?>{
    'protocol': 1, 'kind': 'data', 'package_id': id, 'pairing_id': pairingId, 'source_device_id': desktopId, 'source_label': 'Test desk laptop',
    'source_platform': 'desktop', 'recipient_device_id': androidId, 'dataset': 'practice', 'unit': seedUnit, 'created_at': '2026-11-30T14:05:00.000Z', 'seq': seq,
    ...headerChanges,
  };
  final payload = <String, Object?>{
    'protocol': 1, 'package_id': id,
    'records': {'patient': [], 'encounter': [], 'allergy': [], 'practitioner': [], 'entry': [], 'vital_sign': [], ...?records},
    'downtime': downtime, 'reconciliations': reconciliations, 'unsupported': unsupported,
  };
  return sealDataFile(header, payload, key ?? testPairKey);
}

/// Opens a file this phone wrote, as the desktop would (TEST desktop private key).
Doc openAsDesktop(String text) {
  final f = parseTransferFile(text);
  return openPayload(f, testPairKey);
}

Doc downtimeState(String incident, String phase, int revision, {String declaredAt = '2026-11-30T13:00:00.000Z', String changedAt = '2026-11-30T13:00:00.000Z'}) => {
      'incident_id': incident, 'phase': phase, 'revision': revision, 'declared_at': declaredAt, 'declared_by': 'pr-ellis',
      'network_cleared_at': revision >= 2 ? changedAt : null, 'cleared_by': revision >= 2 ? 'pr-ellis' : null, 'ended_at': revision >= 3 ? changedAt : null,
      'changed_at': changedAt, 'changed_by': 'pr-ellis',
    };

/// Fictional desktop-registered patient with a stay on the unit.
Doc hanaPatient([String id = 'pt-hana0001']) => {
      'id': id, 'mrn': 'PX-000001', 'family_name': 'Penrose', 'given_name': 'Hana', 'birth_date': '1984-06-02', 'sex': 'female', 'wristband_barcode': null,
      'origin': 'admission_registered', 'identifier_kind': 'local_temporary', 'identity_status': 'pending_verification', 'allergy_status': 'none_known',
    };
Doc hanaEncounter([String id = 'enc-hana0001', String patient = 'pt-hana0001', String bed = '11A']) => {
      'id': id, 'patient_id': patient, 'visit_number': 'LOCAL-PX-000001', 'unit': seedUnit, 'bed': bed, 'room': '11', 'admit_time': '2026-11-30T12:30:00.000Z',
      'status': 'active', 'admission_type': 'Emergency', 'admit_reason': 'Fall at home, hip pain (practice scenario)',
    };
Doc vitalEntry(String id, String patient, String encounter, {int counter = 1, String device = desktopId, String status = 'confirmed', String performer = 'pr-alvarez'}) => {
      'id': id, 'type': 'vital_sign', 'patient_id': patient, 'encounter_id': encounter, 'care_time': '2026-11-30T13:10:00.000Z', 'entry_time': '2026-11-30T13:11:00.000Z',
      'scheduled_time': null, 'counter': counter, 'device_id': device, 'performer_id': performer, 'enterer_id': null, 'raw_input_kind': 'typed', 'raw_input_ref': 'typed:$id',
      'ai_proposal': null, 'inference_source': null, 'confirmed': {'heart_rate': 90}, 'confirmed_by': performer, 'confirmed_at': '2026-11-30T13:11:00.000Z', 'status': status,
      'supersedes_id': null, 'photo_check': null, 'change_reason': null,
    };
Doc vitalRow(String id, String entry, {int hr = 90}) => {'id': id, 'entry_id': entry, 'heart_rate': hr};
