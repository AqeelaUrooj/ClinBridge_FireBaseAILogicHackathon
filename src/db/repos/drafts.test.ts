import { beforeEach, describe, expect, it } from 'vitest';
import { DowntimeDB } from '../db';
import { importPracticeSeed } from '../seed';
import { verifyChain } from '../audit';
import { practiceClock } from '../../lib/time';
import { confirmDraft, createEntry, markEnteredInError } from './entries';
import { filterDrafts, listPendingDrafts, summarizeDrafts } from './drafts';
import { downtimeEndCheck, endDowntime } from './admin';
import { buildWorklist, signOffItem } from './worklist';
import { PRACTICE_ADMISSION_STAFF } from './admission';

let db: DowntimeDB;
const clock = practiceClock();
const admin = { userId: 'pr-ellis', deviceId: 'dev-01' };
const okafor = { userId: 'pr-okafor', deviceId: 'dev-01' };
const vit = { temp_c: 36.8, heart_rate: 86, resp_rate: 20, bp_systolic: 146, bp_diastolic: 88, spo2: 93, o2_device: null, o2_flow_lpm: null, pain_0_10: 0, glucose_mgdl: null, consciousness: 'Alert', weight_kg: null, raw_text: null };

beforeEach(async () => { db = new DowntimeDB('practice', `dr-${crypto.randomUUID()}`); await importPracticeSeed(db); });

describe('pending drafts (read-only oversight)', () => {
  it('an admin sees every pending draft with the stored author, patient, record type and save time', async () => {
    const { drafts, unit, outsideUnit } = await listPendingDrafts(db, admin);
    expect(unit).toBe('4 West (Medical-Surgical)');
    expect(outsideUnit).toBe(0);
    expect(drafts.map((d) => d.id)).toEqual(['e-048', 'e-049']); // oldest first
    const rosa = drafts[0]!;
    expect(rosa).toMatchObject({
      type: 'vital_sign', patientId: 'pt-08', patientName: 'Rosa Santos', identifier: 'DK-004559', identifierLabel: 'MRN', bed: '7B',
      author: { id: 'pr-whitfield', name: 'Sara Whitfield', role: 'LPN' }, createdAt: '2026-11-14T12:16:00-05:00', source: 'paper_photo',
      ai: 'practice_simulated', state: 'can_confirm', downtimeId: 'dt-2026-11-14', deviceId: 'dev-01',
    });
    expect(drafts[1]!.author.name).toBe('Daniel Okafor');
    const sum = summarizeDrafts(drafts);
    expect(sum).toMatchObject({ total: 2, patients: 2, staff: 2, downtimes: ['dt-2026-11-14'] });
    expect(sum.oldest!.id).toBe('e-048');
  });

  it('filters by nurse, patient and type, and sorts', async () => {
    const { drafts } = await listPendingDrafts(db, admin);
    expect(filterDrafts(drafts, { author: 'pr-whitfield' }).map((d) => d.id)).toEqual(['e-048']);
    expect(filterDrafts(drafts, { patient: 'pt-07' }).map((d) => d.id)).toEqual(['e-049']);
    expect(filterDrafts(drafts, { type: 'med_admin' }).map((d) => d.id)).toEqual(['e-049']);
    expect(filterDrafts(drafts, {}, 'newest').map((d) => d.id)).toEqual(['e-049', 'e-048']);
    expect(filterDrafts(drafts, {}, 'nurse').map((d) => d.author.name)).toEqual(['Daniel Okafor', 'Sara Whitfield']);
    expect(filterDrafts(drafts, {}, 'patient').map((d) => d.patientName)).toEqual(['Rosa Santos', drafts[1]!.patientName].sort());
  });

  it('a draft whose author is not on the staff list shows no invented name', async () => {
    await db.entry.update('e-048', { performer_id: 'pr-gone' });
    const d = (await listPendingDrafts(db, admin)).drafts.find((x) => x.id === 'e-048')!;
    expect(d.author).toEqual({ id: 'pr-gone', name: null, role: null });
  });

  it('drafts of a stay on another unit are counted but not shown', async () => {
    const enc = (await db.encounter.where('patient_id').equals('pt-07').first())!;
    await db.encounter.update(enc.id, { unit: '5 North (Cardiology)' });
    const list = await listPendingDrafts(db, admin);
    expect(list.drafts.map((d) => d.id)).toEqual(['e-048']);
    expect(list.outsideUnit).toBe(1);
  });

  it('a discharged patient’s draft is marked stay closed (confirmDraft refuses it)', async () => {
    const enc = (await db.encounter.where('patient_id').equals('pt-08').first())!;
    await db.encounter.update(enc.id, { status: 'discharged', discharge_time: clock.nowIso() });
    expect((await listPendingDrafts(db, admin)).drafts.find((x) => x.id === 'e-048')!.state).toBe('stay_closed');
    await expect(confirmDraft(db, clock, okafor, 'e-048', 'vital_sign', vit)).rejects.toThrow(/discharged/);
  });

  it('a real model proposal is labelled by its engine, not as simulated', async () => {
    const e = (await db.entry.get('e-048'))!;
    await db.entry.update('e-048', { ai_proposal: { ...e.ai_proposal, _ai: { engine: 'firebase-ai-logic', sdk: 'x', mode: 'only_on_device', source: 'on_device', ms: 1, at: e.entry_time, dropped: [] } } });
    expect((await listPendingDrafts(db, admin)).drafts.find((x) => x.id === 'e-048')!.ai).toBe('on_device');
  });

  it('admission staff and unknown accounts cannot read the list', async () => {
    await expect(listPendingDrafts(db, { userId: PRACTICE_ADMISSION_STAFF.id, deviceId: 'dev-01' })).rejects.toThrow(/Only nurses and admins/);
    await expect(listPendingDrafts(db, { userId: 'nobody', deviceId: 'dev-01' })).rejects.toThrow(/Only nurses and admins/);
  });
});

