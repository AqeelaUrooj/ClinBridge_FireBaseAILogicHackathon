import 'dart:convert';
import 'dart:typed_data';

import 'package:crypto/crypto.dart' as c;
import 'package:pointycastle/export.dart' as pc;

import '../../core/util.dart';

/// Cryptography of transfer protocol v1 (docs/TRANSFER_PROTOCOL.md §2). Standard algorithms only:
/// ECDH P-256 (x coordinate), HKDF-SHA-256 (RFC 5869), AES-256-GCM (128-bit tag, header bytes as AAD), SHA-256.
/// Pure Dart (pointycastle + crypto): the same code runs in the tests and on the phone.

final pc.ECDomainParameters _p256 = pc.ECDomainParameters('prime256v1');

// P-256 field prime and curve constant b (FIPS 186-4 D.1.2.3), for the on-curve check of a received key.
final BigInt _p = BigInt.parse('ffffffff00000001000000000000000000000000ffffffffffffffffffffffff', radix: 16);
final BigInt _b = BigInt.parse('5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b', radix: 16);

/// base64url without padding (RFC 4648 §5).
String b64u(List<int> bytes) => base64Url.encode(bytes).replaceAll('=', '');

/// Reads base64url with or without padding. Throws FormatException on anything else.
Uint8List unb64u(String s) {
  if (!RegExp(r'^[A-Za-z0-9_-]*={0,2}$').hasMatch(s)) throw const FormatException('not base64url');
  final t = s.replaceAll('=', '');
  if (t.length % 4 == 1) throw const FormatException('not base64url');
  return base64Url.decode(t.padRight((t.length + 3) ~/ 4 * 4, '='));
}

BigInt _int(List<int> b) => b.fold(BigInt.zero, (a, x) => (a << 8) | BigInt.from(x));

Uint8List _bytes32(BigInt v) {
  final out = Uint8List(32);
  for (var i = 31; i >= 0; i--) {
    out[i] = (v & BigInt.from(0xff)).toInt();
    v = v >> 8;
  }
  return out;
}

/// A P-256 key pair. [publicKey] = uncompressed point (65 bytes), [privateKey] = 32 bytes.
class KeyPair {
  final Uint8List privateKey, publicKey;
  const KeyPair(this.privateKey, this.publicKey);
}

/// New random key pair (Random.secure).
KeyPair newKeyPair() {
  while (true) {
    final d = _int(randomBytes(32));
    if (d == BigInt.zero || d >= _p256.n) continue;
    return keyPairOf(_bytes32(d));
  }
}

/// The key pair of a known private key (tests: the TEST keys of v1-vectors.json).
KeyPair keyPairOf(List<int> privateKey) {
  final d = _int(privateKey);
  if (privateKey.length != 32 || d == BigInt.zero || d >= _p256.n) throw const FormatException('bad private key');
  return KeyPair(Uint8List.fromList(privateKey), (_p256.G * d)!.getEncoded(false));
}

/// Decodes and checks a received public key: 65-byte uncompressed point on P-256, not infinity.
pc.ECPoint _point(List<int> pub) {
  if (pub.length != 65 || pub[0] != 4) throw const FormatException('bad public key');
  final x = _int(pub.sublist(1, 33)), y = _int(pub.sublist(33));
  if (x >= _p || y >= _p) throw const FormatException('bad public key');
  final rhs = (x * x * x - BigInt.from(3) * x + _b) % _p;
  if ((y * y) % _p != rhs) throw const FormatException('public key is not on P-256');
  final q = _p256.curve.decodePoint(pub);
  if (q == null || q.isInfinity) throw const FormatException('bad public key');
  return q;
}

bool isValidPublicKey(List<int> pub) {
  try {
    _point(pub);
    return true;
  } on FormatException {
    return false;
  }
}

