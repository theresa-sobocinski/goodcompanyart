import test from 'node:test';
import assert from 'node:assert/strict';
import { assumptions, scenario } from '../scripts/model-performance-costs.mjs';

test('performance demand scales with visits, not one generation per visitor', () => {
  const small = scenario(100), large = scenario(1000);
  assert.ok(Math.abs(large.photosPerDay - 138) < 1e-9);
  assert.ok(Math.abs(large.billedGenerationsPerDay - 208.656) < 1e-9);
  assert.ok(Math.abs(large.monthlyAiUsd - small.monthlyAiUsd * 10) < 1e-9);
  assert.ok(large.billedGenerationsPerDay < large.visitorsPerDay);
});

test('current budget and one-slot capacity cannot serve high demand', () => {
  assert.equal(scenario(1000).dailyActualAiWithinBudget, true);
  assert.equal(scenario(1000).dailyAiPlusEntireBurstReservationsWithinBudget, false);
  assert.ok(Math.abs(scenario(1000).burstImageReservationsUsd - 41.7312) < 1e-9);
  const high = scenario(10000);
  assert.equal(high.dailyActualAiWithinBudget, false);
  assert.ok(high.generationHoursAtConcurrency1 > 24);
  assert.equal(high.requiredBurstConcurrencyAt70Percent, 80);
});

test('three initial previews are separate cost and budget sensitivity', () => {
  const one = scenario(1000), three = scenario(1000, 3);
  assert.equal(three.dailyActualAiWithinBudget, false);
  assert.ok(Math.abs(three.monthlyAiUsd - 847.1268) < 1e-9);
  assert.ok(three.monthlyRetainedGb > one.monthlyRetainedGb);
});

test('storage, egress and CDN quotas are applied to distinct costs', () => {
  const high = scenario(10000);
  assert.ok(Math.abs(high.monthlyRetainedGb - 761.328) < 1e-9);
  assert.ok(Math.abs(high.retainedGbAt180Days - high.monthlyRetainedGb * 6) < 1e-9);
  assert.equal(high.monthlySupabaseEgressGb, 900);
  assert.equal(high.infrastructure.supabaseExtraUncachedEgress, 58.5);
  assert.equal(high.infrastructure.posthogAnonymousEvents, 10);
  assert.equal(high.infrastructure.vercelFlatCdnTier, 100);
  assert.equal(scenario(1000).infrastructure.vercelFlatCdnTier, 20);
  assert.equal(scenario(100).infrastructure.vercelFlatCdnTier, 0);
});

test('total costs sum the explicit infrastructure and inference components', () => {
  for (const visits of [100, 1000, 10000]) {
    const row = scenario(visits);
    assert.equal(row.monthlyInfrastructureUsd, Object.values(row.infrastructure).reduce((n, value) => n + value, 0));
    assert.ok(Math.abs(row.monthlyTotalUsd - row.monthlyInfrastructureUsd - row.monthlyAiUsd) < 1e-9);
    assert.ok(row.monthlyAiLowUsd < row.monthlyAiUsd);
    assert.ok(row.monthlyAiHighUsd > row.monthlyAiUsd);
    assert.equal(row.monthlyVisitors, visits * assumptions.days);
  }
});