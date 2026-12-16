import { appEnvironment, integrationAllowed, stripeReady } from './environment.mjs';

export function sandboxArteloEnabled(env = process.env) {
  let local = false;
  try { const url = new URL(env.APP_URL); local = url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname); } catch {}
  return local && !env.VERCEL_ENV && ['development', 'test'].includes(appEnvironment(env)) &&
    env.STRIPE_SANDBOX_TEST_MODE === 'true' && env.ARTELO_SANDBOX_AUTO_FULFILLMENT_ENABLED === 'true' &&
    /^(sk|rk)_test_\S+$/.test(env.STRIPE_SECRET_KEY || '') && stripeReady(env) &&
    env.STRIPE_ALLOW_LIVE_PAYMENTS !== 'true' && env.FULFILLMENT_MODE !== 'live' &&
    env.PRODUCTION_FULFILLMENT_ENABLED !== 'true' && env.ARTELO_MODE !== 'live' &&
    env.ARTELO_PHYSICAL_QA_APPROVED !== 'true' && !integrationAllowed('fulfillment', env);
}

export async function sandboxArtwork(dependencies, owner, item) {
  const artwork = await dependencies.ownedArtwork(owner, item.artworkId);
  const versionId = artwork.print_source?.versionId;
  if (artwork.generation_status !== 'ready' || artwork.pet_photo_id !== item.photoId || artwork.design_id !== item.productId ||
      !versionId || (item.artworkVersionId && item.artworkVersionId !== versionId)) throw new Error('sandbox_personalized_artwork_not_ready');
  const result = await dependencies.db.from('artwork_versions').select('*').eq('id', versionId).eq('artwork_id', artwork.id).single();
  const version = result.data;
  if (result.error || !version?.master_storage_path || !version.preview_storage_path || !/^[a-f0-9]{64}$/.test(version.content_hash || '') ||
      !Number.isSafeInteger(version.width_px) || !Number.isSafeInteger(version.height_px) || version.width_px <= 0 || version.height_px <= 0 || version.width_px * 4 !== version.height_px * 3 ||
      version.master_storage_path !== artwork.print_source.master || version.preview_storage_path !== artwork.preview_storage_path) {
    throw new Error('sandbox_artwork_version_invalid');
  }
  return { artworkId: artwork.id, artworkVersionId: version.id, masterStoragePath: version.master_storage_path,
    previewStoragePath: version.preview_storage_path, masterHash: version.content_hash, width: version.width_px, height: version.height_px };
}