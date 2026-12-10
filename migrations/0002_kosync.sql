ALTER TABLE users ADD COLUMN kosync_hash TEXT;

CREATE INDEX IF NOT EXISTS idx_users_kosync ON users(kosync_hash);
