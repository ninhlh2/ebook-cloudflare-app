import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { clearSessionCookie, getSessionUser, hashPassword, sessionCookie, verifyPassword } from './auth';
import { md5Hex, randomHex } from './crypto';
import { verifyKosyncKey } from './sync';
import { extractEpubCover, extractEpubMetadata, validateEpub } from './epub';
import { consumeRateLimit } from './ratelimit';

interface Bindings {
  DB: D1Database;
  BOOKS: R2Bucket;
  APP_ORIGIN: string;
  COOKIE_NAME: string;
}

const app = new Hono<{ Bindings: Bindings }>();

function clientKey(headers: Headers, prefix: string): string {
  const ip = headers.get('CF-Connecting-IP') || headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'local';
  return `${prefix}:${ip}`;
}

app.use('*', async (c, next) => {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(c.req.method)) {
    const cookie = c.req.header('Cookie');
    if (c.req.path.startsWith('/api/v1/') && cookie) {
      const origin = c.req.header('Origin');
      if (origin && origin !== c.env.APP_ORIGIN) return c.json({ error: 'CSRF origin rejected' }, 403);
    }
  }
  await next();
});

app.use('*', cors({
  origin: (origin, c) => origin === c.env.APP_ORIGIN ? origin : '',
  credentials: true,
  allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization', 'x-auth-user', 'x-auth-key'],
}));

app.get('/healthcheck', (c) => c.json({ state: 'OK' }));
app.get('/api/v1/health', (c) => c.json({ status: 'ok' }));
app.get('/api/v1/dictionary/:word', async (c) => c.json({ error: 'Dictionary provider not configured' }, 501));

