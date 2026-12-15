-- Reference schema for the writer. Never run by the MCP server or the auth command.
CREATE TABLE qq_aliases (
    account_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('group', 'friend')),
    peer_id TEXT NOT NULL,
    name TEXT NOT NULL,
    remark TEXT,
    PRIMARY KEY (account_id, kind, peer_id)
) STRICT;

CREATE TABLE qq_messages (
    account_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('group', 'friend')),
    peer_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    sent_at INTEGER NOT NULL, -- Unix seconds
    sender_name TEXT,
    body TEXT NOT NULL,
    PRIMARY KEY (account_id, kind, peer_id, message_id),
    FOREIGN KEY (account_id, kind, peer_id) REFERENCES qq_aliases (account_id, kind, peer_id)
) STRICT;

CREATE INDEX qq_messages_by_chat_time
    ON qq_messages (account_id, kind, peer_id, sent_at DESC, message_id DESC);
