import 'package:clinbridge_practice/data/transfer/protocol.dart';
import 'package:clinbridge_practice/data/transfer/transfer_repo.dart';
import 'package:clinbridge_practice/ui/screens/ward_screens.dart';
import 'package:flutter_test/flutter_test.dart';

import '../transfer/support.dart';
import '../transfer/ui_steps.dart';
import 'journey_test.dart' hide main;

/* Journey across the transfer screens, from the opening page on: real widgets, real core, real SQLCipher, the dataset
 * the installed app ships. A sealed desktop file (TEST keys) is imported, the new patient is found in the patient list,
 * checked with two identifiers and charted, and the phone's file is saved and opened as the desktop would open it. */

void main() {
  journey('transfer: desktop file → summary → import → patient list → verify → pulse 82 → export', (t) async {
    final h = await firstLaunch(t);
    debugSetDeviceId(h.app.store, androidId);
    debugInstallTrustedPeer(h.app.store, pairingId: pairingId, ownDeviceId: androidId, ownPrivateKey: keyOf('android', 'private_key'), peerDeviceId: desktopId, peerPublicKey: keyOf('desktop', 'public_key'));
    await signIn(t, park);

    final file = desktopFile(seq: 1, records: {
      'patient': [hanaPatient()],
      'encounter': [hanaEncounter()],
      'entry': [vitalEntry('e-desk-1', 'pt-hana0001', 'enc-hana0001')],
      'vital_sign': [vitalRow('vs-desk-1', 'e-desk-1')],
    }, downtime: downtimeState('dt-desk-1', 'down', 1));
    await openDeviceTransfer(t);
    await pickForImport(t, h, file);
    expect(kv('Patients'), '1 (1 new)');
    expect(h.app.store.get('patient', 'pt-hana0001'), isNull);
    await confirmImport(t);
    expect(kv('Rejected'), '0');
    await press(t, 'Patient list');
    expect(find.byType(WardScreen), findsOneWidget);
    expect(find.textContaining('Desktop: System down · as of'), findsOneWidget);

    await openPatient(t, 'Penrose');
    await recordPulse(t, 82);
    final mine = entriesOf(h, 'pt-hana0001', 'vital_sign').where((x) => x.entry.deviceId == androidId).single;
    expect((mine.vital.heartRate, mine.entry.performerId, mine.entry.m['encounter_id']), (82, 'pr-park', 'enc-hana0001'));
    expect(recordsPending(h.app.store, androidId), 1);

    await toWard(t);
    await openDeviceTransfer(t);
    expect(kv('Records pending'), '1');
    await press(t, 'Export', wait: true);
    final saved = h.bridge.saved.last;
    expect(saved.$1, matches(RegExp(r'^clinbridge-\d{8}-\d{4}-[0-9a-f]{8}\.cbx$')));
    expect(saved.$2, kTransferMime);
    final text = String.fromCharCodes(saved.$3);
    final hd = parseTransferFile(text).header;
    expect((hd.kind, hd.sourceDeviceId, hd.recipientDeviceId, hd.seq), ('data', androidId, desktopId, 1));
    final payload = openAsDesktop(text);
    expect(payload['downtime'], isNull, reason: 'phone files never carry downtime');
    final sent = ((payload['records'] as Map)['entry'] as List).cast<Map>().where((e) => e['device_id'] == androidId).toList();
    expect(sent.map((e) => e['id']), [mine.entry.id]);
    expect(((payload['records'] as Map)['vital_sign'] as List).cast<Map>().singleWhere((v) => v['entry_id'] == mine.entry.id)['heart_rate'], 82);
    expect(recordsPending(h.app.store, androidId), 0);
    expect(kv('Records pending'), '0');
    return h;
  });
}