app.post('/api/v1/auth/register', async (c) => {
  const limit = await consumeRateLimit(c.env.DB, clientKey(c.req.raw.headers, 'register'), 5, 15 * 60 * 1000);
  if (!limit.allowed) return c.json({ error: 'Too many attempts' }, 429);
  const body = await c.req.json<{ email?: string; password?: string }>();
  const email = body.email?.trim().toLowerCase();
  const password = body.password ?? '';
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 12) {
    return c.json({ error: 'Invalid email or password' }, 400);
  }
  const existing = await c.env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
  if (existing) return c.json({ error: 'Email already registered' }, 409);
  const credential = await hashPassword(password);
  const userId = crypto.randomUUID();
  const now = new Date().toISOString();
  await c.env.DB.prepare(`INSERT INTO users (id, email, password_hash, password_salt, password_iterations, kosync_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(userId, email, credential.hash, credential.salt, credential.iterations, md5Hex(password), now, now).run();
  const sessionId = randomHex(32);
  await c.env.DB.prepare('INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)').bind(sessionId, userId, new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(), now).run();
  c.header('Set-Cookie', sessionCookie(c.env.COOKIE_NAME, sessionId, c.req.url.startsWith('https:')));
  return c.json({ id: userId, email, role: 'user' }, 201);
});

app.post('/api/v1/auth/login', async (c) => {
  const limit = await consumeRateLimit(c.env.DB, clientKey(c.req.raw.headers, 'login'), 10, 15 * 60 * 1000);
  if (!limit.allowed) return c.json({ error: 'Too many attempts' }, 429);
  const body = await c.req.json<{ email?: string; password?: string }>();
  const email = body.email?.trim().toLowerCase();
  const password = body.password ?? '';
  if (!email || !password) return c.json({ error: 'Invalid credentials' }, 400);
  const user = await c.env.DB.prepare('SELECT id, email, role, password_hash, password_salt, password_iterations FROM users WHERE email = ?').bind(email).first<{ id: string; email: string; role: 'admin' | 'user'; password_hash: string; password_salt: string; password_iterations: number }>();
  if (!user || !(await verifyPassword(password, user.password_hash, user.password_salt, user.password_iterations))) {
    return c.json({ error: 'Invalid credentials' }, 401);
  }
  const sessionId = randomHex(32);
  const now = new Date().toISOString();
  await c.env.DB.prepare('INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)').bind(sessionId, user.id, new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(), now).run();
  c.header('Set-Cookie', sessionCookie(c.env.COOKIE_NAME, sessionId, c.req.url.startsWith('https:')));
  return c.json({ id: user.id, email: user.email, role: user.role });
});

app.put('/api/v1/auth/password', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.header('Cookie'), c.env.COOKIE_NAME);
  if (!user) return c.json({ error: 'Unauthorized' }, 401);
  const body = await c.req.json<{ currentPassword?: string; newPassword?: string }>();
  if (!body.currentPassword || !body.newPassword || body.newPassword.length < 12) return c.json({ error: 'Invalid password' }, 400);
  const row = await c.env.DB.prepare('SELECT password_hash, password_salt, password_iterations FROM users WHERE id = ?').bind(user.id).first<{ password_hash: string; password_salt: string; password_iterations: number }>();
  if (!row || !(await verifyPassword(body.currentPassword, row.password_hash, row.password_salt, row.password_iterations))) return c.json({ error: 'Invalid current password' }, 401);
  const credential = await hashPassword(body.newPassword);
  await c.env.DB.prepare('UPDATE users SET password_hash = ?, password_salt = ?, password_iterations = ?, kosync_hash = ?, updated_at = ? WHERE id = ?').bind(credential.hash, credential.salt, credential.iterations, md5Hex(body.newPassword), new Date().toISOString(), user.id).run();
  await c.env.DB.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ?').bind(new Date().toISOString(), user.id).run();
  return c.json({ success: true });
});

app.get('/api/v1/admin/users', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.header('Cookie'), c.env.COOKIE_NAME);
  if (!user) return c.json({ error: 'Unauthorized' }, 401);
  if (user.role !== 'admin') return c.json({ error: 'Forbidden' }, 403);
  const rows = await c.env.DB.prepare(`
    SELECT u.id, u.email, u.role, u.created_at,
      (SELECT COUNT(*) FROM books b WHERE b.user_id = u.id AND b.deleted_at IS NULL) AS book_count
    FROM users u ORDER BY u.created_at DESC
  `).all();
  return c.json({ users: rows.results ?? [] });
});

app.patch('/api/v1/admin/users/:id/role', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.header('Cookie'), c.env.COOKIE_NAME);
  if (!user) return c.json({ error: 'Unauthorized' }, 401);
  if (user.role !== 'admin') return c.json({ error: 'Forbidden' }, 403);
  const body = await c.req.json<{ role?: 'admin' | 'user' }>();
  if (!body.role || !['admin', 'user'].includes(body.role)) return c.json({ error: 'Invalid role' }, 400);
  const target = c.req.param('id');
  if (target === user.id && body.role !== 'admin') return c.json({ error: 'Cannot remove your own admin role' }, 400);
  await c.env.DB.prepare('UPDATE users SET role = ?, updated_at = ? WHERE id = ?').bind(body.role, new Date().toISOString(), target).run();
  return c.json({ success: true });
});

app.post('/api/v1/auth/logout', async (c) => {
  c.header('Set-Cookie', clearSessionCookie(c.env.COOKIE_NAME));
  return c.json({ success: true });
});

app.get('/api/v1/auth/me', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.header('Cookie'), c.env.COOKIE_NAME);
  return user ? c.json(user) : c.json({ error: 'Unauthorized' }, 401);
});

app.get('/api/v1/books', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.header('Cookie'), c.env.COOKIE_NAME);
  if (!user) return c.json({ error: 'Unauthorized' }, 401);
  const query = c.req.query('q')?.trim();
  const rows = query
    ? await c.env.DB.prepare(`SELECT b.*, COALESCE(rp.percentage, 0) AS progress_percentage
      FROM books b LEFT JOIN reading_positions rp ON rp.user_id = b.user_id AND rp.book_id = b.id
      WHERE b.user_id = ? AND b.deleted_at IS NULL AND (b.title LIKE ? OR b.authors LIKE ?) ORDER BY b.updated_at DESC`).bind(user.id, `%${query}%`, `%${query}%`).all()
    : await c.env.DB.prepare(`SELECT b.*, COALESCE(rp.percentage, 0) AS progress_percentage
      FROM books b LEFT JOIN reading_positions rp ON rp.user_id = b.user_id AND rp.book_id = b.id
      WHERE b.user_id = ? AND b.deleted_at IS NULL ORDER BY b.updated_at DESC`).bind(user.id).all();
  return c.json({ books: rows.results ?? [] });
});

app.post('/api/v1/books', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.header('Cookie'), c.env.COOKIE_NAME);
  if (!user) return c.json({ error: 'Unauthorized' }, 401);
  const form = await c.req.formData();
  const file = form.get('file');
  if (!(file instanceof File)) return c.json({ error: 'EPUB file required' }, 400);
  const validationError = await validateEpub(file);
  if (validationError) return c.json({ error: validationError }, 400);
  const id = crypto.randomUUID();
  const r2Key = `users/${user.id}/books/${id}/book.epub`;
  const now = new Date().toISOString();
  const epubBytes = await file.arrayBuffer();
  const metadata = await extractEpubMetadata(epubBytes);
  const title = form.get('title')?.toString().trim() || metadata.title || file.name.replace(/\.epub$/i, '');
  await c.env.DB.prepare(`INSERT INTO books (id, user_id, title, authors, description, language, publisher, identifier, original_filename, content_type, file_size, r2_key, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'uploading', ?, ?)`).bind(id, user.id, title, metadata.authors || '', metadata.description || '', metadata.language || null, metadata.publisher || null, metadata.identifier || null, file.name, file.type || 'application/epub+zip', file.size, r2Key, now, now).run();
  await c.env.BOOKS.put(r2Key, epubBytes, { httpMetadata: { contentType: 'application/epub+zip' } });
  const cover = await extractEpubCover(epubBytes);
  if (cover) {
    const coverKey = `users/${user.id}/books/${id}/cover`;
    await c.env.BOOKS.put(coverKey, cover.bytes, { httpMetadata: { contentType: cover.contentType } });
    await c.env.DB.prepare("UPDATE books SET cover_r2_key = ?, status = 'ready', updated_at = ? WHERE id = ? AND user_id = ?").bind(coverKey, new Date().toISOString(), id, user.id).run();
  } else {
    await c.env.DB.prepare("UPDATE books SET status = 'ready', updated_at = ? WHERE id = ? AND user_id = ?").bind(new Date().toISOString(), id, user.id).run();
  }
  return c.json({ id, title: form.get('title')?.toString().trim() || file.name.replace(/\.epub$/i, '') }, 201);
});

app.patch('/api/v1/books/:id', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.header('Cookie'), c.env.COOKIE_NAME);
  if (!user) return c.json({ error: 'Unauthorized' }, 401);
  const body = await c.req.json<{ title?: string; authors?: string; description?: string }>();
  const book = await c.env.DB.prepare('SELECT id FROM books WHERE id = ? AND user_id = ? AND deleted_at IS NULL').bind(c.req.param('id'), user.id).first();
  if (!book) return c.json({ error: 'Book not found' }, 404);
  await c.env.DB.prepare("UPDATE books SET title = COALESCE(?, title), authors = COALESCE(?, authors), description = COALESCE(?, description), updated_at = ? WHERE id = ? AND user_id = ?")
    .bind(body.title?.trim() || null, body.authors?.trim() ?? null, body.description?.trim() ?? null, new Date().toISOString(), c.req.param('id'), user.id).run();
  return c.json({ success: true });
});

app.get('/api/v1/books/:id/file', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.header('Cookie'), c.env.COOKIE_NAME);
  if (!user) return c.json({ error: 'Unauthorized' }, 401);
  const book = await c.env.DB.prepare('SELECT r2_key, original_filename, content_type FROM books WHERE id = ? AND user_id = ? AND deleted_at IS NULL').bind(c.req.param('id'), user.id).first<{ r2_key: string; original_filename: string; content_type: string }>();
  if (!book) return c.json({ error: 'Book not found' }, 404);
  const object = await c.env.BOOKS.get(book.r2_key);
  if (!object) return c.json({ error: 'File not found' }, 404);
  c.header('Content-Type', 'application/epub+zip');
  c.header('Cache-Control', 'private, no-store');
  c.header('Content-Disposition', `inline; filename="${book.original_filename.replace(/["\\]/g, '_')}"`);
  return c.body(object.body);
});

