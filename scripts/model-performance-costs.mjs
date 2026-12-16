// Planning assumptions, not an invoice or a promise of current queue capacity.
// All money USD excluding tax; 30-day month; decimal MB/GB.
import assert from 'node:assert/strict';

export const assumptions = Object.freeze({
  days: 30, uploadRate: 0.12, photosPerUploader: 1.15, validPhotoRate: 0.90,
  initialPreviews: 1, additionalRequestRate: 0.25, additionalCount: 2,
  regenerationRate: 0.10, billedAttemptMultiplier: 1.05,
  generationUsd: 0.06, validationUsd: 0.0005,
  photoStoredMb: 6, artworkStoredMb: 8, orderRate: 0.015, pdfStoredMb: 8,
  retentionDays: 30, publicMbPerVisitor: 18, optimizedPublicMbPerVisitor: 2,
  supabaseEgressMbPerVisitor: 3, cdnRequestsPerVisitor: 40,
  apiRequestsPerVisitor: 17, dynamicAssetsPerVisitor: 5,
  databaseNetworkCallsPerVisitor: 260, browserEventsPerVisitor: 4,
  durableEventsPerVisitor: 0.25, emailPerOrder: 4,
  burstDailyFraction: 0.20, burstMinutes: 10, cycleSeconds: 80,
  targetUtilization: 0.70, galleryDailyBudget: 25, imageReservationUsd: 1,
});

