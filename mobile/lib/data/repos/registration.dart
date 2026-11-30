import '../../core/clock.dart';
import '../../core/util.dart';
import '../ctx.dart';
import '../schema.dart';
import '../store.dart';
import 'ops.dart';

/// Provisional registration of a fictional patient by an RN while the phone shows System down (protocol §7), the same rule
/// as the desktop's register_provisional (src/config/admissionPolicy.ts, src/db/repos/admission.ts).
/// PROTOTYPE for fictional Practice patients; who may register is a hospital policy that needs approval.

/// Generated fictional identities, the same lists as the desktop: a free-typed real name cannot be saved through the app.
const List<(String, String)> kFictionalGiven = [
  ('Avery', 'female'), ('Rowan', 'male'), ('Elena', 'female'), ('Marcus', 'male'), ('Priya', 'female'), ('Tobias', 'male'),
  ('Ingrid', 'female'), ('Kofi', 'male'), ('Leah', 'female'), ('Mateo', 'male'), ('Hana', 'female'), ('Victor', 'male'),
];
const List<String> kFictionalFamily = ['Calloway', 'Fernhill', 'Brightwater', 'Okonjo', 'Lindqvist-Ray', 'Marlowe', 'Westbrook', 'Ashdown', 'Delacroix-Hart', 'Penrose', 'Quillan', 'Thorne'];

/// Structured Practice reasons (desktop ADMISSION_REASONS). No free text.
const List<String> kAdmitReasons = [
  'Community-acquired pneumonia (practice scenario)',
  'Fall at home, hip pain (practice scenario)',
  'Worsening shortness of breath (practice scenario)',
  'Cellulitis of the leg (practice scenario)',
  'Abdominal pain for observation (practice scenario)',
  'Planned surgery, after recovery room (practice scenario)',
];

/// Desktop PRACTICE_ALLERGENS.
const List<String> kPracticeAllergens = ['Penicillin', 'Sulfa antibiotics', 'Latex', 'Codeine', 'Shellfish', 'Morphine', 'Aspirin', 'Iodine contrast dye'];

/// Practice beds of the unit: rooms 4 to 11, beds A to C (desktop practiceBeds).
List<(String, String)> practiceBeds() => [for (final r in ['4', '5', '6', '7', '8', '9', '10', '11']) for (final l in ['A', 'B', 'C']) (r, '$r$l')];

bool _activeStay(Doc e) => (e['status'] == null || e['status'] == 'active') && e['discharge_time'] == null;

Set<String> occupiedBeds(Store s, String unit) => {for (final e in s.all('encounter')) if (_activeStay(e) && e['unit'] == unit && e['bed'] != null) e['bed'] as String};

List<String> freeBeds(Store s, String unit) {
  final used = occupiedBeds(s, unit);
  return [for (final (_, b) in practiceBeds()) if (!used.contains(b)) b];
}

/// unknown | none_known | documented (with one substance)
const Map<String, String> kAllergyChoice = {'unknown': 'Unknown', 'none_known': 'None known', 'documented': 'Allergy'};

class Registration {
  final String given, family, birthDate, sex, reason, bed, allergyStatus;
  final String? substance;
  const Registration({required this.given, required this.family, required this.birthDate, required this.sex, required this.reason, required this.bed, required this.allergyStatus, this.substance});
}

/// RN only, System down only. The same check for the screen and the repository.
String? registrationBlocked(Store s, Practitioner? p) {
  if (p == null || p.role != 'RN') return 'Only an RN registers a provisional patient.';
  if (derivePhase(currentEvent(s)) != Phase.down) return 'Only while the system is down.';
  return null;
}

Map<String, String> validateRegistration(Registration r, String nowIso) {
  final e = <String, String>{};
  final g = kFictionalGiven.where((x) => x.$1 == r.given).firstOrNull;
  if (g == null || !kFictionalFamily.contains(r.family)) e['name'] = 'Pick a generated fictional name.';
  if (!const ['male', 'female', 'other', 'unknown'].contains(r.sex)) e['sex'] = 'Pick the sex.';
  final ok = RegExp(r'^\d{4}-\d{2}-\d{2}$').hasMatch(r.birthDate) && DateTime.tryParse(r.birthDate) != null && DateTime.parse(r.birthDate).toIso8601String().startsWith(r.birthDate);
  if (!ok || r.birthDate.compareTo(nowIso.substring(0, 10)) > 0 || int.parse(nowIso.substring(0, 4)) - int.parse(r.birthDate.substring(0, 4)) > 110) e['birth'] = 'Birth date is not valid.';
  if (!kAdmitReasons.contains(r.reason)) e['reason'] = 'Pick a reason.';
  if (!practiceBeds().any((b) => b.$2 == r.bed)) e['bed'] = 'Pick a free bed.';
  if (!kAllergyChoice.containsKey(r.allergyStatus)) {
    e['allergy'] = 'Pick the allergy status.';
  } else if (r.allergyStatus == 'documented' && !kPracticeAllergens.contains(r.substance)) {
    e['allergy'] = 'Pick the substance.';
  }
  return e;
}

