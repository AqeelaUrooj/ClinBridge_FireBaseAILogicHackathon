import { test, expect, type Page } from '@playwright/test';
import { unlockIfNeeded } from './helpers';
import { NOT_REAL, expectFits } from './adminHelpers';

/**
 * The owner's scenario (fictional Practice data): an admin on Downtime Management sees 2 drafts waiting, opens the
 * read-only Pending Documentation Drafts list, finds who made each draft; a nurse checks a colleague's draft
 * (Rosa Santos, e-048, made by Sara Whitfield); the count goes down; the worklist and End downtime follow the
 * existing rules. Admins never get a confirm button and are never left on a dead end.
 */
test.use({ serviceWorkers: 'block' });
const SHOTS = process.env.SHOTS_OUT;
const shot = async (page: Page, name: string) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }); };

async function signIn(page: Page, who: RegExp) {
  await page.goto('/sign-in');
  await unlockIfNeeded(page);
  await page.getByRole('button', { name: who }).click();
  for (const d of '2468') await page.getByRole('button', { name: d, exact: true }).click();
  await expect(page).not.toHaveURL(/sign-in/);
}
async function go(page: Page, path: string) {
  await page.evaluate((to) => { history.pushState({}, '', to); dispatchEvent(new PopStateEvent('popstate')); }, path);
  await page.waitForTimeout(400);
}
const menu = (page: Page) => page.getByRole('complementary');

test('admin: Downtime Management → read-only Pending drafts with author, patient, record and time; filters; no confirm', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, /Kim Ellis/);
  await go(page, '/admin/downtime');
  const steps = page.getByRole('main');
  await expect(steps).toContainText('2 waiting');
  const check = page.getByRole('region', { name: 'Before ending the downtime' });
  await expect(check).toContainText('34 worklist items are not signed off yet.');
  await expect(check).toContainText('2 drafts not checked by a nurse');
  await expect(check).toContainText('do not stop the downtime from ending');
  await shot(page, '01-downtime-management');
  await page.getByRole('link', { name: 'View pending drafts' }).first().click();
  await expect(page).toHaveURL(/\/drafts$/);
  await expect(page.getByRole('heading', { name: 'Pending Documentation Drafts' })).toBeVisible();
  await expect(page.getByText('Read only')).toBeVisible();
  const summary = page.getByRole('group', { name: 'Summary' });
  await expect(summary).toContainText('2');
  await expect(summary).toContainText('Sara Whitfield, LPN');
  await expect(summary).toContainText('dt-2026-11-14');
  const rosa = page.getByTestId('draft-e-048');
  for (const t of ['Rosa Santos', 'DK-004559', 'BED 7B', 'Vital signs', 'Sara Whitfield, LPN', '12:16', 'Paper photo', 'Waiting for a nurse']) await expect(rosa).toContainText(t);
  await expect(page.getByTestId('draft-e-049')).toContainText('Daniel Okafor, RN');
  await expect(page.getByRole('list', { name: 'Pending drafts' }).getByRole('listitem')).toHaveCount(2);
  await expect(page.getByRole('link', { name: 'Check and confirm' })).toHaveCount(0); // read only
  await expect(page.getByRole('main')).not.toContainText(NOT_REAL);
  await shot(page, '02-pending-drafts-admin');

  await page.getByLabel('Nurse who made it', { exact: true }).selectOption({ label: 'Sara Whitfield, LPN' });
  await expect(page.getByRole('list', { name: 'Pending drafts' }).getByRole('listitem')).toHaveCount(1);
  await page.getByLabel('Nurse who made it', { exact: true }).selectOption('');
  await page.getByLabel('Patient', { exact: true }).selectOption({ label: 'Rosa Santos' });
  await expect(page.getByRole('list', { name: 'Pending drafts' }).getByRole('listitem')).toHaveCount(1);
  await expect(page.getByText('Showing 1 of 2')).toBeVisible();
  await page.getByLabel('Patient', { exact: true }).selectOption('');
  await page.getByLabel('Sort', { exact: true }).selectOption('newest');
  await expect(page.getByRole('list', { name: 'Pending drafts' }).getByRole('article').first()).toHaveAttribute('data-testid', 'draft-e-049');

  // The old dead end: the confirm page tells who made it and leads back.
  await go(page, '/capture/e-048/confirm');
  const yes = page.getByRole('button', { name: 'Yes, open' });
  if (await yes.isVisible().catch(() => false)) await yes.click();
  await expect(page.getByText('Only nurses can confirm records.')).toBeVisible();
  await expect(page.getByRole('main')).toContainText('made by Sara Whitfield (LPN) at 12:16');
  await expect(page.getByRole('button', { name: 'Confirm' })).toHaveCount(0);
  await shot(page, '03-admin-on-confirm-page');
  await page.getByRole('link', { name: 'All pending drafts' }).click();
  await expect(page).toHaveURL(/\/drafts$/);
  await page.getByRole('link', { name: 'Downtime Management' }).first().click();
  await expect(page).toHaveURL(/\/admin\/downtime$/);
});

