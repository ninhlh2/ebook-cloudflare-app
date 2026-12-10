export async function consumeRateLimit(db: D1Database, key: string, limit: number, windowMs: number): Promise<{ allowed: boolean; retryAfter: number }> {
  const now = Date.now();
  const existing = await db.prepare('SELECT count, expires_at FROM rate_limits WHERE key = ?').bind(key).first<{ count: number; expires_at: string }>();
  if (!existing || Date.parse(existing.expires_at) <= now) {
    await db.prepare('INSERT INTO rate_limits (key, window_start, count, expires_at) VALUES (?, ?, 1, ?) ON CONFLICT(key) DO UPDATE SET window_start=excluded.window_start, count=1, expires_at=excluded.expires_at')
      .bind(key, new Date(now).toISOString(), new Date(now + windowMs).toISOString()).run();
    return { allowed: true, retryAfter: 0 };
  }
  if (existing.count >= limit) {
    return { allowed: false, retryAfter: Math.max(1, Math.ceil((Date.parse(existing.expires_at) - now) / 1000)) };
  }
  await db.prepare('UPDATE rate_limits SET count = count + 1 WHERE key = ?').bind(key).run();
  return { allowed: true, retryAfter: 0 };
}
