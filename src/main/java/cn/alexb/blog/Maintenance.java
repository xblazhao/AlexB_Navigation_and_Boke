package cn.alexb.blog;

import static cn.alexb.blog.Database.*;

import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.core.io.support.PathMatchingResourcePatternResolver;
import org.springframework.stereotype.Component;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.*;
import java.util.regex.Pattern;

/**
 * 提供命令行运维操作并在启动时检查关键入口。
 *
 * <p>创建日期 2026-12-09。
 *
 * @author Codex
 * @since 1.0.0
 */
@Component
class Maintenance implements ApplicationRunner {
    /** 知识库源文档中识别条目标识和标题的格式。 */
    private static final Pattern ENTRY =
            Pattern.compile("^## ([a-z0-9-]+) \\| (.+)$", Pattern.MULTILINE);

    /** 沿用旧表结构的数据库访问对象。 */
    private final Database db;

    /** 运行端口、时区和上传目录的配置来源。 */
    private final BlogSettings settings;

    /** 维护项目公开元数据的服务。 */
    private final Projects projects;

    /** MongoDB 访问统计的归档服务。 */
    private final AssetArchive archive;

    /** 运行 Vue 首屏或正文转换的渲染服务。 */
    private final VueRenderer renderer;

    /** 读取后台最终选定的分享地址，避免启动时显示已覆盖的旧域名。 */
    private final PublicAddress publicAddress;

    /** 维护命令和定时任务共享的生命周期处理。 */
    private final LifecycleCleanup lifecycle;

    /** 独立的退役路线命令复用文章及关联数据清理逻辑。 */
    private final PostDeletion posts;

    /**
     * 连接站点维护命令需要的数据源、渲染器和归档服务。
     *
     * @param db 站点业务数据的 JDBC 访问服务
     * @param settings 提供站点运行参数和路径的配置对象
     * @param projects 处理项目同步和关联记录清理的服务
     * @param archive 备份和恢复 MongoDB 访问统计的服务
     * @param renderer 用于 Vue 首屏渲染的工作进程管理器
     * @param publicAddress 生成对外链接时使用的站点地址服务
     * @param lifecycle 清理过期记录和已配置保留期限的数据
     * @param posts 删除旧版内置路线文章时同步清理关联数据
     */
    Maintenance(
            Database db,
            BlogSettings settings,
            Projects projects,
            AssetArchive archive,
            VueRenderer renderer,
            PublicAddress publicAddress,
            LifecycleCleanup lifecycle,
            PostDeletion posts) {
        this.posts = posts;
        this.publicAddress = publicAddress;
        this.db = db;
        this.settings = settings;
        this.projects = projects;
        this.archive = archive;
        this.renderer = renderer;
        this.lifecycle = lifecycle;
    }

    /**
     * 根据命令参数执行一项维护任务或运行站点启动检查。
     *
     * @param arguments Spring Boot 解析后的命令及选项
     * @throws Exception 所选维护命令或启动检查失败时，将错误交给命令行入口
     */
    @Override
    public void run(ApplicationArguments arguments) throws Exception {
        var commands = arguments.getOptionValues("blog.command");
        if (commands == null) {
            checkRenderer();
            DatabaseSetup.retireLearningRoute(db);
            if (settings.multipleListeners()) {
                printListeners();
            }
            return;
        }
        if (commands.size() != 1) {
            throw new IllegalArgumentException("请指定一条维护命令。");
        }
        switch (commands.getFirst()) {
            case "init_db" -> System.out.println("数据库结构和默认站点已创建。");
            case "upgrade_db" -> {
                DatabaseSetup.retireLearningRoute(db);
                System.out.println("站点结构升级完成，已移除旧媒体结构。");
            }
            case "retire_learning_route" -> {
                DatabaseSetup.removeRetiredContent(db, posts);
                System.out.println("旧版内置学习路线清理完成。");
            }
            case "check" -> {
                checkRenderer();
                System.out.printf(
                        "数据库和 Vue 渲染正常（%s），共 %s 篇文章。%n",
                        db.postgres() ? "PostgreSQL" : "SQLite",
                        db.optional("select count(*) as total from blog_post").get("total"));
                if (settings.multipleListeners()) {
                    printListeners();
                }
            }
            case "bootstrap_admin" -> bootstrap();
            case "import_knowledge" -> System.out.printf("新增 %d 篇知识库条目。%n", importCatalog());
            case "prune_blog" -> System.out.println(lifecycle.prune(Instant.now()).description());
            case "clearsessions" ->
                    System.out.printf(
                            "已清理 %d 条过期旧版会话。%n",
                            db.execute(
                                    "delete from django_session where expire_date<?",
                                    Instant.now()));
            case "sync_github" -> sync();
            case "backup_assets" -> archive.backup(archivePath(arguments));
            case "restore_assets" -> archive.restore(archivePath(arguments));
            default -> throw new IllegalArgumentException("未知维护命令：" + commands.getFirst());
        }
    }

