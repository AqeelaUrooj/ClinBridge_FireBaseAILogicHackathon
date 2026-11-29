import type { DowntimeDB } from '../db';
import type { DowntimeEvent, Entry, EntryType, Role } from '../schema';
import { EntryWriteError, type Actor } from './entries';
import { aiMeta } from '../../lib/ai/proposal';
import { idLabel, isActiveStay, isLocallyRegistered, isProvisional, needsReconciliation, staysByPatient } from '../../lib/admission';

/**
 * Pending documentation drafts: a READ-ONLY list for operational oversight (admins) and for nurses who look for
 * drafts to check. Nothing here writes: confirming stays in confirmDraft (nurses only, entries.ts).
 * Every value comes from stored rows: the entry (performer_id = the nurse who made the draft, entry_time = when it was
 * saved, device_id, raw_input_kind, ai_proposal), the patient and stay, the staff list and the change log.
 */

export type DraftSource = 'paper_photo' | 'typed';
export type DraftAi = 'on_device' | 'in_cloud' | 'practice_simulated' | null;
/** 'can_confirm': a nurse can check and confirm it now. 'stay_closed': the patient was discharged, confirmDraft refuses it. */
export type DraftState = 'can_confirm' | 'stay_closed';

export interface DraftAuthor { id: string; name: string | null; role: Role | null }

export interface PendingDraft {
  id: string;
  type: EntryType;
  patientId: string;
  patientName: string | null;
  /** MRN, or the temporary local identifier of a locally registered patient. */
  identifier: string | null;
  identifierLabel: 'MRN' | 'Temporary ID';
  locallyRegistered: boolean;
  provisional: boolean;
  identityPending: boolean;
  unit: string | null;
  room: string | null;
  bed: string | null;
  author: DraftAuthor;
  /** Typed by someone else on the author's behalf (rare; null when the author typed it). */
  enterer: DraftAuthor | null;
  createdAt: string;
  careTime: string;
  /** Newest change-log time for this record, when it is later than the save time. */
  lastChangedAt: string | null;
  deviceId: string;
  source: DraftSource;
  ai: DraftAi;
  state: DraftState;
  downtimeId: string | null;
}

export interface PendingDraftList {
  unit: string;
  drafts: PendingDraft[];
  /** Drafts of patients whose stay is on another unit: counted, never shown. */
  outsideUnit: number;
}

export const DRAFT_TYPE_LABEL: Record<EntryType, string> = { vital_sign: 'Vital signs', med_admin: 'Medication', lab_event: 'Lab result', intake_output: 'Intake and output', note: 'Note' };

/** Admins (oversight) and nurses may read the list. Admission staff and unknown or inactive accounts may not. */
async function requireReader(db: DowntimeDB, actor: Actor): Promise<Role> {
  const p = await db.practitioner.get(actor.userId);
  if (!p || !p.active || !(p.role === 'admin' || p.role === 'RN' || p.role === 'LPN')) throw new EntryWriteError('Only nurses and admins can see pending drafts.');
  return p.role;
}

/** The unit this laptop serves: the patient list's unit, else this laptop's unit. */
export async function laptopUnit(db: DowntimeDB): Promise<string> {
  const snap = await db.snapshot.orderBy('taken_at').last();
  return snap?.unit ?? (await db.device.toArray())[0]?.unit ?? 'Practice unit';
}

const eventFor = (careTime: string, events: DowntimeEvent[]) => {
  const t = Date.parse(careTime);
  // Same minute rule as the recovery worklist: care times have no seconds.
  return events.find((ev) => t >= Math.floor(Date.parse(ev.declared_at) / 60_000) * 60_000 && (!ev.ended_at || t <= Date.parse(ev.ended_at)))?.id ?? null;
};

