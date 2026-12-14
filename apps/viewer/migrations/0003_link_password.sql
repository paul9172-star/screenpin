-- Optional per-run password gate for viewer links. Only a salted PBKDF2 hash is stored.
ALTER TABLE runs ADD COLUMN password_hash TEXT;
ALTER TABLE runs ADD COLUMN password_salt TEXT;
