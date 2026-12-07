import 'server-only';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { serveRequest } from '../../server.mjs';

// Streaming preserves the existing body limits and raw Stripe signature bytes.
export async function dispatch(request: Request): Promise<Response> {
  const stream = request.body ? Readable.fromWeb(request.body as Parameters<typeof Readable.fromWeb>[0]) : Readable.from([]);
  const nodeRequest = Object.assign(stream, {
    method: request.method, url: request.url,
    headers: Object.fromEntries(request.headers.entries()),
    // A shared fallback is conservative. Do not trust client-selected IP headers.
    socket: { remoteAddress: 'next-platform' },
  }) as unknown as IncomingMessage;
  const headers = new Headers();
  let status = 200;
  let result: BodyInit | null = null;
  const response = {
    setHeader(name: string, value: string | number | readonly string[]) {
      headers.delete(name);
      for (const entry of Array.isArray(value) ? value : [value]) headers.append(name, String(entry));
    },
    writeHead(code: number, values: Record<string, string>) {
      status = code;
      for (const [key, value] of Object.entries(values)) headers.set(key, value);
    },
    end(body?: string | Buffer) { result = typeof body === 'string' ? body : body ? new Uint8Array(body) : null; },
  };
  await serveRequest(nodeRequest, response as unknown as ServerResponse);
  return new Response(result, { status, headers });
}