import { pbkdf2, randomHex, timingSafeEqualHex } from './crypto';

export interface AuthUser {
  id: string;
  email: string;
  role: 'admin' | 'user';
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    result[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return result;
}

export async function hashPassword(password: string) {
  const iterations = 100000;
  const salt = randomHex(16);
  return { hash: await pbkdf2(password, salt, iterations), salt, iterations };
}

export async function verifyPassword(password: string, hash: string, salt: string, iterations: number) {
  const actual = await pbkdf2(password, salt, iterations);
  return timingSafeEqualHex(actual, hash);
}

export async function getSessionUser(db: D1Database, cookieHeader: string | undefined, cookieName: string): Promise<AuthUser | null> {
  const sessionId = parseCookies(cookieHeader)[cookieName];
  if (!sessionId) return null;
  const row = await db.prepare(`
    SELECT u.id, u.email, u.role
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.id = ? AND s.revoked_at IS NULL AND s.expires_at > ?
  `).bind(sessionId, new Date().toISOString()).first<{ id: string; email: string; role: 'admin' | 'user' }>();
  return row ?? null;
}

export function sessionCookie(cookieName: string, sessionId: string, secure: boolean, maxAge = 60 * 60 * 24 * 30) {
  const secureAttribute = secure ? '; Secure' : '';
  const sameSite = secure ? '; SameSite=None' : '; SameSite=Lax';
  return `${cookieName}=${encodeURIComponent(sessionId)}; Path=/; HttpOnly${secureAttribute}${sameSite}; Max-Age=${maxAge}`;
}

export function clearSessionCookie(cookieName: string) {
  return `${cookieName}=; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=0`;
}