test('the pending drafts list fits a phone and a desktop', async ({ page }) => {
  await signIn(page, /Kim Ellis/);
  for (const w of [390, 1280]) {
    await page.setViewportSize({ width: w, height: 900 });
    await go(page, '/drafts');
    await expect(page.getByTestId('draft-e-048')).toBeVisible();
    await expectFits(page, w);
  }
  await shot(page, '04-pending-drafts-desktop');
});

test('nurse: finds drafts, checks a colleague’s draft with the patient check and paper tick; the admin count goes down', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, /Daniel Okafor/);
  await menu(page).getByRole('link', { name: /Pending Drafts/ }).click();
  await expect(page.getByRole('heading', { name: 'Pending Documentation Drafts' })).toBeVisible();
  const mine = page.getByLabel('Only drafts I made');
  await expect(mine).toBeChecked(); // Daniel made e-049
  await expect(page.getByRole('list', { name: 'Pending drafts' }).getByRole('listitem')).toHaveCount(1);
  await mine.uncheck();
  await expect(page.getByRole('list', { name: 'Pending drafts' }).getByRole('listitem')).toHaveCount(2);
  await shot(page, '05-pending-drafts-nurse');
  await page.getByTestId('draft-e-048').getByRole('link', { name: 'Check and confirm' }).click();
  const check = page.getByRole('dialog', { name: 'Is this the right patient?' });
  await expect(check).toContainText('Rosa Santos'); // the patient check still runs
  await check.getByRole('button', { name: 'Yes, open' }).click();
  const author = page.getByTestId('draft-author');
  await expect(author).toContainText('made by Sara Whitfield, LPN');
  await expect(author).toContainText('You are checking a colleague’s draft'.replace('’', "'"));
  const confirm = page.getByRole('button', { name: 'Confirm' });
  await expect(page.getByText(/simulated, not a model answer/)).toBeVisible();
  await expect(confirm).toBeDisabled(); // the stored proposal is not accepted without a person's check
  await page.getByLabel('I checked every value against the paper.').check();
  await page.getByLabel('I re-checked these values and they are right').check();
  await shot(page, '06-nurse-confirms-colleague-draft');
  await confirm.click();
  await expect(page).toHaveURL(/\/entries\/e-048$/);
  await expect(page.getByText('Confirmed').first()).toBeVisible();

  await signIn(page, /Kim Ellis/);
  await go(page, '/admin/downtime');
  await expect(page.getByRole('main')).toContainText('1 waiting');
  const end = page.getByRole('region', { name: 'Before ending the downtime' });
  await expect(end).toContainText('1 draft not checked by a nurse');
  await expect(end).toContainText('1 confirmed record of this downtime not in the worklist yet');
  await go(page, '/drafts');
  await expect(page.getByRole('list', { name: 'Pending drafts' }).getByRole('listitem')).toHaveCount(1);
  await page.getByRole('link', { name: 'Recovery Gate & Worklist' }).first().click();
  await page.getByRole('button', { name: 'Add new downtime records' }).click();
  await expect(page.getByText(/^1 new items? added.$/)).toBeVisible();
  await go(page, '/admin/downtime');
  await expect(end).not.toContainText('not in the worklist');
  await expect(end).toContainText('35 worklist items are not signed off yet.');
  await page.getByRole('button', { name: 'End downtime' }).click();
  await expect(page.getByRole('alert')).toContainText('35 worklist items are not signed off yet');
});

test('the admin cannot reach a confirm action anywhere a draft is listed', async ({ page }) => {
  await signIn(page, /Kim Ellis/);
  await go(page, '/alerts');
  const toCheck = page.getByRole('link', { name: /Draft vital signs .* Rosa Santos .* made by Sara Whitfield/ });
  await expect(toCheck).toHaveAttribute('href', '/drafts');
  await go(page, '/drafts');
  await expect(page.getByRole('link', { name: 'Check and confirm' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /confirm/i })).toHaveCount(0);
});
