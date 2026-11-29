import { describe, expect, it } from 'vitest';
import { assertCloudAllowed, CloudBlockedError, cloudDecision } from './cloud';

describe('cloud guard', () => {
  it('blocks every cloud purpose during System down, in both datasets', () => {
    for (const dataset of ['practice', 'live'] as const)
      for (const purpose of ['second_look', 'worklist', 'compare'] as const)
        expect(() => assertCloudAllowed({ dataset, phase: 'down', purpose })).toThrow(CloudBlockedError);
  });
  it('allows recovery help only after the network is cleared', () => {
    expect(cloudDecision({ dataset: 'live', phase: 'ready', purpose: 'second_look' }).allowed).toBe(false);
    expect(cloudDecision({ dataset: 'live', phase: 'online', purpose: 'second_look' }).allowed).toBe(true);
  });
  it('allows compare only on Practice data', () => {
    expect(cloudDecision({ dataset: 'live', phase: 'ready', purpose: 'compare' }).allowed).toBe(false);
    expect(cloudDecision({ dataset: 'practice', phase: 'ready', purpose: 'compare' }).allowed).toBe(true);
  });
  it('a public website build never sends Real records to the cloud, also after the network is cleared', () => {
    const publicSite = { practiceOnly: true };
    for (const purpose of ['second_look', 'worklist', 'compare'] as const)
      for (const phase of ['ready', 'online'] as const) {
        const d = cloudDecision({ dataset: 'live', phase, purpose }, publicSite);
        expect(d).toEqual({ allowed: false, reason: 'Cloud AI is off for Real records in this public prototype. Use Practice for AI demonstrations.' });
      }
    expect(cloudDecision({ dataset: 'practice', phase: 'online', purpose: 'second_look' }, publicSite).allowed).toBe(true);
    expect(cloudDecision({ dataset: 'practice', phase: 'down', purpose: 'compare' }, publicSite).allowed).toBe(false); // System down still first
    expect(() => assertCloudAllowed({ dataset: 'live', phase: 'online', purpose: 'second_look' })).not.toThrow(); // a local build keeps the original rule
  });
});
