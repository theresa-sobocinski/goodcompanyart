// Explicitly publish only the owner-approved drawing, never its source photo.
import { config } from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import { writeFile } from 'node:fs/promises';
import sharp from 'sharp';

config({ path: '.env.local', quiet: true });
config({ quiet: true });
const id = '615e52b7-d529-47b1-af05-8b83cb83d4fb';
const db = createClient(process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } });
const { data, error } = await db.from('artworks')
  .select('design_id,generation_status,preview_storage_path').eq('id', id).single();
if (error || data?.design_id !== 'sketchbook-1' || data?.generation_status !== 'ready' || !data.preview_storage_path) {
  throw new Error('Approved saved Study drawing is unavailable.');
}
const downloaded = await db.storage.from('artworks').download(data.preview_storage_path);
if (downloaded.error) throw new Error('Unable to download approved drawing.');
const bytes = Buffer.from(await downloaded.data.arrayBuffer());
const image = sharp(bytes, { limitInputPixels: 64_000_000 });
const metadata = await image.metadata();
if (metadata.width * 4 !== metadata.height * 3) throw new Error('Expected the saved 3:4 drawing.');
// Re-encode without metadata. No crops, retouching, generation, or private URLs.
await writeFile(new URL('../public/artwork/study-pug-example.webp', import.meta.url),
  await image.webp({ quality: 95 }).toBuffer());
console.log(`Published approved Study drawing (${metadata.width} × ${metadata.height}); source photo remains private.`);