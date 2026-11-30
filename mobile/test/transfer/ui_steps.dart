import 'dart:convert';
import 'dart:typed_data';

import 'package:clinbridge_practice/data/native.dart';
import 'package:clinbridge_practice/ui/screens/companion_screens.dart';
import 'package:clinbridge_practice/ui/screens/patient_screens.dart';
import 'package:clinbridge_practice/ui/screens/register_screen.dart';
import 'package:clinbridge_practice/ui/screens/transfer_screens.dart';
import 'package:clinbridge_practice/ui/screens/vitals_screens.dart';
import 'package:clinbridge_practice/ui/screens/ward_screens.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../integration/journey_test.dart' hide main;
import '../support/host.dart';
import '../support/shots.dart';

/* What a person does on the Device transfer and registration screens, shared by the widget tests, the journey and the
 * cross-platform steps A1/A2. Real widgets and the real core; the store is only read to check what was saved. */

/// Ward → More → Device transfer.
Future<void> openDeviceTransfer(WidgetTester t) async {
  if (find.byType(WardScreen).evaluate().isNotEmpty) await press(t, sem('More'), last: true);
  expect(find.byType(MoreScreen), findsOneWidget);
  await press(t, 'Device transfer');
  expect(find.byType(DeviceTransferScreen), findsOneWidget);
}

/// Device transfer → Import → the Android picker returns [text] → the summary (nothing saved yet).
Future<void> pickForImport(WidgetTester t, Harness h, String text, {String name = 'clinbridge.cbx'}) async {
  h.bridge.pickedFile = PickedFile(Uint8List.fromList(utf8.encode(text)), name);
  await press(t, 'Import', wait: true);
}

/// Summary → Import → the result page.
Future<void> confirmImport(WidgetTester t) async {
  expect(find.byType(ImportSummaryScreen), findsOneWidget);
  await press(t, 'Import', wait: true);
  await until(t, find.byType(ImportResultScreen));
}

/// The value next to a label on the transfer pages.
String kv(String label) {
  final row = find.ancestor(of: find.text(label), matching: find.byType(Row)).first;
  final texts = find.descendant(of: row, matching: find.byType(Text)).evaluate().map((e) => (e.widget as Text).data ?? '').toList();
  return texts.last;
}

/// From the open chart: + → Record vitals → pulse → review → save.
Future<void> recordPulse(WidgetTester t, int bpm) async {
  expect(find.byType(PatientSummaryScreen), findsOneWidget);
  await add(t, 'Record vitals');
  expect(find.byType(VitalsEditorScreen), findsOneWidget);
  await write(t, find.byKey(const ValueKey('v-heart_rate')), '$bpm');
  await press(t, 'Review entry');
  if (find.byType(VitalsReviewScreen).evaluate().isEmpty) await shotTop(t, 'failed_vitals_editor');
  if (find.byType(VitalsReviewScreen).evaluate().isEmpty) fail('no review page: ${screenText().join(' | ')}');
  await press(t, 'Save on device', twice: true, wait: true);
  expect(find.text('Saved on this phone'), findsWidgets);
}

/// Ward → Register patient → the fictional patient [given] [family] → saved → two-identifier check → chart
/// ([openChart] false: stops on the two-identifier check).
Future<void> registerOnScreen(WidgetTester t, {String given = 'Rowan', String family = 'Thorne', String birth = '1979-04-12', String bed = '9B', String allergy = 'None known', String? shotName, bool openChart = true}) async {
  await press(t, 'Register patient');
  expect(find.byType(RegisterPatientScreen), findsOneWidget);
  await press(t, sem(RegExp(r'^Given name: ')));
  await press(t, sem(given), last: true);
  await press(t, sem(RegExp(r'^Family name: ')));
  await press(t, sem(family), last: true);
  await write(t, 'Birth date', birth);
  await press(t, sem(RegExp(r'^Admission reason: ')));
  await press(t, sem('Fall at home, hip pain (practice scenario)'), last: true);
  await press(t, sem(RegExp(r'^Bed: ')));
  await press(t, sem('Bed $bed'), last: true);
  await press(t, sem(allergy));
  if (shotName != null) await shotTop(t, shotName);
  await press(t, 'Save provisional patient', wait: true);
  await until(t, find.byType(VerifyPatientScreen));
  expect(find.byType(ProvisionalTag), findsWidgets);
  if (!openChart) return;
  await verifyBoth(t);
  expect(find.byType(PatientSummaryScreen), findsOneWidget);
  expect(find.byType(ProvisionalTag), findsWidgets);
}

/// Picture of the page from its top.
Future<void> shotTop(WidgetTester t, String name) async {
  final s = find.byType(Scrollable);
  if (s.evaluate().isNotEmpty) {
    final st = t.state<ScrollableState>(s.first);
    st.position.jumpTo(0);
    await t.pump();
  }
  await shot(t, name);
}