    /** 用固定 Vue 请求确认渲染工作进程能响应。 */
    private void checkRenderer() {
        var html =
                renderer.render(
                        map("shell", "shell", "view", "page"),
                        Map.of(
                                "shell",
                                "<main><active-page></active-page></main>",
                                "page",
                                "<span>{{ str(34) }}</span>"));
        if (!html.contains("<span>34</span>")) {
            throw new IllegalStateException("Vue 渲染启动检查失败。");
        }
    }

    /** 在窗口显示桌面、局域网和 FRP 实际入口。 */
    private void printListeners() {
        System.out.println("本机 http://127.0.0.1:" + BlogSettings.SITE_PORT + "/");
        if (settings.lan() != null) {
            System.out.println(
                    "局域网 http://" + settings.lan().address() + ":" + BlogSettings.SITE_PORT + "/");
        }
        System.out.println("FRP 本机转发 http://127.0.0.1:" + BlogSettings.FORWARD_PORT + "/");
        if (!publicAddress.configured().isBlank()) {
            System.out.println("对外链接地址（未检测连通性） " + publicAddress.configured() + "/");
        }
    }

    /**
     * 读取并规范化维护命令使用的 ZIP 路径。
     *
     * @param arguments 包含归档输入或输出路径的命令行选项
     * @return 归档文件的规范化绝对路径
     */
    private java.nio.file.Path archivePath(ApplicationArguments arguments) {
        var options = arguments.getOptionValues("blog.archive");
        if (options == null || options.size() != 1) {
            throw new IllegalArgumentException("请指定 --blog.archive=<ZIP 文件>。");
        }
        return java.nio.file.Path.of(options.getFirst()).toAbsolutePath().normalize();
    }

    /** 创建或更新超级管理员，拒绝覆盖普通账号。 */
    private void bootstrap() {
        var username = settings.get("BLOG_ADMIN_USERNAME", "xblazhao");
        var email = settings.get("BLOG_ADMIN_EMAIL", "");
        if (!username.matches("(?U)[\\w.@+-]{1,150}")
                || email.length() > 254
                || !email.isEmpty() && !email.matches("[^\\s@]+@[^\\s@]+\\.[^\\s@]+")) {
            throw new IllegalArgumentException("请确认用户名和邮箱格式。");
        }
        var supplied = System.getenv("BLOG_ADMIN_PASSWORD");
        if (supplied == null || supplied.isEmpty()) {
            var console = System.console();
            if (console == null) {
                throw new IllegalArgumentException("请在交互式终端运行，或使用 BLOG_ADMIN_PASSWORD 环境变量。");
            }
            var entered = console.readPassword("管理员密码：");
            var confirmed = console.readPassword("再次输入管理员密码：");
            try {
                if (entered == null || !Arrays.equals(entered, confirmed)) {
                    throw new IllegalArgumentException("两次输入的密码不一致。");
                }
                supplied = new String(entered);
            } finally {
                if (entered != null) {
                    Arrays.fill(entered, '\0');
                }
                if (confirmed != null) {
                    Arrays.fill(confirmed, '\0');
                }
            }
        }
        if (!Studio.strongPassword(supplied, username)) {
            throw new IllegalArgumentException("密码至少需要 8 个字符，不能全部为数字、过于常见或与用户名过于相似。");
        }
        var password = SessionGate.encodePassword(supplied);
        boolean created =
                db.transaction(
                        () -> {
                            var user =
                                    db.optional(
                                            "select * from auth_user where username=?"
                                                    + (db.postgres() ? " for update" : ""),
                                            username);
                            if (user != null && !flag(user.get("is_superuser"))) {
                                throw new IllegalArgumentException("该用户名已被非管理员账号使用。");
                            }
                            var fields =
                                    map(
                                            "password",
                                            password,
                                            "is_active",
                                            true,
                                            "is_staff",
                                            true,
                                            "is_superuser",
                                            true);
                            if (user == null) {
                                fields.putAll(
                                        map(
                                                "username",
                                                username,
                                                "email",
                                                email,
                                                "first_name",
                                                "",
                                                "last_name",
                                                "",
                                                "date_joined",
                                                Instant.now()));
                                db.insert("auth_user", fields);
                                return true;
                            }
                            if (!email.isEmpty()) {
                                fields.put("email", email);
                            }
                            db.update("auth_user", number(user.get("id")), fields);
                            return false;
                        });
        System.out.printf("%s管理员 %s。%n", created ? "已创建" : "已更新", username);
    }

    /** 刷新公开项目的 GitHub 元数据，并汇报失败记录。 */
    private void sync() {
        int failures = 0;
        for (var project :
                db.rows(
                        "select * from blog_project where public=true and repository<>'' order by"
                                + " \"order\",id")) {
            try {
                projects.sync(project);
                System.out.println(project.get("repository") + " 已同步。");
            } catch (IllegalArgumentException e) {
                System.err.println(project.get("repository") + " · " + e.getMessage());
                failures++;
            }
        }
        if (failures > 0) {
            throw new IllegalStateException(failures + " 个仓库同步失败。");
        }
    }

