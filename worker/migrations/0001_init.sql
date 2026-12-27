CREATE TABLE IF NOT EXISTS users (
  uid TEXT PRIMARY KEY,
  email TEXT,
  display_name TEXT,
  photo_url TEXT,
  phone_number TEXT,
  provider TEXT NOT NULL,
  email_verified INTEGER NOT NULL DEFAULT 0,
  is_anonymous INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS chats (
  id TEXT PRIMARY KEY,
  userId TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  title TEXT NOT NULL,
  modelId TEXT NOT NULL,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL,
  lastMessageText TEXT,
  lastMessageAt INTEGER,
  deletedAt INTEGER
);

CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  chatId TEXT REFERENCES chats(id) ON DELETE CASCADE,
  userId TEXT NOT NULL REFERENCES users(uid) ON DELETE CASCADE,
  name TEXT NOT NULL,
  mimeType TEXT NOT NULL,
  size INTEGER NOT NULL,
  r2Key TEXT NOT NULL,
  createdAt INTEGER NOT NULL,
  deletedAt INTEGER
);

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

CREATE INDEX IF NOT EXISTS chats_user_id_updated_at_id ON chats (userId, updatedAt DESC, id DESC) WHERE deletedAt IS NULL;
CREATE INDEX IF NOT EXISTS files_chat_id_user_id_created_at ON files (chatId, userId, createdAt DESC) WHERE deletedAt IS NULL;
CREATE INDEX IF NOT EXISTS files_active_user_id_created_at ON files (userId, createdAt DESC) WHERE deletedAt IS NULL;
CREATE INDEX IF NOT EXISTS mcp_servers_user_id_created_at ON mcp_servers (userId, createdAt DESC);
