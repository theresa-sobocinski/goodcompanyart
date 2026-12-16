import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { renderTransactionalEmail, subjects } from '../emails/transactional.mjs';
import { createPreviewData, previewKinds, previewArtworkPath, previewArtworkFile, previewSupportEmail } from '../emails/preview-data.mjs';

// No dotenv, database, credentials, send routes, or arbitrary filesystem paths.
export function createEmailPreviewServer() {
  return createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    const send = (code, type, body) => {
      response.writeHead(code, { 'Content-Type': type });
      response.end(request.method === 'HEAD' ? undefined : body);
    };
    if (!['GET', 'HEAD'].includes(request.method)) {
      response.setHeader('Allow', 'GET, HEAD');
      send(405, 'text/plain; charset=utf-8', 'Preview only; sending is unavailable.');
      return;
    }
    try {
      // Exact raw paths reject query strings, encoded paths, and traversal.
      const route = request.url;
      if (route === previewArtworkPath) {
        send(200, 'image/png', await readFile(previewArtworkFile));
        return;
      }
      if (route === '/') {
        send(200, 'text/html; charset=utf-8', `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Email previews</title></head><body style="font-family:Arial,sans-serif;max-width:600px;margin:40px auto;padding:24px"><h1>The Companion Piece email previews</h1><p>Synthetic preview only. No customer data, real downloads, charges, shipping, or sending.</p><ul>${previewKinds.map(kind => `<li><a href="/${kind}">${subjects[kind]}</a> · <a href="/${kind}.txt">Plain text</a></li>`).join('')}</ul><p>Artwork is a public Boop sample, without a mat.</p></body></html>`);
        return;
      }
      const kind = previewKinds.find(value => route === `/${value}` || route === `/${value}.txt`);
      if (!kind) { send(404, 'text/plain; charset=utf-8', 'Preview not found.'); return; }
      const origin = `http://127.0.0.1:${response.socket.localPort}`;
      const rendered = await renderTransactionalEmail({ kind, data: createPreviewData(kind, { origin }), supportEmail: previewSupportEmail });
      const plain = route.endsWith('.txt');
      send(200, plain ? 'text/plain; charset=utf-8' : 'text/html; charset=utf-8', plain ? rendered.text : rendered.html);
    } catch { send(500, 'text/plain; charset=utf-8', 'Email preview unavailable.'); }
  });
}

export async function startEmailPreviewServer({ port = 4344 } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('preview_port_invalid');
  const server = createEmailPreviewServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length > 3 || (process.argv[2] && !/^\d{1,5}$/.test(process.argv[2]))) throw new Error();
    const server = await startEmailPreviewServer({ port: process.argv[2] === undefined ? 4344 : Number(process.argv[2]) });
    console.log(`Synthetic email previews: http://127.0.0.1:${server.address().port}/`);
  } catch { console.error('Could not start local email previews. Optional argument: port (default 4344).'); process.exitCode = 1; }
}