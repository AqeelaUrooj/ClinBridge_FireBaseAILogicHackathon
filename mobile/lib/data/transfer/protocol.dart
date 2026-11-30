import 'dart:convert';
import 'dart:typed_data';

import '../../core/util.dart';
import 'crypto.dart';

/// File format of transfer protocol v1 (docs/TRANSFER_PROTOCOL.md §1). Manual encrypted file transfer:
/// a person saves a file on one device and imports it on the other. Nothing here opens a connection.

const String kTransferFormat = 'clinbridge-transfer';
const int kTransferProtocol = 1;
const String kTransferExtension = 'cbx';
const String kTransferMime = 'application/octet-stream';

/// Largest transfer file this phone reads or writes (the Android picker stops at the same size).
const int kTransferMaxBytes = 20 * 1024 * 1024;

/// Why a file was refused. Every refusal changes nothing.
enum Refusal {
  malformed('This file cannot be read. Nothing was changed.'),
  notTransfer('This is not a ClinBridge transfer file. Nothing was changed.'),
  protocol('Made by a newer or older ClinBridge version. Nothing was changed.'),
  wrongKind('This is not the expected kind of transfer file. Nothing was changed.'),
  wrongRecipient('This file is not for this phone. Nothing was changed.'),
  wrongDataset('This file is for another dataset. Nothing was changed.'),
  wrongUnit('This file is for another unit. Nothing was changed.'),
  untrusted('This file is from a device that is not paired with this phone. Nothing was changed.'),
  tampered('This file was changed or damaged, or is for another pairing. Nothing was changed.'),
  invalidPayload('This file has records that cannot be read. Nothing was changed.'),
  alreadyImported('Already imported. Nothing was changed.'),
  notAuthority('Only the desktop can send a downtime status. Nothing was changed.'),
  tooLarge('This file is larger than 20 MB. Nothing was changed.');

  final String message;
  const Refusal(this.message);
}

class TransferRefused extends AppError {
  final Refusal reason;
  TransferRefused(this.reason, [String? message]) : super(message ?? reason.message);
}

/// The authenticated, readable header (no patient data).
class TransferHeader {
  final Doc json;

  /// The exact bytes that were authenticated (GCM additional data).
  final Uint8List bytes;
  TransferHeader(this.json, this.bytes);

  int get protocol => json['protocol'] as int;
  String get kind => json['kind'] as String;
  String get packageId => json['package_id'] as String;
  String get pairingId => json['pairing_id'] as String;
  String get sourceDeviceId => json['source_device_id'] as String;
  String get sourceLabel => json['source_label'] as String;
  String get sourcePlatform => json['source_platform'] as String;
  String? get recipientDeviceId => json['recipient_device_id'] as String?;
  String get dataset => json['dataset'] as String;
  String get unit => json['unit'] as String;
  String get createdAt => json['created_at'] as String;
  int? get seq => json['seq'] as int?;
  String? get publicKey => json['public_key'] as String?;

  static TransferHeader of(Doc json) => TransferHeader(json, Uint8List.fromList(utf8.encode(jsonEncode(json))));
}

/// One parsed .cbx file (not yet decrypted).
class TransferFile {
  final TransferHeader header;
  final Uint8List? salt, iv, ct;
  const TransferFile(this.header, this.salt, this.iv, this.ct);
}

