// DESIGN-004 D-11 — a layout cannot see which page was asked for, so this hands the signed-out gate the path and
// query to come back to after sign-in. It decides nothing: the session gate stays in the layouts and pages.
import { NextResponse, type NextRequest } from 'next/server';
import { REQUEST_PATH_HEADER } from '@/lib/safe-next';

export function proxy(request: NextRequest): NextResponse {
  const headers = new Headers(request.headers);
  // Always set, so a value the browser sent never reaches the gate.
  headers.set(REQUEST_PATH_HEADER, request.nextUrl.pathname + request.nextUrl.search);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  // Pages only. The rest have no page gate, and Next reads a whole POST body before a route the proxy covers can
  // refuse it: the public /mcp must check its token first (DESIGN-050 D-10).
  matcher: ['/((?!api/|_next/|oauth/|\\.well-known/|(?:login|mcp|og)$|.*\\.[a-z0-9]+$).*)'],
};
