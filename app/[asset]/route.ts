import { dispatch } from '../../lib/server/http-adapter';
import { storefrontSource } from '../../lib/server/storefront';
export const runtime = 'nodejs';
export async function GET(request: Request) {
  if (new URL(request.url).pathname === '/storefront.js') {
    const { script } = await storefrontSource();
    return new Response(script, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' } });
  }
  return dispatch(request);
}