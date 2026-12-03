import 'package:clinbridge_practice/core/util.dart';
import 'package:clinbridge_practice/data/repos/entries.dart';
import 'package:clinbridge_practice/data/repos/ops.dart';
import 'package:clinbridge_practice/data/repos/registration.dart';
import 'package:clinbridge_practice/data/schema.dart';
import 'package:clinbridge_practice/data/transfer/transfer_repo.dart';
import 'package:flutter_test/flutter_test.dart';

import '../support/host.dart';
import 'support.dart';

/// Owner decision 3: provisional registration, RN only, only while the phone shows System down.
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late Harness h;
  setUp(() async => h = await pairedPhone());
  tearDown(() => h.dispose());

  const rowan = Registration(given: 'Rowan', family: 'Thorne', birthDate: '1979-04-12', sex: 'male', reason: 'Fall at home, hip pain (practice scenario)', bed: '9B', allergyStatus: 'documented', substance: 'Latex');

  /// The paired desktop says System down (the phone follows the desktop's status; owner decision 1).
  Future<void> down() async {
    await h.signIn('pr-ellis');
    h.app.applyImport(h.app.previewImport(desktopFile(seq: 1, downtime: downtimeState('dt-desk-1', 'down', 1))));
    expect(h.app.phase, Phase.down);
  }

  test('RN while System down: saved with protocol ids, provisional fields, allergy, audit rows', () async {
    await down();
    await h.signIn('pr-park');
    final id = registerProvisional(h.app.ctx(), rowan, unit: h.app.unit);
    final s = h.app.store;
    expect(id, matches(RegExp(r'^pt-[0-9a-f]{16}$')));
    final p = s.get('patient', id)!;
    expect((p['origin'], p['identifier_kind'], p['identity_status'], p['allergy_status']), ('nurse_provisional', 'local_temporary', 'pending_verification', 'documented'));
    expect(p['mrn'], matches(RegExp(r'^TMP-[0-9A-F]{6}$')));
    expect(Patient(p).provisional, isTrue);
    final enc = s.where('encounter', 'patient_id', id).single;
    expect(enc['id'], matches(RegExp(r'^enc-[0-9a-f]{16}$')));
    expect((enc['bed'], enc['unit'], enc['status'], enc['admit_reason']), ('9B', h.app.unit, 'active', rowan.reason));
    expect(s.where('allergy', 'patient_id', id).single['substance'], 'Latex');
    expect(s.where('audit_log', 'action', 'patient_registered_provisional').single['entity'], 'patient/$id');
    expect(s.where('audit_log', 'action', 'bed_assigned'), hasLength(1));
    expect(registeredHere(s), {id});
    expect(freeBeds(s, h.app.unit).contains('9B'), isFalse);
  });

  test('identity verification is still required before charting the new patient', () async {
    await down();
    await h.signIn('pr-park');
    final id = registerProvisional(h.app.ctx(), rowan, unit: h.app.unit);
    expect(() => createEntry(h.app.ctx(), type: 'vital_sign', patientId: id, careTime: h.app.nowIso, values: {'heart_rate': 88}, clientKey: 'k'), throwsA(isA<StaleContextError>()));
    final c = h.verified(id);
    final e = createEntry(c, type: 'vital_sign', patientId: id, careTime: h.app.nowIso, values: {'heart_rate': 88}, clientKey: 'k');
    expect(e.patientId, id);
  });

  test('LPN and admin may not register; an RN may not outside System down', () async {
    await h.signIn('pr-park');
    expect(h.app.phase, Phase.online);
    expect(() => registerProvisional(h.app.ctx(), rowan, unit: h.app.unit), throwsA(isA<NotAllowedError>().having((e) => e.message, 'm', 'Only while the system is down.')));
    await down();
    for (final who in ['pr-whitfield', 'pr-ellis']) {
      await h.signIn(who);
      expect(() => registerProvisional(h.app.ctx(), rowan, unit: h.app.unit), throwsA(isA<NotAllowedError>()), reason: who);
      expect(registrationBlocked(h.app.store, h.app.user), isNotNull);
    }
    expect(h.app.store.where('audit_log', 'action', 'patient_registered_provisional'), isEmpty);
  });

  test('registration also works during the phone\'s own practice outage when no desktop is paired', () async {
    final local = await Harness.make().ready();
    addTearDown(local.dispose);
    await local.signIn('pr-ellis');
    startPracticeOutage(local.app.ctx());
    await local.signIn('pr-park');
    expect(registerProvisional(local.app.ctx(), rowan, unit: local.app.unit), startsWith('pt-'));
  });

  test('R2: once the desktop says Back online or ended, the phone\'s own open outage does not allow registration', () async {
    await down();
    await h.signIn('pr-park');
    h.app.applyImport(h.app.previewImport(desktopFile(seq: 2, downtime: downtimeState('dt-desk-1', 'online', 2))));
    expect(registrationBlocked(h.app.store, h.app.user), 'Only while the system is down.');
    h.app.applyImport(h.app.previewImport(desktopFile(seq: 3, downtime: downtimeState('dt-desk-1', 'ended', 3))));
    expect(h.app.store.get('downtime_event', 'dt-2026-11-14')!['ended_at'], isNull, reason: 'the phone\'s own seed outage is still open');
    expect(h.app.phase, Phase.ready);
    expect(() => registerProvisional(h.app.ctx(), rowan, unit: h.app.unit), throwsA(isA<NotAllowedError>()));
  });

  test('possible duplicate (same name and birth date) or a taken bed needs an explicit confirmation', () async {
    await down();
    await h.signIn('pr-park');
    final first = registerProvisional(h.app.ctx(), rowan, unit: h.app.unit);
    final again = const Registration(given: 'Rowan', family: 'Thorne', birthDate: '1979-04-12', sex: 'male', reason: 'Fall at home, hip pain (practice scenario)', bed: '9C', allergyStatus: 'unknown');
    expect(() => registerProvisional(h.app.ctx(), again, unit: h.app.unit), throwsA(isA<DuplicateWarning>().having((e) => e.warnings.single, 'w', startsWith('Same name and birth date'))));
    expect(h.app.store.where('audit_log', 'action', 'patient_registered_provisional'), hasLength(1));
    final second = registerProvisional(h.app.ctx(), again, unit: h.app.unit, confirmed: true);
    expect(second, isNot(first));
    final taken = const Registration(given: 'Avery', family: 'Calloway', birthDate: '1990-01-01', sex: 'female', reason: 'Fall at home, hip pain (practice scenario)', bed: '4B', allergyStatus: 'none_known');
    expect(() => registerProvisional(h.app.ctx(), taken, unit: h.app.unit), throwsA(isA<DuplicateWarning>().having((e) => e.warnings.single, 'w', 'Bed 4B already has a patient.')));
  });

  test('only generated fictional names, a valid birth date, a listed reason and bed', () async {
    await down();
    await h.signIn('pr-park');
    Registration r({String given = 'Rowan', String family = 'Thorne', String birth = '1979-04-12', String bed = '9B', String reason = 'Fall at home, hip pain (practice scenario)', String allergy = 'unknown', String? sub}) =>
        Registration(given: given, family: family, birthDate: birth, sex: 'male', reason: reason, bed: bed, allergyStatus: allergy, substance: sub);
    for (final bad in [r(family: 'Example'), r(given: 'Sam'), r(birth: '2031-01-01'), r(birth: '1979-02-30'), r(bed: '99Z'), r(reason: 'typed text'), r(allergy: 'documented')]) {
      expect(() => registerProvisional(h.app.ctx(), bad, unit: h.app.unit), throwsA(isA<AppError>()));
    }
    expect(h.app.store.where('audit_log', 'action', 'patient_registered_provisional'), isEmpty);
  });

  test('desktop reconciliation updates the identity of that same id; its observations stay linked', () async {
    await down();
    await h.signIn('pr-park');
    final id = registerProvisional(h.app.ctx(), rowan, unit: h.app.unit);
    final c = h.verified(id);
    final e = createEntry(c, type: 'vital_sign', patientId: id, careTime: h.app.nowIso, values: {'heart_rate': 88}, clientKey: 'k');
    final p = h.app.store.get('patient', id)!;
    final reconciled = {...p, 'identity_status': 'reconciled', 'mrn': 'DK-009001', 'identifier_kind': 'hospital_mrn'};
    final out = h.app.applyImport(h.app.previewImport(desktopFile(seq: 2, records: {'patient': [reconciled]}, reconciliations: [
      {'patient_id': id, 'identity_status': 'reconciled', 'mrn': 'DK-009001', 'identifier_kind': 'hospital_mrn', 'reviewed_by': 'pr-ellis', 'reviewed_at': '2026-11-30T15:00:00.000Z'},
    ])));
    expect(out.patientsUpdated, 1);
    final now = Patient(h.app.store.get('patient', id)!);
    expect((now.mrn, now.identityStatus, now.provisional, now.given, now.family), ('DK-009001', 'reconciled', false, 'Rowan', 'Thorne'));
    expect(h.app.store.get('entry', e.id)!['patient_id'], id);
    expect(h.app.store.count('patient'), 11, reason: 'no new patient was made');
  });
  /* Fault seen on the phone, 30 Nov 2026: the two-identifier check said "FROM SNAPSHOT 03:00, 14 NOV 2026" for every
   * patient. It now names the record's real source from the stored provenance. */
  group('two-identifier check: where the record came from', () {
    test('a patient of the Practice snapshot keeps the snapshot line', () async {
      final s = h.app.store;
      final taken = s.all('snapshot').single['taken_at'] as String;
      final seeded = s.all('patient').firstWhere((p) => p['origin'] != 'nurse_provisional')['id'] as String;
      expect(patientSourceLine(s, seeded), startsWith('FROM SNAPSHOT '));
      expect(patientSourceLine(s, seeded), contains(taken.substring(11, 16)));
    });

    test('a patient received in a desktop file: the desktop file and its time, not the snapshot', () async {
      await h.signIn('pr-ellis');
      h.app.applyImport(h.app.previewImport(desktopFile(seq: 1, records: {'patient': [hanaPatient()], 'encounter': [hanaEncounter()]})));
      // The file was written at 14:05 UTC = 09:05 on the Practice clock (UTC-05:00).
      expect(patientSourceLine(h.app.store, 'pt-hana0001'), 'FROM DESKTOP FILE 09:05, 30 NOV 2026');
    });

    test('a provisional patient registered on this phone: provisional, registered on this phone, with its time', () async {
      await down();
      await h.signIn('pr-park');
      final id = registerProvisional(h.app.ctx(), rowan, unit: h.app.unit);
      final admit = h.app.store.where('encounter', 'patient_id', id).single['admit_time'] as String;
      final line = patientSourceLine(h.app.store, id);
      expect(line, startsWith('PROVISIONAL, REGISTERED ON THIS PHONE ${admit.substring(11, 16)}, '));
      expect(line, isNot(contains('SNAPSHOT')));
    });

    test('registered on this phone and then reconciled by a desktop file: both, with the file time', () async {
      await down();
      await h.signIn('pr-park');
      final id = registerProvisional(h.app.ctx(), rowan, unit: h.app.unit);
      final p = h.app.store.get('patient', id)!;
      h.app.applyImport(h.app.previewImport(desktopFile(seq: 2, records: {'patient': [{...p, 'identity_status': 'reconciled', 'mrn': 'DK-009001', 'identifier_kind': 'hospital_mrn'}]}, reconciliations: [
        {'patient_id': id, 'identity_status': 'reconciled', 'mrn': 'DK-009001', 'identifier_kind': 'hospital_mrn', 'reviewed_by': 'pr-ellis', 'reviewed_at': '2026-11-30T15:00:00.000Z'},
      ])));
      final line = patientSourceLine(h.app.store, id);
      expect(line, startsWith('REGISTERED ON THIS PHONE '));
      expect(line, endsWith(', RECONCILED BY DESKTOP FILE 09:05, 30 NOV 2026'));
      expect(line, isNot(contains('PROVISIONAL')));
    });

    test('an unknown patient id gives no line', () => expect(patientSourceLine(h.app.store, 'pt-none'), ''));
  });
}
