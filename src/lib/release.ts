/** This build's release, set by vite.config.ts, so anyone can tell which version an installed app runs. */
export const RELEASE = __APP_RELEASE__;

/** "ClinBridge 0.1.0 · ee2c005 · built 2026-11-29". Nothing secret: version, public commit, date. */
export const releaseLabel = () => `ClinBridge ${RELEASE.version} · ${RELEASE.commit} · built ${RELEASE.built}`;
