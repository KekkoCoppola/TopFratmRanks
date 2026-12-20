// TikTok publishing through Zernio (API v1, supported until 2027-03-07: every Zernio
// call lives in this file so the move to v2 stays local).
import { HttpError, ok } from './http.js';

export const ZERNIO_BASE = 'https://zernio.com/api/v1';
const VIDEO_TYPES = ['video/mp4', 'video/webm'];

function requireConfig(env) {
  if (!env.ZERNIO_API_KEY || !env.ZERNIO_TIKTOK_ACCOUNT_ID) throw new HttpError(409, 'tiktok_not_configured');
}

async function zernio(env, deps, method, path, body) {
  const init = { method, headers: { Authorization: 'Bearer ' + env.ZERNIO_API_KEY } };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const r = await deps.fetch(ZERNIO_BASE + path, init);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new HttpError(502, 'upstream_error', j.error || j.message || ('Zernio HTTP ' + r.status));
  return j;
}

export async function presign(env, input, deps) {
  requireConfig(env);
  const filename = String(input.filename || '');
  const contentType = String(input.contentType || '');
  const size = Number(input.size);
  if (!filename || VIDEO_TYPES.indexOf(contentType) < 0 || !(size > 0)) {
    throw new HttpError(400, 'bad_request', 'filename, contentType (video/mp4 or video/webm) and size are required');
  }
  const j = await zernio(env, deps, 'POST', '/media/presign', { filename, contentType, size });
  return { uploadUrl: j.uploadUrl, publicUrl: j.publicUrl };
}

export function buildPostBody(env, input) {
  return {
    content: String(input.caption || ''),
    mediaItems: [{ url: input.mediaUrl, type: 'video' }],
    platforms: [{ platform: 'tiktok', accountId: env.ZERNIO_TIKTOK_ACCOUNT_ID }],
    publishNow: true,
    tiktokSettings: {
      privacy_level: 'PUBLIC_TO_EVERYONE',
      allow_comment: input.allowComment !== false,
      allow_duet: input.allowDuet !== false,
      allow_stitch: input.allowStitch !== false,
      content_preview_confirmed: true,
      express_consent_given: true,
      commercialContentType: 'none',
      draft: input.draft === true
    }
  };
}

function tiktokEntry(post) {
  return ((post && post.platforms) || []).find((p) => p.platform === 'tiktok') || {};
}

export async function createPost(env, input, deps) {
  requireConfig(env);
  if (!/^https:\/\//.test(String(input.mediaUrl || ''))) throw new HttpError(400, 'bad_request', 'mediaUrl must be https');
  const j = await zernio(env, deps, 'POST', '/posts', buildPostBody(env, input));
  const post = j.post || j;
  const entry = tiktokEntry(post);
  if (entry.status === 'failed') throw new HttpError(502, 'upstream_error', entry.errorMessage || 'TikTok rejected the post');
  return { postId: post._id, status: entry.status || post.status || 'pending', url: entry.platformPostUrl || null };
}

export async function getPost(env, id, deps) {
  requireConfig(env);
  const j = await zernio(env, deps, 'GET', '/posts/' + encodeURIComponent(id));
  const entry = tiktokEntry(j.post || j);
  return { status: entry.status || 'pending', url: entry.platformPostUrl || null, error: entry.errorMessage || null };
}

export async function tiktokUsername(env, deps) {
  if (!env.ZERNIO_API_KEY || !env.ZERNIO_TIKTOK_ACCOUNT_ID) return null;
  try {
    const j = await zernio(env, deps, 'GET', '/accounts');
    const a = (j.accounts || []).find((x) => x._id === env.ZERNIO_TIKTOK_ACCOUNT_ID);
    return a ? (a.username || a.displayName || null) : null;
  } catch (e) {
    return null;
  }
}

async function readJson(ctx) {
  try { return await ctx.request.json(); } catch (e) { throw new HttpError(400, 'bad_request', 'invalid JSON body'); }
}

export const tiktokRoutes = [
  { method: 'POST', path: '/tiktok/presign', needsKey: true,
    handler: async (ctx) => ok(ctx, await presign(ctx.env, await readJson(ctx), ctx.deps)) },
  { method: 'POST', path: '/tiktok/posts', needsKey: true,
    handler: async (ctx) => ok(ctx, await createPost(ctx.env, await readJson(ctx), ctx.deps)) },
  { method: 'GET', pattern: /^\/tiktok\/posts\/(?<id>[A-Za-z0-9_-]+)$/, needsKey: true,
    handler: async (ctx) => ok(ctx, await getPost(ctx.env, ctx.params.id, ctx.deps)) }
];
