package cn.alexb.blog.command;

import static cn.alexb.blog.dao.Database.*;

import cn.alexb.blog.config.BlogSettings;
import cn.alexb.blog.dao.Database;
import cn.alexb.blog.dao.DatabaseSetup;
import cn.alexb.blog.manager.AssetArchive;
import cn.alexb.blog.security.SessionGate;
import cn.alexb.blog.service.LifecycleCleanup;
import cn.alexb.blog.service.Projects;
import cn.alexb.blog.service.PublicAddress;
import cn.alexb.blog.web.Studio;

import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.stereotype.Component;

import java.time.Instant;
import java.util.*;

/**
 * 提供命令行运维操作并在启动时检查关键入口。
 *
 * <p>命令模式由 {@link cn.alexb.blog.BlogApplication} 选择。数据库初始化和升级委托 {@link DatabaseSetup}，验证维护命令时使用隔离的数据目录和库连接。
 *
 * <p>创建日期 2026-12-09。
 *
 * @author Codex
 * @since 1.0.0
 */
@Component
class Maintenance implements ApplicationRunner {
    /** 沿用旧表结构的数据库访问对象。 */
    private final Database db;

    /** 运行端口、时区和上传目录的配置来源。 */
    private final BlogSettings settings;

    /** 维护项目公开元数据的服务。 */
    private final Projects projects;

    /** MongoDB 访问统计的归档服务。 */
    private final AssetArchive archive;

    /** 读取后台最终选定的分享地址，避免启动时显示已覆盖的旧域名。 */
    private final PublicAddress publicAddress;

    /** 维护命令和定时任务共享的生命周期处理。 */
    private final LifecycleCleanup lifecycle;

    /**
     * 连接站点维护命令需要的数据源和归档服务。
     *
     * @param db 站点业务数据的 JDBC 访问服务
     * @param settings 提供站点运行参数和路径的配置对象
     * @param projects 处理项目同步和关联记录清理的服务
     * @param archive 备份和恢复 MongoDB 访问统计的服务
     * @param publicAddress 生成对外链接时使用的站点地址服务
     * @param lifecycle 清理过期记录和已配置保留期限的数据
     */
    Maintenance(
            Database db,
            BlogSettings settings,
            Projects projects,
            AssetArchive archive,
            PublicAddress publicAddress,
            LifecycleCleanup lifecycle) {
        this.publicAddress = publicAddress;
        this.db = db;
        this.settings = settings;
        this.projects = projects;
        this.archive = archive;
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
            DatabaseSetup.retireLearningRoute(db);
            if (settings.multipleListeners()) {
                printListeners();
                if (settings.lan() != null) {
                    System.out.println("BLOG_LAN=" + settings.lan().address() + "/" + settings.lan().prefix());
                }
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
                System.out.println("站点结构升级完成，旧知识库条目已并入文章，Django 旧表已迁移或清理。");
            }
            case "check" -> {
                System.out.printf(
                        "数据库连接正常（%s），共 %s 篇文章。%n",
                        "PostgreSQL",
                        db.optional("MaintenanceMapper.runSelectPost").get("total"));
                if (settings.multipleListeners()) {
                    printListeners();
                }
            }
            case "bootstrap_admin" -> bootstrap();
            case "prune_blog" -> System.out.println(lifecycle.prune(Instant.now()).description());
            case "sync_github" -> sync();
            case "backup_assets" -> archive.backup(archivePath(arguments));
            case "restore_assets" -> archive.restore(archivePath(arguments));
            default -> throw new IllegalArgumentException("未知维护命令：" + commands.getFirst());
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
                                            "MaintenanceMapper.bootstrapSelectAuthUser",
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
                db.rows("MaintenanceMapper.syncSelectProject")) {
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
}
