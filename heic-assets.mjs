import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { tokenizer } from 'acorn';

// libheif uses new Function inside its decoder. Isolate that exception to a
// dedicated worker response, never enable unsafe-eval on the storefront.
export async function heicAsset(worker = false) {
  const source = await readFile(path.join(process.cwd(), 'node_modules/heic2any/dist/heic2any.min.js'), 'utf8');
  const marker = 'var r=new Blob([';
  const start = source.indexOf(marker);
  if (start < 0 || !source.includes('new Worker(URL.createObjectURL(r))')) throw new Error('Unsupported HEIC decoder build.');
  if (worker) {
    const token = tokenizer(source.slice(start + marker.length), { ecmaVersion: 'latest' }).getToken();
    if (typeof token.value !== 'string') throw new Error('Unsupported HEIC decoder worker.');
    return token.value;
  }
  return source.replace('new Worker(URL.createObjectURL(r))', 'new Worker("/heic-worker.js")');
}