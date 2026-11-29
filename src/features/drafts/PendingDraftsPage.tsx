import { useState, type ReactNode } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { isAdmin, isNurse, useApp, useSession } from '../../state/app';
import { DRAFT_TYPE_LABEL, filterDrafts, listPendingDrafts, summarizeDrafts, type DraftFilter, type DraftSort, type PendingDraft } from '../../db/repos/drafts';
import type { EntryType } from '../../db/schema';
import { roleLabel } from '../../lib/admission';
import { dateTimeLabel, sinceText } from '../../lib/time';
import { Badge, Breadcrumbs, ButtonLink, Card, EmptyState, Icon, PageTitle } from '../../components/ui';
import { Tile } from '../admin/adminUi';
import { fieldCls, labelCls } from '../charting/TwoStepEditor';

/**
 * Pending documentation drafts. Admins get READ-ONLY oversight (who made each draft, for which patient, since when);
 * nurses get the same list with "Check and confirm". Confirming stays on the nurse-only confirm page and in
 * confirmDraft, which refuses admins. Works offline: everything is read from this laptop's encrypted database.
 */
export function PendingDraftsPage() {
  const { db, deviceId, clock } = useApp();
  const { user } = useSession();
  const admin = isAdmin(user);
  const nurse = isNurse(user);
  const data = useLiveQuery(async () => {
    try { return { ok: true as const, ...(await listPendingDrafts(db, { userId: user!.id, deviceId })) }; }
    catch (e) { return { ok: false as const, error: e instanceof Error ? e.message : 'The drafts could not be read.' }; }
  }, [db, user?.id, deviceId]);
  const [f, setF] = useState<DraftFilter>({});
  const [mineOnly, setMineOnly] = useState<boolean | null>(null);
  const [sort, setSort] = useState<DraftSort>('oldest');

  const crumbs = admin
    ? [{ label: 'Downtime Management', to: '/admin/downtime' }, { label: 'Pending drafts' }]
    : [{ label: 'My patients', to: '/ward' }, { label: 'Pending drafts' }];
  const back = admin && (
    <>
      <ButtonLink variant="secondary" to="/admin/downtime"><Icon name="power_settings_new" />Downtime Management</ButtonLink>
      <ButtonLink variant="secondary" to="/recovery"><Icon name="checklist" />Recovery Gate & Worklist</ButtonLink>
    </>
  );
  const head = (
    <>
      <Breadcrumbs items={crumbs} />
      <PageTitle actions={back}>Pending Documentation Drafts</PageTitle>
    </>
  );

  if (!data) return <>{head}<p role="status" className="text-secondary">Loading the drafts…</p></>;
  if (!data.ok) return <>{head}<Card><EmptyState icon="block" text={data.error} action={<ButtonLink variant="secondary" to="/">Back</ButtonLink>} /></Card></>;

  const { drafts, unit, outsideUnit } = data;
  const mineDefault = nurse && drafts.some((d) => d.author.id === user!.id);
  const mine = mineOnly ?? mineDefault;
  const shown = filterDrafts(drafts, { ...f, author: nurse && mine ? user!.id : f.author }, sort);
  const sum = summarizeDrafts(drafts);
  const now = clock.nowIso();
  const authors = uniq(drafts.map((d) => [d.author.id, who(d.author)]));
  const patients = uniq(drafts.map((d) => [d.patientId, d.patientName ?? `Patient ${d.patientId}`]));
  const types = uniq(drafts.map((d) => [d.type, DRAFT_TYPE_LABEL[d.type]]));
  const units = uniq(drafts.filter((d) => d.unit).map((d) => [d.unit!, d.unit!]));
  const filtered = !!(f.author || f.patient || f.type || f.state || f.unit || (nurse && mine));

  return (
    <div className="flex flex-col gap-space-md">
      {head}
      <p role="note" className="rounded-xl bg-surface-container-low border border-card-border p-space-md flex items-start gap-space-sm font-body-md text-body-md text-on-surface-variant">
        <Icon name={admin ? 'visibility' : 'fact_check'} className="shrink-0 text-primary" />
        <span>
          {admin
            ? <><Badge tone="navy" icon="lock" className="mr-2">Read only</Badge><strong className="text-primary">Only a nurse can check and confirm a draft.</strong> Ask the nurse who made it, or another nurse on shift. The nurse who made the draft stays its author; a nurse who checks it is recorded separately, with the time, in the change log.</>
            : <><strong className="text-primary">Any nurse can check a draft</strong>, also one made by a colleague (for example after a shift change). The colleague stays the author; you are recorded as the nurse who checked it. The patient check and the paper comparison still apply.</>}
          {' '}A draft is not part of the record and is not in the FHIR file until a nurse confirms it.
        </span>
      </p>

      {drafts.length === 0 ? (
        <Card aria-label="No pending drafts">
          <EmptyState icon="task_alt" text={`No pending drafts on ${unit}. Every draft has been checked by a nurse.`}
            action={admin
              ? <div className="flex flex-wrap justify-center gap-space-sm"><ButtonLink to="/recovery"><Icon name="checklist" />Recovery Gate & Worklist</ButtonLink><ButtonLink variant="secondary" to="/admin/downtime">Downtime Management</ButtonLink></div>
              : <ButtonLink variant="secondary" to="/ward">Back to My patients</ButtonLink>} />
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-space-md" aria-label="Summary" role="group">
            <Tile label="Pending drafts" icon="rate_review" value={sum.total} unit="to check" tone="amber" foot={`On ${unit}`} />
            <Tile label="Patients" icon="bed" value={sum.patients} unit={sum.patients === 1 ? 'patient' : 'patients'} />
            <Tile label="Made by" icon="person" value={sum.staff} unit={sum.staff === 1 ? 'person' : 'people'} foot={authors.map(([, n]) => n).join(', ')} />
            <Tile label="Oldest" icon="schedule" value={sum.oldest ? sinceText(sum.oldest.createdAt, now) : '—'} foot={sum.oldest ? `Saved ${dateTimeLabel(sum.oldest.createdAt)} by ${who(sum.oldest.author)}` : undefined} />
            <Tile label="Downtime" icon="power_off" value={<span className="text-[20px]">{sum.downtimes.length ? sum.downtimes.join(', ') : '—'}</span>} foot={sum.downtimes.length ? 'The care time falls in this downtime' : 'Care times outside a recorded downtime'} />
          </div>

          <Card aria-label="Filters" className="flex flex-col gap-space-sm">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-space-sm items-end">
              <Pick label="Nurse who made it" value={nurse && mine ? user!.id : f.author ?? ''} disabled={nurse && mine} onChange={(v) => setF({ ...f, author: v || undefined })} all="All staff" options={authors} />
              <Pick label="Patient" value={f.patient ?? ''} onChange={(v) => setF({ ...f, patient: v || undefined })} all="All patients" options={patients} />
              <Pick label="Record type" value={f.type ?? ''} onChange={(v) => setF({ ...f, type: (v || undefined) as EntryType | undefined })} all="All types" options={types} />
              <Pick label="Status" value={f.state ?? ''} onChange={(v) => setF({ ...f, state: (v || undefined) as DraftFilter['state'] })} all="All" options={[['can_confirm', 'Waiting for a nurse'], ['stay_closed', 'Stay closed']]} />
              <Pick label="Unit" value={f.unit ?? ''} onChange={(v) => setF({ ...f, unit: v || undefined })} all="All on this laptop" options={units} />
              <Pick label="Sort" value={sort} onChange={(v) => setSort(v as DraftSort)} options={[['oldest', 'Oldest first'], ['newest', 'Newest first'], ['patient', 'Patient'], ['nurse', 'Nurse']]} />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-space-sm">
              {nurse ? (
                <label className="flex items-center gap-2 min-h-11 font-body-md text-body-md text-primary cursor-pointer">
                  <input type="checkbox" className="w-5 h-5" checked={mine} onChange={(e) => setMineOnly(e.target.checked)} />Only drafts I made
                </label>
              ) : <span />}
              <p role="status" className="font-body-md text-body-md text-secondary">Showing {shown.length} of {drafts.length}</p>
            </div>
          </Card>

          {shown.length === 0 ? (
            <Card><EmptyState icon="filter_alt_off" text="No drafts match these filters." action={filtered ? <button type="button" className="min-h-11 px-4 rounded-lg border border-card-border font-body-md text-primary hover:bg-surface-container-low" onClick={() => { setF({}); setMineOnly(false); }}>Show all drafts</button> : undefined} /></Card>
          ) : (
            <ul aria-label="Pending drafts" className="flex flex-col gap-space-sm">
              {shown.map((d) => <DraftRow key={d.id} d={d} nurse={nurse} me={user!.id} now={now} />)}
            </ul>
          )}
        </>
      )}
      {outsideUnit > 0 && <p className="font-body-sm text-body-sm text-secondary">{outsideUnit} draft{outsideUnit === 1 ? '' : 's'} of patients on another unit {outsideUnit === 1 ? 'is' : 'are'} not shown here.</p>}
    </div>
  );
}

