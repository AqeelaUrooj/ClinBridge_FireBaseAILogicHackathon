import 'dart:convert';

import 'package:clinbridge_practice/data/transfer/crypto.dart';
import 'package:clinbridge_practice/data/transfer/protocol.dart';
import 'package:clinbridge_practice/data/transfer/transfer_repo.dart';
import 'package:flutter_test/flutter_test.dart';

import '../support/host.dart';
import 'support.dart';

/// Protocol v1 crypto against the shared vectors (fixtures/transfer/v1-vectors.json): byte for byte.
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final v = vectors;
  final pkg = v['package'] as Map<String, dynamic>;

  test('key pairs: the TEST private keys give the TEST public keys', () {
    for (final d in ['desktop', 'android', 'other']) {
      expect(b64u(keyPairOf(keyOf(d, 'private_key')).publicKey), v['devices'][d]['public_key'], reason: d);
    }
  });

  test('ECDH x coordinate, pair key and the 6-digit code match the vectors from both sides', () {
    final z1 = ecdhShared(keyOf('android', 'private_key'), keyOf('desktop', 'public_key'));
    final z2 = ecdhShared(keyOf('desktop', 'private_key'), keyOf('android', 'public_key'));
    expect(b64u(z1), v['ecdh_shared']);
    expect(b64u(z2), v['ecdh_shared']);
    final k1 = pairKey(z1, pairingId: pairingId, dataset: 'practice', deviceA: androidId, deviceB: desktopId);
    final k2 = pairKey(z2, pairingId: pairingId, dataset: 'practice', deviceA: desktopId, deviceB: androidId);
    expect(b64u(k1), v['pair_key']);
    expect(b64u(k2), v['pair_key']);
    expect(lowHigh(androidId, desktopId), ('dev-android-test', 'dev-desktop-test'));
    expect('clinbridge-transfer/v1/pair|practice|${lowHigh(androidId, desktopId).$1}|${lowHigh(androidId, desktopId).$2}', v['pair_info']);
    final a = sasCode(pairingId: pairingId, deviceA: androidId, pubA: keyOf('android', 'public_key'), deviceB: desktopId, pubB: keyOf('desktop', 'public_key'));
    final b = sasCode(pairingId: pairingId, deviceA: desktopId, pubA: keyOf('desktop', 'public_key'), deviceB: androidId, pubB: keyOf('android', 'public_key'));
    expect(a, v['sas']);
    expect(b, v['sas']);
    expect(sasText(a), '015 883');
  });

  test('package key, decryption of the vector file and an identical re-seal', () {
    final salt = unb64u(pkg['salt'] as String), iv = unb64u(pkg['iv'] as String);
    expect(b64u(packageKey(testPairKey, salt)), pkg['package_key']);
    final f = parseTransferFile(pkg['file'] as String);
    expect(f.header.json, pkg['header']);
    final payload = openPayload(f, testPairKey);
    expect(payload, pkg['payload']);
    final again = sealDataFile((pkg['header'] as Map).cast<String, Object?>(), (pkg['payload'] as Map).cast<String, Object?>(), testPairKey, salt: salt, iv: iv);
    expect(jsonDecode(again)['ct'], jsonDecode(pkg['file'] as String)['ct']);
    expect(again, pkg['file']);
  });

  test('base64url is read with or without padding and nothing else', () {
    expect(unb64u('AQI'), [1, 2]);
    expect(unb64u('AQI='), [1, 2]);
    expect(() => unb64u('AQ+/'), throwsFormatException);
    expect(() => unb64u('A'), throwsFormatException);
  });

  test('received public keys are checked: off-curve, short or compressed keys are refused', () {
    final pub = keyOf('desktop', 'public_key');
    expect(isValidPublicKey(pub), isTrue);
    final off = [...pub]..[64] ^= 1;
    expect(isValidPublicKey(off), isFalse);
    expect(isValidPublicKey(pub.sublist(0, 33)), isFalse);
    expect(() => ecdhShared(keyOf('android', 'private_key'), off), throwsFormatException);
  });

  group('negative vectors: refused with the right reason, nothing changed', () {
    late Harness h;
    setUp(() async => h = await pairedPhone());
    tearDown(() => h.dispose());

    // The order of §5: parse → format/v/protocol → kind, recipient, dataset, unit → trusted peer → decrypt.
    // tampered_header changes the unit in the header to "4 East", so it is refused at the unit check, before any key is used;
    // with the unit check passed (crypto alone) it fails authentication (checked below).
    const expected = {
      'tampered_ciphertext': Refusal.tampered,
      'tampered_header': Refusal.wrongUnit,
      'truncated': Refusal.malformed,
      'wrong_key': Refusal.tampered,
      'unsupported_protocol': Refusal.protocol,
      'wrong_recipient': Refusal.wrongRecipient,
      'wrong_dataset': Refusal.wrongDataset,
      'wrong_unit': Refusal.wrongUnit,
      'malformed_json': Refusal.malformed,
    };

    test('every case', () {
      final neg = (v['negative'] as Map).cast<String, String>();
      expect(neg.keys.toSet(), expected.keys.toSet());
      final s = h.app.store;
      final before = {for (final t in ['patient', 'encounter', 'audit_log', 'm_transfer_log', 'm_transfer_peer']) t: s.all(t)};
      for (final e in neg.entries) {
        Refusal? got;
        try {
          inspectImport(s, e.value, deviceId: androidId, unit: '4 West', userId: 'pr-park', nowIso: h.app.nowIso, wallIso: h.app.wallIso);
        } on TransferRefused catch (r) {
          got = r.reason;
        }
        expect(got, expected[e.key], reason: e.key);
      }
      for (final t in before.keys) {
        expect(s.all(t), before[t], reason: t);
      }
      // The good vector itself passes every check (unit "4 West" of the vector).
      final ok = inspectImport(s, pkg['file'] as String, deviceId: androidId, unit: '4 West', userId: 'pr-park', nowIso: h.app.nowIso, wallIso: h.app.wallIso);
      expect(ok.plan.patientsNew, 1);
      expect(s.get('patient', 'pt-vector01'), isNull, reason: 'the summary changes nothing');
    });

    test('decryption alone refuses the tampered header, the tampered ciphertext and the wrong key', () {
      for (final k in ['tampered_header', 'tampered_ciphertext', 'wrong_key']) {
        final f = parseTransferFile((v['negative'] as Map)[k] as String);
        expect(() => openPayload(f, testPairKey), throwsA(isA<TransferRefused>().having((e) => e.reason, 'reason', Refusal.tampered)), reason: k);
      }
    });

    test('the wrong-recipient message is the short phone message', () {
      expect(Refusal.wrongRecipient.message, 'This file is not for this phone. Nothing was changed.');
    });
  });
}
