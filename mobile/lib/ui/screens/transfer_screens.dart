import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';

import '../../core/util.dart';
import '../../data/transfer/crypto.dart';
import '../../data/transfer/protocol.dart';
import '../../data/transfer/transfer_repo.dart';
import '../../state/app_state.dart';
import '../kit/kit.dart';
import '../router.dart';
import 'companion_screens.dart' show RecHeader, ProblemBox, problemText, recSheet;

/* ==================================================================================================================
 * Device transfer: manual encrypted file transfer with the paired desktop (docs/TRANSFER_PROTOCOL.md).
 * Never live, never automatic: a person saves a file on one device and imports it on the other.
 * ================================================================================================================== */

/// Amber "Provisional" badge: registered during downtime, identity not yet reconciled by the desktop.
class ProvisionalTag extends StatelessWidget {
  const ProvisionalTag({super.key});
  @override
  Widget build(BuildContext context) => Semantics(
        label: 'Provisional patient, identity not reconciled',
        child: ExcludeSemantics(child: Tag('PROVISIONAL', icon: Symbols.person_alert, bg: C.caution, fg: C.surface, pad: const EdgeInsets.symmetric(horizontal: 6, vertical: 2))),
      );
}

/// One compact line on the ward board: the last desktop status received by file, with its time. Never "live".
class DesktopStatusLine extends StatelessWidget {
  const DesktopStatusLine({super.key});
  @override
  Widget build(BuildContext context) {
    final a = AppScope.of(context);
    final st = a.unlocked ? receivedStatus(a.store) : null;
    if (st == null) return const SizedBox();
    return Tap(
      label: 'Desktop status by file: ${receivedStatusLine(st, a.wallNow())}. Open Device transfer',
      expand: true,
      onTap: () => Go.transfer(context),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
        decoration: const BoxDecoration(color: C.surfaceLowest, borderRadius: R.rLg, boxShadow: shadowSm),
        child: Row(children: [
          const Ic(Symbols.desktop_windows, size: 16, color: C.secondary),
          const SizedBox(width: 6),
          Expanded(
            child: Text('Desktop: ${receivedStatusLine(st, a.wallNow())}', style: T.labelSm.c(C.onSurfaceVariant), maxLines: 2, overflow: TextOverflow.ellipsis),
          ),
        ]),
      ),
    );
  }
}

class _Kv extends StatelessWidget {
  final IconData icon;
  final String label, value;
  final Color? valueColor;
  const _Kv(this.icon, this.label, this.value, {this.valueColor});
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 4),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Ic(icon, size: 18, color: C.secondary),
          const SizedBox(width: 8),
          Expanded(child: Text(label, style: T.bodyMd.c(C.onSurfaceVariant))),
          const SizedBox(width: 8),
          Flexible(child: Text(value, textAlign: TextAlign.end, style: T.labelMd.c(valueColor ?? C.onSurface))),
        ]),
      );
}

/// Reads a picked file as text. Anything that is not UTF-8 text is a file that cannot be read.
String _text(List<int> bytes) {
  try {
    return utf8.decode(bytes);
  } on FormatException {
    throw TransferRefused(Refusal.malformed);
  }
}

class DeviceTransferScreen extends StatefulWidget {
  const DeviceTransferScreen({super.key});
  @override
  State<DeviceTransferScreen> createState() => _DeviceTransferState();
}

class _DeviceTransferState extends State<DeviceTransferScreen> {
  bool _busy = false;
  String? _error;

