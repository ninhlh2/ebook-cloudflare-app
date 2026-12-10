import { timingSafeEqualHex } from './crypto';

export interface KosyncUser {
  id: string;
  email: string;
  kosync_hash: string | null;
}

export async function verifyKosyncKey(db: D1Database, username: string, key: string): Promise<KosyncUser | null> {
  const user = await db.prepare('SELECT id, email, password_hash FROM users WHERE email = ?').bind(username.trim().toLowerCase()).first<{ id: string; email: string; password_hash: string }>();
  if (!user) return null;

  // KOReader sends a client-derived MD5 key. Store only the derived compatibility key,
  // never the original password or password MD5 in the regular password fields.
  const compatibleHash = key.toLowerCase();
  const record = await db.prepare('SELECT kosync_hash FROM users WHERE id = ?').bind(user.id).first<{ kosync_hash: string }>();
  if (!record?.kosync_hash || !timingSafeEqualHex(record.kosync_hash, compatibleHash)) return null;
  return { id: user.id, email: user.email, kosync_hash: record.kosync_hash };
}

export function reconcilePositions(web: { revision: number; updated_at: string }, kosync: { revision: number; updated_at: string } | null) {
  if (!kosync) return web;
  const webTime = Date.parse(web.updated_at);
  const syncTime = Date.parse(kosync.updated_at);
  if (webTime === syncTime) return web.revision >= kosync.revision ? web : kosync;
  return webTime >= syncTime ? web : kosync;
}
