import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { unlockIfNeeded, unlockPractice } from '../e2e/helpers';
import { asInstalledApp, go, noRealCloud, openPatient, pin, RELEASE, savedOffline, signIn, signOut, watch } from './site';

/** A public website build (dist-judge or dist-release, see site.ts): landing page, installation, editions, routing. Fictional data only. */
test.beforeEach(({ context }) => noRealCloud(context));
const landing = (page: Page) => page.getByRole('heading', { level: 1, name: /When the EHR goes down/ });
const install = (page: Page) => page.locator('.lp-actions').getByRole('button', { name: 'Install ClinBridge' });
const access = (page: Page) => page.getByRole('region', { name: 'Desktop and Android' });
const first = (page: Page) => page.getByRole('heading', { level: 1, name: 'Use ClinBridge as an installed app' });
const about = (page: Page) => page.getByRole('region', { name: 'About the ClinBridge app' });
const unlock = (page: Page) => page.getByRole('heading', { name: 'Unlock records on this laptop' });
const databases = (page: Page) => page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));

test('/ and /landing are public: every action is real, nothing clinical is loaded, nothing outside is asked', async ({ page }, info) => {
  const seen = watch(page);
  for (const path of ['/', '/landing']) {
    const response = await page.goto(path);
    expect(response!.headers()).toMatchObject({ 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY' });
    expect(response!.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
    await expect(landing(page)).toBeVisible();
    const main = page.getByRole('main');
    await expect(page.getByRole('link', { name: /Launch Practice/ })).toHaveCount(0); // install first: nothing opens the app in this tab
    expect(await page.locator('a[href^="/sign-in"]').count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Install ClinBridge' }).count()).toBeGreaterThanOrEqual(5); // hero, header, preview, call to action, footer, desktop card
    await expect(main.getByRole('link', { name: 'View Project on GitHub' }).first()).toHaveAttribute('href', 'https://github.com/AqeelaUrooj/ClinBridge_FireBaseAILogicHackathon');
    await expect(main.getByRole('link', { name: 'Watch Demo Video' })).toHaveCount(0); // no address was given
    await expect(install(page)).toBeVisible();
    await expect(about(page)).toContainText('including offline charting');
    await savedOffline(page);
  }
  expect(await databases(page)).toEqual([]);
  expect(await page.evaluate(() => performance.getEntriesByType('resource').filter((e) => (e as PerformanceResourceTiming).initiatorType === 'script' && /ClinicalApplication|seed/.test(e.name)).map((e) => e.name))).toEqual([]);
  await expect(page.locator('body')).not.toContainText(/Daniel Okafor|MRN \d|DT-4W-01/);
  expect(await page.locator('a[href="#"], a:not([href]), a[href=""]').count()).toBe(0);
  for (const href of await page.locator('a[href^="#"]').evaluateAll((a) => a.map((x) => x.getAttribute('href')!))) expect(await page.locator(href).count(), href).toBe(1);
  const licenses = await page.request.get('/third-party-licenses.txt');
  expect(await licenses.text()).toContain('SIL OPEN FONT LICENSE');
  expect(seen).toEqual({ outside: [], refused: [] });
  await page.screenshot({ path: info.outputPath('screens', 'landing.png'), fullPage: true });
});

for (const width of [1440, 768, 390, 360]) {
  test(`landing page with the install actions fits at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await install(page).click();
    await expect(page.getByRole('note', { name: 'How to install' })).toBeVisible();
    await savedOffline(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const out = await page.locator('.lp-actions > *, .lp-install, .lp-install *, .lp-access, .lp-access *, .lp-project *, .lp-cta a').evaluateAll((els, w) => els.filter((e) => { const b = e.getBoundingClientRect(); return b.left < 0 || b.right > w + 1; }).map((e) => e.textContent), width);
    expect(out).toEqual([]);
    await page.screenshot({ path: info.outputPath('screens', `install-${width}.png`) });
  });
}

test('product access: desktop installs, the Android button is on only with a published release', async ({ page }) => {
  await page.goto('/');
  await page.locator('.lp-actions').getByRole('link', { name: 'Android App' }).click();
  await expect(page).toHaveURL(/#access$/);
  await expect(access(page)).toBeInViewport();
  await expect(access(page).getByRole('heading', { name: 'Web application' })).toHaveCount(0);
  await access(page).getByRole('button', { name: 'Install ClinBridge' }).click();
  await expect(access(page).getByRole('note', { name: 'How to install' })).toContainText(/In Chrome: click the install icon/);
  await expect(access(page)).toContainText('Separate Practice-only offline prototype. Firebase AI features are available in the web application, not the Android application.');
  const { ANDROID_RELEASE: release, androidDownload } = await import('../src/config/androidRelease');
  const button = access(page).getByRole('button', { name: 'Download Android APK' });
  if (release) {
    await expect(access(page).getByRole('link', { name: 'Download Android APK' })).toHaveAttribute('href', androidDownload(release)!.apk);
    await expect(button).toHaveCount(0);
  } else {
    await expect(button).toBeDisabled();
    expect(await page.locator('a[href*="/releases"], a[href$=".apk"]').count()).toBe(0);
  }
  const main = 'https://github.com/AqeelaUrooj/ClinBridge_FireBaseAILogicHackathon/';
  for (const path of ['tree/main/src', 'tree/main/mobile', 'blob/main/docs/JUDGE_DEMO_GUIDE.md', 'blob/main/docs/JUDGE_DEMO_GUIDE.md#install-it-windows-laptop-chrome-or-edge', 'blob/main/mobile/docs/INSTALL_ANDROID.md', 'blob/main/docs/AI_INTEGRATION.md', 'blob/main/mobile/docs/ARCHITECTURE_AND_DECISIONS.md', 'blob/main/mobile/docs/TEST_REPORT_2026-11-25.md']) {
    await expect(access(page).locator(`a[href="${main}${path}"]`).first(), path).toBeVisible();
  }
});

test('desktop card: accepted, installed, and no button inside the installed app', async ({ page }) => {
  await page.goto('/');
  await offer(page, 'accepted');
  await access(page).getByRole('button', { name: 'Install ClinBridge' }).click();
  await expect(access(page)).toContainText('You accepted.');
  await page.evaluate(() => dispatchEvent(new Event('appinstalled')));
  await expect(access(page)).toContainText('Your browser installed ClinBridge.');
  await page.addInitScript(() => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { ...real(q), matches: true, media: q, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList : real(q));
  });
  await page.goto('/landing'); // the installed window shows the public page only at /landing (/ is the sign-in there)
  await expect(access(page)).toContainText('You are using the installed app.');
  await expect(page.getByRole('button', { name: /Install ClinBridge/ })).toHaveCount(0);
  await expect(access(page).getByRole('link', { name: /Open ClinBridge/ })).toHaveAttribute('href', '/sign-in?demo=practice'); // the installed window is never stuck on this page
});

test('manifest, icons and what Chrome says about installability', async ({ page, request }) => {
  const m = await (await request.get('/manifest.webmanifest')).json() as { icons: { src: string; sizes: string; type: string; purpose: string }[] };
  expect(m).toMatchObject({ name: 'ClinBridge', short_name: 'ClinBridge', id: '/', start_url: '/sign-in', scope: '/', display: 'standalone', lang: 'en', theme_color: '#1c2536' });
  expect(m.icons.map((i) => `${i.sizes} ${i.purpose}`)).toEqual(['192x192 any', '512x512 any', '512x512 maskable', 'any any']);
  for (const i of m.icons) {
    const r = await request.get(i.src);
    expect(r.headers()['content-type']).toContain(i.type);
    if (i.type !== 'image/png') continue;
    const png = await r.body();
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(i.sizes);
  }
  await page.goto('/');
  await savedOffline(page);
  const cdp = await page.context().newCDPSession(page);
  const { errors, url } = await cdp.send('Page.getAppManifest') as { errors: unknown[]; url: string };
  expect(errors).toEqual([]);
  expect(url).toContain('/manifest.webmanifest');
  const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors') as { installabilityErrors: { errorId: string }[] };
  expect(installabilityErrors.map((e) => e.errorId).filter((e) => e !== 'in-incognito')).toEqual([]); // the test browser is always a private one
});

/** Chromium's install event, as the page receives it. `outcome` is what the person answers in the browser's dialog. */
const offer = (page: Page, outcome: 'accepted' | 'dismissed' | 'error') => page.evaluate((outcome) => {
  const w = window as unknown as { asked: number };
  w.asked ??= 0;
  const e = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt: async () => { w.asked++; if (outcome === 'error') throw new Error('no'); return { outcome }; } });
  dispatchEvent(e);
  return e.defaultPrevented;
}, outcome);
const asked = (page: Page) => page.evaluate(() => (window as unknown as { asked?: number }).asked ?? 0);

test('install button: no dialog from the browser, so instructions; every install button leads there', async ({ page }) => {
  await page.goto('/');
  await install(page).click();
  const help = page.getByRole('note', { name: 'How to install' });
  await expect(help).toContainText(/In Chrome: click the install icon/);
  await expect(help).toContainText('may already be installed');
  await expect(about(page)).not.toContainText(/installed ClinBridge|is installing|You accepted/);
  await expect(page.locator('progress, [role=progressbar]')).toHaveCount(0);
  await expect(help).not.toContainText('in this browser tab instead'); // Chrome can install
  await page.locator('.lp-footer').getByRole('button', { name: 'Install ClinBridge' }).click();
  await expect(about(page)).toBeInViewport();
  await expect(help).toBeVisible();
});

test('install button: the dialog opens only from the click; accepted is not "installed" until the browser says so', async ({ page }) => {
  await page.goto('/');
  expect(await offer(page, 'accepted')).toBe(true);
  expect(await asked(page)).toBe(0);
  await install(page).click();
  await expect(about(page)).toContainText('You accepted. Your browser is installing');
  expect(await asked(page)).toBe(1);
  await expect(about(page)).not.toContainText('Your browser installed');
  await page.evaluate(() => dispatchEvent(new Event('appinstalled')));
  await expect(about(page)).toContainText('Your browser installed ClinBridge. Open it from the Start menu');
  await install(page).click(); // the used dialog is not asked again
  expect(await asked(page)).toBe(1);
});

test('install button: dismissed says not installed, and the browser may offer it again', async ({ page }) => {
  await page.goto('/');
  await offer(page, 'dismissed');
  await install(page).click();
  await expect(about(page)).toContainText('Not installed.');
  await offer(page, 'accepted');
  await expect(about(page)).not.toContainText('Not installed.');
  await install(page).click();
  await expect(about(page)).toContainText('You accepted.');
});

test('install button: a dialog that fails leads to the instructions', async ({ page }) => {
  await page.goto('/');
  await offer(page, 'error');
  await install(page).click();
  await expect(page.getByRole('note', { name: 'How to install' })).toBeVisible();
  await expect(about(page)).not.toContainText(/accepted|Your browser installed/);
});

test('inside the installed app there is no install button', async ({ page }) => {
  await page.addInitScript(() => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { ...real(q), matches: true, media: q, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList : real(q));
  });
  await page.goto('/landing');
  await expect(about(page)).toContainText('You are using the installed app.');
  await expect(install(page)).toHaveCount(0);
});

test('Practice only: an old Real preference, /setup and the unlock screen never open Real records', async ({ page }, info) => {
  test.skip(RELEASE, 'Practice-only fallback build (dist-judge)');
  await asInstalledApp(page);
  await page.addInitScript(() => localStorage.setItem('dtk.dataset', 'live'));
  await page.goto('/sign-in');
  await unlockIfNeeded(page);
  const note = page.getByRole('note', { name: 'Public demo' });
  await expect(note).toContainText('fictional patients only');
  await expect(note).toContainText('Never type real patient details');
  await savedOffline(page);
  await expect(page.getByRole('radio')).toHaveCount(0);
  await expect(page.getByText(/Real records|first-time setup/i)).toHaveCount(0);
  await expect(page.getByText('Practice PIN for every person: 2468')).toBeVisible();
  await page.screenshot({ path: info.outputPath('screens', 'sign-in.png') });
  await page.goto('/setup');
  await expect(unlock(page)).toBeVisible();
  await expect(page.getByRole('radio')).toHaveCount(0);
  await unlockPractice(page);
  await expect(page).toHaveURL(/\/sign-in$/);
  await signIn(page, /Kim Ellis/);
  for (const path of ['/admin/snapshot', '/admin/devices', '/admin/backup', '/admin/settings', '/more']) {
    await go(page, path);
    await expect(page.getByText('PRACTICE · FAKE PATIENTS ONLY')).toBeVisible();
    for (const name of ['Load a new list', 'Make enrollment file', 'Open first-time setup']) await expect(page.getByRole('button', { name }), `${path} ${name}`).toHaveCount(0);
    await expect(page.locator('main input[type=file]:visible'), path).toHaveCount(0);
  }
  expect((await databases(page)).filter((n) => /live/.test(n ?? ''))).toEqual([]);
  expect(await page.evaluate(() => localStorage.getItem('dtk.dataset'))).toBe('live'); // not changed, only ignored
});

test('photo of paper says: a made-up sheet only', async ({ page }) => {
  await asInstalledApp(page);
  await page.goto('/sign-in');
  await signIn(page);
  await openPatient(page, 'pt-01', '/capture');
  await expect(page.getByText('Public demo: use a made-up sheet only')).toBeVisible();
  await expect(page.getByText('PUBLIC DEMO: NEVER ENTER REAL PATIENT DETAILS')).toBeVisible();
});

for (const [who, home] of [[/Daniel Okafor/, '/ward'], [/Kim Ellis/, '/admin']] as const) {
  test(`installed start address, then ${home}; / goes back there; locked stays locked`, async ({ page }) => {
    await asInstalledApp(page);
    await page.goto('/sign-in'); // start_url
    await signIn(page, who);
    await expect(page).toHaveURL(new RegExp(home + '$'));
    await go(page, '/');
    await expect(page).toHaveURL(new RegExp(home + '$'));
    await page.getByRole('button', { name: 'Lock screen' }).click();
    for (const path of ['/', '/patients/pt-02', '/']) {
      await go(page, path);
      await expect(page).toHaveURL(/\/lock$/);
      await expect(page.getByRole('article')).toHaveCount(0);
    }
    await pin(page);
    await expect(page).toHaveURL(new RegExp(home + '$'));
  });
}

test('leaving to the public page drops the key: no request, no record, and the unlock is asked again', async ({ page }) => {
  await asInstalledApp(page);
  await page.goto('/sign-in');
  await signIn(page);
  await openPatient(page, 'pt-01');
  for (const path of ['/landing', '/landing']) {
    if (path === '/landing' && page.url().includes('/patients')) await signOut(page);
    await go(page, path);
    await expect(landing(page)).toBeVisible();
    await expect(page.locator('body')).not.toContainText(/Sam Rivera|MRN \d/);
    await go(page, '/patients/pt-01');
    await expect(unlock(page)).toBeVisible();
    await expect(page.locator('body')).not.toContainText(/Sam Rivera|MRN \d/);
    await unlockPractice(page);
    await expect(page).toHaveURL(/\/sign-in$/);
    await signIn(page);
    if (await page.getByRole('dialog').count() === 0) await go(page, '/patients/pt-01');
    await expect(page.getByRole('dialog', { name: 'Is this the right patient?' })).toBeVisible(); // the check is asked again
    await page.getByRole('button', { name: 'Yes, open' }).click();
    await expect(page.getByText('Sam Rivera').first()).toBeVisible();
  }
});

for (const route of ['/ward', '/admin', '/patients/pt-01', '/patients/pt-01/report?sheet=shift', '/drill/compare', '/export', '/nothing/here']) {
  test(`${route} by address and after a refresh: the app opens and asks for sign-in`, async ({ page }) => {
    await asInstalledApp(page);
    for (const load of [() => page.goto(route), () => page.reload()]) {
      expect((await load())!.status()).toBe(200);
      await unlockIfNeeded(page);
      await expect(page.getByRole('heading', { name: 'Who are you?' })).toBeVisible();
      await expect(page).toHaveURL(/\/sign-in$/);
    }
  });
}

test('a browser tab: app addresses ask to install first, without a redirect; nothing clinical is loaded', async ({ page }, info) => {
  for (const route of ['/sign-in', '/ward', '/patients/pt-01', '/admin/downtime']) {
    for (const load of [() => page.goto(route), () => page.reload()]) {
      expect((await load())!.status()).toBe(200);
      await expect(first(page)).toBeVisible();
      expect(new URL(page.url()).pathname).toBe(route); // no redirect, so no loop
      await expect(unlock(page)).toHaveCount(0);
    }
  }
  await expect(page.getByText('Prototype. Demonstrations use Practice mode with fictional patients. Never enter real patient details.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Already installed?' })).toBeVisible();
  await savedOffline(page); // the service worker is not held up
  expect(await databases(page)).toEqual([]);
  expect(await page.evaluate(() => performance.getEntriesByType('resource').filter((e) => /ClinicalApplication/.test(e.name)).length)).toBe(0);
  await page.screenshot({ path: info.outputPath('screens', 'install-first.png'), fullPage: true });
  await page.getByRole('link', { name: 'Back to the ClinBridge website' }).click();
  await expect(landing(page)).toBeVisible();
});

test('a browser tab: install from this screen; already installed; or continue in the tab, which is remembered', async ({ page }) => {
  await page.goto('/sign-in?demo=practice');
  const button = page.getByRole('button', { name: 'Install ClinBridge' });
  await button.click(); // no dialog from the browser
  await expect(page.getByRole('note', { name: 'How to install' })).toContainText(/In Chrome: click the install icon/);
  await offer(page, 'accepted');
  await button.click();
  await expect(page.getByRole('status').filter({ hasText: 'You accepted.' })).toBeVisible();
  expect(await asked(page)).toBe(1);
  await page.evaluate(() => dispatchEvent(new Event('appinstalled')));
  await expect(page.getByText('Your browser installed ClinBridge. Open it from the Start menu')).toBeVisible();
  await expect(first(page)).toBeVisible(); // installing does not open the app in this tab
  await page.getByText('Cannot install on this computer?').click();
  await page.getByRole('button', { name: 'Continue in this browser tab' }).click();
  await unlockIfNeeded(page);
  await expect(page.getByRole('heading', { name: 'Who are you?' })).toBeVisible();
  await expect(first(page)).toHaveCount(0);
  await page.goto('/ward');
  await unlockIfNeeded(page);
  await expect(page.getByRole('heading', { name: 'Who are you?' })).toBeVisible(); // remembered by this browser
});

test('the installed window opens the app at once, also by address', async ({ page }) => {
  await asInstalledApp(page);
  for (const route of ['/sign-in', '/ward']) {
    await page.goto(route);
    await unlockIfNeeded(page);
    await expect(page.getByRole('heading', { name: 'Who are you?' })).toBeVisible();
    await expect(first(page)).toHaveCount(0);
  }
});

test.describe('a browser that cannot install (Firefox)', () => {
  test.use({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0' });
  test('it is told to use Chrome or Edge and may use the browser tab', async ({ page }) => {
    await page.goto('/sign-in');
    await expect(first(page)).toBeVisible();
    await expect(page.getByRole('note', { name: 'This browser cannot install' })).toContainText('Open this site in Chrome or Edge');
    await expect(page.getByRole('button', { name: 'Install ClinBridge' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Continue in this browser tab' })).toBeVisible(); // already open
    await page.goto('/');
    await install(page).click();
    await page.getByRole('link', { name: 'Use the Practice demo in this browser tab instead' }).click();
    await unlockIfNeeded(page);
    await expect(page.getByRole('heading', { name: 'Who are you?' })).toBeVisible();
    await expect(first(page)).toHaveCount(0);
  });
});

test('firebase.json publishes only the unified release build, checked first, and never without a build', () => {
  const { hosting } = JSON.parse(readFileSync('firebase.json', 'utf8')) as { hosting: Record<string, unknown> };
  expect(hosting).toMatchObject({ public: 'dist-release', predeploy: ['npm run build:release', 'npm run check:release'], rewrites: [{ source: '!/@(assets)/**', destination: '/index.html' }] });
});

/** A browser tab whose display mode can be switched later, as when Chromium moves the tab into the new app window. */
const switchableWindow = (page: Page) => page.addInitScript(() => {
  const real = window.matchMedia.bind(window);
  const w = window as unknown as { appWindow: boolean; toAppWindow: () => void };
  const seen: (() => void)[] = [];
  w.appWindow = false;
  w.toAppWindow = () => { w.appWindow = true; seen.forEach((l) => l()); };
  window.matchMedia = (q) => {
    if (!q.includes('display-mode: standalone')) return real(q);
    return { media: q, get matches() { return w.appWindow; }, addEventListener: (_: string, l: () => void) => { seen.push(l); }, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => true } as unknown as MediaQueryList;
  };
});

test('installed window: / opens the sign-in, never the public page; a browser tab still shows the website', async ({ page }) => {
  await switchableWindow(page);
  await page.goto('/');
  await expect(landing(page)).toBeVisible(); // a browser tab
  await page.evaluate(() => (window as unknown as { toAppWindow: () => void }).toAppWindow()); // installed from this tab
  await expect(page).toHaveURL(/\/sign-in$/);
  await unlockIfNeeded(page);
  await expect(page.getByRole('heading', { name: 'Who are you?' })).toBeVisible();
  await expect(landing(page)).toHaveCount(0);
  for (const load of [() => page.goto('/'), () => page.reload()]) { // Chrome restoring the window at /, or a refresh
    await load();
    await page.evaluate(() => (window as unknown as { toAppWindow: () => void }).toAppWindow());
    await unlockIfNeeded(page);
    await expect(page).toHaveURL(/\/sign-in$/);
    await expect(landing(page)).toHaveCount(0);
  }
  await signIn(page);
  await go(page, '/landing'); // the public page is still there on purpose
  await expect(landing(page)).toBeVisible();
});

test('every page says which release runs: sign-in and Admin settings', async ({ page }) => {
  await asInstalledApp(page);
  await page.goto('/sign-in');
  await unlockIfNeeded(page);
  const label = page.getByTestId('release');
  await expect(label).toHaveText(/^ClinBridge \d+\.\d+\.\d+ · [0-9a-f]{7}(\+changes)? · built \d{4}-\d{2}-\d{2}$/);
  const text = await label.textContent();
  await signIn(page, /Kim Ellis/);
  await go(page, '/admin/settings');
  await expect(page.getByTestId('release')).toHaveText(`Running ${text}`);
});

test('unified ClinBridge: both setup options; Real records starts with the prototype notice; modes stay apart; no cloud for Real', async ({ page }, info) => {
  test.skip(!RELEASE, 'unified release build (dist-release)');
  await asInstalledApp(page);
  await page.goto('/sign-in');
  await unlockIfNeeded(page);
  const which = page.getByRole('radiogroup', { name: 'Which records' });
  await expect(which.getByRole('radio')).toHaveCount(2);
  await expect(which).toContainText('Practice');
  await expect(which).toContainText('Real records');
  await expect(page.getByRole('note', { name: 'About this prototype' })).toContainText('not approved for real patient information');
  await savedOffline(page);
  await page.screenshot({ path: info.outputPath('screens', 'release-sign-in.png') });
  // Practice: a fictional pulse
  await signIn(page);
  await openPatient(page, 'pt-01', '/vitals');
  await page.getByRole('link', { name: 'Record vitals' }).click();
  await page.getByLabel('Pulse').fill('77');
  await page.getByRole('button', { name: 'Review' }).click();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved on this laptop.')).toBeVisible();
  await signOut(page);
  // Real records: not set up, the prototype notice, then the original setup with made-up values only
  await which.getByRole('radio', { name: /Real records/ }).click();
  await expect(page.getByText('This laptop is not set up for real records yet.')).toBeVisible();
  await page.getByRole('button', { name: 'Open first-time setup' }).click();
  const notice = page.getByRole('region', { name: 'Real records is a prototype' });
  await expect(notice).toContainText('not approved by a hospital, not clinically certified');
  await expect(notice).toContainText('cloud AI is off for Real records');
  await expect(notice).toContainText('There is no default passphrase');
  await expect(notice.getByRole('button', { name: 'Continue to setup' })).toBeDisabled();
  await page.screenshot({ path: info.outputPath('screens', 'release-real-notice.png'), fullPage: true });
  await notice.getByRole('checkbox').check();
  await notice.getByRole('button', { name: 'Continue to setup' }).click();
  await expect(page.getByRole('radio', { name: 'New setup' })).toBeVisible();
  await expect(page.getByRole('radio', { name: /Join this unit/ })).toBeVisible();
  await expect(page.getByRole('radio', { name: /Restore from encrypted backup/ })).toBeVisible();
  await page.getByRole('button', { name: 'Next: recovery key' }).click();
  await expect(page.getByRole('alert')).toContainText('Enter a name and 1 to 3 initials'); // the original checks
  await page.getByLabel('Admin name').fill('Test Admin');
  await page.getByLabel('Initials').fill('TA');
  await page.getByLabel('4-digit PIN').fill('1357');
  await page.getByLabel('Laptop name').fill('Test laptop');
  await page.getByLabel('Unit', { exact: true }).fill('Test unit');
  await page.getByLabel('Unit passphrase', { exact: true }).fill('short');
  await page.getByLabel('Unit passphrase again').fill('short');
  await page.getByRole('button', { name: 'Next: recovery key' }).click();
  await expect(page.getByRole('alert')).toBeVisible(); // a weak passphrase is refused: the admin chooses a real one
  const pass = 'made-up unit passphrase 4 testing only';
  await page.getByLabel('Unit passphrase', { exact: true }).fill(pass);
  await page.getByLabel('Unit passphrase again').fill(pass);
  await page.getByRole('button', { name: 'Next: recovery key' }).click();
  const code = (await page.getByTestId('recovery-code').textContent())!.trim();
  await page.getByLabel('Last group of the recovery key').fill(code.split('-').at(-1)!);
  await page.getByRole('button', { name: 'Create admin and encrypt' }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
  await page.getByRole('button', { name: /Test Admin/ }).click();
  for (const d of '1357') await page.getByRole('button', { name: d, exact: true }).click();
  await expect(page).not.toHaveURL(/sign-in/);
  await expect(page.getByRole('note', { name: 'Prototype' })).toContainText('NOT APPROVED FOR REAL PATIENT INFORMATION');
  await expect(page.getByText('PRACTICE · FAKE PATIENTS ONLY')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('screens', 'release-real-admin.png') });
  await go(page, '/ai');
  await expect(page.getByRole('main')).toContainText('Cloud AI is off for Real records in this public prototype');
  const names = await databases(page);
  expect(names).toContain('downtimekit-practice');
  expect(names.filter((n) => n !== 'downtimekit-practice' && /downtimekit/.test(n ?? '')).length).toBe(1); // Real records in its own database
  // Back to Practice: the fictional pulse is still there; no Real staff in Practice
  await signOut(page);
  await which.getByRole('radio', { name: /Practice/ }).click();
  await unlockIfNeeded(page);
  await expect(page.getByRole('button', { name: /Test Admin/ })).toHaveCount(0);
  await signIn(page);
  await openPatient(page, 'pt-01', '/vitals');
  await expect(page.getByRole('region', { name: 'Vitals flowsheet' }).locator('tbody tr').first().locator('[data-col="hr"]')).toContainText('77');
});
