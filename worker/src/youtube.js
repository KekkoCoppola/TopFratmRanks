// YouTube: one-time OAuth connection (refresh token kept in KV, never sent to the
// browser) and short-lived access tokens for browser-side uploads.
import { HttpError, ok } from './http.js';

export const SCOPES = 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly';
export const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const CHANNELS_URL = 'https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true';
export const KV_YT_REFRESH = 'yt_refresh_token';
const STATE_PREFIX = 'oauth_state:';

export function buildAuthUrl(env, redirectUri, state) {
  const u = new URL(AUTH_URL);
  u.searchParams.set('client_id', env.GOOGLE_CLIENT_ID || '');
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', SCOPES);
  u.searchParams.set('access_type', 'offline');
  u.searchParams.set('prompt', 'consent');
  u.searchParams.set('include_granted_scopes', 'true');
  u.searchParams.set('state', state);
  return u.toString();
}

async function tokenRequest(params, deps) {
  const r = await deps.fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString()
  });
  const body = await r.json().catch(() => ({}));
  return { ok: r.ok, body };
}

export async function exchangeCode(code, env, redirectUri, deps) {
  const { ok: good, body } = await tokenRequest({
    code,
    client_id: env.GOOGLE_CLIENT_ID || '',
    client_secret: env.GOOGLE_CLIENT_SECRET || '',
    redirect_uri: redirectUri,
    grant_type: 'authorization_code'
  }, deps);
  if (!good || !body.refresh_token) {
    throw new HttpError(502, 'youtube_auth_failed', body.error_description || body.error || 'no refresh token');
  }
  return body.refresh_token;
}

export async function getAccessToken(env, deps) {
  const refresh = await env.TRV_KV.get(KV_YT_REFRESH);
  if (!refresh) throw new HttpError(409, 'youtube_not_connected');
  const { ok: good, body } = await tokenRequest({
    client_id: env.GOOGLE_CLIENT_ID || '',
    client_secret: env.GOOGLE_CLIENT_SECRET || '',
    refresh_token: refresh,
    grant_type: 'refresh_token'
  }, deps);
  if (!good) {
    if (body.error === 'invalid_grant') {
      await env.TRV_KV.delete(KV_YT_REFRESH);
      throw new HttpError(409, 'youtube_reauth');
    }
    throw new HttpError(502, 'youtube_auth_failed', body.error_description || body.error || 'token refresh failed');
  }
  return { accessToken: body.access_token, expiresIn: body.expires_in };
}

export async function channelTitle(accessToken, deps) {
  const r = await deps.fetch(CHANNELS_URL, { headers: { Authorization: 'Bearer ' + accessToken } });
  if (!r.ok) return null;
  const j = await r.json().catch(() => ({}));
  return (j.items && j.items[0] && j.items[0].snippet && j.items[0].snippet.title) || null;
}

// Status for /status: connected + channel name; a revoked token reads as not connected.
export async function youtubeStatus(env, deps) {
  if (!(await env.TRV_KV.get(KV_YT_REFRESH))) return { connected: false, channelTitle: null };
  try {
    const { accessToken } = await getAccessToken(env, deps);
    return { connected: true, channelTitle: await channelTitle(accessToken, deps) };
  } catch (e) {
    return { connected: e.code !== 'youtube_reauth', channelTitle: null };
  }
}

function randomHex(bytes) {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

function page(status, title, text) {
  const html = '<!DOCTYPE html><html lang="it"><head><meta charset="utf-8"><title>' + title +
    '</title></head><body style="font:16px/1.5 system-ui,sans-serif;max-width:560px;margin:48px auto;padding:0 16px">' +
    '<h1 style="font-size:20px">' + title + '</h1><p>' + text + '</p></body></html>';
  return new Response(html, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

function redirectUri(ctx) {
  return ctx.url.origin + '/youtube/callback';
}

async function connect(ctx) {
  const state = randomHex(32);
  await ctx.env.TRV_KV.put(STATE_PREFIX + state, '1', { expirationTtl: 600 });
  return ok(ctx, { authUrl: buildAuthUrl(ctx.env, redirectUri(ctx), state) });
}

async function callback(ctx) {
  const { env, url, deps } = ctx;
  const state = url.searchParams.get('state') || '';
  const code = url.searchParams.get('code') || '';
  if (!state || !(await env.TRV_KV.get(STATE_PREFIX + state))) {
    return page(400, 'Collegamento non riuscito', 'Link scaduto o non valido. Riprova da TopFratmRanks con "Collega YouTube".');
  }
  await env.TRV_KV.delete(STATE_PREFIX + state);
  if (!code) {
    return page(400, 'Collegamento annullato', 'Google non ha concesso l\'accesso. Riprova da TopFratmRanks.');
  }
  try {
    const refresh = await exchangeCode(code, env, redirectUri(ctx), deps);
    await env.TRV_KV.put(KV_YT_REFRESH, refresh);
  } catch (e) {
    return page(502, 'Collegamento non riuscito', 'Google ha rifiutato il collegamento. Riprova da TopFratmRanks.');
  }
  return page(200, 'YouTube collegato', 'Puoi chiudere questa pagina e tornare a TopFratmRanks.');
}

async function token(ctx) {
  return ok(ctx, await getAccessToken(ctx.env, ctx.deps));
}

export const youtubeRoutes = [
  { method: 'POST', path: '/youtube/connect', needsKey: true, handler: connect },
  { method: 'GET', path: '/youtube/callback', needsKey: false, handler: callback },
  { method: 'POST', path: '/youtube/token', needsKey: true, handler: token }
];
