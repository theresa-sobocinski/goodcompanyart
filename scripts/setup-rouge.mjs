import 'dotenv/config';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { rougeTemplate, ROUGE_DESIGN_ID, ROUGE_REFERENCE_VERSION } from '../rouge-template.mjs';
import { createArtworkTemplate } from '../personalization-admin.mjs';

export async function provisionRouge({ client, referenceBytes, estimatedCost, model,
  approve = false, activate = false, publishSample = false }) {
  if (activate && !approve) throw new Error('Activation requires approval.');
  if (!Number.isFinite(estimatedCost) || estimatedCost <= 0 || estimatedCost > 1000) throw new Error('Confirm estimated generation cost.');
  if (!referenceBytes?.length || referenceBytes.length > 20 * 1024 * 1024) throw new Error('Reference must be under 20 MB.');
  const image = sharp(referenceBytes, { failOn: 'warning', limitInputPixels: 64_000_000 });
  const meta = await image.metadata();
  if (meta.format !== 'png' || !meta.width || !meta.height || (meta.pages ?? 1) !== 1) throw new Error('A single-page PNG reference is required.');
  // Retain every study and pencil mark. Extend only to the nearest exact 3:4.
  const unit = Math.ceil(Math.max(meta.width / 3, meta.height / 4));
  const dx = 3 * unit - meta.width, dy = 4 * unit - meta.height;
  const sampleBytes = await image.rotate().flatten({ background: '#FFFFFF' }).extend({
    left: Math.floor(dx / 2), right: Math.ceil(dx / 2), top: Math.floor(dy / 2), bottom: Math.ceil(dy / 2), background: '#FFFFFF',
  }).png().toBuffer();
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  const base = `templates/${ROUGE_DESIGN_ID}/${ROUGE_REFERENCE_VERSION}`;
  const referencePath = `${base}/${hash(referenceBytes)}/reference.png`, samplePath = `${base}/${hash(sampleBytes)}/sample.png`;
  const values = { referencePath, referenceHash: hash(referenceBytes), samplePath, estimatedCost, model };
  const preview = rougeTemplate(values), final = rougeTemplate({ ...values, purpose: 'final' });
  if (publishSample) await writeFile(new URL('../public/artwork/rouge-example-v1.png', import.meta.url), sampleBytes);
  if (!client) return { dryRun: true, template: preview, finalTemplate: final };
  const bucket = await client.storage.getBucket('artworks');
  if (bucket.error || bucket.data.public) throw new Error('Private artwork storage is required.');
  for (const [path, bytes] of [[referencePath, referenceBytes], [samplePath, sampleBytes]]) {
    const stored = await client.storage.from('artworks').download(path);
    if (!stored.error) {
      if (!Buffer.from(await stored.data.arrayBuffer()).equals(bytes)) throw new Error('Immutable asset mismatch.');
    } else {
      const uploaded = await client.storage.from('artworks').upload(path, bytes, { contentType: 'image/png', upsert: false });
      if (uploaded.error) throw new Error('Unable to upload immutable Rouge reference.');
    }
  }
  // High is saved but not publicly active until a separate final-approval flow exists.
  const savedFinal = await createArtworkTemplate(client, { ...final, approved: approve, active: false });
  const savedPreview = await createArtworkTemplate(client, { ...preview, approved: approve, active: activate });
  if (activate) {
    const retired = await client.from('artwork_templates').update({ active: false })
      .eq('design_id', ROUGE_DESIGN_ID).eq('active', true).neq('id', savedPreview.template.id);
    if (retired.error) throw new Error('Unable to retire previous Gesture template.');
  }
  return { ...savedPreview, finalTemplate: savedFinal.template };
}
