ALTER TABLE users ADD COLUMN deleted_at INTEGER;
ALTER TABLE chats ADD COLUMN deletedAt INTEGER;
ALTER TABLE files ADD COLUMN deletedAt INTEGER;

CREATE INDEX IF NOT EXISTS chats_active_user_id_updated_at_id ON chats (userId, updatedAt DESC, id DESC) WHERE deletedAt IS NULL;
CREATE INDEX IF NOT EXISTS files_active_user_id_created_at ON files (userId, createdAt DESC) WHERE deletedAt IS NULL;
