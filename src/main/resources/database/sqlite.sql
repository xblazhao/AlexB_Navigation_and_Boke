-- SQLite 的空站表结构，供 DatabaseSetup.initialize 加载。
-- 加载器以分号分隔语句，注释中不要使用英文分号。
-- 后台用户组及名称。
CREATE TABLE "auth_group" ("id" integer NOT NULL PRIMARY KEY AUTOINCREMENT, "name" varchar(150) NOT NULL UNIQUE);
-- 用户组与权限的多对多关联。
CREATE TABLE "auth_group_permissions" ("id" integer NOT NULL PRIMARY KEY AUTOINCREMENT, "group_id" integer NOT NULL REFERENCES "auth_group" ("id") DEFERRABLE INITIALLY DEFERRED, "permission_id" integer NOT NULL REFERENCES "auth_permission" ("id") DEFERRABLE INITIALLY DEFERRED);
-- 按内容类型划分的操作权限代码。
CREATE TABLE "auth_permission" ("id" integer NOT NULL PRIMARY KEY AUTOINCREMENT, "content_type_id" integer NOT NULL REFERENCES "django_content_type" ("id") DEFERRABLE INITIALLY DEFERRED, "codename" varchar(100) NOT NULL, "name" varchar(255) NOT NULL);
-- 后台账号、启用状态和登录元数据。
CREATE TABLE "auth_user" ("id" integer NOT NULL PRIMARY KEY AUTOINCREMENT, "password" varchar(128) NOT NULL, "last_login" datetime NULL, "is_superuser" bool NOT NULL, "username" varchar(150) NOT NULL UNIQUE, "last_name" varchar(150) NOT NULL, "email" varchar(254) NOT NULL, "is_staff" bool NOT NULL, "is_active" bool NOT NULL, "date_joined" datetime NOT NULL, "first_name" varchar(150) NOT NULL);
-- 记录账号归属的用户组。
CREATE TABLE "auth_user_groups" ("id" integer NOT NULL PRIMARY KEY AUTOINCREMENT, "user_id" integer NOT NULL REFERENCES "auth_user" ("id") DEFERRABLE INITIALLY DEFERRED, "group_id" integer NOT NULL REFERENCES "auth_group" ("id") DEFERRABLE INITIALLY DEFERRED);
-- 记录直接授予账号的权限。
CREATE TABLE "auth_user_user_permissions" ("id" integer NOT NULL PRIMARY KEY AUTOINCREMENT, "user_id" integer NOT NULL REFERENCES "auth_user" ("id") DEFERRABLE INITIALLY DEFERRED, "permission_id" integer NOT NULL REFERENCES "auth_permission" ("id") DEFERRABLE INITIALLY DEFERRED);
-- 文章和知识库共用的分类及路径标识。
CREATE TABLE "blog_category" ("id" integer NOT NULL PRIMARY KEY AUTOINCREMENT, "name" varchar(50) NOT NULL UNIQUE, "slug" varchar(70) NOT NULL UNIQUE);
-- 评论、回复关系和审核状态。
CREATE TABLE "blog_comment" ("id" integer NOT NULL PRIMARY KEY AUTOINCREMENT, "name" varchar(40) NOT NULL, "email" varchar(254) NOT NULL, "body" text NOT NULL, "status" varchar(10) NOT NULL, "created" datetime NOT NULL, "parent_id" bigint NULL REFERENCES "blog_comment" ("id") DEFERRABLE INITIALLY DEFERRED, "post_id" bigint NOT NULL REFERENCES "blog_post" ("id") DEFERRABLE INITIALLY DEFERRED);
-- 网盘文件元数据、磁盘键及分享有效期。
CREATE TABLE "blog_drivefile" ("id" integer NOT NULL PRIMARY KEY AUTOINCREMENT, "name" varchar(255) NOT NULL, "blob" varchar(100) NOT NULL, "size" bigint unsigned NOT NULL CHECK ("size" >= 0), "created" datetime NOT NULL, "share_token" char(32) NULL UNIQUE, "share_until" datetime NULL);
-- 书目、作者和阅读状态，供馆藏文章关联。
CREATE TABLE "blog_librarybook" ("id" integer NOT NULL PRIMARY KEY AUTOINCREMENT, "title" varchar(140) NOT NULL, "slug" varchar(100) NOT NULL UNIQUE, "author" varchar(100) NOT NULL, "reading_status" varchar(12) NOT NULL, "recommendation" text NOT NULL);
-- 友情链接及前台展示顺序。
CREATE TABLE "blog_link" ("id" integer NOT NULL PRIMARY KEY AUTOINCREMENT, "name" varchar(70) NOT NULL, "url" varchar(200) NOT NULL, "description" varchar(180) NOT NULL, "order" integer unsigned NOT NULL CHECK ("order" >= 0));
-- 媒体元数据与站内图片路径，文件内容由磁盘保存。
CREATE TABLE "blog_media" ("id" integer NOT NULL PRIMARY KEY AUTOINCREMENT, "key" char(32) NOT NULL UNIQUE, "label" varchar(140) NOT NULL, "image" varchar(100) NOT NULL, "public" bool NOT NULL, "created" datetime NOT NULL);
-- 关于页之外的独立内容页。
CREATE TABLE "blog_page" ("id" integer NOT NULL PRIMARY KEY AUTOINCREMENT, "title" varchar(100) NOT NULL, "slug" varchar(80) NOT NULL UNIQUE, "description" varchar(220) NOT NULL, "body" text NOT NULL, "public" bool NOT NULL, "updated" datetime NOT NULL);
-- 文章、笔记、知识条目和馆藏正文，含发布与回收状态。
CREATE TABLE "blog_post" ("id" integer NOT NULL PRIMARY KEY AUTOINCREMENT, "title" varchar(140) NOT NULL, "slug" varchar(100) NOT NULL UNIQUE, "excerpt" varchar(300) NOT NULL, "body" text NOT NULL, "kind" varchar(10) NOT NULL, "status" varchar(12) NOT NULL, "pinned" bool NOT NULL, "allow_comments" bool NOT NULL, "publish_at" datetime NULL, "updated" datetime NOT NULL, "category_id" bigint NULL REFERENCES "blog_category" ("id") DEFERRABLE INITIALLY DEFERRED, "cover_id" bigint NULL REFERENCES "blog_media" ("id") DEFERRABLE INITIALLY DEFERRED, "library_book_id" bigint NULL REFERENCES "blog_librarybook" ("id") DEFERRABLE INITIALLY DEFERRED, CONSTRAINT "post_library_book_requires_library_kind" CHECK (("library_book_id" IS NULL OR "kind" = 'library')));
-- 文章与标签的多对多关联。
CREATE TABLE "blog_post_tags" ("id" integer NOT NULL PRIMARY KEY AUTOINCREMENT, "post_id" bigint NOT NULL REFERENCES "blog_post" ("id") DEFERRABLE INITIALLY DEFERRED, "tag_id" bigint NOT NULL REFERENCES "blog_tag" ("id") DEFERRABLE INITIALLY DEFERRED);
-- 文章当前及历史别名，兼容旧链接和学习记录。
CREATE TABLE "blog_postslug" ("slug" varchar(100) NOT NULL PRIMARY KEY, "post_id" bigint NOT NULL REFERENCES "blog_post" ("id") DEFERRABLE INITIALLY DEFERRED);
-- 项目展示信息和仓库同步元数据。
CREATE TABLE "blog_project" ("id" integer NOT NULL PRIMARY KEY AUTOINCREMENT, "name" varchar(90) NOT NULL, "description" varchar(300) NOT NULL, "repository" varchar(140) NOT NULL, "demo_url" varchar(200) NOT NULL, "technology" varchar(120) NOT NULL, "order" integer unsigned NOT NULL CHECK ("order" >= 0), "public" bool NOT NULL, "github" text NOT NULL CHECK ((JSON_VALID("github") OR "github" IS NULL)), "synced" datetime NULL);
-- 固定时间窗口内的操作计数。
CREATE TABLE "blog_ratebucket" ("key" varchar(64) NOT NULL PRIMARY KEY, "expires" datetime NOT NULL, "count" smallint unsigned NOT NULL CHECK ("count" >= 0));
-- 站点名称、介绍、导航和页脚等全站设置。
CREATE TABLE "blog_site" ("id" integer NOT NULL PRIMARY KEY AUTOINCREMENT, "author" varchar(50) NOT NULL, "description" varchar(220) NOT NULL, "introduction" text NOT NULL, "navigation" text NOT NULL CHECK ((JSON_VALID("navigation") OR "navigation" IS NULL)), "social" text NOT NULL CHECK ((JSON_VALID("social") OR "social" IS NULL)), "footer" varchar(130) NOT NULL, "avatar_id" bigint NULL REFERENCES "blog_media" ("id") DEFERRABLE INITIALLY DEFERRED, "name" varchar(28) NOT NULL);
-- 跨分类检索和推荐使用的标签。
CREATE TABLE "blog_tag" ("id" integer NOT NULL PRIMARY KEY AUTOINCREMENT, "name" varchar(50) NOT NULL UNIQUE, "slug" varchar(70) NOT NULL UNIQUE);
-- 文章可恢复字段与正文版本快照。
CREATE TABLE "blog_version" ("id" integer NOT NULL PRIMARY KEY AUTOINCREMENT, "snapshot" text NOT NULL CHECK ((JSON_VALID("snapshot") OR "snapshot" IS NULL)), "created" datetime NOT NULL, "post_id" bigint NOT NULL REFERENCES "blog_post" ("id") DEFERRABLE INITIALLY DEFERRED);
-- 未启用 MongoDB 时按文章和日期汇总的访问量。
CREATE TABLE "blog_visit" ("id" integer NOT NULL PRIMARY KEY AUTOINCREMENT, "day" date NOT NULL, "count" bigint unsigned NOT NULL CHECK ("count" >= 0), "post_id" bigint NOT NULL REFERENCES "blog_post" ("id") DEFERRABLE INITIALLY DEFERRED, CONSTRAINT "visit_post_day_unique" UNIQUE ("post_id", "day"));
-- 兼容旧后台已有的对象操作历史。
CREATE TABLE "django_admin_log" ("id" integer NOT NULL PRIMARY KEY AUTOINCREMENT, "object_id" text NULL, "object_repr" varchar(200) NOT NULL, "action_flag" smallint unsigned NOT NULL CHECK ("action_flag" >= 0), "change_message" text NOT NULL, "content_type_id" integer NULL REFERENCES "django_content_type" ("id") DEFERRABLE INITIALLY DEFERRED, "user_id" integer NOT NULL REFERENCES "auth_user" ("id") DEFERRABLE INITIALLY DEFERRED, "action_time" datetime NOT NULL);
-- 把应用与模型映射到权限系统使用的内容类型编号。
CREATE TABLE "django_content_type" ("id" integer NOT NULL PRIMARY KEY AUTOINCREMENT, "app_label" varchar(100) NOT NULL, "model" varchar(100) NOT NULL);
-- 保留历史迁移记录的兼容表。
CREATE TABLE "django_migrations" ("id" integer NOT NULL PRIMARY KEY AUTOINCREMENT, "app" varchar(255) NOT NULL, "name" varchar(255) NOT NULL, "applied" datetime NOT NULL);
-- 保留旧版会话表结构，当前登录会话由 Servlet 容器管理。
CREATE TABLE "django_session" ("session_key" varchar(40) NOT NULL PRIMARY KEY, "session_data" text NOT NULL, "expire_date" datetime NOT NULL);
CREATE INDEX "auth_group_permissions_group_id_b120cbf9" ON "auth_group_permissions" ("group_id");
CREATE UNIQUE INDEX "auth_group_permissions_group_id_permission_id_0cd325b0_uniq" ON "auth_group_permissions" ("group_id", "permission_id");
CREATE INDEX "auth_group_permissions_permission_id_84c5c92e" ON "auth_group_permissions" ("permission_id");
CREATE INDEX "auth_permission_content_type_id_2f476e4b" ON "auth_permission" ("content_type_id");
CREATE UNIQUE INDEX "auth_permission_content_type_id_codename_01ab375a_uniq" ON "auth_permission" ("content_type_id", "codename");
CREATE INDEX "auth_user_groups_group_id_97559544" ON "auth_user_groups" ("group_id");
CREATE INDEX "auth_user_groups_user_id_6a12ed8b" ON "auth_user_groups" ("user_id");
CREATE UNIQUE INDEX "auth_user_groups_user_id_group_id_94350c0c_uniq" ON "auth_user_groups" ("user_id", "group_id");
CREATE INDEX "auth_user_user_permissions_permission_id_1fbb5f2c" ON "auth_user_user_permissions" ("permission_id");
CREATE INDEX "auth_user_user_permissions_user_id_a95ead1b" ON "auth_user_user_permissions" ("user_id");
CREATE UNIQUE INDEX "auth_user_user_permissions_user_id_permission_id_14a6b632_uniq" ON "auth_user_user_permissions" ("user_id", "permission_id");
CREATE INDEX "blog_comment_parent_id_f2a027bb" ON "blog_comment" ("parent_id");
CREATE INDEX "blog_comment_post_id_580e96ef" ON "blog_comment" ("post_id");
CREATE INDEX "blog_comment_status_2556c63c" ON "blog_comment" ("status");
CREATE INDEX "blog_post_category_id_c326dbf8" ON "blog_post" ("category_id");
CREATE INDEX "blog_post_cover_id_1006bf93" ON "blog_post" ("cover_id");
CREATE INDEX "blog_post_library_book_id_a3cfd33b" ON "blog_post" ("library_book_id");
CREATE INDEX "blog_post_status_e6cf81_idx" ON "blog_post" ("status", "publish_at");
CREATE INDEX "blog_post_tags_post_id_a1c71c8a" ON "blog_post_tags" ("post_id");
CREATE UNIQUE INDEX "blog_post_tags_post_id_tag_id_4925ec37_uniq" ON "blog_post_tags" ("post_id", "tag_id");
CREATE INDEX "blog_post_tags_tag_id_0875c551" ON "blog_post_tags" ("tag_id");
CREATE INDEX "blog_postslug_post_id_c68d9b10" ON "blog_postslug" ("post_id");
CREATE INDEX "blog_ratebucket_expires_a052be9d" ON "blog_ratebucket" ("expires");
CREATE INDEX "blog_site_avatar_id_eeed8775" ON "blog_site" ("avatar_id");
CREATE INDEX "blog_version_post_id_b6e72f21" ON "blog_version" ("post_id");
CREATE INDEX "blog_visit_day_188eafe8" ON "blog_visit" ("day");
CREATE INDEX "blog_visit_post_id_67ad8f1d" ON "blog_visit" ("post_id");
CREATE INDEX "django_admin_log_content_type_id_c4bce8eb" ON "django_admin_log" ("content_type_id");
CREATE INDEX "django_admin_log_user_id_c564eba6" ON "django_admin_log" ("user_id");
CREATE UNIQUE INDEX "django_content_type_app_label_model_76bd3d3b_uniq" ON "django_content_type" ("app_label", "model");
CREATE INDEX "django_session_expire_date_a5c62663" ON "django_session" ("expire_date");