app.post('/api/v1/books/:id/metadata', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.header('Cookie'), c.env.COOKIE_NAME);
  if (!user) return c.json({ error: 'Unauthorized' }, 401);
  const book = await c.env.DB.prepare('SELECT r2_key FROM books WHERE id = ? AND user_id = ? AND deleted_at IS NULL').bind(c.req.param('id'), user.id).first<{ r2_key: string }>();
  if (!book) return c.json({ error: 'Book not found' }, 404);
  const object = await c.env.BOOKS.get(book.r2_key);
  if (!object) return c.json({ error: 'File not found' }, 404);
  const metadata = await extractEpubMetadata(await object.arrayBuffer());
  await c.env.DB.prepare('UPDATE books SET title = COALESCE(?, title), authors = COALESCE(?, authors), description = COALESCE(?, description), language = COALESCE(?, language), publisher = COALESCE(?, publisher), identifier = COALESCE(?, identifier), updated_at = ? WHERE id = ? AND user_id = ?').bind(metadata.title || null, metadata.authors || null, metadata.description || null, metadata.language || null, metadata.publisher || null, metadata.identifier || null, new Date().toISOString(), c.req.param('id'), user.id).run();
  return c.json(metadata);
});

app.get('/api/v1/books/:id/cover', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.header('Cookie'), c.env.COOKIE_NAME);
  if (!user) return c.json({ error: 'Unauthorized' }, 401);
  const book = await c.env.DB.prepare('SELECT r2_key, cover_r2_key FROM books WHERE id = ? AND user_id = ? AND deleted_at IS NULL').bind(c.req.param('id'), user.id).first<{ r2_key: string; cover_r2_key: string | null }>();
  if (!book) return c.json({ error: 'Book not found' }, 404);
  let coverObject = book.cover_r2_key ? await c.env.BOOKS.get(book.cover_r2_key) : null;
  if (!coverObject && book.r2_key) {
    const epubObject = await c.env.BOOKS.get(book.r2_key);
    if (epubObject) {
      const cover = await extractEpubCover(await epubObject.arrayBuffer());
      if (cover) {
        const coverKey = `users/${user.id}/books/${c.req.param('id')}/cover`;
        await c.env.BOOKS.put(coverKey, cover.bytes, { httpMetadata: { contentType: cover.contentType } });
        await c.env.DB.prepare('UPDATE books SET cover_r2_key = ? WHERE id = ? AND user_id = ?').bind(coverKey, c.req.param('id'), user.id).run();
        coverObject = await c.env.BOOKS.get(coverKey);
      }
    }
  }
  if (!coverObject) return c.json({ error: 'Cover not found' }, 404);
  c.header('Content-Type', coverObject.httpMetadata?.contentType || 'image/jpeg');
  c.header('Cache-Control', 'private, max-age=3600');
  return c.body(coverObject.body);
});

