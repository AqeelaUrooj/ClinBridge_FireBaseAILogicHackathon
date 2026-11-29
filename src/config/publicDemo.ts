/**
 * Build editions, fixed by Vite at build time (`import.meta.env.MODE`). None of them is a security boundary: the source
 * is public and anyone can build the full app. See docs/PRACTICE_PARITY.md and docs/REAL_RECORDS_PROTOTYPE.md.
 *
 * - PUBLIC_DEMO (`npm run build:judge`, dist-judge): the restricted fallback. Practice and its fictional patients
 *   only; the first-time setup of Real records is not even in that build.
 * - PUBLIC_RELEASE (`npm run build:release`, dist-release): the unified ClinBridge on the public website. The same app
 *   as a local build (Practice and the Real records prototype setup), with the public-website safeguards below.
 * - HOSTED: either of the two. Install-first guidance in a browser tab, the public-demo warnings in Practice, and cloud
 *   AI only for Practice data (src/lib/cloud.ts): a Real records prototype on a public website never sends anything to
 *   a cloud model.
 */
export const PUBLIC_DEMO = import.meta.env.MODE === 'judge';
export const PUBLIC_RELEASE = import.meta.env.MODE === 'release';
export const HOSTED = PUBLIC_DEMO || PUBLIC_RELEASE;
