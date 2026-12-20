// HTTP helpers for the publish Worker: errors, CORS, JSON responses.

export class HttpError extends Error {
  constructor(status, code, message) {
    super(message || code);
    this.status = status;
    this.code = code;
  }
}

const SECRET_NAMES = ['PUBLISH_KEY', 'GOOGLE_CLIENT_SECRET', 'ZERNIO_API_KEY'];

function allowedOrigins(env) {
  return String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
}

export function isAllowedOrigin(origin, env) {
  return !!origin && allowedOrigins(env).includes(origin);
}

export function corsHeaders(origin, env) {
  if (!isAllowedOrigin(origin, env)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'X-Publish-Key, Content-Type, X-Filename',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin'
  };
}

export function json(status, body, origin, env) {
  return new Response(JSON.stringify(body), {
    status,
    headers: Object.assign({ 'Content-Type': 'application/json' }, corsHeaders(origin, env))
  });
}

// 200 JSON for a route handler context ({ origin, env }).
export function ok(ctx, body) {
  return json(200, body, ctx.origin, ctx.env);
}

// Removes any secret value that an upstream message might echo back.
function redact(text, env) {
  let out = String(text || '');
  for (const name of SECRET_NAMES) {
    const value = env[name];
    if (value) out = out.split(String(value)).join('[redacted]');
  }
  return out;
}

export function errorJson(err, origin, env) {
  if (err instanceof HttpError) {
    return json(err.status, { error: err.code, message: redact(err.message, env) }, origin, env);
  }
  // Unexpected failure: never expose the raw message.
  return json(500, { error: 'internal', message: 'Internal error' }, origin, env);
}