final _uuid = RegExp(r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$');
bool isUuid(Object? s) => s is String && _uuid.hasMatch(s);

/// Step 1 and 2 of §5: parse, then check format, v and protocol. Anything unreadable is [Refusal.malformed].
TransferFile parseTransferFile(String text) {
  if (text.length > kTransferMaxBytes || utf8.encode(text).length > kTransferMaxBytes) throw TransferRefused(Refusal.tooLarge);
  Object? outer;
  try {
    outer = jsonDecode(text);
  } on FormatException {
    throw TransferRefused(Refusal.malformed);
  }
  if (outer is! Map) throw TransferRefused(Refusal.malformed);
  if (outer['format'] != kTransferFormat) throw TransferRefused(Refusal.notTransfer);
  if (outer['v'] != kTransferProtocol) throw TransferRefused(Refusal.protocol);
  final Uint8List headerBytes;
  final Object? h;
  try {
    headerBytes = unb64u(outer['header'] as String);
    h = jsonDecode(utf8.decode(headerBytes));
  } catch (_) {
    throw TransferRefused(Refusal.malformed);
  }
  if (h is! Map) throw TransferRefused(Refusal.malformed);
  final json = h.cast<String, Object?>();
  if (json['protocol'] != kTransferProtocol) throw TransferRefused(Refusal.protocol);
  final header = TransferHeader(json, headerBytes);
  _checkHeaderShape(header);
  if (header.kind != 'data') return TransferFile(header, null, null, null);
  try {
    final salt = unb64u(outer['salt'] as String), iv = unb64u(outer['iv'] as String), ct = unb64u(outer['ct'] as String);
    if (salt.length != 32 || iv.length != 12 || ct.length < 16) throw TransferRefused(Refusal.malformed);
    return TransferFile(header, salt, iv, ct);
  } on TransferRefused {
    rethrow;
  } catch (_) {
    throw TransferRefused(Refusal.malformed);
  }
}

void _checkHeaderShape(TransferHeader h) {
  final j = h.json;
  bool str(String k) => j[k] is String && (j[k] as String).isNotEmpty;
  final kind = j['kind'];
  if (kind != 'pair_request' && kind != 'pair_reply' && kind != 'data') throw TransferRefused(Refusal.wrongKind);
  if (!isUuid(j['package_id']) || !isUuid(j['pairing_id'])) throw TransferRefused(Refusal.malformed);
  for (final k in ['source_device_id', 'source_label', 'dataset', 'unit', 'created_at']) {
    if (!str(k)) throw TransferRefused(Refusal.malformed);
  }
  if (j['source_platform'] != 'desktop' && j['source_platform'] != 'android') throw TransferRefused(Refusal.malformed);
  if (DateTime.tryParse(j['created_at'] as String) == null) throw TransferRefused(Refusal.malformed);
  if (kind == 'pair_request') {
    if (j['recipient_device_id'] != null) throw TransferRefused(Refusal.malformed);
  } else if (!str('recipient_device_id')) {
    throw TransferRefused(Refusal.malformed);
  }
  if (kind == 'data') {
    final seq = j['seq'];
    if (seq is! int || seq < 1) throw TransferRefused(Refusal.malformed);
  } else {
    try {
      if (!isValidPublicKey(unb64u(j['public_key'] as String))) throw TransferRefused(Refusal.malformed);
    } on TransferRefused {
      rethrow;
    } catch (_) {
      throw TransferRefused(Refusal.malformed);
    }
  }
}

/// Step 3 of §5: kind, recipient, dataset and unit, before any key is used.
void checkAddressedToMe(TransferHeader h, {required String expectKind, required String deviceId, required String dataset, required String unit}) {
  if (h.kind != expectKind) throw TransferRefused(Refusal.wrongKind);
  if (h.kind != 'pair_request' && h.recipientDeviceId != deviceId) throw TransferRefused(Refusal.wrongRecipient);
  if (h.dataset != dataset) throw TransferRefused(Refusal.wrongDataset);
  if (h.unit != unit) throw TransferRefused(Refusal.wrongUnit);
}

/// Decrypts a data file with the pair key. Header, salt, IV or ciphertext changed: [Refusal.tampered].
Doc openPayload(TransferFile f, List<int> pairKeyBytes) {
  final Uint8List plain;
  try {
    plain = gcmOpen(packageKey(pairKeyBytes, f.salt!), f.iv!, f.header.bytes, f.ct!);
  } on CipherError {
    throw TransferRefused(Refusal.tampered);
  }
  try {
    final p = jsonDecode(utf8.decode(plain));
    if (p is! Map) throw TransferRefused(Refusal.invalidPayload);
    return p.cast<String, Object?>();
  } on TransferRefused {
    rethrow;
  } catch (_) {
    throw TransferRefused(Refusal.invalidPayload);
  }
}

/// Writes a data file. [salt] and [iv] are random unless given (tests: the vectors).
String sealDataFile(Doc header, Doc payload, List<int> pairKeyBytes, {List<int>? salt, List<int>? iv}) {
  final hb = utf8.encode(jsonEncode(header));
  final s = salt ?? randomBytes(32), i = iv ?? randomBytes(12);
  final ct = gcmSeal(packageKey(pairKeyBytes, s), i, hb, utf8.encode(jsonText(payload)));
  return jsonEncode({'format': kTransferFormat, 'v': kTransferProtocol, 'header': b64u(hb), 'salt': b64u(s), 'iv': b64u(i), 'ct': b64u(ct)});
}

/// Writes a pairing file (header only: public key and labels).
String pairingFile(Doc header) => jsonEncode({'format': kTransferFormat, 'v': kTransferProtocol, 'header': b64u(utf8.encode(jsonEncode(header)))});

/// `clinbridge-<yyyyMMdd-HHmm>-<first 8 of package_id>.cbx` (no patient or staff data).
String transferFileName(String packageId, DateTime utc) {
  String two(int n) => n.toString().padLeft(2, '0');
  final u = utc.toUtc();
  return 'clinbridge-${u.year}${two(u.month)}${two(u.day)}-${two(u.hour)}${two(u.minute)}-${packageId.substring(0, 8)}.$kTransferExtension';
}
