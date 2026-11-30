import 'dart:io';

import 'package:clinbridge_practice/core/util.dart';
import 'package:clinbridge_practice/data/audit.dart';
import 'package:clinbridge_practice/data/schema.dart';
import 'package:clinbridge_practice/data/store.dart';
import 'package:clinbridge_practice/data/transfer/transfer_repo.dart';
import 'package:flutter_test/flutter_test.dart';

import '../support/host.dart';

/// Owner decision 2: database version 1 → 2 adds the m_transfer_* tables only. No row is rewritten, nothing is deleted.
///
/// test/fixtures/v1_db/schema_v1.cbdb is a real schema-version-1 Practice database written by the 0.2.0 code (fictional seed,
/// one vital-sign record, one draft, one paper photo, two wrong PINs of Maria Alvarez, its audit chain). It is encrypted
/// with the fixed, public TEST key below and protects nothing.
final List<int> v1Key = List.filled(32, 0x5a);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late Directory d;
  late String path;
  setUp(() {
    useHostSqlcipher();
    d = Directory.systemTemp.createTempSync('cb_v1_');
    path = '${d.path}/practice.db';
    File('test/fixtures/v1_db/schema_v1.cbdb').copySync(path);
  });
  tearDown(() => d.deleteSync(recursive: true));

  Map<String, List<String>> rows(Store s, List<String> tables) => {for (final t in tables) t: [for (final r in s.all(t)) jsonText(r)]};

  test('a version 1 file opens as version 2 with every row, the photo bytes and the audit chain intact', () {
    final raw = Store.openRaw(path, v1Key);
    expect(raw.debugSelect('PRAGMA user_version'), 1);
    final v1Tables = [...kClinicalTables, ...kMobileTablesV1];
    final before = rows(raw, v1Tables);
    final photo = raw.all('m_photo').single;
    final photoBytes = raw.photoBytes(photo['id'] as String);
    final triggers = raw.debugNames("type = 'trigger'").toSet();
    final indexes = raw.debugNames("type = 'index'").toSet();
    raw.close();
    // What the fixture holds.
    expect(before['patient']!.length, 10);
    expect(before['m_draft']!.length, 1);
    expect(before['m_pin_state']!.length, 1);
    expect(before['audit_log']!.length, greaterThan(150));

    final s = Store.open(path, v1Key);
    expect(s.debugSelect('PRAGMA user_version'), 2);
    expect(rows(s, v1Tables), before, reason: 'no existing row changed');
    expect(s.photoBytes(photo['id'] as String), photoBytes);
    expect(verifyChain(s.all('audit_log')).ok, isTrue);
    expect(verifyChain(s.all('audit_log')).total, before['audit_log']!.length);
    expect(s.get('m_pin_state', 'pr-alvarez')!['fails'], 2);
    for (final t in kTransferTables) {
      expect(s.count(t), 0, reason: t);
    }
    expect(s.debugNames("type = 'trigger'").toSet(), {...triggers, for (final t in ['m_transfer_log', 'm_transfer_origin', 'm_transfer_change']) ...['no_update_$t', 'no_delete_$t']});
    expect(s.debugNames("type = 'index'").toSet().containsAll(indexes), isTrue);
    // New tables work, old append-only rules still hold.
    s.tx(() => s.insert('m_transfer_origin', {'id': 'x', 'row_id': 'pt-01'}));
    expect(() => s.tx(() => s.put('m_transfer_origin', {'id': 'x', 'row_id': 'changed'})), throwsA(anything));
    expect(() => s.tx(() => s.delete('entry', (s.all('entry').first)['id'] as String)), throwsA(anything));
    s.close();
    // Opening again does nothing more.
    final again = Store.open(path, v1Key);
    expect(rows(again, v1Tables), before);
    expect(again.count('m_transfer_origin'), 1);
    again.close();
  });

  test('the transfer code reads a just-migrated database', () {
    final s = Store.open(path, v1Key);
    expect(trustedPeer(s), isNull);
    expect(receivedStatus(s), isNull);
    expect(transferLog(s), isEmpty);
    s.close();
  });

  test('a version 2 database is refused by an older version check, unchanged', () {
    Store.open(path, v1Key).close();
    final before = File(path).readAsBytesSync();
    // What version 0.2.0 (schemaVersion 1) does with a newer file: the same check, here with a version above this app's.
    final raw = Store.openRaw(path, v1Key);
    raw.debugExec('PRAGMA user_version = ${Store.schemaVersion + 1}');
    raw.close();
    expect(() => Store.open(path, v1Key), throwsA(isA<AppError>().having((e) => e.message, 'm', contains('newer version'))));
    final raw2 = Store.openRaw(path, v1Key);
    expect(raw2.debugSelect('PRAGMA user_version'), Store.schemaVersion + 1);
    raw2.debugExec('PRAGMA user_version = 2');
    raw2.close();
    expect(File(path).lengthSync(), before.length);
  });
}
