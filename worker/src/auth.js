// Publish key check: trims both sides, hashes them, compares in constant time.
const encoder = new TextEncoder();

async function sha256(text) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
}

export async function checkKey(provided, expected) {
  const p = String(provided || '').trim();
  const e = String(expected || '').trim();
  if (!p || !e) return false;
  const [a, b] = await Promise.all([sha256(p), sha256(e)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
