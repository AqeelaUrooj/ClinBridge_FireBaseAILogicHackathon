import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../config/policy.dart';
import '../../core/clock.dart';
import '../../core/util.dart';
import '../../data/repos/ops.dart';
import '../../data/schema.dart';
import '../../data/store.dart';
import '../../state/app_state.dart';
import '../kit/kit.dart';
import '../router.dart';

/* ------------------------------ Shared by the entry and ward screens ------------------------------ */

/// "Ward 4B Med/Surg" -> "Ward 4B", "4 West (Medical-Surgical)" -> "4 West".
String unitShort(String unit) {
  final plain = unit.split(' (').first.trim();
  final w = plain.split(' ');
  return w.first.toLowerCase() == 'ward' && w.length > 2 ? '${w[0]} ${w[1]}' : plain;
}

/// "RN" -> "Registered nurse"
String roleWords(Practitioner p) => switch (p.role) { 'RN' => 'Registered nurse', 'LPN' => 'Practical nurse', 'admin' => 'Administrator', _ => p.role };

/// Title of the downtime rail for the recorded phase.
String phaseRail(Phase p) => switch (p) { Phase.down => 'EHR Downtime Active', Phase.online => 'Back Online: Local Review', Phase.ready => 'EHR Normal' };

/// Light or dark status-bar icons, to match the colour behind them.
class StatusIcons extends StatelessWidget {
  final bool light;
  final Widget child;
  const StatusIcons({super.key, required this.light, required this.child});
  @override
  Widget build(BuildContext context) => AnnotatedRegion<SystemUiOverlayStyle>(
        value: SystemUiOverlayStyle(statusBarColor: const Color(0x00000000), statusBarIconBrightness: light ? Brightness.light : Brightness.dark, statusBarBrightness: light ? Brightness.dark : Brightness.light),
        child: child,
      );
}

/// Two sides of one line; the right side moves to a second line when the text is large or the phone is narrow.
class TwoSides extends StatelessWidget {
  final Widget left, right;
  const TwoSides(this.left, this.right, {super.key});
  @override
  Widget build(BuildContext context) => Wrap(alignment: WrapAlignment.spaceBetween, crossAxisAlignment: WrapCrossAlignment.center, spacing: 8, runSpacing: 2, children: [left, right]);
}

/// Text that is written again every second (elapsed time).
class Ticking extends StatefulWidget {
  final String Function() text;
  final TextStyle style;
  const Ticking(this.text, {super.key, required this.style});
  @override
  State<Ticking> createState() => _TickingState();
}

class _TickingState extends State<Ticking> {
  Timer? _t;
  @override
  void initState() {
    super.initState();
    _t = Timer.periodic(const Duration(seconds: 1), (_) => setState(() {}));
  }

  @override
  void dispose() {
    _t?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Text(widget.text(), style: widget.style);
}

/// Real reason of a failure, in the exports' error colours.
class ErrorBox extends StatelessWidget {
  final String text;
  const ErrorBox(this.text, {super.key});
  @override
  Widget build(BuildContext context) => Semantics(
        liveRegion: true,
        child: Box(
          color: C.errorContainer,
          radius: R.lg,
          child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            const Ic(Symbols.error, size: 20, color: C.error),
            const SizedBox(width: 8),
            Expanded(child: Text(text, style: T.bodyMd.c(C.onErrorContainer))),
          ]),
        ),
      );
}

/* ------------------------------ Opening (splash) ------------------------------ */

/// The ClinBridge logo of the web app (public/icon.svg), drawn as a vector so it is sharp on every phone.
class ClinBridgeLogo extends StatelessWidget {
  final double size;
  const ClinBridgeLogo({super.key, this.size = 88});
  @override
  Widget build(BuildContext context) => Semantics(image: true, label: 'ClinBridge logo', child: CustomPaint(size: Size.square(size), painter: const _LogoPainter()));
}

class _LogoPainter extends CustomPainter {
  const _LogoPainter();
  @override
  void paint(Canvas canvas, Size size) {
    final k = size.width / 64;
    canvas.drawRRect(RRect.fromRectAndRadius(Offset.zero & size, Radius.circular(12 * k)), Paint()..color = C.primaryContainer);
    final line = Path()
      ..moveTo(14 * k, 34 * k)
      ..lineTo(24 * k, 34 * k)
      ..lineTo(28 * k, 24 * k)
      ..lineTo(36 * k, 44 * k)
      ..lineTo(40 * k, 34 * k)
      ..lineTo(50 * k, 34 * k);
    canvas.drawPath(
      line,
      Paint()
        ..color = C.tertiaryFixed
        ..style = PaintingStyle.stroke
        ..strokeWidth = 5 * k
        ..strokeCap = StrokeCap.round
        ..strokeJoin = StrokeJoin.round,
    );
  }

  @override
  bool shouldRepaint(covariant CustomPainter oldDelegate) => false;
}

