import 'package:clinbridge_practice/data/repos/ops.dart' as ops;
import 'package:clinbridge_practice/data/repos/registration.dart';
import 'package:clinbridge_practice/data/schema.dart';
import 'package:clinbridge_practice/data/transfer/protocol.dart';
import 'package:clinbridge_practice/data/transfer/transfer_repo.dart';
import 'package:clinbridge_practice/ui/screens/ward_screens.dart';
import 'package:flutter_test/flutter_test.dart';

import '../integration/journey_test.dart' hide main;
import '../transfer/support.dart';
import '../transfer/ui_steps.dart';
import 'e2e_support.dart';

/// A1 (Android): import the desktop's d2a-1.cbx, chart pulse 82 for Hana Penrose as Jordan Park, register a provisional
/// fictional patient while the system is down, save a2d-1.cbx for the desktop, restart and find everything again.
void main() {
  e2eStep('A1 import d2a-1, pulse 82, provisional patient, export a2d-1, restart', ['d2a-1.cbx', 'hana.json'], (t) async {
    final hana = e2eJson('hana.json');
    final hanaId = hana['patient_id'] as String, encId = hana['encounter_id'] as String;
    var h = await freshPhone(t);
    final s0 = h.app.store;
    expect(s0.get('patient', hanaId), isNull, reason: 'Hana is not on a new phone');
    expect(s0.all('patient').where((p) => p['given_name'] == 'Hana' && p['family_name'] == 'Penrose'), isEmpty);

    // Jordan Park signs in with the real PIN flow.
    await signIn(t, park);
    expect(h.app.user!.id, 'pr-park');

    // Import d2a-1 through Device transfer.
    await openDeviceTransfer(t);
    await pickForImport(t, h, e2eFile('d2a-1.cbx'), name: 'd2a-1.cbx');
    expect(kv('Unit'), hana['unit']);
    expect(kv('Downtime change'), 'System down (rev 1)');
    expect(h.app.store.get('patient', hanaId), isNull, reason: 'nothing saved before Import');
    await confirmImport(t);
    expect(kv('Rejected'), '0');
    final s = h.app.store;
    final p = Patient(s.get('patient', hanaId)!);
    expect((p.given, p.family, p.mrn, p.birthDate), ('Hana', 'Penrose', hana['mrn'], hana['birth_date']));
    final enc = s.get('encounter', encId)!;
    expect((enc['patient_id'], enc['bed'], enc['unit']), (hanaId, hana['bed'], hana['unit']));
    final st = receivedStatus(s)!;
    expect((st['incident_id'], st['phase'], st['revision']), (hana['downtime_incident_id'], 'down', 1));
    final ev = ops.currentEvent(s)!;
    expect((ev.id, ev.fromDesktop, ev.revision), (hana['downtime_incident_id'], true, 1));
    expect(() => ops.clearNetwork(h.app.ctx(), const [], pinOk: true), throwsA(anything), reason: 'the desktop owns this incident');

    // Find Hana in the patient list, check two identifiers, record pulse 82.
    await press(t, 'Patient list');
    expect(find.byType(WardScreen), findsOneWidget);
    expect(find.textContaining('Desktop: System down · as of'), findsOneWidget);
    await openPatient(t, 'Penrose');
    await recordPulse(t, 82);
    final pulse = entriesOf(h, hanaId, 'vital_sign').where((x) => x.entry.deviceId == androidId).single;
    expect((pulse.vital.heartRate, pulse.entry.performerId, pulse.entry.m['encounter_id'], pulse.entry.status), (82, 'pr-park', encId, 'confirmed'));

    // Provisional registration of a fictional patient, then one vital sign for that patient.
    await toWard(t);
    final bed = freeBeds(s, hana['unit'] as String).last;
    await registerOnScreen(t, bed: bed);
    final rowan = Patient(s.all('patient').singleWhere((x) => x['given_name'] == 'Rowan' && x['family_name'] == 'Thorne'));
    expect((rowan.origin, rowan.identityStatus, rowan.provisional), ('nurse_provisional', 'pending_verification', true));
    expect(rowan.id, matches(RegExp(r'^pt-[0-9a-f]{16}$')));
    await recordPulse(t, 76);
    final rowanVital = entriesOf(h, rowan.id, 'vital_sign').single;

    // Save the file for the desktop.
    await toWard(t);
    await openDeviceTransfer(t);
    expect(kv('Records pending'), '2');
    await press(t, 'Export', wait: true);
    final text = String.fromCharCodes(h.bridge.saved.last.$3);
    final hd = parseTransferFile(text).header;
    expect((hd.kind, hd.sourceDeviceId, hd.sourcePlatform, hd.recipientDeviceId, hd.seq), ('data', androidId, 'android', desktopId, 1));
    final payload = openAsDesktop(text);
    expect(payload['downtime'], isNull);
    final ids = {for (final e in (payload['records'] as Map)['entry'] as List) e['id']};
    expect(ids, {pulse.entry.id, rowanVital.entry.id});
    expect({for (final x in (payload['records'] as Map)['patient'] as List) x['id']}, {rowan.id});
    e2eWrite('a2d-1.cbx', text);
    expect(kv('Records pending'), '0');

    // Restart: the store, the received status and the transfer log are still there.
    await closePhone(t, h);
    h = await reopenPhone(t);
    await signIn(t, park);
    final s2 = h.app.store;
    expect(s2.get('patient', hanaId), isNotNull);
    expect(s2.get('patient', rowan.id)!['identity_status'], 'pending_verification');
    expect(s2.get('entry', pulse.entry.id)!['patient_id'], hanaId);
    expect(s2.get('entry', rowanVital.entry.id)!['patient_id'], rowan.id);
    expect(receivedStatus(s2)!['revision'], 1);
    expect(transferLog(s2).map((l) => l['direction']).toSet(), {'in', 'out'});
    expect(recordsPending(s2, androidId), 0);
    expect(trustedPeer(s2)!.seqIn, 1);
    await closePhone(t, h);
  });
}