    /**
     * 从知识库目录提取的单篇条目。
     *
     * <p>创建日期 2026-12-09。
     *
     * @param slug 用于导入去重和定位历史条目的链接别名
     * @param title 知识条目标题
     * @param excerpt 知识库列表中的摘要
     * @param body 需要保存的 Markdown 正文
     * @author Codex
     * @since 1.0.0
     */
    private record Entry(String slug, String title, String excerpt, String body) {}

    /**
     * 导入时使用的分类和所属条目。
     *
     * <p>创建日期 2026-12-09。
     *
     * @param slug 知识分类的链接标识
     * @param title 分类标题
     * @param entries 此分类下按文档顺序提取的知识条目
     * @author Codex
     * @since 1.0.0
     */
    private record Topic(String slug, String title, List<Entry> entries) {}

    /**
     * 导入仓库自带的知识目录，保留作者对已有文章的修改。
     *
     * @return 本次成功新增的知识条目数量，已有别名或内容不重复导入
     * @throws java.io.IOException 无法定位或读取知识库 Markdown 资源时
     */
    int importCatalog() throws java.io.IOException {
        var sources =
                new PathMatchingResourcePatternResolver()
                        .getResources("classpath*:reference-catalog/*.md");
        Arrays.sort(
                sources, Comparator.comparing(org.springframework.core.io.Resource::getFilename));
        var topics = new ArrayList<Topic>();
        var keys = new HashSet<String>();
        for (var file : sources) {
            try (var input = file.getInputStream()) {
                var lines =
                        new String(input.readAllBytes(), StandardCharsets.UTF_8)
                                .replace("\r\n", "\n");
                var name = file.getFilename();
                var heading = lines.lines().findFirst().orElse("").replaceFirst("^# ", "").strip();
                var matches = ENTRY.matcher(lines).results().toList();
                if (matches.isEmpty() || heading.isEmpty()) {
                    throw new IllegalArgumentException("知识库分类文件缺少标题或条目：" + name);
                }
                var entries = new ArrayList<Entry>();
                for (int index = 0; index < matches.size(); index++) {
                    var match = matches.get(index);
                    var end =
                            index + 1 < matches.size()
                                    ? matches.get(index + 1).start()
                                    : lines.length();
                    var parts = lines.substring(match.end(), end).strip().split("\n", 2);
                    var slug = "java-ref-" + match.group(1);
                    var title = match.group(2);
                    if (!keys.add(slug)
                            || parts.length != 2
                            || parts[1].isBlank()
                            || title.length() > 140
                            || parts[0].length() > 300
                            || slug.length() > 100) {
                        throw new IllegalArgumentException("知识库条目重复或数据不符合长度要求：" + slug);
                    }
                    entries.add(new Entry(slug, title, parts[0], parts[1].strip()));
                }
                topics.add(
                        new Topic(
                                "java-" + name.substring(0, name.length() - 3), heading, entries));
            }
        }
        if (topics.isEmpty()) {
            throw new IllegalStateException("未找到知识库目录。");
        }
        return db.transaction(
                () -> {
                    var when = Instant.now();
                    long tag = taxonomy("blog_tag", "Java 全栈", "java-full-stack");
                    int added = 0;
                    for (var topic : topics) {
                        long category = taxonomy("blog_category", topic.title(), topic.slug());
                        for (var entry : topic.entries()) {
                            if (db.optional(
                                                    "select post_id from blog_postslug where"
                                                            + " slug=?",
                                                    entry.slug())
                                            != null
                                    || db.optional(
                                                    "select id from blog_post where slug=?",
                                                    entry.slug())
                                            != null) {
                                continue;
                            }
                            long post =
                                    db.insert(
                                            "blog_post",
                                            map(
                                                    "slug",
                                                    entry.slug(),
                                                    "title",
                                                    entry.title(),
                                                    "excerpt",
                                                    entry.excerpt(),
                                                    "body",
                                                    entry.body(),
                                                    "kind",
                                                    "reference",
                                                    "status",
                                                    "published",
                                                    "publish_at",
                                                    when,
                                                    "updated",
                                                    when,
                                                    "category_id",
                                                    category,
                                                    "pinned",
                                                    false,
                                                    "allow_comments",
                                                    true));
                            db.execute(
                                    "insert into blog_postslug(slug,post_id) values(?,?)",
                                    entry.slug(),
                                    post);
                            db.execute(
                                    "insert into blog_post_tags(post_id,tag_id) values(?,?)",
                                    post,
                                    tag);
                            added++;
                        }
                    }
                    return added;
                });
    }

    /**
     * 按名称复用知识条目的分类或标签。
     *
     * @param table 受支持的分类表或标签表名
     * @param name 知识目录使用的显示名称
     * @param slug 创建记录时使用的路径标识
     * @return 已有或新建的分类或标签主键
     */
    private long taxonomy(String table, String name, String slug) {
        var existing = db.optional("select id from " + table + " where name=?", name);
        return existing == null
                ? db.insert(table, map("name", name, "slug", slug))
                : number(existing.get("id"));
    }
}
