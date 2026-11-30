import 'dart:convert';

import 'package:clinbridge_practice/core/clock.dart';
import 'package:clinbridge_practice/core/util.dart';
import 'package:clinbridge_practice/data/audit.dart';
import 'package:clinbridge_practice/data/repos/entries.dart';
import 'package:clinbridge_practice/data/schema.dart';
import 'package:clinbridge_practice/data/transfer/crypto.dart';
import 'package:clinbridge_practice/data/transfer/protocol.dart';
import 'package:clinbridge_practice/data/transfer/transfer_repo.dart';
import 'package:flutter_test/flutter_test.dart';

import '../support/host.dart';
import 'support.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late Harness h;
  setUp(() async {
    h = await pairedPhone();
    await h.signIn('pr-park');
  });
  tearDown(() => h.dispose());

  Map<String, List<Doc>> snapshot() => {for (final t in [...kClinicalTables, ...kMobileTables]) t: h.app.store.all(t)};

  group('import', () {
    test('the Practice clock moves past an imported admission, so the nurse can chart right away', () async {
      final enc = {...hanaEncounter(), 'admit_time': '2026-11-30T15:40:00.000Z'};
      h.app.applyImport(h.app.previewImport(desktopFile(seq: 1, records: {'patient': [hanaPatient()], 'encounter': [enc]})));
      expect(ms(h.app.nowIso), greaterThanOrEqualTo(ms('2026-11-30T15:40:00.000Z')));
      final e = createEntry(h.verified('pt-hana0001'), type: 'vital_sign', patientId: 'pt-hana0001', careTime: h.app.nowIso, values: {'heart_rate': 82}, clientKey: 'k-clock');
      expect(e.patientId, 'pt-hana0001');
    });

    test('summary first (nothing written), then one transaction: rows, provenance, history, one audit row', () {
      final file = desktopFile(seq: 1, records: {
        'patient': [hanaPatient()], 'encounter': [hanaEncounter()], 'allergy': [{'id': 'al-hana1', 'patient_id': 'pt-hana0001', 'substance': 'No known allergies', 'status': 'active'}],
        'practitioner': [{'id': 'pr-desk01', 'name': 'Robin Desk', 'initials': 'RD', 'role': 'RN', 'active': true}],
        'entry': [vitalEntry('e-desk-1', 'pt-hana0001', 'enc-hana0001', performer: 'pr-desk01')], 'vital_sign': [vitalRow('vit-desk-1', 'e-desk-1')],
      }, unsupported: {'note': 2});
      final before = snapshot();
      final p = h.app.previewImport(file);
      expect(snapshot(), before, reason: 'the summary changes nothing');
      expect((p.patients, p.observations, p.plan.patientsNew, p.plan.observationsNew, p.plan.conflicts), (1, 1, 1, 1, 0));
      expect(p.unsupported, {'note': 2});
      expect(p.header.sourceLabel, 'Test desk laptop');
      final auditsBefore = h.app.store.count('audit_log');
      final out = h.app.applyImport(p);
      expect((out.patientsNew, out.encountersNew, out.allergiesNew, out.practitionersNew, out.observationsNew), (1, 1, 1, 1, 1));
      final s = h.app.store;
      expect(s.get('patient', 'pt-hana0001')!['family_name'], 'Penrose');
      expect(s.get('encounter', 'enc-hana0001')!['bed'], '11A');
      // Unknown practitioner: author only, cannot sign in.
      final pr = s.get('practitioner', 'pr-desk01')!;
      expect((pr['active'], pr['pin_hash']), (false, ''));
      // Provenance for every imported row; the row itself is unchanged.
      expect(s.where('m_transfer_origin', 'row_id', 'pt-hana0001').single['source_device_id'], desktopId);
      expect(s.all('m_transfer_origin').length, 6);
      expect(rowContent('entry', s.get('entry', 'e-desk-1')!), rowContent('entry', vitalEntry('e-desk-1', 'pt-hana0001', 'enc-hana0001', performer: 'pr-desk01')));
      expect(s.count('audit_log'), auditsBefore + 1);
      expect(s.lastAudit()!['action'], 'transfer_import');
      expect(s.lastAudit()!['entity'], 'transfer/${p.header.packageId}');
      expect(verifyChain(s.all('audit_log')).ok, isTrue);
      expect(trustedPeer(s)!.seqIn, 1);
      expect(transferLog(s).single['direction'], 'in');
    });

    test('the same package again is refused as already imported; nothing changes', () {
      final file = desktopFile(seq: 1, records: {'patient': [hanaPatient()], 'encounter': [hanaEncounter()]});
      h.app.applyImport(h.app.previewImport(file));
      final before = snapshot();
      expect(() => h.app.previewImport(file), throwsA(isA<TransferRefused>().having((e) => e.reason, 'r', Refusal.alreadyImported).having((e) => e.message, 'm', startsWith('Already imported on '))));
      expect(snapshot(), before);
    });

    test('older seq: new rows are added, changed rows are not applied', () {
      h.app.applyImport(h.app.previewImport(desktopFile(seq: 2, records: {'patient': [hanaPatient()], 'encounter': [hanaEncounter()]})));
      final changed = {...hanaPatient(), 'identity_status': 'reconciled', 'mrn': 'DK-777777'};
      final p = h.app.previewImport(desktopFile(seq: 1, records: {'patient': [changed, hanaPatient('pt-newold1')]}));
      expect(p.older, isTrue);
      final out = h.app.applyImport(p);
      expect((out.patientsNew, out.patientsUpdated, out.notApplied), (1, 0, 1));
      expect(h.app.store.get('patient', 'pt-hana0001')!['mrn'], 'PX-000001');
      expect(trustedPeer(h.app.store)!.seqIn, 2, reason: 'an older file does not move the counter back');
      expect(transferLog(h.app.store).firstWhere((l) => l['id'] == 'in/${p.header.packageId}')['older'], isTrue);
    });

    test('desktop is the authority for admission data: the row is updated, the old values are kept', () {
      h.app.applyImport(h.app.previewImport(desktopFile(seq: 1, records: {'patient': [hanaPatient()], 'encounter': [hanaEncounter()]})));
      final moved = {...hanaEncounter(), 'bed': '8C', 'room': '8'};
      final out = h.app.applyImport(h.app.previewImport(desktopFile(seq: 2, records: {'encounter': [moved]})));
      expect(out.encountersUpdated, 1);
      expect(h.app.store.get('encounter', 'enc-hana0001')!['bed'], '8C');
      final ch = h.app.store.all('m_transfer_change').single;
      expect(((ch['before'] as Map)['bed'], (ch['after'] as Map)['bed']), ('11A', '8C'));
    });

    test('vital signs are never overwritten: a different version goes to the conflict list', () {
      final rec = {'patient': [hanaPatient()], 'encounter': [hanaEncounter()], 'entry': [vitalEntry('e-desk-1', 'pt-hana0001', 'enc-hana0001')], 'vital_sign': [vitalRow('vit-desk-1', 'e-desk-1')]};
      h.app.applyImport(h.app.previewImport(desktopFile(seq: 1, records: rec)));
      final again = h.app.applyImport(h.app.previewImport(desktopFile(seq: 2, records: {...rec, 'vital_sign': [vitalRow('vit-desk-1', 'e-desk-1', hr: 120)]})));
      expect((again.conflicts, again.observationsNew), (1, 0));
      expect(again.already, 2, reason: 'patient and encounter are already here');
      expect(h.app.store.get('vital_sign', 'vit-desk-1')!['heart_rate'], 90);
      final c = openConflicts(h.app.store).single;
      expect((c['kind'], c['row_id']), ('conflict', 'e-desk-1'));
      expect(((c['incoming'] as Map)['vital_sign'] as Map)['heart_rate'], 120);
      // Same content (null and missing are the same): already here.
      final same = h.app.applyImport(h.app.previewImport(desktopFile(seq: 3, records: rec)));
      expect((same.already, same.conflicts), (3, 0), reason: 'patient, stay and the observation with its values');
      // A reviewed item leaves the open list and is audited.
      markReviewed(h.app.ctx(), c['id'] as String);
      expect(openConflicts(h.app.store), isEmpty);
      expect(h.app.store.lastAudit()!['action'], 'transfer_review');
    });

    test('a desktop file can not carry a record made on this phone (R5: entry.device_id = source device)', () {
      final c = h.verified('pt-01');
      final mine = createEntry(c, type: 'vital_sign', patientId: 'pt-01', careTime: h.app.nowIso, values: {'heart_rate': 70}, clientKey: 'k1');
      final row = sharedRow('entry', {...h.app.store.get('entry', mine.id)!, 'status': 'entered-in-error'});
      final child = sharedRow('vital_sign', h.app.store.where('vital_sign', 'entry_id', mine.id).single);
      expect(() => h.app.previewImport(desktopFile(seq: 1, records: {'entry': [row], 'vital_sign': [child]})),
          throwsA(isA<TransferRefused>().having((e) => e.message, 'm', 'A record was not made on the device that wrote the file. Nothing was changed.')));
      expect(h.app.store.get('entry', mine.id)!['status'], 'confirmed');
    });

    test('R3: the authoring desktop marks its own record entered-in-error: applied, old values kept, audited', () {
      final rec = {'patient': [hanaPatient()], 'encounter': [hanaEncounter()], 'entry': [vitalEntry('e-desk-1', 'pt-hana0001', 'enc-hana0001')], 'vital_sign': [vitalRow('vit-desk-1', 'e-desk-1')]};
      h.app.applyImport(h.app.previewImport(desktopFile(seq: 1, records: rec)));
      final wrong = {...vitalEntry('e-desk-1', 'pt-hana0001', 'enc-hana0001'), 'status': 'entered-in-error', 'change_reason': 'Recorded on the wrong patient'};
      final out = h.app.applyImport(h.app.previewImport(desktopFile(seq: 2, records: {...rec, 'entry': [wrong]})));
      expect((out.statusApplied, out.conflicts), (1, 0));
      final e = h.app.store.get('entry', 'e-desk-1')!;
      expect((e['status'], e['change_reason']), ('entered-in-error', 'Recorded on the wrong patient'));
      expect(h.app.store.get('vital_sign', 'vit-desk-1')!['heart_rate'], 90, reason: 'the values are unchanged');
      final ch = h.app.store.all('m_transfer_change').singleWhere((c) => c['table'] == 'entry');
      expect(((ch['before'] as Map)['status'], (ch['after'] as Map)['status']), ('confirmed', 'entered-in-error'));
      expect(h.app.store.where('audit_log', 'action', 'transfer_status_applied').single['entity'], 'entry/e-desk-1');
      // Never back: entered-in-error → confirmed is a conflict.
      final back = h.app.applyImport(h.app.previewImport(desktopFile(seq: 3, records: rec)));
      expect((back.statusApplied, back.conflicts), (0, 1));
      expect(h.app.store.get('entry', 'e-desk-1')!['status'], 'entered-in-error');
    });

    test('R3: a correction with any other changed field, or from a record another device made, stays a conflict', () {
      final rec = {'patient': [hanaPatient()], 'encounter': [hanaEncounter()], 'entry': [vitalEntry('e-desk-1', 'pt-hana0001', 'enc-hana0001')], 'vital_sign': [vitalRow('vit-desk-1', 'e-desk-1')]};
      h.app.applyImport(h.app.previewImport(desktopFile(seq: 1, records: rec)));
      final corrected = {...vitalEntry('e-desk-1', 'pt-hana0001', 'enc-hana0001'), 'status': 'corrected', 'change_reason': 'typo', 'care_time': '2026-11-30T13:20:00.000Z'};
      var out = h.app.applyImport(h.app.previewImport(desktopFile(seq: 2, records: {...rec, 'entry': [corrected]})));
      expect((out.statusApplied, out.conflicts), (0, 1));
      final valuesChanged = {...vitalEntry('e-desk-1', 'pt-hana0001', 'enc-hana0001'), 'status': 'corrected', 'change_reason': 'typo'};
      out = h.app.applyImport(h.app.previewImport(desktopFile(seq: 3, records: {...rec, 'entry': [valuesChanged], 'vital_sign': [vitalRow('vit-desk-1', 'e-desk-1', hr: 91)]})));
      expect((out.statusApplied, out.conflicts), (0, 1));
      expect(h.app.store.get('entry', 'e-desk-1')!['status'], 'confirmed');
      // The rule itself: author device only, forward only.
      final cur = vitalEntry('e-x', 'p', 'e');
      expect(isForwardStatusChange(cur, {...cur, 'status': 'corrected'}, desktopId), isTrue);
      expect(isForwardStatusChange(cur, {...cur, 'status': 'corrected'}, otherId), isFalse);
      expect(isForwardStatusChange({...cur, 'status': 'corrected'}, {...cur, 'status': 'entered-in-error'}, desktopId), isFalse);
      expect(isForwardStatusChange({...cur, 'status': 'draft'}, {...cur, 'status': 'corrected'}, desktopId), isFalse);
    });

    test('R7: a desktop update replaces the shared fields: a field absent in the new row is absent here', () {
      h.app.applyImport(h.app.previewImport(desktopFile(seq: 1, records: {'patient': [hanaPatient()], 'encounter': [{...hanaEncounter(), 'attending': 'Dr. Ivo Brandt', 'diet': 'Regular'}]})));
      h.app.applyImport(h.app.previewImport(desktopFile(seq: 2, records: {'encounter': [hanaEncounter()]})));
      final enc = h.app.store.get('encounter', 'enc-hana0001')!;
      expect(enc.containsKey('attending'), isFalse);
      expect(enc.containsKey('diet'), isFalse);
      expect(enc['bed'], '11A');
    });

    test('R8: content compares like the desktop: absent = null at the top level; nested values as they are', () {
      final e = vitalEntry('e-x', 'p', 'e');
      expect(rowContent('entry', e), rowContent('entry', {...e}..remove('scheduled_time')));
      expect(rowContent('entry', {...e, 'confirmed': {'heart_rate': 90}}) == rowContent('entry', {...e, 'confirmed': {'heart_rate': 90, 'spo2': null}}), isFalse);
      expect(rowContent('entry', {...e, 'local_only': 1}), rowContent('entry', e), reason: 'only shared fields');
    });

    test('R10: the Practice clock only follows rows this import applied (not rejected, not older)', () {
      final before = ms(h.app.nowIso);
      final out = h.app.applyImport(h.app.previewImport(desktopFile(seq: 2, records: {
        'encounter': [{...hanaEncounter('enc-orphan', 'pt-nobody'), 'admit_time': '2027-01-01T00:00:00.000Z'}],
      })));
      expect(out.rejected, 1);
      expect(latestIncomingTime(out), 0);
      expect(ms(h.app.nowIso) - before, lessThan(60000));
      final older = h.app.applyImport(h.app.previewImport(desktopFile(seq: 1, downtime: downtimeState('dt-late', 'down', 1, declaredAt: '2027-02-01T00:00:00.000Z', changedAt: '2027-02-01T00:00:00.000Z'))));
      expect(older.downtime, 'older_file');
      expect(latestIncomingTime(older), 0);
      expect(ms(h.app.nowIso) - before, lessThan(60000));
    });

    test('possible duplicate identity: both kept, an item for review, never merged', () {
      h.app.applyImport(h.app.previewImport(desktopFile(seq: 1, records: {'patient': [hanaPatient()], 'encounter': [hanaEncounter()]})));
      final twin = {...hanaPatient('pt-hana0002'), 'given_name': 'HANA ', 'mrn': 'PX-000002'};
      final out = h.app.applyImport(h.app.previewImport(desktopFile(seq: 2, records: {'patient': [twin]})));
      expect((out.patientsNew, out.conflicts), (1, 1));
      expect(h.app.store.get('patient', 'pt-hana0001'), isNotNull);
      expect(h.app.store.get('patient', 'pt-hana0002'), isNotNull);
      final item = openConflicts(h.app.store).single;
      expect((item['kind'], item['local_id']), ('duplicate', 'pt-hana0001'));
    });

    test('bed conflict: imported, with an item for review', () {
      // Bed 4B is Sam Rivera's (seed).
      final out = h.app.applyImport(h.app.previewImport(desktopFile(seq: 1, records: {'patient': [hanaPatient()], 'encounter': [hanaEncounter('enc-hana0001', 'pt-hana0001', '4B')]})));
      expect((out.encountersNew, out.conflicts), (1, 1));
      final item = openConflicts(h.app.store).single;
      expect((item['kind'], item['local_id']), ('bed', 'enc-01'));
    });

    test('orphan rows are rejected and listed; the rest is imported', () {
      final out = h.app.applyImport(h.app.previewImport(desktopFile(seq: 1, records: {
        'patient': [hanaPatient()], 'encounter': [hanaEncounter()],
        'entry': [vitalEntry('e-ok', 'pt-hana0001', 'enc-hana0001'), vitalEntry('e-orphan', 'pt-nobody', 'enc-nobody', counter: 2)],
        'vital_sign': [vitalRow('vit-ok', 'e-ok'), vitalRow('vit-orphan', 'e-orphan')],
        'allergy': [{'id': 'al-x', 'patient_id': 'pt-nobody', 'substance': 'Latex', 'status': 'active'}],
      })));
      expect((out.observationsNew, out.rejected), (1, 2));
      expect(h.app.store.get('entry', 'e-orphan'), isNull);
      expect(h.app.store.get('vital_sign', 'vit-orphan'), isNull);
      expect(h.app.store.all('m_transfer_conflict').where((r) => r['kind'] == 'rejected').map((r) => r['row_id']).toSet(), {'e-orphan', 'al-x'});
    });

    test('a failure in the middle rolls everything back; the same file imports completely afterwards', () {
      final file = desktopFile(seq: 1, records: {
        'patient': [hanaPatient()], 'encounter': [hanaEncounter()], 'entry': [vitalEntry('e-desk-1', 'pt-hana0001', 'enc-hana0001')], 'vital_sign': [vitalRow('vit-desk-1', 'e-desk-1')],
      });
      final p = h.app.previewImport(file);
      final before = snapshot();
      h.app.store.fault = (op) {
        if (op == 'insert entry') throw const StorageError(kStorageFailed);
      };
      expect(() => h.app.applyImport(p), throwsA(isA<StorageError>()));
      h.app.store.fault = null;
      expect(snapshot(), before, reason: 'nothing half-applied');
      final out = h.app.applyImport(h.app.previewImport(file));
      expect((out.patientsNew, out.observationsNew), (1, 1));
    });

    test('a file with a broken structure is refused as a whole', () {
      final bad = sealDataFile({
        'protocol': 1, 'kind': 'data', 'package_id': uuid(), 'pairing_id': pairingId, 'source_device_id': desktopId, 'source_label': 'x', 'source_platform': 'desktop',
        'recipient_device_id': androidId, 'dataset': 'practice', 'unit': seedUnit, 'created_at': '2026-11-30T14:05:00.000Z', 'seq': 1,
      }, {'protocol': 1, 'package_id': 'other', 'records': {}}, testPairKey);
      expect(() => h.app.previewImport(bad), throwsA(isA<TransferRefused>().having((e) => e.reason, 'r', Refusal.invalidPayload)));
    });

    test('R5: the same row rules as the desktop; any break refuses the whole file and changes nothing', () {
      final hana = {'patient': [hanaPatient()], 'encounter': [hanaEncounter()]};
      final e1 = vitalEntry('e-1', 'pt-hana0001', 'enc-hana0001'), v1 = vitalRow('v-1', 'e-1');
      final cases = <String, Doc>{
        'A staff row carries a PIN hash.': {'practitioner': [{'id': 'pr-x', 'name': 'X', 'initials': 'X', 'role': 'RN', 'active': true, 'pin_hash': 'x'}]},
        'Unknown field "nickname" in a patient row.': {'patient': [{...hanaPatient(), 'nickname': 'H'}]},
        'A patient row has no "mrn".': {'patient': [{...hanaPatient()}..remove('mrn')]},
        'Field "sex" of a patient row is not valid.': {'patient': [{...hanaPatient(), 'sex': 'f'}]},
        'Field "role" of a practitioner row is not valid.': {'practitioner': [{'id': 'pr-x', 'name': 'X', 'initials': 'X', 'role': 'doctor', 'active': true}]},
        'Field "type" of a entry row is not valid.': {...hana, 'entry': [{...e1, 'type': 'note'}], 'vital_sign': [v1]},
        'Field "status" of a entry row is not valid.': {...hana, 'entry': [{...e1, 'status': 'draft'}], 'vital_sign': [v1]},
        'Field "counter" of a entry row is not valid.': {...hana, 'entry': [{...e1, 'counter': -1}], 'vital_sign': [v1]},
        'A vital sign row has no record.': {'vital_sign': [vitalRow('v-alone', 'e-missing')]},
        'A record has no vital sign row, or more than one.': {...hana, 'entry': [e1], 'vital_sign': [v1, vitalRow('v-2', 'e-1')]},
        'A patient id appears twice.': {'patient': [hanaPatient(), hanaPatient()]},
      };
      final before = snapshot();
      for (final c in cases.entries) {
        expect(() => h.app.previewImport(desktopFile(seq: 1, records: c.value)), throwsA(isA<TransferRefused>().having((e) => e.message, 'm', '${c.key} Nothing was changed.')), reason: c.key);
      }
      expect(() => h.app.previewImport(desktopFile(seq: 1, reconciliations: [{'patient_id': 'pt-01', 'identity_status': 'done', 'mrn': 'X', 'identifier_kind': 'hospital_mrn', 'reviewed_by': 'pr-ellis', 'reviewed_at': '2026-11-30T15:00:00.000Z'}])),
          throwsA(isA<TransferRefused>().having((e) => e.message, 'm', startsWith('An identity review result is not valid.'))));
      expect(() => h.app.previewImport(desktopFile(seq: 1, unsupported: {'Not OK': 1})), throwsA(isA<TransferRefused>()));
      expect(snapshot(), before);
    });

    test('R11: a file over 20 MB is refused before it is read', () {
      expect(() => parseTransferFile('x' * (kTransferMaxBytes + 1)), throwsA(isA<TransferRefused>().having((e) => e.reason, 'r', Refusal.tooLarge)));
    });

    test('an LPN can not import or export', () async {
      await h.signIn('pr-whitfield');
      expect(() => h.app.previewImport(desktopFile(seq: 1)), throwsA(isA<NotAllowedError>()));
      expect(() => buildExport(h.app.ctx(), unit: seedUnit, wallUtc: DateTime.utc(2026, 11, 30)), throwsA(isA<NotAllowedError>()));
    });
  });

  group('export', () {
    test('scope: own vitals (no drafts), registered patients; no PIN hash, no downtime; unsupported counted; plain file name and header', () async {
      final c = h.verified('pt-01');
      createEntry(c, type: 'vital_sign', patientId: 'pt-01', careTime: h.app.nowIso, values: {'heart_rate': 82}, clientKey: 'v1');
      createEntry(c, type: 'vital_sign', patientId: 'pt-01', careTime: h.app.nowIso, values: {'heart_rate': 83}, clientKey: 'v2', status: 'draft');
      createEntry(c, type: 'note', patientId: 'pt-01', careTime: h.app.nowIso, values: {'category': 'progress', 'text': 'Practice note'}, clientKey: 'n1');
      saveDraft(c, id: 'd1', kind: 'vitals', patientId: 'pt-01', payload: const {});
      expect(recordsPending(h.app.store, androidId), 1);
      final p = buildExport(h.app.ctx(), unit: seedUnit, wallUtc: DateTime.utc(2026, 11, 30, 15, 7));
      expect(p.fileName, 'clinbridge-20261130-1507-${p.packageId.substring(0, 8)}.cbx');
      final outer = jsonDecode(p.text) as Map;
      final header = utf8.decode(unb64u(outer['header'] as String));
      for (final word in ['Rivera', 'Sam', 'Park', 'pt-01', 'heart']) {
        expect(header.contains(word), isFalse, reason: 'header holds no patient or staff data: $word');
      }
      final hd = parseTransferFile(p.text).header;
      expect((hd.kind, hd.sourceDeviceId, hd.recipientDeviceId, hd.sourcePlatform, hd.seq, hd.unit), ('data', androidId, desktopId, 'android', 1, seedUnit));
      final payload = openAsDesktop(p.text);
      final r = payload['records'] as Map;
      expect((r['entry'] as List).single['status'], 'confirmed');
      expect(((r['vital_sign'] as List).single as Map)['heart_rate'], 82);
      expect((r['patient'] as List), isEmpty, reason: 'seed patients are not the phone\'s own');
      expect((r['practitioner'] as List).single, {'id': 'pr-park', 'name': 'Jordan Park', 'initials': 'JP', 'role': 'RN', 'active': true});
      expect(p.text.contains('pin_hash'), isFalse);
      expect(jsonEncode(payload).contains('pbkdf2'), isFalse);
      expect(payload['downtime'], isNull);
      expect(payload['reconciliations'], isEmpty);
      expect(payload['unsupported'], {'draft': 2, 'note': 1});
      // Nothing recorded before the file is saved; only its sequence number was reserved.
      expect(h.app.store.count('m_transfer_log'), 0);
      expect(trustedPeer(h.app.store)!.seqOut, 1);
      recordExport(h.app.ctx(), p, wallIso: h.app.wallIso);
      expect(trustedPeer(h.app.store)!.seqOut, 1);
      expect(recordsPending(h.app.store, androidId), 0);
      expect(h.app.store.lastAudit()!['action'], 'transfer_export');
      expect(() => recordExport(h.app.ctx(), p, wallIso: h.app.wallIso), throwsA(isA<AppError>().having((e) => e.message, 'm', 'This file was already recorded.')));
      final next = buildExport(h.app.ctx(), unit: seedUnit, wallUtc: DateTime.utc(2026, 11, 30, 15, 8));
      expect(parseTransferFile(next.text).header.seq, 2);
    });

    test('export through the save screen: cancelled = nothing recorded; saved = recorded', () async {
      h.bridge.saveCancelled = true;
      expect(await h.app.exportTransfer(), isNull);
      expect(h.app.store.count('m_transfer_log'), 0);
      h.bridge.saveCancelled = false;
      final name = await h.app.exportTransfer();
      expect(name, endsWith('.cbx'));
      expect(h.bridge.saved.single.$2, kTransferMime);
      expect(h.app.store.count('m_transfer_log'), 1);
    });

    test('R12: a sequence number is never reused for another package, even when a save failed or was cancelled', () async {
      h.bridge.saveCancelled = true;
      await h.app.exportTransfer();
      h.bridge.saveCancelled = false;
      h.bridge.saveError = Exception('disk full');
      await expectLater(h.app.exportTransfer(), throwsA(anything));
      h.bridge.saveError = null;
      await h.app.exportTransfer();
      final seqs = [for (final f in h.bridge.saved) parseTransferFile(String.fromCharCodes(f.$3)).header.seq];
      expect(seqs, [3]);
      expect(trustedPeer(h.app.store)!.seqOut, 3);
      expect(transferLog(h.app.store).single['seq'], 3);
    });

    test('without a paired desktop nothing is made', () async {
      await h.signIn('pr-ellis');
      removePeer(h.app.ctx(), pairingId);
      expect(() => buildExport(h.app.ctx(), unit: seedUnit, wallUtc: DateTime.utc(2026, 11, 30)), throwsA(isA<AppError>()));
    });
  });
}
