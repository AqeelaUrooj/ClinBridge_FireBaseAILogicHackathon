import 'package:clinbridge_practice/config/policy.dart';
import 'package:clinbridge_practice/core/util.dart';
import 'package:clinbridge_practice/data/repos/ops.dart';
import 'package:clinbridge_practice/data/transfer/protocol.dart';
import 'package:clinbridge_practice/data/transfer/transfer_repo.dart';
import 'package:flutter_test/flutter_test.dart';

import '../support/host.dart';
import 'support.dart';

/// Owner decision 1: the desktop admin is the downtime authority. The phone keeps the received status, never a live one.
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late Harness h;
  setUp(() async {
    h = await pairedPhone();
    await h.signIn('pr-park');
  });
  tearDown(() => h.dispose());

  void importStatus(int seq, Doc d) => h.app.applyImport(h.app.previewImport(desktopFile(seq: seq, downtime: d)));

  test('received status is stored with its receive time and mirrored; the phase follows it', () {
    expect(h.app.phase, Phase.online, reason: 'the seed has this phone\'s own outage in Back online');
    final p = h.app.previewImport(desktopFile(seq: 1, downtime: downtimeState('dt-desk-1', 'down', 1)));
    expect(p.plan.downtime, 'applied');
    expect(receivedStatus(h.app.store), isNull, reason: 'the summary changes nothing');
    h.app.applyImport(p);
    final st = receivedStatus(h.app.store)!;
    expect((st['incident_id'], st['phase'], st['revision'], st['received_at']), ('dt-desk-1', 'down', 1, h.app.wallIso));
    final ev = h.app.store.get('downtime_event', 'dt-desk-1')!;
    expect((ev['source'], ev['network_cleared_at'], ev['ended_at']), ('desktop', null, null));
    expect(h.app.phase, Phase.down);
    expect(h.app.downtime!.id, 'dt-desk-1');
    // Back online, revision 2 of the same incident.
    importStatus(2, downtimeState('dt-desk-1', 'online', 2, changedAt: '2026-11-30T15:00:00.000Z'));
    expect(h.app.phase, Phase.online);
    expect(h.app.store.get('downtime_event', 'dt-desk-1')!['network_cleared_at'], '2026-11-30T15:00:00.000Z');
    // Ended (revision 3): the phone shows its own outage again, labelled as its own.
    importStatus(3, downtimeState('dt-desk-1', 'ended', 3, changedAt: '2026-11-30T16:00:00.000Z'));
    expect(h.app.downtime!.fromDesktop, isFalse);
    expect(receivedStatus(h.app.store)!['phase'], 'ended');
  });

  test('a stale status never overrides a newer one: lower revision, older incident, older file', () {
    importStatus(1, downtimeState('dt-desk-1', 'online', 2));
    var p = h.app.previewImport(desktopFile(seq: 2, downtime: downtimeState('dt-desk-1', 'down', 1)));
    expect(p.plan.downtime, 'not_newer');
    h.app.applyImport(p);
    expect(receivedStatus(h.app.store)!['revision'], 2);
    expect(h.app.phase, Phase.online);
    // Equal is ignored too.
    expect(h.app.previewImport(desktopFile(seq: 3, downtime: downtimeState('dt-desk-1', 'online', 2))).plan.downtime, 'not_newer');
    // A different incident declared earlier.
    expect(h.app.previewImport(desktopFile(seq: 3, downtime: downtimeState('dt-desk-0', 'down', 1, declaredAt: '2026-11-29T10:00:00.000Z'))).plan.downtime, 'not_newer');
    // An older file (seq) is not applied even with a higher revision.
    p = h.app.previewImport(desktopFile(seq: 1, downtime: downtimeState('dt-desk-1', 'ended', 3)));
    expect((p.older, p.plan.downtime), (true, 'older_file'));
    h.app.applyImport(p);
    expect(receivedStatus(h.app.store)!['revision'], 2);
    // A newer incident replaces the old one; the old mirrored incident is closed.
    importStatus(4, downtimeState('dt-desk-2', 'down', 1, declaredAt: '2026-12-01T08:00:00.000Z'));
    expect(h.app.downtime!.id, 'dt-desk-2');
    expect(h.app.store.get('downtime_event', 'dt-desk-1')!['ended_at'], '2026-12-01T08:00:00.000Z');
  });

  test('a mirrored incident can not be cleared or replaced on the phone, even by a phone admin', () async {
    importStatus(1, downtimeState('dt-desk-1', 'down', 1));
    await h.signIn('pr-ellis');
    final ok = await h.app.checkPin('pr-ellis', kPracticePin);
    expect(ok.ok, isTrue);
    expect(() => clearNetwork(h.app.ctx(), kNetworkChecklist, pinOk: true), throwsA(isA<AppError>().having((e) => e.message, 'm', kDesktopOwned)));
    expect(() => endDowntime(h.app.ctx()), throwsA(isA<AppError>()));
    expect(() => startPracticeOutage(h.app.ctx()), throwsA(isA<AppError>().having((e) => e.message, 'm', kDesktopOwned)));
    expect(h.app.phase, Phase.down);
    expect(h.app.store.get('downtime_event', 'dt-desk-1')!['network_cleared_at'], isNull);
  });

  test('without a desktop incident, the phone\'s own outage works as before', () async {
    await h.signIn('pr-ellis');
    final id = startPracticeOutage(h.app.ctx());
    expect(h.app.downtime!.id, id);
    expect(h.app.downtime!.fromDesktop, isFalse);
    expect(h.app.phase, Phase.down);
  });

  test('shown as "as of" with its time, and "may be outdated" after an hour', () {
    importStatus(1, downtimeState('dt-desk-1', 'down', 1));
    final st = receivedStatus(h.app.store)!;
    // wall clock of the harness: 25 Nov 2026 10:00 local test time.
    final line = receivedStatusLine(st, h.wall);
    expect(line, startsWith('System down · as of '));
    expect(line.contains('may be outdated'), isFalse);
    expect(line, contains(asOfText(st['received_at'] as String)));
    expect(receivedStatusLine(st, h.wall.add(const Duration(minutes: 61))), endsWith('· may be outdated'));
  });

  test('a file that claims to come from a phone may not carry a downtime state', () {
    expect(() => h.app.previewImport(desktopFile(seq: 1, downtime: downtimeState('dt-x', 'down', 1), headerChanges: {'source_platform': 'android'})),
        throwsA(isA<TransferRefused>().having((e) => e.reason, 'r', Refusal.notAuthority)));
  });
}