/// Logo, name and tagline while the phone checks its encrypted records; then straight on, with no added wait.
class OpeningScreen extends StatefulWidget {
  const OpeningScreen({super.key});
  @override
  State<OpeningScreen> createState() => _OpeningScreenState();
}

class _OpeningScreenState extends State<OpeningScreen> {
  bool _left = false;

  void _forward(AppState app) {
    if (_left || app.vaultStatus == VaultStatus.checking) return;
    _left = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      if (!app.unlocked) return Go.vault(context);
      app.signedIn ? Go.home(context) : Go.staff(context);
    });
  }

  @override
  Widget build(BuildContext context) {
    final app = AppScope.of(context);
    _forward(app);
    return StatusIcons(
      light: true,
      child: Scaffold(
        backgroundColor: C.primaryContainer,
        body: SafeArea(
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Expanded(
              child: Center(
                child: SingleChildScrollView(
                  padding: const EdgeInsets.all(S.xl),
                  child: Column(mainAxisSize: MainAxisSize.min, children: [
                    const ClinBridgeLogo(),
                    const SizedBox(height: S.lg),
                    Semantics(header: true, child: Text('ClinBridge', style: T.headlineLg.tr(-0.025).c(C.onPrimary), textAlign: TextAlign.center)),
                    const SizedBox(height: 4),
                    Text('Care continues.', style: T.bodyLg.c(C.primaryFixedDim), textAlign: TextAlign.center),
                  ]),
                ),
              ),
            ),
            Padding(
              padding: const EdgeInsets.only(bottom: S.xl),
              child: Center(child: Tag('PRACTICE', bg: C.secondaryContainer, fg: C.onSecondaryContainer, style: T.labelSm.tr(0.05), pad: const EdgeInsets.symmetric(horizontal: 8, vertical: 2))),
            ),
          ]),
        ),
      ),
    );
  }
}

/* ------------------------------ Compact top bar of the vault and PIN screens ------------------------------ */

/// One navy bar: state on the left (downtime, records), PRACTICE on the right. Wraps with large text.
class _TopBar extends StatelessWidget {
  final Color dot;
  final Widget left;
  const _TopBar({required this.dot, required this.left});
  @override
  Widget build(BuildContext context) => Container(
        color: C.primary,
        padding: const EdgeInsets.symmetric(horizontal: S.md, vertical: S.sm),
        child: TwoSides(
          Row(mainAxisSize: MainAxisSize.min, children: [Dot(dot), const SizedBox(width: 6), Flexible(child: left)]),
          Tag('PRACTICE', icon: Symbols.school, bg: C.secondaryFixed.withValues(alpha: 0.2), fg: C.secondaryFixed),
        ),
      );
}

/// Small text link (48 dp high).
class _Link extends StatelessWidget {
  final IconData icon;
  final String text;
  final VoidCallback? onTap;
  const _Link(this.icon, this.text, this.onTap);
  @override
  Widget build(BuildContext context) => Tap(
        expand: true,
        label: text,
        onTap: onTap,
        child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
          Ic(icon, size: 18, color: C.secondary),
          const SizedBox(width: 6),
          Flexible(child: Text(text, style: T.labelMd.c(C.secondary), textAlign: TextAlign.center)),
        ]),
      );
}

/* ------------------------------ Vault (first-time setup and unlock) ------------------------------ */

class VaultScreen extends StatefulWidget {
  const VaultScreen({super.key});
  @override
  State<VaultScreen> createState() => _VaultScreenState();
}

class _VaultScreenState extends State<VaultScreen> {
  final _secret = TextEditingController();
  bool _busy = false, _recovery = false, _show = false;
  String? _error;

  @override
  void dispose() {
    _secret.dispose();
    super.dispose();
  }

