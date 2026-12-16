import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import sharp from 'sharp';
import { sketchbookTemplate } from '../sketchbook-template.mjs';
import { createArtworkTemplate } from '../personalization-admin.mjs';
import { assertSupabaseEnvironment } from '../environment.mjs';

// No hosted mutations without --apply. Approval is a separate explicit decision.
export async function provisionSketchbook({ client, referenceBytes, sampleBytes, designId = 'sketchbook-1',
  referenceVersion = 'study-v1', promptVersion, estimatedCost, approve = false, activate = false }) {
  if (!/^[a-z0-9-]+$/.test(designId) || !/^[a-zA-Z0-9._-]+$/.test(referenceVersion)) throw new Error('Invalid design/reference version.');
  if (activate && !approve) throw new Error('Activation requires explicit approval.');
  if (!Number.isFinite(estimatedCost) || estimatedCost <= 0 || estimatedCost > 1000) throw new Error('Confirm an estimated generation cost before provisioning.');
  for (const bytes of [referenceBytes, sampleBytes]) {
    if (!bytes?.length || bytes.length > 20 * 1024 * 1024) throw new Error('Artwork assets must be under 20 MB.');
    const image = sharp(bytes, { failOn: 'warning', limitInputPixels: 64_000_000 });
    const metadata = await image.metadata();
    if (metadata.format !== 'png' || (metadata.pages ?? 1) !== 1) throw new Error('Provide single-page PNG artwork-only assets.');
    await image.resize(1, 1).toBuffer();
  }
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  const base = `templates/${designId}/${referenceVersion}`;
  const referencePath = `${base}/${hash(referenceBytes)}/reference.png`;
  const samplePath = `${base}/${hash(sampleBytes)}/sample.png`;
  const input = sketchbookTemplate({ designId, referencePath, referenceHash: hash(referenceBytes), referenceVersion,
    samplePath, estimatedCost, promptVersion });
  if (!client) return { dryRun: true, template: input };
  const bucket = await client.storage.getBucket('artworks');
  if (bucket.error || bucket.data.public) throw new Error('Private artworks bucket is required.');
  for (const [path, bytes] of [[referencePath, referenceBytes], [samplePath, sampleBytes]]) {
    const existing = await client.storage.from('artworks').download(path);
    if (!existing.error) {
      if (!Buffer.from(await existing.data.arrayBuffer()).equals(bytes)) throw new Error('Immutable asset mismatch.');
      continue;
    }
    const uploaded = await client.storage.from('artworks').upload(path, bytes, { contentType: 'image/png', upsert: false });
    if (uploaded.error) throw new Error('Unable to upload immutable artwork asset.');
  }
  return createArtworkTemplate(client, { ...input, approved: approve, active: activate });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = new Set(process.argv.slice(2));
  if ([...args].some(arg => !['--apply', '--approve', '--activate'].includes(arg))) throw new Error('Unknown setup option.');
  if ((args.has('--approve') || args.has('--activate')) && !args.has('--apply')) throw new Error('Approval/activation requires --apply.');
  if (args.has('--apply')) assertSupabaseEnvironment();
  const client = args.has('--apply') ? createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY,
    { auth: { persistSession: false, autoRefreshToken: false } }) : null;
  const result = await provisionSketchbook({ client,
    referenceBytes: await readFile(process.env.SKETCHBOOK_REFERENCE_FILE || new URL('../public/artwork/study-reference.png', import.meta.url)),
    sampleBytes: await readFile(process.env.SKETCHBOOK_SAMPLE_FILE || new URL('../public/artwork/study-sample.png', import.meta.url)),
    designId: process.env.SKETCHBOOK_DESIGN_ID || 'sketchbook-1',
    referenceVersion: process.env.SKETCHBOOK_REFERENCE_VERSION || 'study-v1',
    promptVersion: process.env.SKETCHBOOK_PROMPT_VERSION,
    estimatedCost: Number(process.env.SKETCHBOOK_ESTIMATED_COST),
    approve: args.has('--approve'), activate: args.has('--activate'),
  });
  console.log(JSON.stringify(result, null, 2));
}