app.delete('/api/v1/books/:id', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.header('Cookie'), c.env.COOKIE_NAME);
  if (!user) return c.json({ error: 'Unauthorized' }, 401);
  const book = await c.env.DB.prepare('SELECT r2_key FROM books WHERE id = ? AND user_id = ? AND deleted_at IS NULL').bind(c.req.param('id'), user.id).first<{ r2_key: string }>();
  if (!book) return c.json({ error: 'Book not found' }, 404);
  await c.env.BOOKS.delete(book.r2_key);
  await c.env.DB.prepare('UPDATE books SET deleted_at = ?, status = ? WHERE id = ? AND user_id = ?').bind(new Date().toISOString(), 'deleted', c.req.param('id'), user.id).run();
  return c.json({ success: true });
});

app.put('/api/v1/books/:id/position', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.header('Cookie'), c.env.COOKIE_NAME);
  if (!user) return c.json({ error: 'Unauthorized' }, 401);
  const body = await c.req.json<{ cfi?: string; chapter?: string; percentage?: number; progress?: string; device?: string; document_hash?: string }>();
  const bookId = c.req.param('id');
  const hash = body.document_hash || md5Hex(bookId);
  const now = new Date().toISOString();
  await c.env.DB.prepare(`INSERT INTO reading_positions (id, user_id, book_id, document_hash, source, cfi, chapter, percentage, progress, device, revision, updated_at)
    VALUES (?, ?, ?, ?, 'web', ?, ?, ?, ?, ?, 1, ?)
    ON CONFLICT(user_id, document_hash) DO UPDATE SET cfi=excluded.cfi, chapter=excluded.chapter, percentage=excluded.percentage,
      progress=COALESCE(excluded.progress, reading_positions.progress), device=excluded.device,
      revision=reading_positions.revision + 1, updated_at=excluded.updated_at`).bind(randomHex(16), user.id, bookId, hash, body.cfi ?? null, body.chapter ?? null, body.percentage ?? null, body.progress ?? null, body.device ?? null, now).run();
  return c.json({ success: true, document_hash: hash, updated_at: now });
});

