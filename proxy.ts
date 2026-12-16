import { NextRequest, NextResponse } from 'next/server';
import { prelaunchDecision } from './prelaunch.mjs';
import { indexingHeaders } from './seo.mjs';

export function proxy(request: NextRequest) {
  const decision = prelaunchDecision(request.nextUrl.pathname, request.method, request.headers.get('authorization'), process.env);
  if (decision?.status) return new NextResponse(decision.body, { status: decision.status, headers: decision.headers });
  const response = NextResponse.next();
  for (const [key, value] of Object.entries({ ...indexingHeaders(request.nextUrl), ...decision?.headers })) response.headers.set(key, value);
  return response;
}