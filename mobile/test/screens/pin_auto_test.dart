import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:clinbridge_practice/config/policy.dart';
import 'package:clinbridge_practice/core/clock.dart';
import 'package:clinbridge_practice/data/native.dart';
import 'package:clinbridge_practice/ui/screens/entry_screens.dart';
import 'package:clinbridge_practice/ui/screens/ward_screens.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../support/host.dart';
import '../support/shots.dart';
import 'entry_test.dart' show audits, done, dots, pin, work;

/* Automatic sign-in on the fourth PIN digit. Real app, real core, real SQLCipher. */

/// Taps keys without waiting for the PIN check: what a fast finger does. Digits, or 'back' / 'clear'.
Future<void> tapKeys(WidgetTester t, String keys) async {
  for (final k in keys == 'back' || keys == 'clear' ? [keys] : keys.split('')) {
    await t.tap(find.byKey(ValueKey('pin-key-$k')));
    await t.pump();
  }
}

/// A phone whose PIN check takes as long as the test wants (PBKDF2 on a slow phone), and counts the checks.
class SlowBridge extends FakeBridge {
  SlowBridge(super.dir);
  Completer<void>? gate;
  int checks = 0;
  @override
  Future<Uint8List> pbkdf2(String secret, Uint8List salt, int iterations) async {
    checks++;
    await gate?.future;
    return super.pbkdf2(secret, salt, iterations);
  }
}

Future<(Harness, SlowBridge)> slowHarness() async {
  final d = Directory.systemTemp.createTempSync('cb_mobile_');
  final b = SlowBridge(d.path);
  final h = await Harness.make(seed: designSeed(), clock: PracticeClock(start: designNow, frozen: true), dir: d, bridge: b).ready();
  b.checks = 0;
  return (h, b);
}

/// No scroll room on the PIN page: everything fits on the screen.
double scrollRoom(WidgetTester t) => t.state<ScrollableState>(find.descendant(of: find.byType(PinScreen), matching: find.byType(Scrollable))).position.maxScrollExtent;

