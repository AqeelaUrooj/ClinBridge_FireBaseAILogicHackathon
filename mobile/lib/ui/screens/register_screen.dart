import 'dart:async';

import 'package:flutter/material.dart';

import '../../data/repos/registration.dart';
import '../../state/app_state.dart';
import '../kit/kit.dart';
import '../router.dart';
import 'companion_screens.dart' show Choices, FieldCard, ProblemBox, RecHeader, SelectBox, ValueBox, pickOne, problemText;

/// Provisional registration of a fictional patient: RN only, only while the system is down (owner decision 3).
/// The identity is generated from fixed fictional lists; the desktop reconciles it later. Identity verification
/// (two identifiers) is still required before charting.
class RegisterPatientScreen extends StatefulWidget {
  const RegisterPatientScreen({super.key});
  @override
  State<RegisterPatientScreen> createState() => _RegisterState();
}

class _RegisterState extends State<RegisterPatientScreen> {
  late String _given, _family, _sex;
  final _birth = TextEditingController();
  String? _reason, _bed, _substance;
  String _allergy = 'unknown';
  Map<String, String> _errors = const {};
  String? _problem;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _generate();
  }

  @override
  void dispose() {
    _birth.dispose();
    super.dispose();
  }

  void _generate() {
    final (g, f, s) = randomIdentity();
    _given = g;
    _family = f;
    _sex = s;
  }

  Registration get _value => Registration(given: _given, family: _family, birthDate: _birth.text.trim(), sex: _sex, reason: _reason ?? '', bed: _bed ?? '', allergyStatus: _allergy, substance: _allergy == 'documented' ? _substance : null);

  Future<void> _pickGiven() async {
    final v = await pickOne(context, 'Given name (fictional)', [for (final g in kFictionalGiven) (g.$1, g.$1)], _given);
    if (v != null && mounted) {
      setState(() {
        _given = v;
        _sex = kFictionalGiven.firstWhere((g) => g.$1 == v).$2;
      });
    }
  }

  Future<void> _pickFamily() async {
    final v = await pickOne(context, 'Family name (fictional)', [for (final f in kFictionalFamily) (f, f)], _family);
    if (v != null && mounted) setState(() => _family = v);
  }

  Future<void> _pickReason() async {
    final v = await pickOne(context, 'Admission reason', [for (final r in kAdmitReasons) (r, r)], _reason);
    if (v != null && mounted) setState(() => _reason = v);
  }

  Future<void> _pickBed() async {
    final a = AppScope.read(context);
    final v = await pickOne(context, 'Free bed', [for (final b in freeBeds(a.store, a.unit)) (b, 'Bed $b')], _bed);
    if (v != null && mounted) setState(() => _bed = v);
  }

  Future<void> _pickSubstance() async {
    final v = await pickOne(context, 'Allergy', [for (final s in kPracticeAllergens) (s, s)], _substance);
    if (v != null && mounted) setState(() => _substance = v);
  }

  Future<void> _save() async {
    if (_busy) return;
    final a = AppScope.read(context);
    final r = _value;
    final errors = validateRegistration(r, a.nowIso);
    setState(() {
      _errors = errors;
      _problem = null;
    });
    if (errors.isNotEmpty) return;
    setState(() => _busy = true);
    try {
      String id;
      try {
        id = registerProvisional(a.ctx(), r, unit: a.unit);
      } on DuplicateWarning catch (w) {
        if (!mounted) return;
        final yes = await confirm(context, title: 'Check before saving', text: '${w.warnings.join('\n')}\n\nSave a new provisional patient anyway?', yes: 'Save anyway');
        if (!yes || !mounted) {
          if (mounted) setState(() => _busy = false);
          return;
        }
        id = registerProvisional(a.ctx(), r, unit: a.unit, confirmed: true);
      }
      a.saved();
      if (!mounted) return;
      toast(context, 'Provisional patient saved');
      // The form is finished: the check replaces it, so Back never shows the filled form (or saves it twice).
      unawaited(Go.verifyInstead(context, id, then: (c) => Go.summary(c, id)));
      return;
    } catch (e) {
      if (mounted) setState(() => _problem = problemText(e));
    }
    if (mounted) setState(() => _busy = false);
  }

  @override
  Widget build(BuildContext context) {
    final a = AppScope.of(context);
    if (!a.signedIn) return const PhonePage(children: []);
    final blocked = registrationBlocked(a.store, a.user);
    return PhonePage(
      header: RecHeader(title: 'Register patient', subtitle: 'Provisional · fictional · ${a.unit}'),
      pad: const EdgeInsets.fromLTRB(12, 12, 12, 24),
      gap: 8,
      children: [
        if (blocked != null) ProblemBox(blocked, title: 'Not available'),
        FieldCard(label: 'Name', tag: 'Generated', tagIcon: Symbols.casino, children: [
          Row(children: [
            Expanded(child: SelectBox(label: 'Given name', text: _given, chosen: true, style: T.headlineSm, onTap: _pickGiven)),
            const SizedBox(width: 6),
            Expanded(child: SelectBox(label: 'Family name', text: _family, chosen: true, style: T.headlineSm, onTap: _pickFamily)),
          ]),
          if (_errors['name'] != null) Text(_errors['name']!, style: T.bodySm.c(C.error)),
          const SizedBox(height: 6),
          Btn('New name', icon: Symbols.casino, kind: BtnKind.quiet, height: 40, onTap: () => setState(_generate)),
        ]),
        FieldCard(label: 'Birth date', children: [ValueBox(_birth, label: 'Birth date', hint: 'YYYY-MM-DD', style: T.headlineSm, error: _errors['birth'], changed: () {})]),
        FieldCard(label: 'Sex', children: [Choices(options: const [('female', 'Female'), ('male', 'Male'), ('other', 'Other'), ('unknown', 'Unknown')], value: _sex, onPick: (v) => setState(() => _sex = v), error: _errors['sex'])]),
        FieldCard(label: 'Admission reason', children: [SelectBox(label: 'Admission reason', text: _reason ?? 'Pick a reason', chosen: _reason != null, style: T.labelMd, onTap: _pickReason, error: _errors['reason'])]),
        FieldCard(label: 'Bed', children: [SelectBox(label: 'Bed', text: _bed == null ? 'Pick a free bed' : 'Bed $_bed', chosen: _bed != null, style: T.headlineSm, onTap: _pickBed, error: _errors['bed'])]),
        FieldCard(label: 'Allergy status', children: [
          Choices(options: [for (final e in kAllergyChoice.entries) (e.key, e.value)], value: _allergy, onPick: (v) => setState(() => _allergy = v), error: _allergy == 'documented' ? null : _errors['allergy']),
          if (_allergy == 'documented') ...[
            const SizedBox(height: 6),
            SelectBox(label: 'Substance', text: _substance ?? 'Pick the substance', chosen: _substance != null, style: T.labelMd, onTap: _pickSubstance, error: _errors['allergy']),
          ],
        ]),
        Text('Saved as PROVISIONAL with a temporary number. Check two identifiers before charting. The desktop reconciles the identity later.', style: T.bodySm.c(C.onSurfaceVariant)),
        if (_problem != null) ProblemBox(_problem!, title: 'Not saved'),
        Btn('Save provisional patient', icon: Symbols.person_add, busy: _busy, reason: blocked, onTap: blocked == null ? _save : null),
      ],
    );
  }
}