  Future<void> _run(Future<void> Function(AppState a) work) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    final a = AppScope.read(context);
    try {
      await work(a);
    } catch (e) {
      if (mounted) setState(() => _error = problemText(e));
    }
    if (mounted) setState(() => _busy = false);
  }

  Future<void> _import() => _run((a) async {
        final f = await a.native.pickFile();
        if (f == null || !mounted) return;
        final p = a.previewImport(_text(f.bytes));
        if (mounted) await Go.importSummary(context, p);
      });

  Future<void> _export() => _run((a) async {
        final name = await a.exportTransfer();
        if (name != null && mounted) toast(context, 'Saved $name');
      });

  Future<void> _remove(Peer p) async {
    if (!await confirm(context, title: 'Remove pairing?', text: 'Files from ${p.label} are refused until you pair again.', yes: 'Remove', danger: true) || !mounted) return;
    await _run((a) async {
      removePeer(a.ctx(), p.id);
      a.saved();
    });
  }

  void _help() => recSheet<void>(
        context,
        title: 'How transfer works',
        body: (c, _) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          for (final t in const [
            'Manual and encrypted. A person saves a file on one device and imports it on the other (cable, SD card or shared folder). Nothing is sent over a network.',
            'Pairing: an admin saves a request here, imports the desktop\'s reply and compares the 6-digit code on both screens.',
            'Export: patients registered on this phone and this phone\'s vital signs. Never a downtime status, never PINs.',
            'Import: the desktop\'s patients on the unit, their vital signs and the desktop\'s downtime status. Your own records are never overwritten; differences are listed.',
            'Downtime is managed on the paired desktop. Its status is "as of" the time the file arrived and may be outdated.',
            'Not carried (stays on this phone): notes, medications, fluids, labs, body map, handovers, drafts, photos.',
          ])
            Padding(padding: const EdgeInsets.only(bottom: 8), child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [const Padding(padding: EdgeInsets.only(top: 6), child: Dot(C.secondary, size: 6)), const SizedBox(width: 8), Expanded(child: Text(t, style: T.bodyMd))])),
        ]),
      );

  @override
  Widget build(BuildContext context) {
    final a = AppScope.of(context);
    final u = a.user;
    if (!a.signedIn || u == null) return const PhonePage(children: []);
    final s = a.store;
    final peer = trustedPeer(s);
    final last = lastTransferAt(s);
    final pending = recordsPending(s, a.deviceId);
    final conflicts = openConflicts(s).length;
    final st = receivedStatus(s);
    final allowed = canTransfer(u);
    final why = !allowed ? 'Admin or RN only' : (peer == null ? 'Pair a desktop first' : null);
    return PhonePage(
      header: RecHeader(title: 'Device transfer', subtitle: 'Encrypted file · manual'),
      pad: const EdgeInsets.fromLTRB(12, 12, 12, 24),
      gap: 8,
      children: [
        Box(
          shadow: true,
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            _Kv(Symbols.desktop_windows, 'Device', peer?.label ?? 'Not paired', valueColor: peer == null ? C.error : null),
            _Kv(Symbols.schedule, 'Last transfer', last == null ? 'None' : asOfText(last)),
            _Kv(Symbols.upload_file, 'Records pending', '$pending'),
            _Kv(Symbols.rule, 'Conflicts', '$conflicts', valueColor: conflicts > 0 ? C.error : null),
          ]),
        ),
        if (st != null)
          Box(
            shadow: true,
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('DESKTOP STATUS (BY FILE)', style: T.labelSm.bold.c(C.secondary)),
              const SizedBox(height: 2),
              Text(receivedStatusLine(st, a.wallNow()), style: T.labelMd),
              Text('Downtime is managed on the paired desktop.', style: T.bodySm.c(C.onSurfaceVariant)),
            ]),
          ),
        if (_error != null) ProblemBox(_error!, title: 'Not imported'),
        Btn('Import', icon: Symbols.file_open, busy: _busy, reason: why, onTap: why == null ? _import : null),
        Btn('Export', icon: Symbols.save, kind: BtnKind.navy, reason: why, onTap: why == null && !_busy ? _export : null),
        Btn('History', icon: Symbols.history, kind: BtnKind.quiet, onTap: () => Go.transferHistory(context)),
        if (u.isAdmin) ...[
          Btn(peer == null ? 'Pair desktop' : 'Pair again', icon: Symbols.link, kind: BtnKind.quiet, onTap: () => Go.pair(context)),
          if (peer != null) Btn('Remove pairing', icon: Symbols.link_off, kind: BtnKind.dangerQuiet, onTap: () => _remove(peer)),
        ],
        Tap(
          label: 'How transfer works',
          expand: true,
          onTap: _help,
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 8),
            child: Row(children: [const Ic(Symbols.help, size: 18, color: C.secondary), const SizedBox(width: 6), Expanded(child: Text('How it works', style: T.labelMd.c(C.secondary)))]),
          ),
        ),
      ],
    );
  }
}

/* ------------------------------ Pairing (admin) ------------------------------ */

class PairScreen extends StatefulWidget {
  const PairScreen({super.key});
  @override
  State<PairScreen> createState() => _PairScreenState();
}

class _PairScreenState extends State<PairScreen> {
  bool _busy = false;
  String? _error;

