import type { Dataset } from '../db/db';
import type { Phase } from './phase';
import { HOSTED } from '../config/publicDemo';

/**
 * Service-layer guard for every cloud call (Worst-case C2). Hiding buttons is not enough:
 * any code path that would send data off the laptop must call assertCloudAllowed first.
 */
export type CloudPurpose = 'second_look' | 'worklist' | 'compare';

export class CloudBlockedError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'CloudBlockedError';
  }
}

/**
 * `practiceOnly` (on in every public website build, src/config/publicDemo.ts): the Real records prototype on a public
 * website never sends a photo or a value to a cloud model, also after the network is cleared. Local builds keep the
 * original rule (cloud second look only after an admin clears the network).
 */
export function cloudDecision(ctx: { dataset: Dataset; phase: Phase; purpose: CloudPurpose }, opts: { practiceOnly: boolean } = { practiceOnly: HOSTED }): { allowed: boolean; reason: string } {
  if (ctx.phase === 'down') return { allowed: false, reason: 'System down: cloud is blocked until an admin clears the network.' };
  if (opts.practiceOnly && ctx.dataset !== 'practice') return { allowed: false, reason: 'Cloud AI is off for Real records in this public prototype. Use Practice for AI demonstrations.' };
  if (ctx.purpose === 'compare') {
    return ctx.dataset === 'practice'
      ? { allowed: true, reason: 'Practice data only.' }
      : { allowed: false, reason: 'Compare runs on Practice data only.' };
  }
  if (ctx.phase !== 'online') return { allowed: false, reason: 'Cloud help opens only after the network is cleared.' };
  return { allowed: true, reason: 'Network cleared by an admin.' };
}

export function assertCloudAllowed(ctx: { dataset: Dataset; phase: Phase; purpose: CloudPurpose }): void {
  const d = cloudDecision(ctx);
  if (!d.allowed) throw new CloudBlockedError(d.reason);
}
