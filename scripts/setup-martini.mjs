import 'dotenv/config';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import sharp from 'sharp';
import { martiniTemplate, MARTINI_DESIGN_ID, MARTINI_REFERENCE_VERSION } from '../martini-template.mjs';
import { createArtworkTemplate } from '../personalization-admin.mjs';
import { assertSupabaseEnvironment } from '../environment.mjs';

export async function provisionMartini({ client, referenceBytes, estimatedCost, model,
  approve = false, activate = false, publishSample = false }) {
  if (activate && !approve) throw new Error('Activation requires approval.');
  if (!Number.isFinite(estimatedCost) || estimatedCost <= 0 || estimatedCost > 1000) throw new Error('Confirm estimated generation cost.');
  if (!referenceBytes?.length || referenceBytes.length > 20 * 1024 * 1024) throw new Error('Reference must be under 20 MB.');
  const image = sharp(referenceBytes, { failOn: 'warning', limitInputPixels: 64_000_000 });
  const meta = await image.metadata();
  if (meta.format !== 'png' || !meta.width || !meta.height || (meta.pages ?? 1) !== 1) throw new Error('A single-page PNG reference is required.');
  // The generation reference remains byte-for-byte identical to the supplied art.
  const oriented = await image.rotate().png().toBuffer();
  const dimensions = await sharp(oriented).metadata();
  const unit = Math.ceil(Math.max(dimensions.width / 3, dimensions.height / 4));
  const dx = 3 * unit - dimensions.width, dy = 4 * unit - dimensions.height;
  // Pad to exact 3:4 without cropping, flattening, or recoloring the reference.
  const sampleBytes = await sharp(oriented).extend({
    left: Math.floor(dx / 2), right: Math.ceil(dx / 2), top: Math.floor(dy / 2), bottom: Math.ceil(dy / 2), background: '#FAF9F5',
  }).png().toBuffer();
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  const base = `templates/${MARTINI_DESIGN_ID}/${MARTINI_REFERENCE_VERSION}`;
  const referencePath = `${base}/${hash(referenceBytes)}/reference.png`, samplePath = `${base}/${hash(sampleBytes)}/sample.png`;
  const input = { referencePath, referenceHash: hash(referenceBytes), samplePath, estimatedCost, model };
  const preview = martiniTemplate(input), final = martiniTemplate({ ...input, purpose: 'final' });
  if (publishSample) {
    await mkdir(new URL('../public/artwork/', import.meta.url), { recursive: true });
    await writeFile(new URL('../public/artwork/martini-example-v1.png', import.meta.url), sampleBytes);
  }
  if (!client) return { dryRun: true, template: preview, finalTemplate: final };
  const bucket = await client.storage.getBucket('artworks');
  if (bucket.error || bucket.data.public) throw new Error('Private artwork storage required.');
  for (const [path, bytes] of [[referencePath, referenceBytes], [samplePath, sampleBytes]]) {
    const stored = await client.storage.from('artworks').download(path);
    if (!stored.error) {
      if (!Buffer.from(await stored.data.arrayBuffer()).equals(bytes)) throw new Error('Immutable asset mismatch.');
    } else {
      const upload = await client.storage.from('artworks').upload(path, bytes, { contentType: 'image/png', upsert: false });
      if (upload.error) throw new Error('Unable to upload immutable Martini reference.');
    }
  }
  // High is saved but not selected as a preview or substituted into paid orders.
  const savedFinal = await createArtworkTemplate(client, { ...final, approved: approve, active: false });
  const savedPreview = await createArtworkTemplate(client, { ...preview, approved: approve, active: activate });
  if (activate) {
    const retired = await client.from('artwork_templates').update({ active: false })
      .eq('design_id', MARTINI_DESIGN_ID).eq('active', true).neq('id', savedPreview.template.id);
    if (retired.error) throw new Error('Unable to retire previous Oil portrait template.');
  }
  return { ...savedPreview, finalTemplate: savedFinal.template };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = new Set(process.argv.slice(2));
  if ([...args].some(arg => !['--apply', '--approve', '--activate', '--publish-sample'].includes(arg))) throw new Error('Unknown option.');
  if ((args.has('--approve') || args.has('--activate')) && !args.has('--apply')) throw new Error('Approval requires --apply.');
  if (args.has('--apply')) assertSupabaseEnvironment();
  const client = args.has('--apply') ? createClient(process.env.SUPABASE_URL,
    process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } }) : null;
  const result = await provisionMartini({ client, referenceBytes: await readFile(new URL('../Martini-reference.png', import.meta.url)),
    estimatedCost: Number(process.env.MARTINI_ESTIMATED_COST || process.env.SKETCHBOOK_ESTIMATED_COST),
    approve: args.has('--approve'), activate: args.has('--activate'), publishSample: args.has('--publish-sample') });
  console.log(JSON.stringify({ dryRun: result.dryRun ?? false, previewId: result.template?.id, finalId: result.finalTemplate?.id }));
}