  Future<void> _run(Future<void> Function(AppState a) work) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    final a = AppScope.read(context);
    try {
      await work(a);
      a.saved();
    } catch (e) {
      if (mounted) setState(() => _error = problemText(e));
    }
    if (mounted) setState(() => _busy = false);
  }

  Future<void> _request() => _run((a) async {
        final r = createPairRequest(a.ctx(), unit: a.unit, wallUtc: a.wallNow());
        final name = await a.native.saveFile(r.fileName, kTransferMime, Uint8List.fromList(utf8.encode(r.text)));
        if (name != null && mounted) toast(context, 'Saved $name');
      });

  Future<void> _reply() => _run((a) async {
        final f = await a.native.pickFile();
        if (f == null) return;
        importPairReply(a.ctx(), _text(f.bytes), unit: a.unit);
      });

  Future<void> _cancel(String id) => _run((a) async {
        cancelPairing(a.ctx(), id);
        if (mounted) toast(context, 'Pairing cancelled', icon: Symbols.cancel);
      });

  Future<void> _confirm(String id, bool match) => _run((a) async {
        confirmPairing(a.ctx(), id, match: match);
        if (!mounted) return;
        toast(context, match ? 'Desktop paired' : 'Pairing cancelled', icon: match ? Symbols.check_circle : Symbols.cancel, error: !match);
        Go.back(context);
      });

  @override
  Widget build(BuildContext context) {
    final a = AppScope.of(context);
    if (!a.signedIn) return const PhonePage(children: []);
    final open = openPairing(a.store);
    Widget step(int n, String title, bool done) => Row(children: [
          Container(width: 24, height: 24, alignment: Alignment.center, decoration: BoxDecoration(color: done ? C.saved : C.primary, borderRadius: R.rFull), child: done ? const Ic(Symbols.check, size: 16, color: C.onPrimary) : Text('$n', textScaler: TextScaler.noScaling, style: T.labelMd.c(C.onPrimary))),
          const SizedBox(width: 8),
          Expanded(child: Text(title, style: T.labelMd)),
        ]);
    final pending = open != null && open.status == 'pending';
    return PhonePage(
      header: const RecHeader(title: 'Pair desktop', subtitle: 'Admin · in person'),
      pad: const EdgeInsets.fromLTRB(12, 12, 12, 24),
      gap: 8,
      children: [
        Box(shadow: true, child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          step(1, 'Save request', open != null),
          const SizedBox(height: 8),
          step(2, 'Import desktop reply', pending),
          const SizedBox(height: 8),
          step(3, 'Compare code', false),
        ])),
        if (_error != null) ProblemBox(_error!, title: 'Not paired'),
        if (!pending) ...[
          Btn(open == null ? 'Save pairing request' : 'Save new request', icon: Symbols.save, busy: _busy, onTap: _request),
          if (open != null) Btn('Import reply', icon: Symbols.file_open, kind: BtnKind.navy, onTap: _busy ? null : _reply),
          if (open != null) Btn('Cancel pairing', icon: Symbols.close, kind: BtnKind.quiet, onTap: _busy ? null : () => _cancel(open.id)),
        ] else ...[
          Box(
            shadow: true,
            child: Column(children: [
              Text('Same code on the desktop?', style: T.labelMd.c(C.secondary), textAlign: TextAlign.center),
              const SizedBox(height: 6),
              Semantics(label: 'Code ${open.sas!.split('').join(' ')}', child: ExcludeSemantics(child: Text(sasText(open.sas!), style: T.mono(34, w: FontWeight.w700).c(C.primary)))),
              const SizedBox(height: 6),
              Text('${open.label} · ${open.deviceId}', style: T.bodySm.c(C.onSurfaceVariant), textAlign: TextAlign.center),
            ]),
          ),
          Btn('Codes match', icon: Symbols.check, busy: _busy, onTap: () => _confirm(open.id, true)),
          Btn('Codes differ', icon: Symbols.close, kind: BtnKind.dangerQuiet, onTap: _busy ? null : () => _confirm(open.id, false)),
          Btn('Cancel pairing', kind: BtnKind.quiet, onTap: _busy ? null : () => _cancel(open.id)),
        ],
      ],
    );
  }
}

/* ------------------------------ Import summary and result ------------------------------ */

