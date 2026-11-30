import 'dart:typed_data';

import 'package:clinbridge_practice/core/util.dart';
import 'package:clinbridge_practice/data/native.dart';
import 'package:clinbridge_practice/data/transfer/transfer_repo.dart';
import 'package:clinbridge_practice/ui/router.dart';
import 'package:clinbridge_practice/ui/screens/companion_screens.dart';
import 'package:clinbridge_practice/ui/screens/register_screen.dart';
import 'package:clinbridge_practice/ui/screens/transfer_screens.dart';
import 'package:clinbridge_practice/ui/screens/ward_screens.dart';
import 'package:flutter_test/flutter_test.dart';

import '../integration/journey_test.dart' hide main;
import '../support/host.dart';
import '../support/shots.dart';
import 'pairing_test.dart' show desktopReply;
import 'support.dart';
import 'ui_steps.dart';

/// Device transfer, import summary and result, history, pairing and provisional registration on a 360 × 640 dp phone with
/// text at 130 %: any overflow fails the test. Pictures go to build/shots/transfer_*.png.
const w = 360.0, ht = 640.0, scale = 1.3;

String hanaFile({int seq = 1, String bed = '11A', Object? downtime, Doc headerChanges = const {}}) => desktopFile(
      seq: seq,
      headerChanges: headerChanges,
      records: {
        'patient': [hanaPatient()],
        'encounter': [hanaEncounter('enc-hana0001', 'pt-hana0001', bed)],
        'entry': [vitalEntry('e-desk-1', 'pt-hana0001', 'enc-hana0001')],
        'vital_sign': [vitalRow('vs-desk-1', 'e-desk-1')],
      },
      downtime: downtime ?? downtimeState('dt-desk-1', 'down', 1),
    );

