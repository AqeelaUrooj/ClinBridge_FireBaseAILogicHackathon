import 'package:clinbridge_practice/data/repos/ops.dart' as ops;
import 'package:clinbridge_practice/data/schema.dart';
import 'package:clinbridge_practice/data/transfer/transfer_repo.dart';
import 'package:clinbridge_practice/ui/screens/transfer_screens.dart';
import 'package:flutter_test/flutter_test.dart';

import '../integration/journey_test.dart' hide main;
import '../support/shots.dart';
import '../transfer/ui_steps.dart';
import 'e2e_support.dart';

/// A2 (Android), on the phone A1 kept: import d2a-3.cbx (Back online, revision 2, the provisional patient reconciled),
/// then the older d2a-2.cbx (sequence 2, revision 1: the status stays Back online), then d2a-3 again (already imported).
void main() {
  e2eStep('A2 import d2a-3 (Back online, reconciled), older d2a-2, d2a-3 again refused', ['d2a-3.cbx', 'd2a-2.cbx', 'hana.json', 'provisional.json', 'android/practice.db'], (t) async {
    final hana = e2eJson('hana.json'), prov = e2eJson('provisional.json');
    final provId = prov['patient_id'] as String, pulseId = prov['pulse_entry_id'] as String;
    final h = await reopenPhone(t);
    await signIn(t, park);
    final s = h.app.store;
    expect(s.get('patient', provId)!['identity_status'], 'pending_verification');
    final provVitals = [for (final e in s.where('entry', 'patient_id', provId)) e['id']];
    expect(provVitals, isNotEmpty);

    // d2a-3: Back online, revision 2; the provisional patient reconciled on the same id.
    await openDeviceTransfer(t);
    await pickForImport(t, h, e2eFile('d2a-3.cbx'), name: 'd2a-3.cbx');
    expect(kv('Downtime change'), 'Back online (rev 2)');
    await confirmImport(t);
    expect(kv('Rejected'), '0');
    var st = receivedStatus(s)!;
    expect((st['incident_id'], st['phase'], st['revision']), (hana['downtime_incident_id'], 'online', 2));
    final p = Patient(s.get('patient', provId)!);
    expect((p.given, p.family, p.identityStatus, p.provisional), ('Rowan', 'Thorne', 'reconciled', false));
    expect([for (final e in s.where('entry', 'patient_id', provId)) e['id']], provVitals, reason: 'observations stay linked to the same id');
    expect(s.get('entry', pulseId)!['patient_id'], hana['patient_id']);
    expect(ops.derivePhase(ops.currentEvent(s)), ops.Phase.online);
    await t.binding.handlePopRoute();
    await settle(t);

    // d2a-2 (sequence 2, revision 1): older than what this phone has; the status stays Back online.
    expect(find.byType(DeviceTransferScreen), findsOneWidget);
    await pickForImport(t, h, e2eFile('d2a-2.cbx'), name: 'd2a-2.cbx');
    expect(find.text('Older file: only new records are added.'), findsOneWidget);
    expect(kv('Downtime change'), 'System down (rev 1) · older file, ignored');
    await confirmImport(t);
    st = receivedStatus(s)!;
    expect((st['phase'], st['revision']), ('online', 2));
    expect(s.get('downtime_event', hana['downtime_incident_id'] as String)!['network_cleared_at'], isNotNull);
    await t.binding.handlePopRoute();
    await settle(t);

    // d2a-3 again: refused, nothing changed.
    final audits = s.count('audit_log');
    await pickForImport(t, h, e2eFile('d2a-3.cbx'), name: 'd2a-3.cbx');
    expect(find.byType(ImportSummaryScreen), findsNothing);
    expect(find.textContaining(RegExp(r'^Already imported on .+\. Nothing was changed\.$')), findsOneWidget);
    expect(s.count('audit_log'), audits);
    expect(trustedPeer(s)!.seqIn, 3);
    await closePhone(t, h);
  });
}
