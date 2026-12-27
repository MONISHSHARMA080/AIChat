CREATE TABLE IF NOT EXISTS mcp_servers (
  id TEXT PRIMARY KEY,
  userId TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  transport TEXT NOT NULL CHECK (transport IN ('auto', 'streamable-http', 'sse')),
  authHeader TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL,
  UNIQUE (userId, url)
);

CREATE INDEX IF NOT EXISTS mcp_servers_user_id_created_at ON mcp_servers (userId, createdAt DESC);