  Future<void> _run(Future<void> Function(AppState app) work) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await work(AppScope.read(context));
      if (mounted) Go.staff(context);
    } on AppError catch (e) {
      if (mounted) setState(() => _error = e.message);
    } catch (e) {
      if (mounted) setState(() => _error = 'The encrypted store did not answer as expected: $e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _unlock() {
    final s = _secret.text;
    if (s.trim().isEmpty) {
      setState(() => _error = _recovery ? 'Enter the recovery code.' : 'Enter the passphrase.');
      return;
    }
    _run((a) => _recovery ? a.unlockVault(recovery: s) : a.unlockVault(passphrase: s));
  }

  @override
  Widget build(BuildContext context) {
    final app = AppScope.of(context);
    final status = app.vaultStatus;
    final (icon, title, sub) = switch (status) {
      VaultStatus.checking => (Symbols.hourglass_empty, 'Checking this phone', 'Looking for encrypted records'),
      VaultStatus.none => (Symbols.lock, 'Set up this phone', 'Encrypted Practice store'),
      VaultStatus.locked => (Symbols.lock, 'Records are locked', 'Encrypted on this phone'),
      VaultStatus.unlocked => (Symbols.lock_open_right, 'Records are open', 'Encrypted on this phone'),
      VaultStatus.problem => (Symbols.gpp_maybe, 'Records cannot be opened', 'Tell IT before you do anything else'),
    };
    final bad = status == VaultStatus.problem;

    return PopScope(
      canPop: !_busy, // the check in progress finishes on this page
      child: StatusIcons(
        light: true,
        child: PhonePage(
          statusColor: C.primary,
          header: _TopBar(dot: bad ? C.error : C.tertiaryFixedDim, left: Text('CLINBRIDGE', style: T.badge.c(C.secondaryFixed))),
          pad: const EdgeInsets.fromLTRB(S.md, 16, S.md, S.xl),
          children: [
            Box(
              shadow: true,
              child: Row(children: [
                Container(width: 48, height: 48, alignment: Alignment.center, decoration: BoxDecoration(color: bad ? C.error : C.primaryContainer, borderRadius: R.rFull), child: Ic(icon, size: 24, color: bad ? C.onError : C.primaryFixed)),
                const SizedBox(width: S.md),
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Semantics(header: true, child: Text(title, style: T.headlineSm)),
                    Text(sub, style: T.bodySm.c(C.onSurfaceVariant)),
                  ]),
                ),
              ]),
            ),
            const SizedBox(height: 16),
            ...switch (status) {
              VaultStatus.checking => const [Padding(padding: EdgeInsets.all(S.xl), child: Center(child: SizedBox(width: 32, height: 32, child: CircularProgressIndicator(strokeWidth: 3, color: C.primaryContainer))))],
              VaultStatus.none => _setup(),
              VaultStatus.locked => _locked(),
              VaultStatus.unlocked => [Btn('Choose staff profile', kind: BtnKind.navy, radius: R.lg, style: T.headlineSm, icon: Symbols.badge, busy: _busy, onTap: () => Go.staff(context))],
              VaultStatus.problem => _problem(app),
            },
          ],
        ),
      ),
    );
  }

  /// First-time setup: the prototype facts live here, said once.
  List<Widget> _setup() => [
        const _Fact(Symbols.science, 'Prototype. Fictional patients only. Never enter real patient details.'),
        const _Fact(Symbols.lock, 'Encrypted on this phone. Opens with the passphrase or recovery code.'),
        const _Fact(Symbols.wifi_off, 'No internet. Nothing leaves this phone unless you save or print a file.'),
        const SizedBox(height: 4),
        const _PublicSecrets(),
        const SizedBox(height: 16),
        if (_error != null) ...[ErrorBox(_error!), const SizedBox(height: 10)],
        Btn(_busy ? 'Creating encrypted store' : 'Create encrypted Practice store', kind: BtnKind.navy, radius: R.lg, style: T.headlineSm, icon: Symbols.enhanced_encryption, busy: _busy, onTap: () => _run((a) => a.createVault())),
        const SizedBox(height: 4),
        _Link(Symbols.checklist, 'Downtime checklist', _busy ? null : () => Go.checklistPreview(context)),
      ];

  List<Widget> _locked() {
    final useText = _recovery ? 'Use practice recovery code' : 'Use practice passphrase';
    final otherText = _recovery ? 'Use the passphrase instead' : 'Use the recovery code instead';
    return [
      Box(
        shadow: true,
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text(_recovery ? 'Recovery code' : 'Passphrase', style: T.labelMd),
          const SizedBox(height: 8),
          Container(
            constraints: const BoxConstraints(minHeight: 48),
            padding: const EdgeInsets.only(left: S.md),
            decoration: const BoxDecoration(color: C.surfaceLow, borderRadius: R.rLg),
            child: Row(children: [
              const Ic(Symbols.key, size: 20, color: C.outline),
              const SizedBox(width: 10),
              Expanded(
                child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: 14),
                  child: Field(
                    _secret,
                    label: _recovery ? 'Recovery code' : 'Passphrase',
                    hint: _recovery ? 'Enter the recovery code' : 'Enter the passphrase',
                    obscure: !_show && !_recovery,
                    enabled: !_busy,
                    action: TextInputAction.done,
                    onChanged: (_) {
                      if (_error != null) setState(() => _error = null);
                    },
                    onSubmitted: (_) => _unlock(),
                  ),
                ),
              ),
              if (!_recovery) Tap(label: _show ? 'Hide passphrase' : 'Show passphrase', onTap: () => setState(() => _show = !_show), child: Ic(_show ? Symbols.visibility_off : Symbols.visibility, size: 20, color: C.onSurfaceVariant)),
            ]),
          ),
          const SizedBox(height: 4),
          _Link(
            Symbols.edit_note,
            useText,
            _busy
                ? null
                : () => setState(() {
                      _secret.text = _recovery ? kPracticeRecoveryCode : kPracticePassphrase;
                      _error = null;
                    }),
          ),
        ]),
      ),
      const SizedBox(height: 12),
      if (_error != null) ...[ErrorBox(_error!), const SizedBox(height: 10)],
      Btn(_busy ? 'Opening records' : 'Unlock records', kind: BtnKind.navy, radius: R.lg, style: T.headlineSm, icon: Symbols.lock_open_right, busy: _busy, onTap: _unlock),
      const SizedBox(height: 4),
      Tap(
        expand: true,
        label: otherText,
        onTap: _busy
            ? null
            : () => setState(() {
                  _recovery = !_recovery;
                  _secret.clear();
                  _error = null;
                }),
        child: Text(otherText, style: T.labelMd.c(C.secondary), textAlign: TextAlign.center),
      ),
      const SizedBox(height: 8),
      const _PublicSecrets(),
      const SizedBox(height: 4),
      _Link(Symbols.checklist, 'Downtime checklist', _busy ? null : () => Go.checklistPreview(context)),
    ];
  }

  List<Widget> _problem(AppState app) => [
        ErrorBox(app.vaultProblem ?? 'The encrypted records could not be checked.'),
        const SizedBox(height: 12),
        const _Fact(Symbols.shield, 'Nothing was changed or deleted.'),
        const _Fact(Symbols.description, 'Use paper downtime forms until IT has checked this phone.'),
      ];
}

