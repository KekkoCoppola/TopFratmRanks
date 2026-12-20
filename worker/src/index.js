// TopFratmRanks publish Worker: keeps the secrets, talks to Google and Zernio.
// Every route except the OAuth callback needs the X-Publish-Key header.
import { HttpError, ok, errorJson, corsHeaders, isAllowedOrigin } from './http.js';
import { checkKey } from './auth.js';
import { youtubeRoutes, youtubeStatus } from './youtube.js';
import { tiktokRoutes, tiktokUsername } from './zernio.js';

async function status(ctx) {
  const { env, deps } = ctx;
  const [youtube, username] = await Promise.all([youtubeStatus(env, deps), tiktokUsername(env, deps)]);
  return ok(ctx, {
    youtube,
    tiktok: { configured: !!(env.ZERNIO_API_KEY && env.ZERNIO_TIKTOK_ACCOUNT_ID), username }
  });
}

// { method, path | pattern (RegExp with named groups), needsKey, handler(ctx) -> Response }
export const routes = [
  { method: 'GET', path: '/status', needsKey: true, handler: status }
].concat(youtubeRoutes, tiktokRoutes);

function matchRoute(route, method, pathname) {
  if (route.method !== method) return null;
  if (route.path) return route.path === pathname ? {} : null;
  const m = route.pattern.exec(pathname);
  return m ? (m.groups || {}) : null;
}

export async function handle(request, env, deps) {
  const origin = request.headers.get('Origin');
  try {
    if (origin && !isAllowedOrigin(origin, env)) throw new HttpError(403, 'origin_not_allowed');
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(origin, env) });
    }
    const url = new URL(request.url);
    for (const route of routes) {
      const params = matchRoute(route, request.method, url.pathname);
      if (!params) continue;
      if (route.needsKey && !(await checkKey(request.headers.get('X-Publish-Key'), env.PUBLISH_KEY))) {
        throw new HttpError(401, 'bad_key');
      }
      return await route.handler({ request, env, deps, url, params, origin });
    }
    throw new HttpError(404, 'not_found');
  } catch (err) {
    return errorJson(err, origin, env);
  }
}

export default {
  fetch: (request, env) => handle(request, env, { fetch: (...a) => fetch(...a) })
};
