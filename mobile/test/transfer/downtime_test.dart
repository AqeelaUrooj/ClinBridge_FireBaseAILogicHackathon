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
    // Ended (revision 3): Normal. The phone's own seed outage (still open, Back online) is history only.
    importStatus(3, downtimeState('dt-desk-1', 'ended', 3, changedAt: '2026-11-30T16:00:00.000Z'));
    expect(receivedStatus(h.app.store)!['phase'], 'ended');
    expect(h.app.store.get('downtime_event', 'dt-2026-11-14')!['ended_at'], isNull);
    expect(h.app.downtime, isNull);
    expect(h.app.phase, Phase.ready);
  });

  test('R1: the shared seed incident dt-2026-11-14 in a fresh desktop export is the same incident: taken over, not refused', () {
    final seed = h.app.store.get('downtime_event', 'dt-2026-11-14')!;
    expect(seed['source'], isNull, reason: 'the real seed state, no practice outage started');
    final d = {
      'incident_id': 'dt-2026-11-14', 'phase': 'online', 'revision': 2, 'declared_at': '2026-11-14T08:40:00.000Z', 'declared_by': 'pr-ellis',
      'network_cleared_at': '2026-11-14T17:40:00.000Z', 'cleared_by': 'pr-ellis', 'ended_at': null, 'changed_at': '2026-11-14T17:40:00.000Z', 'changed_by': 'pr-ellis',
    };
    final p = h.app.previewImport(desktopFile(seq: 1, downtime: d));
    expect((p.plan.downtime, p.plan.adoptedIncident), ('applied', 'dt-2026-11-14'));
    final out = h.app.applyImport(p);
    expect(out.adoptedIncident, 'dt-2026-11-14');
    final ev = h.app.store.get('downtime_event', 'dt-2026-11-14')!;
    expect((ev['source'], ev['revision'], ev['note']), ('desktop', 2, seed['note']));
    expect(h.app.store.all('m_transfer_change').where((c) => c['table'] == 'downtime_event' && c['row_id'] == 'dt-2026-11-14').single['before'], seed);
    expect(h.app.store.where('audit_log', 'action', 'transfer_import'), hasLength(1));
    expect(h.app.store.get('m_transfer_log', 'in/${p.header.packageId}')!['counts'], containsPair('adopted_incident', 'dt-2026-11-14'));
    expect(h.app.phase, Phase.online);
    expect(h.app.downtime!.fromDesktop, isTrue);
    // A later revision of that incident follows the normal rule.
    importStatus(2, {...d, 'phase': 'ended', 'revision': 3, 'ended_at': '2026-11-30T10:00:00.000Z', 'changed_at': '2026-11-30T10:00:00.000Z'});
    expect(h.app.phase, Phase.ready);
  });

  test('R2: with a trusted desktop, local declare, clear and end are refused even before any status arrived', () async {
    await h.signIn('pr-ellis');
    expect(receivedStatus(h.app.store), isNull);
    final managed = throwsA(isA<NotAllowedError>().having((e) => e.message, 'm', kDesktopManaged));
    expect(() => startPracticeOutage(h.app.ctx()), managed);
    expect(() => clearNetwork(h.app.ctx(), kNetworkChecklist, pinOk: true), managed);
    expect(() => endDowntime(h.app.ctx()), managed);
    expect(h.app.phase, Phase.online, reason: 'the seed outage stays as it was');
  });

  test('R2: a received status keeps authority after the pairing is removed; local incidents never come back', () async {
    importStatus(1, downtimeState('dt-desk-1', 'ended', 3, changedAt: '2026-11-30T16:00:00.000Z'));
    expect(h.app.phase, Phase.ready);
    await h.signIn('pr-ellis');
    removePeer(h.app.ctx(), pairingId);
    expect(() => startPracticeOutage(h.app.ctx()), throwsA(isA<NotAllowedError>()));
    expect(h.app.phase, Phase.ready);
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
    expect(() => clearNetwork(h.app.ctx(), kNetworkChecklist, pinOk: true), throwsA(isA<AppError>().having((e) => e.message, 'm', kDesktopManaged)));
    expect(() => endDowntime(h.app.ctx()), throwsA(isA<AppError>()));
    expect(() => startPracticeOutage(h.app.ctx()), throwsA(isA<AppError>().having((e) => e.message, 'm', kDesktopManaged)));
    expect(h.app.phase, Phase.down);
    expect(h.app.store.get('downtime_event', 'dt-desk-1')!['network_cleared_at'], isNull);
  });

  test('without a pairing or a received status, the phone\'s own outage works as before', () async {
    final local = await Harness.make().ready();
    addTearDown(local.dispose);
    await local.signIn('pr-ellis');
    final id = startPracticeOutage(local.app.ctx());
    expect(local.app.downtime!.id, id);
    expect(local.app.downtime!.fromDesktop, isFalse);
    expect(local.app.phase, Phase.down);
  });

  test('a downtime state whose phase does not match its revision, or with missing or extra fields, refuses the whole file', () {
    for (final bad in [
      downtimeState('dt-x', 'online', 1),
      {...downtimeState('dt-x', 'online', 2), 'network_cleared_at': null},
      {...downtimeState('dt-x', 'down', 1), 'extra': 1},
      {...downtimeState('dt-x', 'down', 1)}..remove('changed_by'),
    ]) {
      expect(() => h.app.previewImport(desktopFile(seq: 1, downtime: bad)), throwsA(isA<TransferRefused>().having((e) => e.reason, 'r', Refusal.invalidPayload)));
    }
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