class _Fact extends StatelessWidget {
  final IconData icon;
  final String text;
  const _Fact(this.icon, this.text);
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(bottom: S.sm),
        child: Box(
          radius: R.lg,
          shadow: true,
          child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Container(width: 32, height: 32, alignment: Alignment.center, decoration: const BoxDecoration(color: C.surfaceLow, borderRadius: R.rBase), child: Ic(icon, size: 18, color: C.secondary)),
            const SizedBox(width: 10),
            Expanded(child: Padding(padding: const EdgeInsets.only(top: 6), child: Text(text, style: T.bodyMd))),
          ]),
        ),
      );
}

/// The practice secrets are public on purpose (config/policy.dart).
class _PublicSecrets extends StatelessWidget {
  const _PublicSecrets();
  @override
  Widget build(BuildContext context) => Box(
        color: C.surfaceLow,
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('PUBLIC PRACTICE PASSPHRASE', style: T.labelSm.tr(0.05).c(C.outline)),
          const SizedBox(height: 2),
          Text(kPracticePassphrase, style: T.mono(14, w: FontWeight.w700, line: 20)),
          const SizedBox(height: 8),
          Text('PUBLIC PRACTICE RECOVERY CODE', style: T.labelSm.tr(0.05).c(C.outline)),
          const SizedBox(height: 2),
          Text(kPracticeRecoveryCode, style: T.mono(12, w: FontWeight.w700, line: 18)),
          const SizedBox(height: 8),
          Text('Same for everyone. Protects fake data only.', style: T.bodySm.c(C.onSurfaceVariant)),
        ]),
      );
}

/* ------------------------------ Select staff ------------------------------ */

class SelectStaffScreen extends StatefulWidget {
  const SelectStaffScreen({super.key});
  @override
  State<SelectStaffScreen> createState() => _SelectStaffScreenState();
}

class _SelectStaffScreenState extends State<SelectStaffScreen> {
  final _search = TextEditingController();
  final _focus = FocusNode();
  String? _picked;

  @override
  void dispose() {
    _search.dispose();
    _focus.dispose();
    super.dispose();
  }

  /// Time of the last sign-in kept in the change log of this phone.
  static Map<String, String> _lastSignIn(Store s) => {for (final a in s.where('audit_log', 'action', 'staff_signed_in')) (a['entity'] as String).replaceFirst('practitioner/', ''): a['time'] as String};

