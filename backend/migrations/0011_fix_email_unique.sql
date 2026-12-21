-- v12 fix: password accounts (the only creation path) bind email='' for every
-- user, so the original unique index on users(email) made the SECOND account
-- fail with SQLITE_CONSTRAINT. Keep uniqueness only for real emails.
DROP INDEX IF EXISTS idx_users_email;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_nonempty ON users(email) WHERE email != '';