void main() {
  visual('the fourth digit signs in at once, without a button', (t) async {
    final h = await real(t, () => designHarness());
    addTearDown(h.dispose);
    await pumpPhone(t, h, home: const PinScreen(staffId: 's-sj'));
    expect(find.textContaining('Sign in to'), findsNothing, reason: 'no sign-in button any more');
    await pin(t, '246');
    expect(dots(t), 3);
    expect(h.app.user, isNull, reason: 'three digits do nothing');
    await pin(t, '8');
    await work(t);
    expect(h.app.user!.id, 's-sj');
    expect(find.byType(WardScreen), findsOneWidget);
    expect(audits(h, 'staff_signed_in'), hasLength(1));
    await done(t, h);
  });

  visual('submits exactly once and ignores keys while the PIN is checked', (t) async {
    final (h, b) = await real(t, () => slowHarness());
    addTearDown(h.dispose);
    await pumpPhone(t, h, home: const PinScreen(staffId: 's-sj'));
    // Wrong PIN, then more keys before the check has answered.
    b.gate = Completer<void>();
    await tapKeys(t, '1357');
    await work(t);
    expect(find.text('Checking PIN'), findsOneWidget);
    expect(dots(t), 4);
    await tapKeys(t, '99');
    await tapKeys(t, 'back');
    await tapKeys(t, 'clear');
    await work(t);
    expect(dots(t), 4, reason: 'no key changes the PIN while it is checked');
    expect(b.checks, 1, reason: 'one PIN check started');
    b.gate!.complete();
    b.gate = null;
    await work(t);
    expect(b.checks, 1);
    expect(audits(h, 'staff_pin_wrong'), hasLength(1), reason: 'one check, one counted try');
    expect(h.app.pinTriesLeft('s-sj'), SecurityPolicy.maxPinTries - 1);
    expect(find.text('Wrong PIN · 4 tries left'), findsOneWidget);
    expect(dots(t), 0, reason: 'the wrong PIN is cleared');
    // Right PIN with a double tap on the last digit while it is checked: one check, one sign-in.
    b.gate = Completer<void>();
    await tapKeys(t, '24688');
    await work(t);
    b.gate!.complete();
    await work(t);
    expect(b.checks, 2);
    expect(audits(h, 'staff_signed_in'), hasLength(1));
    expect(audits(h, 'staff_pin_wrong'), hasLength(1));
    expect(find.byType(WardScreen), findsOneWidget);
    await done(t, h);
  });

  visual('backspace removes the last digit before the PIN is complete', (t) async {
    final h = await real(t, () => designHarness());
    addTearDown(h.dispose);
    await pumpPhone(t, h, home: const PinScreen(staffId: 's-sj'));
    await tapKeys(t, '24');
    expect(dots(t), 2);
    await tapKeys(t, 'back');
    expect(dots(t), 1);
    await tapKeys(t, 'back');
    await tapKeys(t, 'back');
    expect(dots(t), 0, reason: 'backspace on an empty PIN does nothing');
    // "2", "9", backspace, "4", "6", "8" is the PIN 2468.
    await tapKeys(t, '29');
    await tapKeys(t, 'back');
    await tapKeys(t, '468');
    await work(t);
    expect(h.app.user!.id, 's-sj');
    expect(audits(h, 'staff_pin_wrong'), isEmpty);
    await done(t, h);
  });

  visual('the PIN is masked: digits are never shown or announced as a value', (t) async {
    final h = await real(t, () => designHarness());
    addTearDown(h.dispose);
    final sem = t.ensureSemantics();
    await pumpPhone(t, h, home: const PinScreen(staffId: 's-sj'));
    await tapKeys(t, '246');
    expect(find.byType(EditableText), findsNothing);
    // Only single-digit key captions; no text made of the typed digits.
    expect(find.textContaining(RegExp(r'^\d{2,4}$')), findsNothing);
    expect(find.textContaining(RegExp(r'^[•*]+$')), findsNothing);
    expect(find.bySemanticsLabel('3 of 4 digits entered'), findsOneWidget);
    expect(find.bySemanticsLabel(RegExp('135')), findsNothing);
    sem.dispose();
    await done(t, h);
  });

  visual('no PIN in the log: right and wrong PINs', (t) async {
    final h = await real(t, () => designHarness());
    addTearDown(h.dispose);
    final logged = <String>[];
    final before = debugPrint;
    debugPrint = (String? m, {int? wrapWidth}) => logged.add(m ?? '');
    try {
      await pumpPhone(t, h, home: const PinScreen(staffId: 's-sj'));
      await pin(t, '9173');
      await work(t);
      await pin(t, '2468');
      await work(t);
    } finally {
      debugPrint = before;
    }
    expect(h.app.user!.id, 's-sj');
    final all = logged.join('\n');
    expect(all.contains('9173'), isFalse);
    expect(all.contains('2468'), isFalse);
    // The change log names the try, never the digits.
    final wrong = audits(h, 'staff_pin_wrong').single;
    expect(jsonEncode(wrong['after']).contains('9173'), isFalse);
    expect(jsonEncode(wrong['before']).contains('9173'), isFalse);
    await done(t, h);
  });

  visual('five wrong PINs lock out, keys stay off, and the lockout survives a restart', (t) async {
    final h = await real(t, () => Harness.make().ready());
    addTearDown(h.dispose);
    await pumpPhone(t, h, home: const PinScreen(staffId: 'pr-okafor'));
    for (var i = 0; i < SecurityPolicy.maxPinTries; i++) {
      await pin(t, '1111');
      await work(t);
    }
    expect(find.text('Too many wrong tries. Locked for 01:00'), findsOneWidget);
    expect(audits(h, 'staff_pin_wrong'), hasLength(SecurityPolicy.maxPinTries));
    expect(audits(h, 'staff_pin_lockout'), hasLength(1));
    await tapKeys(t, '2468');
    await work(t);
    expect(dots(t), 0, reason: 'keys are off during the lockout');
    expect(h.app.user, isNull);
    expect(audits(h, 'staff_pin_wrong'), hasLength(SecurityPolicy.maxPinTries), reason: 'no try is counted or checked while locked');
    // Process death; a new start on the same encrypted files keeps the lockout.
    await t.pumpWidget(const SizedBox());
    final h2 = h.restart();
    await real(t, () => h2.app.boot());
    await real(t, () => h2.app.unlockVault(passphrase: kPracticePassphrase));
    expect(h2.app.pinLockedFor('pr-okafor'), greaterThan(Duration.zero));
    await pumpPhone(t, h2, home: const PinScreen(staffId: 'pr-okafor'));
    expect(find.text('Too many wrong tries. Locked for 01:00'), findsOneWidget);
    await tapKeys(t, '2468');
    await work(t);
    expect(h2.app.user, isNull);
    // After the wait, the fourth digit signs in.
    h2.wall = h2.wall.add(SecurityPolicy.pinLockout + const Duration(seconds: 1));
    await t.pump(const Duration(seconds: 1));
    await t.pump();
    expect(find.text('Enter digit 1 of 4'), findsOneWidget);
    await pin(t, '2468');
    await work(t);
    expect(h2.app.user!.id, 'pr-okafor');
    await done(t, h2);
    h.app.lockVault();
  });

  visual('switched-off account: keys do nothing', (t) async {
    final h = await real(t, () => Harness.make().ready());
    addTearDown(h.dispose);
    await pumpPhone(t, h, home: const PinScreen(staffId: 'pr-nguyen'));
    expect(find.text('This account is switched off.'), findsOneWidget);
    await tapKeys(t, '2468');
    await work(t);
    expect(dots(t), 0);
    expect(h.app.user, isNull);
    await done(t, h);
  });

  visual('lock screen: the fourth digit unlocks the same person', (t) async {
    final h = await real(t, () => designHarness());
    addTearDown(h.dispose);
    await real(t, () => h.signIn('s-sj'));
    h.app.lock();
    await pumpPhone(t, h, home: const PinScreen(staffId: 's-sj'));
    expect(find.text('Locked by you'), findsOneWidget);
    await pin(t, '2468');
    await work(t);
    expect(h.app.signedIn, isTrue);
    expect(h.app.user!.id, 's-sj');
    await done(t, h);
  });

  for (final (w, hgt, scale) in [(360.0, 640.0, 1.0), (360.0, 640.0, 1.3), (360.0, 728.0, 1.5), (390.0, 844.0, 1.0)]) {
    visual('fits ${w.round()}×${hgt.round()} dp at text ${scale}x without scrolling, TalkBack on', (t) async {
      final h = await real(t, () => designHarness());
      addTearDown(h.dispose);
      final sem = t.ensureSemantics();
      await pumpPhone(t, h, home: const PinScreen(staffId: 's-sj'), width: w, height: hgt, textScale: scale);
      expect(t.takeException(), isNull, reason: 'no overflow');
      expect(scrollRoom(t), 0);
      for (final k in ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'back', 'clear']) {
        final r = t.getRect(find.byKey(ValueKey('pin-key-$k')));
        expect(r.height, greaterThanOrEqualTo(48), reason: 'key $k');
        expect(r.bottom, lessThanOrEqualTo(hgt), reason: 'key $k on screen');
      }
      expect(find.text('Practice PIN $kPracticePin'), findsOneWidget);
      expect(find.text('PRACTICE'), findsOneWidget);
      await expectLater(t, meetsGuideline(androidTapTargetGuideline));
      await expectLater(t, meetsGuideline(labeledTapTargetGuideline));
      await shot(t, 'pin_auto/w${w.round()}_h${hgt.round()}_x$scale');
      // The PIN still works at this size.
      await pin(t, '2468');
      await work(t);
      expect(h.app.user!.id, 's-sj');
      sem.dispose();
      await done(t, h);
    });
  }
}
