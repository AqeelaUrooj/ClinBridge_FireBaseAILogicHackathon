// Cross-platform end-to-end test of the ClinBridge transfer protocol v1 with REAL sealed files (no mock of either side).
//   D1 desktop (Vitest)  -> d2a-1.cbx, d2a-2.cbx, hana.json, desktop-state.json
//   A1 Android (flutter) -> imports d2a-1, records pulse 82 as Jordan Park, registers a provisional patient, writes a2d-1.cbx
//   D2 desktop (Vitest)  -> imports a2d-1, replay refused, reconciles the provisional patient, clears the network, d2a-3.cbx
//   A2 Android (flutter) -> imports d2a-3 (Back online), then d2a-2 (older: downtime stays Back online)
// Exchange directory: fixtures/transfer/e2e/out/ (git-ignored). Fictional Practice data and TEST keys only.
//
// Usage:  node scripts/transfer-e2e.mjs [--steps D1,A1,D2,A2]
//   TRANSFER_E2E_ENV  optional file with `export NAME=value` lines for the Android toolchain; only these names are
//                     taken from it: JAVA_HOME ANDROID_HOME PUB_CACHE GRADLE_USER_HOME SQLCIPHER_HOST GIT_CONFIG_*
//                     FLUTTER_SUPPRESS_ANALYTICS CI
//   FLUTTER_BAT       flutter launcher (default D:\flutter\bin\flutter.bat)
// The out directory is emptied only when D1 runs. Prints step names and results only, never file contents or keys.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'fixtures', 'transfer', 'e2e', 'out');
const arg = process.argv.indexOf('--steps');
const steps = (arg > 0 ? process.argv[arg + 1] : 'D1,A1,D2,A2').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
const known = ['D1', 'A1', 'D2', 'A2'];
if (!steps.length || steps.some((s) => !known.includes(s))) { console.error(`Steps must be among ${known.join(', ')}.`); process.exit(2); }

const ALLOWED = /^(JAVA_HOME|ANDROID_HOME|PUB_CACHE|GRADLE_USER_HOME|SQLCIPHER_HOST|GIT_CONFIG_[A-Z0-9_]+|FLUTTER_SUPPRESS_ANALYTICS|CI)$/;
function toolchainEnv() {
  const file = process.env.TRANSFER_E2E_ENV;
  const env = {};
  if (!file) return env;
  if (!existsSync(file)) { console.error('TRANSFER_E2E_ENV points to a missing file.'); process.exit(2); }
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!/^\s*export\s/.test(line)) continue;
    // NAME=value pairs; value plain, 'single' or "double" quoted
    for (const m of line.replace(/^\s*export\s+/, '').matchAll(/([A-Za-z_][A-Za-z0-9_]*)=('([^']*)'|"([^"]*)"|(\S*))/g)) {
      const name = m[1];
      if (ALLOWED.test(name)) env[name] = m[3] ?? m[4] ?? m[5] ?? '';
    }
  }
  console.log(`info toolchain variables from TRANSFER_E2E_ENV: ${Object.keys(env).sort().join(', ') || 'none'}`);
  return env;
}

const baseEnv = { ...process.env, TRANSFER_E2E_DIR: outDir };
const flutter = process.env.FLUTTER_BAT ?? 'D:\\flutter\\bin\\flutter.bat';
const vitest = join(root, 'node_modules', 'vitest', 'vitest.mjs');
const tool = steps.some((s) => s.startsWith('A')) ? toolchainEnv() : {};

function desktop(step) {
  return spawnSync(process.execPath, [vitest, 'run', 'src/db/repos/transfer.e2e.test.ts'], {
    cwd: root, stdio: 'inherit', env: { ...baseEnv, TRANSFER_E2E_STEP: step },
  }).status;
}

function android(step) {
  const test = `test/transfer_e2e/${step.toLowerCase()}_test.dart`;
  if (!existsSync(flutter)) { console.error(`flutter not found at ${flutter} (set FLUTTER_BAT).`); return 1; }
  // A .bat needs a shell on Windows; the path is quoted, the arguments are fixed strings.
  return spawnSync(`"${flutter}" --no-version-check --suppress-analytics test ${test}`, {
    cwd: join(root, 'mobile'), stdio: 'inherit', shell: true, env: { ...baseEnv, ...tool, TRANSFER_E2E_STEP: step },
  }).status;
}

if (steps.includes('D1')) rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
const results = [];
for (const step of known.filter((s) => steps.includes(s))) {
  console.log(`\n=== ${step} (${step.startsWith('D') ? 'desktop, Vitest' : 'Android, flutter test'}) ===`);
  const started = Date.now();
  const status = step.startsWith('D') ? desktop(step) : android(step);
  results.push([step, status === 0, ((Date.now() - started) / 1000).toFixed(1)]);
  if (status !== 0) break;
}
console.log('\n=== transfer e2e result ===');
for (const [s, ok, secs] of results) console.log(`${ok ? 'ok  ' : 'FAIL'} ${s} (${secs} s)`);
const skipped = known.filter((s) => steps.includes(s) && !results.some(([r]) => r === s));
if (skipped.length) console.log(`not run: ${skipped.join(', ')}`);
process.exit(results.every(([, ok]) => ok) && !skipped.length ? 0 : 1);