  void _continue(String id) {
    final app = AppScope.read(context);
    if (app.user == null || app.user!.id == id) return Go.pin(context, id);
    // A locked person is replaced: sign that person out first. The app then shows this list again; the PIN page goes on top of it.
    final nav = Navigator.of(context, rootNavigator: true);
    app.signOut();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (nav.mounted) Go.pin(nav.context, id);
    });
  }

  @override
  Widget build(BuildContext context) {
    final app = AppScope.of(context);
    if (!app.unlocked) return const ColoredBox(color: C.surface);
    final staff = [for (final r in app.store.all('practitioner')) Practitioner(r)].where((p) => p.active).toList();
    final last = _lastSignIn(app.store);
    final q = _search.text.trim().toLowerCase();
    final list = [for (final p in staff) if (q.isEmpty || '${p.title} ${p.role} ${roleWords(p)}'.toLowerCase().contains(q)) p];
    final picked = staff.where((p) => p.id == _picked).firstOrNull;
    final ev = app.downtime;
    final ehr = switch (app.phase) { Phase.down => 'EHR Offline ${elapsedHm(ev!.declaredAt, app.nowIso)}', Phase.online => 'Since down ${elapsedHm(ev!.declaredAt, app.nowIso)}', Phase.ready => 'EHR normal' };

    return StatusIcons(
      light: true,
      child: PhonePage(
        statusColor: C.primary,
        header: Container(
          decoration: const BoxDecoration(color: C.primary, boxShadow: shadowSm),
          padding: const EdgeInsets.symmetric(horizontal: S.md, vertical: S.sm),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Row(children: [
              Ic(app.phase == Phase.ready ? Symbols.cloud : Symbols.cloud_off, size: 17, color: C.tertiaryFixed),
              const SizedBox(width: 4),
              Expanded(child: Text(app.unit, style: T.headlineSm.tr(-0.025).c(C.surface))),
              const SizedBox(width: 4),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                decoration: const BoxDecoration(color: C.tertiaryFixed, borderRadius: R.rFull, boxShadow: shadowSm),
                child: Row(mainAxisSize: MainAxisSize.min, children: [const Dot(C.onTertiaryFixed, size: 6), const SizedBox(width: 4), Text('PRACTICE', style: T.badge.c(C.onTertiaryFixed))]),
              ),
            ]),
            const SizedBox(height: 6),
            TwoSides(
              Row(mainAxisSize: MainAxisSize.min, children: [
                const Ic(Symbols.lock_open_right, size: 15, color: C.tertiaryFixedDim),
                const SizedBox(width: 6),
                Flexible(child: Text('Records open', style: T.labelSm.c(C.tertiaryFixedDim))),
              ]),
              Text(ehr, style: T.bodySm.c(C.onPrimaryContainer.withValues(alpha: 0.9))),
            ),
          ]),
        ),
        pad: const EdgeInsets.fromLTRB(16, S.md, 16, S.xl),
        footer: Container(
          decoration: const BoxDecoration(color: C.surfaceLowest, boxShadow: [BoxShadow(color: Color(0x1A000000), offset: Offset(0, 20), blurRadius: 25, spreadRadius: -5), BoxShadow(color: Color(0x1A000000), offset: Offset(0, 8), blurRadius: 10, spreadRadius: -6)]),
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: S.md),
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            DecoratedBox(
              decoration: BoxDecoration(borderRadius: R.rLg, boxShadow: picked == null ? null : shadowMd),
              child: Btn(picked == null ? 'Select your name to continue' : 'Continue with ${picked.title}', icon: Symbols.how_to_reg, radius: R.lg, style: T.headlineSm, onTap: picked == null ? null : () => _continue(picked.id)),
            ),
          ]),
        ),
        children: [
          TwoSides(
            Semantics(header: true, child: Text('Who is signing in?', style: T.headlineMd)),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
              decoration: const BoxDecoration(color: C.surfaceHigh, borderRadius: R.rFull),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                const Ic(Symbols.schedule, size: 14, color: C.secondary),
                const SizedBox(width: 4),
                Text(shiftOf(app.nowIso).$1.startsWith('Day') ? 'Day Shift' : 'Night Shift', style: T.labelSm.c(C.secondary)),
              ]),
            ),
          ),
          const SizedBox(height: S.lg),
          GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: _focus.requestFocus,
            child: Container(
              constraints: const BoxConstraints(minHeight: 48),
              padding: const EdgeInsets.only(left: S.md),
              decoration: const BoxDecoration(color: C.surfaceLowest, borderRadius: R.rXl, boxShadow: shadowSm),
              child: Row(children: [
                const Ic(Symbols.badge, size: 20, color: C.outline),
                const SizedBox(width: 12),
                Expanded(child: Field(_search, focus: _focus, label: 'Search name or role', hint: 'Search name or role', action: TextInputAction.search, onChanged: (_) => setState(() {}))),
                if (q.isEmpty)
                  const SizedBox(width: S.md)
                else
                  Tap(
                    label: 'Clear filter',
                    onTap: () {
                      _search.clear();
                      setState(() {});
                      _focus.requestFocus();
                    },
                    child: const Ic(Symbols.cancel, size: 18, color: C.outline),
                  ),
              ]),
            ),
          ),
          const SizedBox(height: S.lg),
          if (list.isEmpty)
            Container(
              padding: const EdgeInsets.symmetric(horizontal: S.md, vertical: S.xl),
              decoration: const BoxDecoration(color: C.surfaceLow, borderRadius: R.rXl),
              child: Column(children: [
                const Ic(Symbols.person_search, size: 40, color: C.outline),
                const SizedBox(height: 8),
                Text('No clinicians matched', style: T.headlineSm, textAlign: TextAlign.center),
                const SizedBox(height: 4),
                Text('Switched-off accounts are not listed.', style: T.bodySm.c(C.onSurfaceVariant), textAlign: TextAlign.center),
              ]),
            )
          else
            for (var i = 0; i < list.length; i++) ...[
              if (i > 0) const SizedBox(height: S.sm),
              _StaffCard(list[i], selected: list[i].id == _picked, lastSignIn: last[list[i].id], nowIso: app.nowIso, onTap: () => setState(() => _picked = list[i].id)),
            ],
        ],
      ),
    );
  }
}