const uniq = (pairs: [string, string][]) => [...new Map(pairs)].sort((a, b) => a[1].localeCompare(b[1]));

/** The author as stored: name and role from the staff list, or a clear "not on this laptop" — never an invented name. */
export const who = (a: PendingDraft['author']) => (a.name ? `${a.name}${a.role ? `, ${roleLabel(a.role)}` : ''}` : a.id ? `Unknown staff (${a.id})` : 'Not recorded');

function Pick({ label, value, onChange, options, all, disabled }: { label: string; value: string; onChange: (v: string) => void; options: [string, string][]; all?: string; disabled?: boolean }) {
  return (
    <label className="flex flex-col gap-1 min-w-0">
      <span className={labelCls}>{label}</span>
      <select aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} className={`${fieldCls()} disabled:opacity-60`}>
        {all && <option value="">{all}</option>}
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  );
}

const Fact = ({ k, children }: { k: string; children: ReactNode }) => (
  <div className="min-w-0"><dt className="font-body-sm text-body-sm text-secondary">{k}</dt><dd className="font-body-md text-body-md text-primary [overflow-wrap:anywhere]">{children}</dd></div>
);

function DraftRow({ d, nurse, me, now }: { d: PendingDraft; nurse: boolean; me: string; now: string }) {
  const name = d.patientName ?? `Patient ${d.patientId} (not on this laptop's list)`;
  return (
    <li>
      <article aria-label={`Draft ${d.id}, ${DRAFT_TYPE_LABEL[d.type]}, ${name}`} data-testid={`draft-${d.id}`} className="bg-surface-container-lowest rounded-xl border border-card-border shadow-sm p-space-md flex flex-col gap-space-sm">
        <div className="flex flex-wrap items-start justify-between gap-space-sm">
          <div className="min-w-0">
            <p className="flex flex-wrap items-center gap-2">
              <span className="font-code-tabular font-bold rounded bg-primary-container text-on-primary px-2 py-0.5">BED {d.bed ?? '—'}</span>
              <strong className="font-headline-sm text-headline-sm text-primary">{name}</strong>
            </p>
            <p className="font-body-md text-body-md text-on-surface-variant">
              {d.identifier ? <>{d.identifierLabel} <span className="font-code-tabular">{d.identifier}</span></> : 'No identifier'}
              {' · '}{d.unit ?? 'Unit not recorded'}{d.room ? `, room ${d.room}` : ''}
            </p>
            <p className="flex flex-wrap gap-1 mt-1">
              {d.provisional && <Badge tone="amber">Provisional registration</Badge>}
              {!d.provisional && d.locallyRegistered && <Badge tone="blue">Registered on this laptop</Badge>}
              {d.identityPending && <Badge tone="amber" icon="person">Identity not reconciled</Badge>}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {d.state === 'can_confirm' ? <Badge tone="amber" icon="hourglass_top">Waiting for a nurse</Badge> : <Badge tone="red" icon="block">Stay closed</Badge>}
            <Badge>{d.id}</Badge>
          </div>
        </div>
        <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] gap-space-sm rounded-lg bg-surface-container-low p-space-sm">
          <Fact k="Record type">{DRAFT_TYPE_LABEL[d.type]} <span className="text-secondary">(care time {dateTimeLabel(d.careTime)})</span></Fact>
          <Fact k="Made by">{d.author.id === me ? <strong>You</strong> : null}{d.author.id === me ? ' · ' : ''}{who(d.author)}{d.enterer && <span className="block text-body-sm text-secondary">Typed by {who(d.enterer)}</span>}</Fact>
          <Fact k="Saved">{dateTimeLabel(d.createdAt)} <span className="block text-body-sm text-secondary">{sinceText(d.createdAt, now)} ago · laptop {d.deviceId}</span></Fact>
          <Fact k="Last change">{d.lastChangedAt ? dateTimeLabel(d.lastChangedAt) : 'No change since it was saved'}</Fact>
          <Fact k="Source">{d.source === 'paper_photo' ? 'Paper photo' : 'Typed'}{d.ai && <span className="block text-body-sm text-secondary">{d.ai === 'on_device' ? 'AI proposal, on-device (ONLY_ON_DEVICE)' : d.ai === 'in_cloud' ? 'AI proposal, cloud (ONLY_IN_CLOUD)' : 'Proposal from the practice data set (simulated)'}</span>}</Fact>
        </dl>
        <div className="flex flex-wrap items-center justify-between gap-space-sm">
          <p className="min-w-0 flex-1 basis-[16rem] font-body-sm text-body-sm text-on-surface-variant">
            {d.state === 'stay_closed'
              ? 'The patient was discharged. A draft of a closed stay cannot be confirmed; it stays a draft and is not exported.'
              : nurse ? 'Next: open it, check the patient, compare every value with the source, then confirm.'
                : `Next: ${d.author.name ?? 'the nurse who made it'} or another nurse checks it against the ${d.source === 'paper_photo' ? 'paper photo' : 'source'} and confirms it.`}
          </p>
          {nurse && d.state === 'can_confirm' && <ButtonLink to={`/capture/${d.id}/confirm`}><Icon name="fact_check" />Check and confirm</ButtonLink>}
        </div>
      </article>
    </li>
  );
}