/// Possible problems a person must look at before saving: same name and birth date, or the bed is taken.
List<String> registrationWarnings(Store s, Registration r, String unit) => [
      for (final p in s.all('patient').map(Patient.new))
        if (p.family.toLowerCase() == r.family.toLowerCase() && p.given.toLowerCase() == r.given.toLowerCase() && p.birthDate == r.birthDate) 'Same name and birth date: ${p.fullName} (${p.mrn}).',
      if (occupiedBeds(s, unit).contains(r.bed)) 'Bed ${r.bed} already has a patient.',
    ];

class DuplicateWarning extends AppError {
  final List<String> warnings;
  DuplicateWarning(this.warnings) : super(warnings.join(' '));
}

String _hex(int n) => hexOf(randomBytes(n));

/// Saves the patient, the stay and the allergy status in one transaction with its audit rows. Returns the patient id.
/// A possible duplicate is saved only after the person confirmed it ([confirmed] = true).
String registerProvisional(Ctx c, Registration r, {required String unit, bool confirmed = false}) => c.store.tx(() {
      final s = c.store;
      final who = c.person();
      final blocked = registrationBlocked(s, who);
      if (blocked != null) throw NotAllowedError(blocked);
      final now = c.clock.nowIso();
      final errors = validateRegistration(r, now);
      if (errors.isNotEmpty) throw AppError(errors.values.first);
      final warnings = registrationWarnings(s, r, unit);
      if (warnings.isNotEmpty && !confirmed) throw DuplicateWarning(warnings);
      var id = 'pt-${_hex(8)}';
      while (s.get('patient', id) != null) {
        id = 'pt-${_hex(8)}';
      }
      final tmp = 'TMP-${_hex(3).toUpperCase()}';
      final room = practiceBeds().firstWhere((b) => b.$2 == r.bed).$1;
      final patient = <String, Object?>{
        'id': id, 'mrn': tmp, 'family_name': r.family, 'given_name': r.given, 'birth_date': r.birthDate, 'sex': r.sex, 'wristband_barcode': null,
        'origin': 'nurse_provisional', 'identifier_kind': 'local_temporary', 'identity_status': 'pending_verification', 'allergy_status': r.allergyStatus,
      };
      final encounter = <String, Object?>{
        'id': 'enc-${_hex(8)}', 'patient_id': id, 'visit_number': 'LOCAL-$tmp', 'unit': unit, 'bed': r.bed, 'room': room, 'admit_time': now, 'attending': null,
        'code_status': null, 'diet': null, 'isolation': null, 'height_cm': null, 'weight_kg': null, 'status': 'active', 'admission_type': 'Emergency', 'admit_reason': r.reason,
        'responsible_nurse_id': c.userId, 'location_history': [{'unit': unit, 'room': room, 'bed': r.bed, 'from': now, 'to': null}],
        'discharge_time': null, 'discharge_destination': null, 'discharge_reason': null,
      };
      s.insert('patient', patient);
      s.insert('encounter', encounter);
      if (r.allergyStatus != 'unknown') {
        s.insert('allergy', {
          'id': 'al-${_hex(8)}', 'patient_id': id, 'substance': r.allergyStatus == 'documented' ? r.substance : 'No known allergies', 'reaction': null, 'severity': null, 'status': 'active',
        });
      }
      c.audit('patient_registered_provisional', 'patient/$id', {
        'temporary_id': tmp, 'origin': 'nurse_provisional', 'identity_status': 'pending_verification', 'allergy_status': r.allergyStatus, 'warnings_confirmed': warnings,
      });
      c.audit('bed_assigned', 'encounter/${encounter['id']}', {'unit': unit, 'room': room, 'bed': r.bed, 'from': now});
      return id;
    });

/// A random fictional identity from the lists, for the Generate button.
(String, String, String) randomIdentity() {
  final b = randomBytes(2);
  final g = kFictionalGiven[b[0] % kFictionalGiven.length];
  return (g.$1, kFictionalFamily[b[1] % kFictionalFamily.length], g.$2);
}

String ageText(String birthDate, String nowIso) => '${ageOn(birthDate, nowIso)} y';
