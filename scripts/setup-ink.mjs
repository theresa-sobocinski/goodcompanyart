import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import sharp from 'sharp';
import { inkTemplate, INK_DESIGN_ID, INK_REFERENCE_VERSION } from '../ink-template.mjs';
import { createArtworkTemplate } from '../personalization-admin.mjs';
import { assertSupabaseEnvironment } from '../environment.mjs';

export async function provisionInk({ client, referenceBytes, estimatedCost, approve = false, activate = false }) {
  if (activate && !approve) throw new Error('Activation requires approval.');
  if (!Number.isFinite(estimatedCost) || estimatedCost <= 0 || estimatedCost > 1000) throw new Error('Confirm estimated generation cost.');
  if (!referenceBytes?.length || referenceBytes.length > 20 * 1024 * 1024) throw new Error('Reference must be under 20 MB.');
  const image = sharp(referenceBytes, { failOn: 'warning', limitInputPixels: 64_000_000 });
  const meta = await image.metadata();
  if (meta.format !== 'png' || !meta.width || !meta.height || (meta.pages ?? 1) !== 1) throw new Error('A single-page PNG reference is required.');
  // Preserve all supplied brushwork and extend the square source to portrait 3:4.
  const scale = Math.ceil(Math.max(meta.width / 3, meta.height / 4));
  const dx = 3 * scale - meta.width, dy = 4 * scale - meta.height;
  const sampleBytes = await image.rotate().flatten({ background: '#F7F7F7' }).extend({
    left: Math.floor(dx / 2), right: Math.ceil(dx / 2), top: Math.floor(dy / 2), bottom: Math.ceil(dy / 2), background: '#F7F7F7',
  }).png().toBuffer();
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  const referenceHash = hash(referenceBytes), sampleHash = hash(sampleBytes);
  const base = `templates/sketchbook-0/${INK_REFERENCE_VERSION}`;
  const referencePath = `${base}/${referenceHash}/reference.png`, samplePath = `${base}/${sampleHash}/sample.png`;
  const values = { referencePath, referenceHash, samplePath, estimatedCost };
  const preview = inkTemplate(values), final = inkTemplate({ ...values, purpose: 'final' });
  if (!client) return { dryRun: true, template: preview, finalTemplate: final, sampleWidth: 3 * scale, sampleHeight: 4 * scale };
  const bucket = await client.storage.getBucket('artworks');
  if (bucket.error || bucket.data.public) throw new Error('Private artwork storage is required.');
  for (const [path, bytes] of [[referencePath, referenceBytes], [samplePath, sampleBytes]]) {
    const stored = await client.storage.from('artworks').download(path);
    if (!stored.error) {
      if (!Buffer.from(await stored.data.arrayBuffer()).equals(bytes)) throw new Error('Immutable asset mismatch.');
    } else {
      const uploaded = await client.storage.from('artworks').upload(path, bytes, { contentType: 'image/png', upsert: false });
      if (uploaded.error) throw new Error('Unable to upload immutable Ink reference.');
    }
  }
  const savedFinal = await createArtworkTemplate(client, { ...final, approved: approve, active: false });
  const savedPreview = await createArtworkTemplate(client, { ...preview, approved: approve, active: activate });
  if (activate) {
    const retired = await client.from('artwork_templates').update({ active: false })
      .eq('design_id', INK_DESIGN_ID).eq('active', true).neq('id', savedPreview.template.id);
    if (retired.error) throw new Error('Ink is active, but the prior Sketchbook template could not be retired.');
  }
  return { ...savedPreview, finalTemplate: savedFinal.template, sampleWidth: 3 * scale, sampleHeight: 4 * scale };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = new Set(process.argv.slice(2));
  if ([...args].some(arg => !['--apply', '--approve', '--activate'].includes(arg))) throw new Error('Unknown setup option.');
  if ((args.has('--approve') || args.has('--activate')) && !args.has('--apply')) throw new Error('Approval requires --apply.');
  if (args.has('--apply')) assertSupabaseEnvironment();
  const client = args.has('--apply') ? createClient(process.env.SUPABASE_URL,
    process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } }) : null;
  const result = await provisionInk({ client, referenceBytes: await readFile(new URL('../the-ink-refernece.png', import.meta.url)),
    estimatedCost: Number(process.env.INK_ESTIMATED_COST || process.env.SKETCHBOOK_ESTIMATED_COST),
    approve: args.has('--approve'), activate: args.has('--activate') });
  console.log(JSON.stringify({ dryRun: result.dryRun ?? false, templateId: result.template?.id,
    designId: result.template?.design_id, quality: result.template?.quality, sampleWidth: result.sampleWidth,
    sampleHeight: result.sampleHeight, finalTemplateId: result.finalTemplate?.id }));
}
