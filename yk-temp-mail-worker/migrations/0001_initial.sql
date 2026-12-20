-- Mevcut D1 şeması. Birden fazla kez çalıştırmak güvenlidir; veri silmez.
CREATE TABLE IF NOT EXISTS mailboxes (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    session_token_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    last_refresh_at INTEGER
);

CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    mailbox_id TEXT NOT NULL,
    sender TEXT,
    subject TEXT,
    body_text TEXT,
    body_html TEXT,
    received_at INTEGER NOT NULL,
    FOREIGN KEY (mailbox_id) REFERENCES mailboxes(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_messages_mailbox ON messages(mailbox_id);
CREATE INDEX IF NOT EXISTS idx_mailboxes_email ON mailboxes(email);

-- v2: Her API isteğinde kullanılan oturum aramasını tablo taramasından kurtarır.
CREATE INDEX IF NOT EXISTS idx_mailboxes_session ON mailboxes(session_token_hash);
CREATE INDEX IF NOT EXISTS idx_mailboxes_expires ON mailboxes(expires_at);
CREATE INDEX IF NOT EXISTS idx_messages_mailbox_time ON messages(mailbox_id, received_at DESC);