class _StaffCard extends StatelessWidget {
  final Practitioner p;
  final bool selected;
  final String? lastSignIn;
  final String nowIso;
  final VoidCallback onTap;
  const _StaffCard(this.p, {required this.selected, required this.lastSignIn, required this.nowIso, required this.onTap});

  @override
  Widget build(BuildContext context) {
    final t = lastSignIn;
    final status = t == null ? 'Not signed in here' : 'Signed in ${hm(t)}${t.substring(0, 10) == nowIso.substring(0, 10) ? '' : ', ${dayLabel(t)}'}';
    return Tap(
      onTap: onTap,
      selected: selected,
      label: '${p.title}, ${roleWords(p)}. $status',
      expand: true,
      child: Container(
        width: double.infinity,
        constraints: const BoxConstraints(minHeight: 68),
        padding: const EdgeInsets.all(S.md),
        decoration: const BoxDecoration(color: C.surfaceLowest, borderRadius: R.rXl, boxShadow: shadowSm),
        child: Row(children: [
          SizedBox(
            width: 44,
            height: 44,
            child: Stack(children: [
              Container(alignment: Alignment.center, decoration: BoxDecoration(color: selected ? C.primaryContainer : C.surfaceHigh, borderRadius: R.rFull, boxShadow: selected ? shadowSm : null), child: Text(p.initials, textScaler: TextScaler.noScaling, style: T.headlineSm.tr(-0.025).c(selected ? C.onPrimary : C.onSurfaceVariant))),
              Positioned(right: 0, bottom: 0, child: Container(width: 12, height: 12, decoration: BoxDecoration(color: t == null ? C.outline : C.tertiaryFixed, shape: BoxShape.circle, border: Border.all(color: C.surfaceLowest, width: 2)))),
            ]),
          ),
          const SizedBox(width: S.md),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(p.title, style: T.headlineSm),
              const SizedBox(height: 2),
              Wrap(spacing: 8, runSpacing: 2, crossAxisAlignment: WrapCrossAlignment.center, children: [
                Tag(p.isAdmin ? 'Admin' : 'Nurse', bg: selected ? C.primary : C.surfaceHighest, fg: selected ? C.onPrimary : C.onSurfaceVariant),
                Row(mainAxisSize: MainAxisSize.min, children: [
                  Dot(t == null ? C.outline : C.secondary, size: 6),
                  const SizedBox(width: 4),
                  Flexible(child: Text(status, style: T.bodySm.c(C.onSurfaceVariant))),
                ]),
              ]),
            ]),
          ),
          const SizedBox(width: 8),
          Container(width: 28, height: 28, alignment: Alignment.center, decoration: BoxDecoration(color: selected ? C.primary : C.surfaceHigh, borderRadius: R.rFull, boxShadow: selected ? shadowSm : null), child: selected ? const Ic(Symbols.check, size: 18, color: C.onPrimary) : null),
        ]),
      ),
    );
  }
}

/* ------------------------------ PIN (sign-in and lock screen) ------------------------------ */

class PinScreen extends StatefulWidget {
  final String staffId;
  const PinScreen({super.key, required this.staffId});
  @override
  State<PinScreen> createState() => _PinScreenState();
}

class _PinScreenState extends State<PinScreen> {
  /// Digits typed so far. Only kept in memory for the check; never logged, never shown, never saved.
  String _pin = '';
  bool _busy = false;
  String? _error;
  Timer? _countdown;

  @override
  void dispose() {
    _countdown?.cancel();
    _pin = '';
    super.dispose();
  }

  /// While locked out the page is written again every second until the wait is over.
  void _watchLockout(Duration left) {
    if (left <= Duration.zero) {
      _countdown?.cancel();
      _countdown = null;
      return;
    }
    _countdown ??= Timer.periodic(const Duration(seconds: 1), (_) {
      if (!mounted) return;
      setState(() {
        final a = AppScope.read(context);
        if (!a.unlocked || a.pinLockedFor(widget.staffId) <= Duration.zero) _error = null;
      });
    });
  }

  /// Keys work only when no check is running, the person is not locked out and the account is on.
  bool _open(AppState app) {
    if (_busy || !app.unlocked) return false;
    final row = app.store.get('practitioner', widget.staffId);
    return row != null && Practitioner(row).active && app.pinLockedFor(widget.staffId) <= Duration.zero;
  }

  void _digit(String d) {
    if (!_open(AppScope.read(context)) || _pin.length >= 4) return;
    setState(() {
      _pin += d;
      _error = null;
    });
    // The fourth digit signs in at once, through the same checked path as before.
    if (_pin.length == 4) _submit();
  }

  void _backspace() {
    if (_busy || _pin.isEmpty) return;
    setState(() => _pin = _pin.substring(0, _pin.length - 1));
  }

  void _clear() {
    if (_busy || _pin.isEmpty) return;
    setState(() => _pin = '');
  }

