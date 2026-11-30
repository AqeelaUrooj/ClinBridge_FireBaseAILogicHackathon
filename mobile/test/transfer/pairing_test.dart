import 'dart:convert';

import 'package:clinbridge_practice/core/util.dart';
import 'package:clinbridge_practice/data/transfer/crypto.dart';
import 'package:clinbridge_practice/data/transfer/protocol.dart';
import 'package:clinbridge_practice/data/transfer/transfer_repo.dart';
import 'package:flutter_test/flutter_test.dart';

import '../support/host.dart';
import 'support.dart';

/// The desktop side of pairing, from the TEST desktop key (the desktop's real code does the same, see vectors_test).
String desktopReply(String requestText, {String? deviceId, Doc changes = const {}}) {
  final req = parseTransferFile(requestText).header;
  final header = {
    'protocol': 1, 'kind': 'pair_reply', 'package_id': uuid(), 'pairing_id': req.pairingId, 'source_device_id': deviceId ?? desktopId, 'source_label': 'Test desk laptop',
    'source_platform': 'desktop', 'recipient_device_id': req.sourceDeviceId, 'dataset': 'practice', 'unit': req.unit, 'created_at': '2026-11-30T14:00:00.000Z',
    'public_key': vectors['devices']['desktop']['public_key'], ...changes,
  };
  return pairingFile(header);
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late Harness h;
  setUp(() async {
    h = await Harness.make().ready();
    debugSetDeviceId(h.app.store, androidId);
  });
  tearDown(() => h.dispose());
  final wall = DateTime.utc(2026, 11, 30, 14);

  test('pair request: only public key and labels; codes match → trusted; private key gone; audited', () async {
    await h.signIn('pr-ellis');
    final req = createPairRequest(h.app.ctx(), unit: seedUnit, wallUtc: wall);
    final outer = jsonDecode(req.text) as Map;
    expect(outer.keys.toSet(), {'format', 'v', 'header'});
    final hd = parseTransferFile(req.text).header;
    expect((hd.kind, hd.recipientDeviceId, hd.sourceDeviceId, hd.dataset, hd.unit), ('pair_request', null, androidId, 'practice', seedUnit));
    expect(isValidPublicKey(unb64u(hd.publicKey!)), isTrue);
    expect(req.fileName, matches(RegExp(r'^clinbridge-20261130-1400-[0-9a-f]{8}\.cbx$')));
    expect(h.app.store.get('m_transfer_peer', req.pairingId)!['own_private_key'], isNotNull);

    final peer = importPairReply(h.app.ctx(), desktopReply(req.text), unit: seedUnit);
    expect(peer.status, 'pending');
    expect(peer.sas, hasLength(6));
    // The desktop computes the same code from its side.
    final own = unb64u(h.app.store.get('m_transfer_peer', req.pairingId)!['own_public_key'] as String);
    expect(peer.sas, sasCode(pairingId: req.pairingId, deviceA: desktopId, pubA: keyOf('desktop', 'public_key'), deviceB: androidId, pubB: own));
    expect(h.app.store.get('m_transfer_peer', req.pairingId)!['own_private_key'], isNull, reason: 'deleted once the pair key exists');
    expect(trustedPeer(h.app.store), isNull, reason: 'not trusted before the codes are compared');

    confirmPairing(h.app.ctx(), req.pairingId, match: true);
    expect(trustedPeer(h.app.store)!.deviceId, desktopId);
    expect([for (final a in h.app.store.all('audit_log')) a['action'] as String].where((a) => a.startsWith('transfer_')), ['transfer_pair_request', 'transfer_pair_reply', 'transfer_pair_trusted']);
  });

  test('codes differ: cancelled, no pair key kept, files from that desktop are refused', () async {
    await h.signIn('pr-ellis');
    final req = createPairRequest(h.app.ctx(), unit: seedUnit, wallUtc: wall);
    importPairReply(h.app.ctx(), desktopReply(req.text), unit: seedUnit);
    confirmPairing(h.app.ctx(), req.pairingId, match: false);
    final row = h.app.store.get('m_transfer_peer', req.pairingId)!;
    expect((row['status'], row['pair_key']), ('cancelled', null));
    expect(trustedPeer(h.app.store), isNull);
    expect(h.app.store.where('audit_log', 'action', 'transfer_pair_cancelled'), hasLength(1));
    expect(() => confirmPairing(h.app.ctx(), req.pairingId, match: true), throwsA(isA<AppError>()));
  });

  test('R9: a requested private key is deleted when the pairing is cancelled, replaced or overtaken', () async {
    await h.signIn('pr-ellis');
    Object? key(String id) => h.app.store.get('m_transfer_peer', id)!['own_private_key'];
    // Cancelled by an admin (requested, then pending).
    final a = createPairRequest(h.app.ctx(), unit: seedUnit, wallUtc: wall);
    cancelPairing(h.app.ctx(), a.pairingId);
    expect((h.app.store.get('m_transfer_peer', a.pairingId)!['status'], key(a.pairingId)), ('cancelled', null));
    expect(h.app.store.where('audit_log', 'action', 'transfer_pair_cancelled').single['entity'], 'transfer/${a.pairingId}');
    expect(() => importPairReply(h.app.ctx(), desktopReply(a.text), unit: seedUnit), throwsA(isA<TransferRefused>()));
    final b = createPairRequest(h.app.ctx(), unit: seedUnit, wallUtc: wall);
    importPairReply(h.app.ctx(), desktopReply(b.text), unit: seedUnit);
    cancelPairing(h.app.ctx(), b.pairingId);
    final rb = h.app.store.get('m_transfer_peer', b.pairingId)!;
    expect((rb['status'], rb['pair_key'], rb['own_private_key']), ('cancelled', null, null));
    // Replaced by a new request.
    final c1 = createPairRequest(h.app.ctx(), unit: seedUnit, wallUtc: wall);
    final c2 = createPairRequest(h.app.ctx(), unit: seedUnit, wallUtc: wall);
    expect((h.app.store.get('m_transfer_peer', c1.pairingId)!['status'], key(c1.pairingId)), ('cancelled', null));
    expect(key(c2.pairingId), isNotNull);
    // Only an admin cancels, and only a pairing that is not trusted yet.
    await h.signIn('pr-park');
    expect(() => cancelPairing(h.app.ctx(), c2.pairingId), throwsA(isA<NotAllowedError>()));
    await h.signIn('pr-ellis');
    importPairReply(h.app.ctx(), desktopReply(c2.text), unit: seedUnit);
    confirmPairing(h.app.ctx(), c2.pairingId, match: true);
    expect(() => cancelPairing(h.app.ctx(), c2.pairingId), throwsA(isA<AppError>()));
    // Removed: no private key is ever kept for a closed pairing.
    removePeer(h.app.ctx(), c2.pairingId);
    expect(h.app.store.all('m_transfer_peer').where((r) => r['own_private_key'] != null), isEmpty);
  });

  test('a reply for another phone, another unit, from a phone, or for no open request is refused', () async {
    await h.signIn('pr-ellis');
    final req = createPairRequest(h.app.ctx(), unit: seedUnit, wallUtc: wall);
    Refusal? reason(String text) {
      try {
        importPairReply(h.app.ctx(), text, unit: seedUnit);
      } on TransferRefused catch (e) {
        return e.reason;
      }
      return null;
    }

    expect(reason(desktopReply(req.text, changes: {'recipient_device_id': otherId})), Refusal.wrongRecipient);
    expect(reason(desktopReply(req.text, changes: {'unit': '9 North'})), Refusal.wrongUnit);
    expect(reason(desktopReply(req.text, changes: {'source_platform': 'android'})), Refusal.wrongKind);
    expect(reason(desktopReply(req.text, changes: {'pairing_id': uuid()})), Refusal.untrusted);
    expect(reason(desktopReply(req.text, changes: {'kind': 'data'})), isNotNull);
    expect(h.app.store.get('m_transfer_peer', req.pairingId)!['status'], 'requested');
  });

  test('pairing is admin only', () async {
    for (final id in ['pr-park', 'pr-whitfield']) {
      await h.signIn(id);
      expect(() => createPairRequest(h.app.ctx(), unit: seedUnit, wallUtc: wall), throwsA(isA<NotAllowedError>()), reason: id);
    }
    await h.signIn('pr-ellis');
    final req = createPairRequest(h.app.ctx(), unit: seedUnit, wallUtc: wall);
    await h.signIn('pr-park');
    expect(() => importPairReply(h.app.ctx(), desktopReply(req.text), unit: seedUnit), throwsA(isA<NotAllowedError>()));
    await h.signIn('pr-ellis');
    importPairReply(h.app.ctx(), desktopReply(req.text), unit: seedUnit);
    await h.signIn('pr-park');
    expect(() => confirmPairing(h.app.ctx(), req.pairingId, match: true), throwsA(isA<NotAllowedError>()));
  });

  test('untrusted or removed desktop: its data files are refused', () async {
    // Not paired at all.
    final file = desktopFile(seq: 1, records: {'patient': [hanaPatient()]});
    await h.signIn('pr-park');
    expect(() => h.app.previewImport(file), throwsA(isA<TransferRefused>().having((e) => e.reason, 'r', Refusal.untrusted)));
    // Paired, then removed by an admin (audited).
    debugInstallTrustedPeer(h.app.store, pairingId: pairingId, ownDeviceId: androidId, ownPrivateKey: keyOf('android', 'private_key'), peerDeviceId: desktopId, peerPublicKey: keyOf('desktop', 'public_key'));
    expect(h.app.previewImport(file).plan.patientsNew, 1);
    await h.signIn('pr-ellis');
    removePeer(h.app.ctx(), pairingId);
    expect(h.app.store.where('audit_log', 'action', 'transfer_peer_removed'), hasLength(1));
    expect(() => h.app.previewImport(file), throwsA(isA<TransferRefused>().having((e) => e.reason, 'r', Refusal.untrusted)));
    // A file of the right pairing claiming another desktop id is refused too.
    debugInstallTrustedPeer(h.app.store, pairingId: pairingId, ownDeviceId: androidId, ownPrivateKey: keyOf('android', 'private_key'), peerDeviceId: desktopId, peerPublicKey: keyOf('desktop', 'public_key'));
    expect(() => h.app.previewImport(desktopFile(seq: 1, headerChanges: {'source_device_id': otherId})), throwsA(isA<TransferRefused>().having((e) => e.reason, 'r', Refusal.untrusted)));
  });
}