/// ECDH: Z = 32-byte x coordinate of d·Q (Web Crypto deriveBits(256)).
Uint8List ecdhShared(List<int> privateKey, List<int> peerPublic) {
  final s = _point(peerPublic) * _int(privateKey);
  if (s == null || s.isInfinity) throw const FormatException('bad shared secret');
  return _bytes32(s.x!.toBigInteger()!);
}

/// HKDF-SHA-256 (RFC 5869), output length [length] ≤ 8160.
Uint8List hkdf(List<int> ikm, List<int> salt, List<int> info, int length) {
  final prk = c.Hmac(c.sha256, salt.isEmpty ? List.filled(32, 0) : salt).convert(ikm).bytes;
  final mac = c.Hmac(c.sha256, prk);
  final out = <int>[];
  var t = <int>[];
  for (var i = 1; out.length < length; i++) {
    t = mac.convert([...t, ...info, i]).bytes;
    out.addAll(t);
  }
  return Uint8List.fromList(out.sublist(0, length));
}

/// Two device ids in plain string order (code units).
(String, String) lowHigh(String a, String b) => a.compareTo(b) <= 0 ? (a, b) : (b, a);

/// pair_key = HKDF(Z, salt = pairing_id, info = "clinbridge-transfer/v1/pair|dataset|low|high", 32).
Uint8List pairKey(List<int> shared, {required String pairingId, required String dataset, required String deviceA, required String deviceB}) {
  final (lo, hi) = lowHigh(deviceA, deviceB);
  return hkdf(shared, utf8.encode(pairingId), utf8.encode('clinbridge-transfer/v1/pair|$dataset|$lo|$hi'), 32);
}

/// The 6-digit verification code both screens show.
String sasCode({required String pairingId, required String deviceA, required List<int> pubA, required String deviceB, required List<int> pubB}) {
  final (lo, _) = lowHigh(deviceA, deviceB);
  final first = lo == deviceA ? pubA : pubB, second = lo == deviceA ? pubB : pubA;
  final h = c.sha256.convert([...utf8.encode('clinbridge-transfer/v1/sas'), 0, ...first, ...second, ...utf8.encode(pairingId)]).bytes;
  final n = ((h[0] << 24) | (h[1] << 16) | (h[2] << 8) | h[3]) % 1000000;
  return n.toString().padLeft(6, '0');
}

/// "015 883"
String sasText(String sas) => sas.length == 6 ? '${sas.substring(0, 3)} ${sas.substring(3)}' : sas;

/// package key = HKDF(pair_key, salt = 32 random bytes of the file, info = "clinbridge-transfer/v1/data", 32).
Uint8List packageKey(List<int> pairKey, List<int> salt) => hkdf(pairKey, salt, utf8.encode('clinbridge-transfer/v1/data'), 32);

/// AES-256-GCM: ciphertext followed by the 16-byte tag.
Uint8List gcmSeal(List<int> key, List<int> iv, List<int> aad, List<int> plain) {
  final g = pc.GCMBlockCipher(pc.AESEngine())..init(true, pc.AEADParameters(pc.KeyParameter(Uint8List.fromList(key)), 128, Uint8List.fromList(iv), Uint8List.fromList(aad)));
  return g.process(Uint8List.fromList(plain));
}

/// Opens AES-256-GCM. Throws [CipherError] when the key, IV, AAD or ciphertext do not belong together.
Uint8List gcmOpen(List<int> key, List<int> iv, List<int> aad, List<int> sealed) {
  if (sealed.length < 16 || iv.length != 12 || key.length != 32) throw const CipherError();
  try {
    final g = pc.GCMBlockCipher(pc.AESEngine())..init(false, pc.AEADParameters(pc.KeyParameter(Uint8List.fromList(key)), 128, Uint8List.fromList(iv), Uint8List.fromList(aad)));
    return g.process(Uint8List.fromList(sealed));
  } on pc.InvalidCipherTextException {
    throw const CipherError();
  } on ArgumentError {
    throw const CipherError();
  }
}

class CipherError implements Exception {
  const CipherError();
}