export function scenario(visitors, initialPreviews = assumptions.initialPreviews) {
  const a = assumptions;
  const monthlyVisitors = visitors * a.days;
  const photos = visitors * a.uploadRate * a.photosPerUploader;
  const validPhotos = photos * a.validPhotoRate;
  const requestedArtworks = validPhotos * (initialPreviews + a.additionalRequestRate * a.additionalCount + a.regenerationRate);
  const billedGenerations = requestedArtworks * a.billedAttemptMultiplier;
  const dailyAi = photos * a.validationUsd + billedGenerations * a.generationUsd;
  const orders = visitors * a.orderRate;
  const storedMbPerDay = photos * a.photoStoredMb + requestedArtworks * a.artworkStoredMb + orders * a.pdfStoredMb;
  const retainedGb = storedMbPerDay * a.retentionDays / 1000;
  const egressGb = monthlyVisitors * a.supabaseEgressMbPerVisitor / 1000;
  const cdnRequests = monthlyVisitors * a.cdnRequestsPerVisitor;
  const cdnTierUsd = cdnRequests <= 1e6 ? 0 : cdnRequests <= 10e6 ? 20 : cdnRequests <= 50e6 ? 100 : 300;
  const infrastructure = {
    vercelSeat: 20, vercelFlatCdnTier: cdnTierUsd,
    supabasePlanAndCompute: visitors <= 100 ? 25 : visitors <= 1000 ? 30 : 75,
    workerHostingAllowance: visitors <= 100 ? 20 : visitors <= 1000 ? 40 : 120,
    resend: orders * a.emailPerOrder > 100 || orders * a.emailPerOrder * a.days > 3000 ? 20 : 0,
    posthogAnonymousEvents: Math.max(0, monthlyVisitors * a.browserEventsPerVisitor - 1e6) * 0.00005,
    backupAndMonitoringAllowance: visitors <= 100 ? 10 : visitors <= 1000 ? 20 : 60,
    supabaseExtraStorage: Math.max(0, retainedGb - 100) * 0.0213,
    supabaseExtraUncachedEgress: Math.max(0, egressGb - 250) * 0.09,
    vercelComputeOriginBuildAllowance: visitors <= 100 ? 10 : visitors <= 1000 ? 25 : 100,
  };
  const infraUsd = Object.values(infrastructure).reduce((n, usd) => n + usd, 0);
  const burstGenerations = billedGenerations * a.burstDailyFraction;
  const burstJobsPerMinute = burstGenerations / a.burstMinutes;
  return { visitorsPerDay: visitors, monthlyVisitors, photosPerDay: photos, requestedArtworksPerDay: requestedArtworks,
    billedGenerationsPerDay: billedGenerations, monthlyAiUsd: dailyAi * a.days,
    monthlyAiLowUsd: (photos * a.validationUsd + billedGenerations * 0.03) * a.days,
    monthlyAiHighUsd: (photos * a.validationUsd + billedGenerations * 0.20) * a.days,
    dailyAiUsd: dailyAi, dailyActualAiWithinBudget: dailyAi <= a.galleryDailyBudget,
    // Conservative burst snapshot: all burst requests outstanding simultaneously.
    // Real admission depends on arrivals, settlements, other validation reserves
    // and unresolved charges. This is NOT an arrival/settlement queue simulation.
    burstImageReservationsUsd: billedGenerations * a.burstDailyFraction * a.imageReservationUsd,
    reservationHeadroomAfterDailyAiUsd: Math.max(0, a.galleryDailyBudget - dailyAi),
    dailyAiPlusEntireBurstReservationsWithinBudget:
      dailyAi + billedGenerations * a.burstDailyFraction * a.imageReservationUsd <= a.galleryDailyBudget,
    ordersPerDay: orders, emailsPerDay: orders * a.emailPerOrder,
    monthlyRetainedGb: retainedGb, retainedGbAt180Days: storedMbPerDay * 180 / 1000,
    monthlyPublicGb: monthlyVisitors * a.publicMbPerVisitor / 1000,
    monthlyOptimizedPublicGb: monthlyVisitors * a.optimizedPublicMbPerVisitor / 1000,
    monthlySupabaseEgressGb: egressGb, monthlyCdnRequests: cdnRequests,
    monthlyFunctionRequestsEstimate: monthlyVisitors * (a.apiRequestsPerVisitor + a.dynamicAssetsPerVisitor) + 86400,
    monthlyDatabaseNetworkCalls: monthlyVisitors * a.databaseNetworkCallsPerVisitor,
    monthlyBrowserEvents: monthlyVisitors * a.browserEventsPerVisitor,
    dailyDurableEvents: visitors * a.durableEventsPerVisitor,
    infrastructure, monthlyInfrastructureUsd: infraUsd, monthlyTotalUsd: infraUsd + dailyAi * a.days,
    burstJobs: burstGenerations, burstJobsPerMinute,
    requiredBurstConcurrencyAt70Percent: Math.ceil(burstJobsPerMinute * a.cycleSeconds / 60 / a.targetUtilization),
    fullBatchDrainMinutesAtConcurrency1: burstGenerations * a.cycleSeconds / 60,
    fullBatchDrainMinutesAtConcurrency3: burstGenerations * a.cycleSeconds / 180,
    generationHoursAtConcurrency1: billedGenerations * a.cycleSeconds / 3600,
  };
}

assert.equal(scenario(1000).photosPerDay, 138);
assert.ok(Math.abs(scenario(1000).billedGenerationsPerDay - 208.656) < 1e-9);
assert.ok(Math.abs(scenario(1000).monthlyAiUsd - 377.6508) < 1e-9);
assert.equal(scenario(100).dailyActualAiWithinBudget, true);
assert.equal(scenario(10000).dailyActualAiWithinBudget, false);
assert.equal(scenario(1000, 3).dailyActualAiWithinBudget, false);
assert.equal(scenario(1000).dailyAiPlusEntireBurstReservationsWithinBudget, false);
assert.ok(scenario(10000).generationHoursAtConcurrency1 > 24);
if (process.argv[1]?.endsWith('/model-performance-costs.mjs')) {
  console.log(JSON.stringify({ assumptions }));
  for (const visitors of [100, 1000, 10000]) console.log(JSON.stringify(scenario(visitors)));
  for (const visitors of [100, 1000, 10000]) console.log(JSON.stringify({ sensitivity: 'three initial previews, all other inputs unchanged', ...scenario(visitors, 3) }));
}