export async function listPendingDrafts(db: DowntimeDB, actor: Actor): Promise<PendingDraftList> {
  await requireReader(db, actor);
  const [unit, entries, patients, encounters, staff, events, log] = await Promise.all([
    laptopUnit(db), db.entry.where('status').equals('draft').toArray(), db.patient.toArray(), db.encounter.toArray(),
    db.practitioner.toArray(), db.downtime_event.toArray(), db.audit_log.toArray(),
  ]);
  const people = new Map(staff.map((p) => [p.id, p]));
  const pts = new Map(patients.map((p) => [p.id, p]));
  const stays = staysByPatient(encounters);
  const byId = new Map(encounters.map((e) => [e.id, e]));
  const person = (id: string | null | undefined): DraftAuthor | null => {
    if (!id) return null;
    const p = people.get(id);
    return { id, name: p?.name ?? null, role: p?.role ?? null };
  };
  const lastChange = new Map<string, string>();
  for (const r of log) if (r.entity.startsWith('entry/')) { const id = r.entity.slice(6); if (!lastChange.has(id) || r.time > lastChange.get(id)!) lastChange.set(id, r.time); }

  let outsideUnit = 0;
  const drafts: PendingDraft[] = [];
  for (const e of entries as Entry[]) {
    const stay = byId.get(e.encounter_id) ?? stays.get(e.patient_id);
    if (stay && stay.unit !== unit) { outsideUnit++; continue; }
    const p = pts.get(e.patient_id);
    const changed = lastChange.get(e.id) ?? null;
    drafts.push({
      id: e.id, type: e.type, patientId: e.patient_id,
      patientName: p ? `${p.given_name} ${p.family_name}` : null,
      identifier: p?.mrn ?? null, identifierLabel: p ? idLabel(p) : 'MRN',
      locallyRegistered: !!p && isLocallyRegistered(p), provisional: !!p && isProvisional(p), identityPending: !!p && needsReconciliation(p),
      unit: stay?.unit ?? null, room: stay?.room ?? null, bed: stay?.bed ?? null,
      author: person(e.performer_id) ?? { id: '', name: null, role: null },
      enterer: e.enterer_id && e.enterer_id !== e.performer_id ? person(e.enterer_id) : null,
      createdAt: e.entry_time, careTime: e.care_time,
      lastChangedAt: changed && Date.parse(changed) > Date.parse(e.entry_time) ? changed : null,
      deviceId: e.device_id,
      source: e.raw_input_kind === 'photo' ? 'paper_photo' : 'typed',
      // Same reading as the confirm page: a real model answer carries _ai metadata; a seeded proposal is simulated.
      ai: !e.ai_proposal ? null : (aiMeta(e)?.source ?? 'practice_simulated'),
      state: isActiveStay(stay) ? 'can_confirm' : 'stay_closed',
      downtimeId: eventFor(e.care_time, events),
    });
  }
  drafts.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return { unit, drafts, outsideUnit };
}

export interface DraftSummary { total: number; patients: number; staff: number; oldest: PendingDraft | null; downtimes: string[] }

export function summarizeDrafts(drafts: PendingDraft[]): DraftSummary {
  return {
    total: drafts.length,
    patients: new Set(drafts.map((d) => d.patientId)).size,
    staff: new Set(drafts.map((d) => d.author.id)).size,
    oldest: drafts.reduce<PendingDraft | null>((o, d) => (!o || d.createdAt < o.createdAt ? d : o), null),
    downtimes: [...new Set(drafts.map((d) => d.downtimeId).filter((x): x is string => !!x))],
  };
}

export type DraftSort = 'oldest' | 'newest' | 'patient' | 'nurse';
export interface DraftFilter { author?: string; patient?: string; type?: EntryType | ''; state?: DraftState | ''; unit?: string }

export function filterDrafts(drafts: PendingDraft[], f: DraftFilter, sort: DraftSort = 'oldest'): PendingDraft[] {
  const out = drafts.filter((d) => (!f.author || d.author.id === f.author) && (!f.patient || d.patientId === f.patient) && (!f.type || d.type === f.type) && (!f.state || d.state === f.state) && (!f.unit || d.unit === f.unit));
  const name = (d: PendingDraft) => d.patientName ?? '￿';
  const nurse = (d: PendingDraft) => d.author.name ?? '￿';
  const cmp: Record<DraftSort, (a: PendingDraft, b: PendingDraft) => number> = {
    oldest: (a, b) => a.createdAt.localeCompare(b.createdAt),
    newest: (a, b) => b.createdAt.localeCompare(a.createdAt),
    patient: (a, b) => name(a).localeCompare(name(b)) || a.createdAt.localeCompare(b.createdAt),
    nurse: (a, b) => nurse(a).localeCompare(nurse(b)) || a.createdAt.localeCompare(b.createdAt),
  };
  return [...out].sort(cmp[sort]);
}