String downtimeText(ImportOutcome o) {
  final d = o.downtimeState;
  final what = d == null ? '' : '${kDesktopPhase[d['phase']] ?? d['phase']} (rev ${d['revision']})';
  return switch (o.downtime) {
    'applied' => what,
    'not_newer' => '$what · not newer, ignored',
    'older_file' => '$what · older file, ignored',
    _ => 'None',
  };
}

class ImportSummaryScreen extends StatefulWidget {
  final ImportPreview preview;
  const ImportSummaryScreen({super.key, required this.preview});
  @override
  State<ImportSummaryScreen> createState() => _ImportSummaryState();
}

class _ImportSummaryState extends State<ImportSummaryScreen> {
  bool _busy = false;
  String? _error;

  Future<void> _import() async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    await WidgetsBinding.instance.endOfFrame;
    if (!mounted) return;
    final a = AppScope.read(context);
    try {
      final out = a.applyImport(widget.preview);
      if (mounted) Go.importResult(context, out);
      return;
    } catch (e) {
      _error = problemText(e);
    }
    if (mounted) setState(() => _busy = false);
  }

  @override
  Widget build(BuildContext context) {
    final p = widget.preview, o = p.plan, h = p.header;
    return PhonePage(
      header: const RecHeader(title: 'Import file?', subtitle: 'Nothing saved yet'),
      pad: const EdgeInsets.fromLTRB(12, 12, 12, 24),
      gap: 8,
      children: [
        if (p.older) const _Note(Symbols.history, 'Older file: only new records are added.'),
        Box(
          shadow: true,
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            _Kv(Symbols.desktop_windows, 'From', h.sourceLabel),
            _Kv(Symbols.meeting_room, 'Unit', h.unit),
            _Kv(Symbols.schedule, 'Made', asOfText(h.createdAt)),
            _Kv(Symbols.group, 'Patients', '${p.patients} (${o.patientsNew} new)'),
            _Kv(Symbols.vital_signs, 'Observations', '${p.observations} (${o.observationsNew} new)'),
            _Kv(Symbols.emergency_home, 'Downtime change', downtimeText(o)),
            _Kv(Symbols.rule, 'Conflicts', '${o.conflicts}', valueColor: o.conflicts > 0 ? C.error : null),
            if (o.rejected > 0) _Kv(Symbols.block, 'Rejected', '${o.rejected}', valueColor: C.error),
            if (p.unsupported.isNotEmpty) _Kv(Symbols.do_not_disturb_on, 'Not carried', p.unsupported.entries.map((e) => '${e.key} ${e.value}').join(', ')),
          ]),
        ),
        if (_error != null) ProblemBox(_error!, title: 'Not imported'),
        Btn('Import', icon: Symbols.download, busy: _busy, onTap: _import),
        Btn('Cancel', kind: BtnKind.quiet, onTap: _busy ? null : () => Go.back(context)),
      ],
    );
  }
}

class _Note extends StatelessWidget {
  final IconData icon;
  final String text;
  const _Note(this.icon, this.text);
  @override
  Widget build(BuildContext context) => Box(
        color: C.secondaryContainer,
        child: Row(children: [Ic(icon, size: 18, color: C.onSecondaryFixedVariant), const SizedBox(width: 8), Expanded(child: Text(text, style: T.labelMd.c(C.onSecondaryFixed)))]),
      );
}

class ImportResultScreen extends StatelessWidget {
  final ImportOutcome outcome;
  const ImportResultScreen({super.key, required this.outcome});
  @override
  Widget build(BuildContext context) {
    final a = AppScope.of(context);
    if (!a.signedIn) return const PhonePage(children: []);
    final o = outcome, last = lastTransferAt(a.store);
    return PhonePage(
      header: const RecHeader(title: 'Imported', subtitle: 'Saved on this phone'),
      pad: const EdgeInsets.fromLTRB(12, 12, 12, 24),
      gap: 8,
      children: [
        Box(
          shadow: true,
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            _Kv(Symbols.check_circle, 'Imported', '${o.imported}', valueColor: C.saved),
            _Kv(Symbols.done_all, 'Already here', '${o.already}'),
            _Kv(Symbols.rule, 'Conflicts', '${o.conflicts}', valueColor: o.conflicts > 0 ? C.error : null),
            _Kv(Symbols.block, 'Rejected', '${o.rejected}', valueColor: o.rejected > 0 ? C.error : null),
            if (o.notApplied > 0) _Kv(Symbols.history, 'Older, not applied', '${o.notApplied}'),
            _Kv(Symbols.emergency_home, 'Downtime', downtimeText(o)),
            _Kv(Symbols.schedule, 'Last transfer', last == null ? 'None' : asOfText(last)),
          ]),
        ),
        if (o.conflicts + o.rejected > 0) Btn('Review list', icon: Symbols.rule, kind: BtnKind.quiet, onTap: () => Go.transferHistory(context)),
        Btn('Patient list', icon: Symbols.group, onTap: () => Go.home(context)),
        Btn('Done', kind: BtnKind.quiet, onTap: () => Go.back(context)),
      ],
    );
  }
}