app.get('/api/v1/books/:id/position', async (c) => {
  const user = await getSessionUser(c.env.DB, c.req.header('Cookie'), c.env.COOKIE_NAME);
  if (!user) return c.json({ error: 'Unauthorized' }, 401);
  const row = await c.env.DB.prepare('SELECT * FROM reading_positions WHERE user_id = ? AND book_id = ?').bind(user.id, c.req.param('id')).first();
  return c.json(row ?? {});
});

app.get('/users/auth', async (c) => {
  const limit = await consumeRateLimit(c.env.DB, clientKey(c.req.raw.headers, 'kosync-auth'), 60, 60 * 1000);
  if (!limit.allowed) return c.json({ error: 'Too many attempts' }, 429);
  const username = c.req.header('x-auth-user');
  const key = c.req.header('x-auth-key');
  if (!username || !key) return c.json({ error: 'Unauthorized' }, 401);
  const user = await verifyKosyncKey(c.env.DB, username, key);
  if (!user) return c.json({ error: 'Unauthorized' }, 401);
  return c.json({ authorized: 'OK', username: user.email });
});

app.put('/syncs/progress', async (c) => {
  const limit = await consumeRateLimit(c.env.DB, clientKey(c.req.raw.headers, 'kosync-put'), 120, 60 * 1000);
  if (!limit.allowed) return c.json({ error: 'Too many attempts' }, 429);
  const username = c.req.header('x-auth-user');
  const key = c.req.header('x-auth-key');
  if (!username || !key) return c.json({ error: 'Unauthorized' }, 401);
  const user = await verifyKosyncKey(c.env.DB, username, key);
  if (!user) return c.json({ error: 'Unauthorized' }, 401);
  const body = await c.req.json<{ document?: string; progress?: string; percentage?: number; device?: string; device_id?: string; timestamp?: number }>();
  if (!body.document) return c.json({ error: 'Document required' }, 400);
  const timestamp = typeof body.timestamp === 'number' && Number.isFinite(body.timestamp) ? body.timestamp : 0;
  const parsedTimestamp = timestamp > 0 ? new Date(timestamp * 1000) : new Date();
  const now = Number.isNaN(parsedTimestamp.getTime()) ? new Date().toISOString() : parsedTimestamp.toISOString();
  await c.env.DB.prepare(`INSERT INTO reading_positions (id, user_id, document_hash, source, progress, percentage, device, device_id, revision, updated_at)
    VALUES (?, ?, ?, 'koreader', ?, ?, ?, ?, 1, ?)
    ON CONFLICT(user_id, document_hash) DO UPDATE SET progress=excluded.progress, percentage=excluded.percentage,
      device=excluded.device, device_id=excluded.device_id, revision=reading_positions.revision + 1, updated_at=excluded.updated_at`).bind(randomHex(16), user.id, body.document, body.progress ?? '', body.percentage ?? 0, body.device ?? 'KOReader', body.device_id ?? '', now).run();
  return c.json({ updated: true });
});

app.get('/syncs/progress/:document', async (c) => {
  const limit = await consumeRateLimit(c.env.DB, clientKey(c.req.raw.headers, 'kosync-get'), 120, 60 * 1000);
  if (!limit.allowed) return c.json({ error: 'Too many attempts' }, 429);
  const username = c.req.header('x-auth-user');
  const key = c.req.header('x-auth-key');
  if (!username || !key) return c.json({ error: 'Unauthorized' }, 401);
  const user = await verifyKosyncKey(c.env.DB, username, key);
  if (!user) return c.json({ error: 'Unauthorized' }, 401);
  const document = c.req.param('document');
  const row = await c.env.DB.prepare('SELECT * FROM reading_positions WHERE user_id = ? AND document_hash = ?').bind(user.id, document).first<{ percentage: number; progress: string; device: string; device_id: string; updated_at: string }>();
  if (!row) return c.json({ percentage: 0, progress: '', device: '', device_id: '', timestamp: 0 });
  return c.json({ percentage: row.percentage ?? 0, progress: row.progress ?? '', device: row.device ?? '', device_id: row.device_id ?? '', timestamp: Math.floor(Date.parse(row.updated_at) / 1000) });
});

app.all('*', (c) => c.json({ error: 'Not found' }, 404));

export default app;
