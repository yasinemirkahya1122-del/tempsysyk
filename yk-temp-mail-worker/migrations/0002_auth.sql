-- 0002: Kullanıcı / yönetici girişi, sunucu taraflı oturumlar, giriş hız sınırı.
-- Mevcut posta kutuları ve mesajlar SİLİNMEZ; yalnızca yeni tablolar ve bir sütun eklenir.

CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,            -- birebir saklanır (büyük/küçük harf + boşluklar korunur)
    username_key TEXT NOT NULL UNIQUE,        -- yalnızca benzersizlik için: küçük harfli kopya ("Ali" ile "ali" aynı anda olamaz)
    password_hash TEXT NOT NULL,              -- pbkdf2$sha256$<iter>$<salt>$<hash>; düz metin ASLA saklanmaz
    role TEXT NOT NULL CHECK (role IN ('admin', 'user')),
    disabled INTEGER NOT NULL DEFAULT 0 CHECK (disabled IN (0, 1)),
    created_at INTEGER NOT NULL,
    password_changed_at INTEGER NOT NULL,
    last_login_at INTEGER
);

CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,          -- çerezdeki token'ın SHA-256 özeti (token'ın kendisi saklanmaz)
    user_id TEXT NOT NULL,
    csrf_token TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS login_attempts (
    key TEXT PRIMARY KEY,                     -- ip:<ip> | ipu:<ip>|<kullanıcı özeti> | u:<kullanıcı özeti>
    failures INTEGER NOT NULL,
    window_start INTEGER NOT NULL,
    locked_until INTEGER NOT NULL DEFAULT 0
);

-- Her posta kutusu tek bir kullanıcıya aittir. Eski (sahipsiz) kutularda NULL kalır;
-- bunlara artık erişilemez, süreleri dolunca günlük temizlik siler.
ALTER TABLE mailboxes ADD COLUMN user_id TEXT REFERENCES users(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX IF NOT EXISTS idx_mailboxes_user ON mailboxes(user_id) WHERE user_id IS NOT NULL;