  /// Exactly one check per completed PIN: [_busy] is set before the first await, and every key is closed until it ends.
  Future<void> _submit() async {
    if (_busy || _pin.length != 4) return;
    final app = AppScope.read(context);
    final pin = _pin;
    setState(() => _busy = true);
    try {
      final r = await app.signIn(widget.staffId, pin);
      if (!mounted) return;
      if (r.ok) return Go.home(context);
      setState(() {
        _pin = '';
        _error = r.error ?? 'Sign-in was not possible.';
      });
    } on AppError catch (e) {
      if (mounted) {
        setState(() {
          _pin = '';
          _error = e.message;
        });
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final app = AppScope.of(context);
    if (!app.unlocked) return const ColoredBox(color: C.surface);
    final row = app.store.get('practitioner', widget.staffId);
    final p = row == null ? null : Practitioner(row);
    final ev = app.downtime;
    final lockout = app.pinLockedFor(widget.staffId);
    _watchLockout(lockout);
    final out = lockout > Duration.zero;
    final off = p == null || !p.active;
    final mine = app.locked && app.user?.id == widget.staffId;
    final wrong = _error != null && !out;
    final open = _open(app);

    final (bg, fg, icon, text) = out
        ? (C.secondaryFixed, C.onSecondaryFixed, Symbols.lock_clock, 'Too many wrong tries. Locked for ${_mmss(lockout)}')
        : off
            ? (C.errorContainer, C.onErrorContainer, Symbols.person_off, 'This account is switched off.')
            : _busy
                ? (C.surfaceLow, C.onSurfaceVariant, Symbols.hourglass_top, 'Checking PIN')
                : wrong
                    ? (C.errorContainer, C.onErrorContainer, Symbols.error, _error!)
                    : mine && _pin.isEmpty
                        ? (C.surfaceLow, C.onSurfaceVariant, Symbols.phonelink_lock, app.lockReason == 'idle' ? 'Locked: nobody used it' : 'Locked by you')
                        : (C.surfaceLow, C.onSurfaceVariant, Symbols.dialpad, 'Enter digit ${_pin.length + 1} of 4');

    final downText = ev == null ? null : () => !app.unlocked ? '' : app.phase == Phase.down ? '${elapsedHms(ev.declaredAt, app.nowIso)} offline' : 'since down ${elapsedHms(ev.declaredAt, app.nowIso)}';

    return StatusIcons(
      light: true,
      child: Scaffold(
        backgroundColor: C.surface,
        body: Column(children: [
          ColoredBox(
            color: C.primary,
            child: SafeArea(
              bottom: false,
              child: _TopBar(
                dot: app.phase == Phase.down ? C.error : C.tertiaryFixedDim,
                left: Wrap(spacing: 6, crossAxisAlignment: WrapCrossAlignment.center, children: [
                  Text(phaseRail(app.phase).toUpperCase(), style: T.badge.c(C.secondaryFixed)),
                  if (downText != null) Ticking(downText, style: T.bodySm.c(C.onPrimaryContainer)),
                ]),
              ),
            ),
          ),
          Expanded(
            child: SafeArea(
              top: false,
              child: LayoutBuilder(
                builder: (context, box) => SingleChildScrollView(
                  // Fits without scrolling on a 360 dp phone, also with large text; scrolls only on smaller screens.
                  child: ConstrainedBox(
                    constraints: BoxConstraints(minHeight: box.maxHeight),
                    child: IntrinsicHeight(
                      child: Padding(
                        padding: const EdgeInsets.fromLTRB(S.md, S.md, S.md, S.sm),
                        child: Center(
                          child: ConstrainedBox(
                            constraints: const BoxConstraints(maxWidth: 396),
                            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                              _person(app, p, off),
                              const SizedBox(height: S.md),
                              Semantics(header: true, child: Text('Enter your PIN', style: T.headlineSm.tr(-0.025), textAlign: TextAlign.center)),
                              const SizedBox(height: S.md),
                              SizedBox(height: 24, child: Center(child: _Dots(_pin.length, color: out || off ? C.outline : wrong ? C.error : null))),
                              const SizedBox(height: S.sm),
                              Center(
                                child: Semantics(
                                  liveRegion: true,
                                  child: Container(
                                    constraints: const BoxConstraints(minHeight: 28),
                                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
                                    decoration: BoxDecoration(color: bg, borderRadius: R.rFull),
                                    child: Row(mainAxisSize: MainAxisSize.min, children: [
                                      Ic(icon, size: 14, color: fg),
                                      const SizedBox(width: 4),
                                      Flexible(child: Text(text, style: T.labelSm.c(fg), textAlign: TextAlign.center)),
                                    ]),
                                  ),
                                ),
                              ),
                              const SizedBox(height: S.md),
                              Expanded(child: Align(alignment: Alignment.bottomCenter, child: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 340, maxHeight: 4 * 64 + 3 * 8), child: _keypad(open)))),
                              const SizedBox(height: S.sm),
                              // The practice PIN is public on purpose (fictional staff only).
                              Text('Practice PIN $kPracticePin', style: T.labelSm.c(C.onSurfaceVariant), textAlign: TextAlign.center),
                            ]),
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ]),
      ),
    );
  }

  Widget _person(AppState app, Practitioner? p, bool off) => Box(
        shadow: true,
        pad: const EdgeInsets.fromLTRB(S.md, S.sm, S.sm, S.sm),
        child: Row(children: [
          Container(width: 40, height: 40, alignment: Alignment.center, decoration: const BoxDecoration(color: C.primaryContainer, borderRadius: R.rFull), child: Text(p?.initials ?? '?', textScaler: TextScaler.noScaling, style: T.labelMd.bold.c(C.primaryFixed))),
          const SizedBox(width: S.md),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(p?.title ?? 'Unknown person', style: T.headlineSm, maxLines: 2, overflow: TextOverflow.ellipsis),
              if (p != null) Text(p.title.endsWith(p.role) ? unitShort(app.unit) : '${p.roleLabel} · ${unitShort(app.unit)}', style: T.bodySm.c(C.onSurfaceVariant), maxLines: 2, overflow: TextOverflow.ellipsis),
            ]),
          ),
          const SizedBox(width: 4),
          Tap(
            label: 'Switch to another person',
            onTap: _busy ? null : () => Go.staff(context),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 8),
              child: Row(mainAxisSize: MainAxisSize.min, children: [Text('Switch', style: T.labelMd.c(C.secondary)), const SizedBox(width: 4), const Ic(Symbols.swap_horiz, size: 16, color: C.secondary)]),
            ),
          ),
        ]),
      );

  static String _mmss(Duration d) {
    final s = (d.inMilliseconds / 1000).ceil();
    return '${(s ~/ 60).toString().padLeft(2, '0')}:${(s % 60).toString().padLeft(2, '0')}';
  }

  Widget _keypad(bool open) {
    final scale = MediaQuery.textScalerOf(context).clamp(maxScaleFactor: 1.5);
    // Each key fills its cell (at least 48 dp high) and is one button for TalkBack.
    Widget key({required String id, required String label, required Widget child, required VoidCallback onTap, bool quiet = false}) => Expanded(
          child: Semantics(
            button: true,
            enabled: open,
            label: label,
            excludeSemantics: true,
            onTap: open ? onTap : null,
            child: GestureDetector(
              key: ValueKey('pin-key-$id'),
              behavior: HitTestBehavior.opaque,
              onTap: open ? onTap : null,
              child: Opacity(
                opacity: open ? 1 : 0.5,
                child: Container(
                  constraints: const BoxConstraints(minHeight: 48),
                  alignment: Alignment.center,
                  decoration: BoxDecoration(color: quiet ? C.surfaceLow : C.surfaceLowest, borderRadius: R.rXl, boxShadow: quiet ? null : shadowSm),
                  child: child,
                ),
              ),
            ),
          ),
        );
    Widget digit(int n) => key(id: '$n', label: '$n', onTap: () => _digit('$n'), child: Text('$n', textScaler: scale, style: T.vital.s(24, 28)));
    Widget row(List<Widget> k) => Expanded(child: Row(crossAxisAlignment: CrossAxisAlignment.stretch, children: [k[0], const SizedBox(width: 8), k[1], const SizedBox(width: 8), k[2]]));
    return Column(children: [
      row([digit(1), digit(2), digit(3)]),
      const SizedBox(height: 8),
      row([digit(4), digit(5), digit(6)]),
      const SizedBox(height: 8),
      row([digit(7), digit(8), digit(9)]),
      const SizedBox(height: 8),
      row([
        key(id: 'clear', label: 'Clear', quiet: true, onTap: _clear, child: Text('CLEAR', textScaler: scale, style: T.labelMd.c(C.onSurfaceVariant))),
        digit(0),
        key(id: 'back', label: 'Delete last digit', quiet: true, onTap: _backspace, child: const Ic(Symbols.backspace, size: 24, color: C.onSurfaceVariant)),
      ]),
    ]);
  }
}

/// Masked dots: never the digits. [color]: all dots in one state colour.
class _Dots extends StatelessWidget {
  final int filled;
  final Color? color;
  const _Dots(this.filled, {this.color});
  @override
  Widget build(BuildContext context) => Semantics(
        label: '$filled of 4 digits entered',
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          for (var i = 0; i < 4; i++)
            Padding(
              padding: EdgeInsets.only(left: i == 0 ? 0 : 16),
              child: Container(
                width: 16,
                height: 16,
                alignment: Alignment.center,
                decoration: BoxDecoration(shape: BoxShape.circle, color: color ?? (i < filled ? C.primaryContainer : C.surfaceHighest), boxShadow: color == null && i < filled ? shadowSm : null),
                child: color == null && i == filled ? const Dot(C.secondary, size: 10) : null,
              ),
            ),
        ]),
      );
}