void main() {
  visual('device transfer → import summary → result → patient list with the received desktop status', (t) async {
    final h = await real(t, () => pairedPhone());
    addTearDown(h.dispose);
    await real(t, () => h.signIn('pr-park'));
    await pumpPhone(t, h, home: const WardScreen(), width: w, height: ht, textScale: scale);
    expect(find.byType(DesktopStatusLine), findsOneWidget);
    expect(find.textContaining('Desktop: '), findsNothing, reason: 'no desktop status before a file brought one');
    expect(find.text('Register patient'), findsNothing, reason: 'the phone is not down');
    await openDeviceTransfer(t);
    expect(kv('Device'), 'Test desk laptop');
    expect(kv('Last transfer'), 'None');
    expect(kv('Conflicts'), '0');
    await shotTop(t, 'transfer_device');

    await pickForImport(t, h, hanaFile());
    expect(find.byType(ImportSummaryScreen), findsOneWidget);
    expect(h.app.store.get('patient', 'pt-hana0001'), isNull, reason: 'nothing saved before Import');
    expect(kv('From'), 'Test desk laptop');
    expect(kv('Unit'), seedUnit);
    expect(kv('Patients'), '1 (1 new)');
    expect(kv('Observations'), '1 (1 new)');
    expect(kv('Downtime change'), 'System down (rev 1)');
    expect(kv('Conflicts'), '0');
    await shotTop(t, 'transfer_import_summary');

    await confirmImport(t);
    expect(kv('Imported'), isNot('0'));
    expect(kv('Conflicts'), '0');
    expect(kv('Rejected'), '0');
    expect(kv('Last transfer'), isNot('None'));
    await shotTop(t, 'transfer_import_result');
    expect(h.app.store.get('patient', 'pt-hana0001'), isNotNull);

    await press(t, 'Patient list');
    expect(find.byType(WardScreen), findsOneWidget);
    expect(find.textContaining(RegExp(r'^Desktop: System down · as of ')), findsOneWidget);
    expect(find.textContaining('live'), findsNothing);
    expect(find.text('Register patient'), findsOneWidget, reason: 'an RN while the desktop says System down');
    await write(t, 'Search patient, bed, or MRN', 'Penrose');
    expect(card('Penrose'), findsOneWidget);
    await shotTop(t, 'transfer_ward_status');
    await done(t, h);
  });

  visual('a file for another phone: one short sentence, nothing changed; re-import refused as already imported', (t) async {
    final h = await real(t, () => pairedPhone());
    addTearDown(h.dispose);
    await real(t, () => h.signIn('pr-park'));
    await pumpPhone(t, h, home: const DeviceTransferScreen(), width: w, height: ht, textScale: scale);
    final before = h.app.store.count('audit_log');
    await pickForImport(t, h, hanaFile(headerChanges: {'recipient_device_id': otherId}));
    expect(find.byType(ImportSummaryScreen), findsNothing);
    expect(find.text('This file is not for this phone. Nothing was changed.'), findsOneWidget);
    expect(h.app.store.count('audit_log'), before);
    expect(h.app.store.get('patient', 'pt-hana0001'), isNull);
    await shotTop(t, 'transfer_error');

    final good = hanaFile();
    h.app.applyImport(h.app.previewImport(good));
    h.app.saved();
    await settle(t);
    await pickForImport(t, h, good);
    expect(find.textContaining('Already imported'), findsOneWidget);
    await done(t, h);
  });

  visual('history lists bed conflicts; an RN marks them reviewed; an LPN reads only', (t) async {
    final h = await real(t, () => pairedPhone());
    addTearDown(h.dispose);
    await real(t, () => h.signIn('pr-park'));
    h.app.applyImport(h.app.previewImport(hanaFile(bed: '4B')));
    expect(openConflicts(h.app.store), isNotEmpty);
    await pumpPhone(t, h, home: const DeviceTransferScreen(), width: w, height: ht, textScale: scale);
    expect(kv('Conflicts'), '${openConflicts(h.app.store).length}');
    await press(t, 'History');
    expect(find.byType(TransferHistoryScreen), findsOneWidget);
    expect(find.text('Bed conflict'), findsWidgets);
    await shotTop(t, 'transfer_history');
    final open = openConflicts(h.app.store).length;
    await press(t, 'Reviewed');
    expect(openConflicts(h.app.store).length, open - 1);
    expect(h.app.store.where('audit_log', 'action', 'transfer_review'), hasLength(1));

    await real(t, () => h.signIn('pr-whitfield'));
    await pumpPhone(t, h, home: const TransferHistoryScreen(), width: w, height: ht, textScale: scale);
    expect(find.text('Reviewed'), findsNothing);
    await pumpPhone(t, h, home: const DeviceTransferScreen(), width: w, height: ht, textScale: scale);
    expect(btn(t, 'Import').onTap, isNull);
    expect(btn(t, 'Export').onTap, isNull);
    expect(find.text('Pair again'), findsNothing);
    await done(t, h);
  });

  visual('pairing (admin): save request, import reply, compare the code; an RN cannot open it', (t) async {
    final h = await real(t, () => Harness.make().ready());
    addTearDown(h.dispose);
    debugSetDeviceId(h.app.store, androidId);
    await real(t, () => h.signIn('pr-park'));
    await pumpPhone(t, h, home: const DeviceTransferScreen(), width: w, height: ht, textScale: scale);
    expect(kv('Device'), 'Not paired');
    expect(find.text('Pair desktop'), findsNothing, reason: 'an RN does not pair');
    expect(btn(t, 'Import').onTap, isNull);
    expect(() => Go.pair(ctxOf(t)), throwsA(isA<NotAllowedError>()));

    await real(t, () => h.signIn('pr-ellis'));
    await pumpPhone(t, h, home: const DeviceTransferScreen(), width: w, height: ht, textScale: scale);
    await press(t, 'Pair desktop');
    expect(find.byType(PairScreen), findsOneWidget);
    await shotTop(t, 'transfer_pair_start');
    await press(t, 'Save pairing request', wait: true);
    // R9: an admin can cancel a pairing that is waiting; its private key is deleted.
    final first = openPairing(h.app.store)!.id;
    await press(t, 'Cancel pairing', wait: true);
    expect(openPairing(h.app.store), isNull);
    expect(h.app.store.get('m_transfer_peer', first)!['own_private_key'], isNull);
    await press(t, 'Save pairing request', wait: true);
    final request = h.bridge.saved.last;
    expect(request.$1, endsWith('.cbx'));
    final text = String.fromCharCodes(request.$3);
    h.bridge.pickedFile = PickedFile(Uint8List.fromList(desktopReply(text).codeUnits), 'reply.cbx');
    await press(t, 'Import reply', wait: true);
    expect(find.text('Same code on the desktop?'), findsOneWidget);
    await shotTop(t, 'transfer_pair_code');
    await press(t, 'Codes match', wait: true);
    expect(trustedPeer(h.app.store)!.deviceId, desktopId);
    expect(find.byType(DeviceTransferScreen), findsOneWidget);
    expect(kv('Device'), 'Test desk laptop');
    await shotTop(t, 'transfer_device_admin');
    await done(t, h);
  });

  visual('provisional registration: RN while System down, at 360 dp and text 130 %; Provisional on card and chart', (t) async {
    final h = await real(t, () => pairedPhone());
    addTearDown(h.dispose);
    await real(t, () => h.signIn('pr-ellis'));
    h.app.applyImport(h.app.previewImport(desktopFile(seq: 1, downtime: downtimeState('dt-desk-1', 'down', 1))));
    for (final who in ['pr-whitfield', 'pr-ellis']) {
      await real(t, () => h.signIn(who));
      await pumpPhone(t, h, home: who == 'pr-ellis' ? const MoreScreen() : const WardScreen(), width: w, height: ht, textScale: scale);
      expect(find.text('Register patient'), findsNothing, reason: who);
      expect(() => Go.register(ctxOf(t)), who == 'pr-ellis' ? throwsA(isA<NotAllowedError>()) : returnsNormally);
    }
    await real(t, () => h.signIn('pr-park'));
    await pumpPhone(t, h, home: const WardScreen(), width: w, height: ht, textScale: scale);
    await registerOnScreen(t, shotName: 'transfer_register');
    await shotTop(t, 'transfer_register_chart');
    final p = h.app.store.all('patient').where((p) => p['family_name'] == 'Thorne').single;
    expect((p['given_name'], p['origin'], p['identity_status'], p['allergy_status']), ('Rowan', 'nurse_provisional', 'pending_verification', 'none_known'));
    await toWard(t);
    await write(t, 'Search patient, bed, or MRN', 'Thorne');
    expect(find.byType(ProvisionalTag), findsOneWidget);
    await shotTop(t, 'transfer_register_ward');
    await done(t, h);
  });

  // Faults seen on the phone, 30 Nov 2026: Back after saving showed the filled form again, and the check said
  // "FROM SNAPSHOT …" for a patient registered on this phone.
  visual('after saving a provisional patient: the check names this phone; Back goes to the ward, never to the filled form', (t) async {
    final h = await real(t, () => pairedPhone());
    addTearDown(h.dispose);
    await real(t, () => h.signIn('pr-ellis'));
    h.app.applyImport(h.app.previewImport(desktopFile(seq: 1, downtime: downtimeState('dt-desk-1', 'down', 1))));
    await real(t, () => h.signIn('pr-park'));
    await pumpPhone(t, h, home: const WardScreen(), width: w, height: ht, textScale: scale);
    await registerOnScreen(t, openChart: false);
    expect(find.textContaining(RegExp(r'^PROVISIONAL, REGISTERED ON THIS PHONE \d\d:\d\d, ')), findsOneWidget);
    expect(find.textContaining('FROM SNAPSHOT'), findsNothing);
    await shotTop(t, 'transfer_register_verify');
    await back(t);
    expect(find.byType(RegisterPatientScreen), findsNothing);
    expect(find.byType(VerifyPatientScreen), findsNothing);
    expect(find.byType(WardScreen), findsOneWidget);
    expect(h.app.store.where('audit_log', 'action', 'patient_registered_provisional'), hasLength(1), reason: 'saved once');
    await done(t, h);
  });

  visual('registration form: missing values are named, nothing saved', (t) async {
    final h = await real(t, () => pairedPhone());
    addTearDown(h.dispose);
    await real(t, () => h.signIn('pr-ellis'));
    h.app.applyImport(h.app.previewImport(desktopFile(seq: 1, downtime: downtimeState('dt-desk-1', 'down', 1))));
    await real(t, () => h.signIn('pr-park'));
    await pumpPhone(t, h, home: const WardScreen(), width: w, height: ht, textScale: scale);
    await press(t, 'Register patient');
    await press(t, 'Save provisional patient');
    expect(find.text('Birth date is not valid.'), findsOneWidget);
    expect(find.text('Pick a reason.'), findsOneWidget);
    expect(find.text('Pick a free bed.'), findsOneWidget);
    expect(h.app.store.where('audit_log', 'action', 'patient_registered_provisional'), isEmpty);
    await done(t, h);
  });
}
