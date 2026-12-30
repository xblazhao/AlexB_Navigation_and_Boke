-- 从新库结构还原历史 PostgreSQL 媒体关联，验证升级可重复执行。
ALTER TABLE blog_post DROP COLUMN pinned_at;
CREATE TABLE blog_media (
    id bigint primary key, key uuid unique, label text, image text,
    public boolean, created timestamp with time zone
);
ALTER TABLE blog_post ADD COLUMN cover_id bigint references blog_media(id);
ALTER TABLE blog_site ADD COLUMN avatar_id bigint references blog_media(id);