describe('nurse-only confirmation (repository layer)', () => {
  it('an admin cannot confirm, write, fix or cross out nursing records; the draft stays unchanged', async () => {
    const before = (await db.entry.get('e-048'))!;
    const seq = (await db.audit_log.orderBy('seq').last())!.seq;
    await expect(confirmDraft(db, clock, admin, 'e-048', 'vital_sign', vit)).rejects.toThrow(/Only nurses/);
    await expect(createEntry(db, clock, admin, { type: 'note', patientId: 'pt-08', careTime: '2026-11-14T12:30:00-05:00', values: { category: 'assessment', text: 'x', score_name: null, score_value: null } })).rejects.toThrow(/Only nurses/);
    const confirmed = (await db.entry.where('status').equals('confirmed').first())!;
    await expect(markEnteredInError(db, clock, admin, confirmed.id, 'x')).rejects.toThrow(/Only nurses/);
    expect(await db.entry.get('e-048')).toEqual(before);
    expect((await db.audit_log.orderBy('seq').last())!.seq).toBe(seq);
  });

  it('another nurse may confirm a colleague’s draft: the author stays, the checker is recorded and audited', async () => {
    const done = await confirmDraft(db, clock, okafor, 'e-048', 'vital_sign', vit);
    expect(done.performer_id).toBe('pr-whitfield');
    expect(done.confirmed_by).toBe('pr-okafor');
    expect(Date.parse(done.confirmed_at!)).toBeGreaterThan(Date.parse(done.entry_time));
    const row = (await db.audit_log.toArray()).filter((r) => r.entity === 'entry/e-048' && r.action === 'entry_confirmed');
    expect(row).toHaveLength(1);
    expect(row[0]!.user_id).toBe('pr-okafor');
    expect((await verifyChain(await db.audit_log.orderBy('seq').toArray())).ok).toBe(true);
    expect((await listPendingDrafts(db, admin)).drafts.map((d) => d.id)).toEqual(['e-049']); // count goes down
  });
});

describe('ending the downtime', () => {
  it('lists the real blockers; drafts are a note, not a new blocker; ends once every rule is met', async () => {
    let c = await downtimeEndCheck(db);
    expect(c.eventId).toBe('dt-2026-11-14');
    expect(c.blockers).toEqual([{ kind: 'worklist_open', count: 34, text: '34 worklist items are not signed off yet.' }]);
    expect(c.notes.find((n) => n.kind === 'drafts')!.count).toBe(2);
    await expect(endDowntime(db, clock, admin)).rejects.toThrow('34 worklist items are not signed off yet.');

    await confirmDraft(db, clock, okafor, 'e-048', 'vital_sign', vit);
    c = await downtimeEndCheck(db);
    expect(c.notes.find((n) => n.kind === 'drafts')!.count).toBe(1);
    expect(c.notes.find((n) => n.kind === 'not_in_worklist')!.count).toBe(1); // the newly confirmed record
    await buildWorklist(db, clock, okafor);
    expect((await db.worklist_item.toArray()).some((w) => w.entry_id === 'e-048')).toBe(true);
    expect((await downtimeEndCheck(db)).notes.find((n) => n.kind === 'not_in_worklist')).toBeUndefined();

    for (const w of await db.worklist_item.filter((x) => !x.signed_off_at).toArray()) await signOffItem(db, clock, okafor, w.id);
    c = await downtimeEndCheck(db);
    expect(c.blockers).toEqual([]);
    await endDowntime(db, clock, admin);
    expect((await db.downtime_event.get('dt-2026-11-14'))!.ended_at).toBeTruthy();
    expect((await downtimeEndCheck(db)).blockers[0]!.kind).toBe('no_downtime');
    expect((await verifyChain(await db.audit_log.orderBy('seq').toArray())).ok).toBe(true);
  });
});
