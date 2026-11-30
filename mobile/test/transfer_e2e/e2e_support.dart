import 'dart:convert';
import 'dart:io';

import 'package:clinbridge_practice/data/native.dart';
import 'package:clinbridge_practice/data/transfer/transfer_repo.dart';
import 'package:clinbridge_practice/ui/screens/entry_screens.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import '../integration/journey_test.dart' hide main;
import '../support/host.dart';
import '../support/shots.dart';
import '../transfer/support.dart';

/* Cross-platform steps A1/A2 of scripts/transfer-e2e.mjs: REAL sealed files written by the desktop (D1/D2) are imported
 * here and the phone's file is written for the desktop. Skipped unless TRANSFER_E2E_DIR is set and the input exists.
 *
 * The phone's encrypted store is kept between A1 and A2 in $TRANSFER_E2E_DIR/android/ (practice.db, vault.json and the
 * key of the fake test key store, keystore.test-key). Fictional Practice data and TEST keys only. */

final String? e2eDir = Platform.environment['TRANSFER_E2E_DIR'];

/// Null when the step can run; else why it is skipped.
String? e2eSkip(List<String> inputs) {
  final d = e2eDir;
  if (d == null || d.isEmpty) return 'TRANSFER_E2E_DIR is not set';
  for (final f in inputs) {
    if (!File('$d/$f').existsSync()) return '$f is missing in TRANSFER_E2E_DIR';
  }
  return null;
}

String e2eFile(String name) => File('${e2eDir!}/$name').readAsStringSync();
void e2eWrite(String name, String text) => File('${e2eDir!}/$name').writeAsStringSync(text);
Map<String, dynamic> e2eJson(String name) => jsonDecode(e2eFile(name)) as Map<String, dynamic>;

Directory get phoneDir => Directory('${e2eDir!}/android');
File get _keyFile => File('${phoneDir.path}/keystore.test-key');

/// A testWidgets that runs only when [inputs] exist in TRANSFER_E2E_DIR.
void e2eStep(String name, List<String> inputs, Future<void> Function(WidgetTester t) body) {
  final skip = e2eSkip(inputs);
  if (skip != null) {
    // ignore: avoid_print
    print('transfer e2e skipped: $skip');
  }
  testWidgets(name, (t) async {
    WidgetController.hitTestWarningShouldBeFatal = true;
    await t.runAsync(loadFonts);
    t.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, (c) async => null);
    addTearDown(() => t.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, null));
    await body(t);
  }, skip: skip != null, timeout: const Timeout(Duration(minutes: 5)));
}

/// A1: a fresh phone in $TRANSFER_E2E_DIR/android with device id dev-android-test and the TEST desktop trusted.
Future<Harness> freshPhone(WidgetTester t) async {
  if (phoneDir.existsSync()) phoneDir.deleteSync(recursive: true);
  phoneDir.createSync(recursive: true);
  final h = Harness.make(dir: phoneDir, bridge: FakeBridge(phoneDir.path));
  await pumpPhone(t, h);
  await real(t, () => h.app.boot());
  await settle(t);
  await until(t, find.byType(VaultScreen));
  await press(t, 'Create encrypted Practice store');
  await until(t, find.byType(SelectStaffScreen));
  _keyFile.writeAsBytesSync(h.bridge.keystoreKey!);
  debugSetDeviceId(h.app.store, androidId);
  debugInstallTrustedPeer(h.app.store, pairingId: pairingId, ownDeviceId: androidId, ownPrivateKey: keyOf('android', 'private_key'), peerDeviceId: desktopId, peerPublicKey: keyOf('desktop', 'public_key'), label: 'Desktop: e2e test');
  return h;
}

/// The same phone again after the process ended: the kept files, the passphrase on the vault page.
Future<Harness> reopenPhone(WidgetTester t) async {
  final bridge = FakeBridge(phoneDir.path)..keystoreKey = Uint8List.fromList(_keyFile.readAsBytesSync());
  final h = Harness.make(dir: phoneDir, bridge: bridge);
  await pumpPhone(t, h);
  await real(t, () => h.app.boot());
  await settle(t);
  await until(t, find.byType(VaultScreen));
  await press(t, 'Use practice passphrase');
  await press(t, 'Unlock records');
  await until(t, find.byType(SelectStaffScreen));
  return h;
}

/// Ends the app without deleting the kept store (Harness.dispose would).
Future<void> closePhone(WidgetTester t, Harness h) async {
  await t.pumpWidget(const SizedBox());
  WidgetsBinding.instance.removeObserver(h.app);
  h.app.lockVault();
  await t.pump(const Duration(seconds: 10));
}