/* ------------------------------ History and review ------------------------------ */

const Map<String, String> _kindLabel = {'conflict': 'Different record', 'duplicate': 'Possible duplicate', 'bed': 'Bed conflict', 'rejected': 'Rejected'};

class TransferHistoryScreen extends StatefulWidget {
  const TransferHistoryScreen({super.key});
  @override
  State<TransferHistoryScreen> createState() => _TransferHistoryState();
}

class _TransferHistoryState extends State<TransferHistoryScreen> {
  void _review(Doc item) {
    final a = AppScope.read(context);
    try {
      markReviewed(a.ctx(), item['id'] as String);
      a.saved();
    } catch (e) {
      toast(context, problemText(e), icon: Symbols.error, error: true);
    }
  }

  void _details(Doc item) => recSheet<void>(
        context,
        title: _kindLabel[item['kind']] ?? 'Item',
        body: (c, _) => Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text('${item['text']}', style: T.bodyMd),
          const SizedBox(height: 8),
          if (item['incoming'] != null) Text(prettyJson(item['incoming']), style: T.mono(11)),
        ]),
      );

  @override
  Widget build(BuildContext context) {
    final a = AppScope.of(context);
    if (!a.signedIn) return const PhonePage(children: []);
    final s = a.store;
    final items = [for (final r in s.all('m_transfer_conflict')) r]..sort((x, y) => '${y['created_at']}'.compareTo('${x['created_at']}'));
    final log = transferLog(s);
    final may = canTransfer(a.user);
    return PhonePage(
      header: const RecHeader(title: 'Transfer history', subtitle: 'Files on this phone'),
      pad: const EdgeInsets.fromLTRB(12, 12, 12, 24),
      gap: 8,
      children: [
        Text('To review', style: T.headlineSm),
        if (items.isEmpty) Text('Nothing to review.', style: T.bodyMd.c(C.onSurfaceVariant)),
        for (final i in items)
          Box(
            shadow: true,
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Row(children: [
                Expanded(child: Text(_kindLabel[i['kind']] ?? '${i['kind']}', style: T.labelMd)),
                Tag(i['status'] == 'open' ? 'OPEN' : (i['status'] == 'reviewed' ? 'REVIEWED' : 'LISTED'), bg: i['status'] == 'open' ? C.errorContainer : C.surfaceHigh, fg: i['status'] == 'open' ? C.onErrorContainer : C.onSurfaceVariant),
              ]),
              Text('${i['text']}', style: T.bodySm.c(C.onSurfaceVariant)),
              Row(children: [
                Expanded(child: Btn('Details', kind: BtnKind.quiet, height: 40, onTap: () => _details(i))),
                if (i['status'] == 'open' && may) ...[const SizedBox(width: 8), Expanded(child: Btn('Reviewed', height: 40, onTap: () => _review(i)))],
              ]),
            ]),
          ),
        const SizedBox(height: 4),
        Text('Files', style: T.headlineSm),
        if (log.isEmpty) Text('No file yet.', style: T.bodyMd.c(C.onSurfaceVariant)),
        for (final l in log)
          Box(
            shadow: true,
            child: Row(children: [
              Ic(l['direction'] == 'in' ? Symbols.download : Symbols.upload, size: 20, color: C.secondary),
              const SizedBox(width: 8),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text('${l['direction'] == 'in' ? 'Imported' : 'Saved'} · ${asOfText(l['at'] as String)}', style: T.labelMd),
                  Text('${l['peer_label']} · no. ${l['seq']}${l['older'] == true ? ' · older' : ''}', style: T.bodySm.c(C.onSurfaceVariant)),
                ]),
              ),
            ]),
          ),
      ],
    );
  }
}
