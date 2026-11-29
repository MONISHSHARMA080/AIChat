CREATE TABLE IF NOT EXISTS chats (
  id TEXT PRIMARY KEY,
  userId TEXT NOT NULL,
  title TEXT NOT NULL,
  modelId TEXT NOT NULL,
  createdAt INTEGER NOT NULL,
  updatedAt INTEGER NOT NULL,
  lastMessageText TEXT,
  lastMessageAt INTEGER
);

CREATE INDEX IF NOT EXISTS chats_user_id_updated_at_id ON chats (userId, updatedAt DESC, id DESC);
