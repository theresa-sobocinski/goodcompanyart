import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import sharp from 'sharp';
import { graphiteTemplate, GRAPHITE_REFERENCE_VERSION } from '../graphite-template.mjs';
import { createArtworkTemplate } from '../personalization-admin.mjs';
import { assertSupabaseEnvironment } from '../environment.mjs';

export async function provisionGraphite({ client, referenceBytes, estimatedCost, approve = false, activate = false }) {
  if (activate && !approve) throw new Error('Activation requires explicit approval.');
  if (!Number.isFinite(estimatedCost) || estimatedCost <= 0 || estimatedCost > 1000) throw new Error('Confirm an estimated generation cost.');
  if (!referenceBytes?.length || referenceBytes.length > 20 * 1024 * 1024) throw new Error('Reference must be under 20 MB.');
  const image = sharp(referenceBytes, { failOn: 'warning', limitInputPixels: 64_000_000 });
  const meta = await image.metadata();
  if (meta.format !== 'png' || !meta.width || !meta.height || (meta.pages ?? 1) !== 1) throw new Error('A single-page PNG reference is required.');
  // Extend the illustrative sample to 3:4 without clipping or stretching the reference.
  const scale = Math.ceil(Math.max(meta.width / 3, meta.height / 4));
  const extraWidth = 3 * scale - meta.width, extraHeight = 4 * scale - meta.height;
  const sampleBytes = await image.rotate().flatten({ background: '#FFFFFF' }).extend({
    left: Math.floor(extraWidth / 2), right: Math.ceil(extraWidth / 2),
    top: Math.floor(extraHeight / 2), bottom: Math.ceil(extraHeight / 2), background: '#FFFFFF',
  }).png().toBuffer();
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  const base = `templates/sketchbook-0/${GRAPHITE_REFERENCE_VERSION}`;
  const referencePath = `${base}/${hash(referenceBytes)}/reference.png`;
  const samplePath = `${base}/${hash(sampleBytes)}/sample.png`;
  const input = graphiteTemplate({ referencePath, referenceHash: hash(referenceBytes), samplePath, estimatedCost });
  const finalInput = graphiteTemplate({ referencePath, referenceHash: hash(referenceBytes), samplePath, estimatedCost, purpose: 'final' });
  if (!client) return { dryRun: true, template: input, finalTemplate: finalInput };
  const bucket = await client.storage.getBucket('artworks');
  if (bucket.error || bucket.data.public) throw new Error('Private artworks bucket is required.');
  for (const [path, bytes] of [[referencePath, referenceBytes], [samplePath, sampleBytes]]) {
    const existing = await client.storage.from('artworks').download(path);
    if (!existing.error) {
      if (!Buffer.from(await existing.data.arrayBuffer()).equals(bytes)) throw new Error('Immutable asset mismatch.');
      continue;
    }
    const uploaded = await client.storage.from('artworks').upload(path, bytes, { contentType: 'image/png', upsert: false });
    if (uploaded.error) throw new Error('Unable to upload immutable Graphite asset.');
  }
  // Final is deliberately NOT active: public queue selection must remain Medium.
  // A separate final approval workflow is required before using this template.
  const final = await createArtworkTemplate(client, { ...finalInput, approved: approve, active: false });
  const preview = await createArtworkTemplate(client, { ...input, approved: approve, active: activate });
  return { ...preview, finalTemplate: final.template };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = new Set(process.argv.slice(2));
  if ([...args].some(arg => !['--apply', '--approve', '--activate'].includes(arg))) throw new Error('Unknown setup option.');
  if ((args.has('--approve') || args.has('--activate')) && !args.has('--apply')) throw new Error('Approval/activation requires --apply.');
  if (args.has('--apply')) assertSupabaseEnvironment();
  const client = args.has('--apply') ? createClient(process.env.SUPABASE_URL,
    process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY,
    { auth: { persistSession: false, autoRefreshToken: false } }) : null;
  const result = await provisionGraphite({ client,
    referenceBytes: await readFile(new URL('../graphite2-reference.png', import.meta.url)),
    estimatedCost: Number(process.env.GRAPHITE_ESTIMATED_COST || process.env.SKETCHBOOK_ESTIMATED_COST),
    approve: args.has('--approve'), activate: args.has('--activate'),
  });
  console.log(JSON.stringify({ dryRun: result.dryRun ?? false, templateId: result.template?.id,
    designId: result.template?.design_id, quality: result.template?.quality,
    finalTemplateId: result.finalTemplate?.id, finalQuality: result.finalTemplate?.quality,
    finalActive: result.finalTemplate?.active }));
}