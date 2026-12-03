import { NextResponse, type NextRequest } from "next/server";

/**
 * Forwards the request path to server components so the app layout can enforce the
 * route permission map (authorization itself always happens on the server, per request).
 * Also sets baseline security headers.
 */
export function proxy(request: NextRequest) {
  const headers = new Headers(request.headers);
  headers.set("x-pathname", request.nextUrl.pathname);
  const res = NextResponse.next({ request: { headers } });
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  res.headers.set("X-Frame-Options", "SAMEORIGIN");
  res.headers.set("Permissions-Policy", "camera=(self), microphone=(self), geolocation=(self)");
  return res;
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico|brand/|chat-widget.js).*)"] };
