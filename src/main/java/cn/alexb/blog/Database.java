package cn.alexb.blog;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;

import org.springframework.stereotype.Repository;

import java.nio.file.Files;
import java.sql.*;
import java.time.*;
import java.time.format.DateTimeFormatter;
import java.util.*;

/**
 * 通过 JDBC 访问现有 SQLite 和 PostgreSQL 表并兼容历史数据类型。
 *
 * <p>创建日期 2026-12-09。
 *
 * @author Codex
 * @since 1.0.0
 */
@Repository
class Database {
    /** SQLite 忙时最多等待的毫秒数，给短事务释放文件锁的时间。 */
    private static final int SQLITE_BUSY_TIMEOUT_MILLIS = 12_000;

    /** 以 UTC 保存历史时间值的格式，精确到微秒。 */
    static final DateTimeFormatter SQL_DATE =
            DateTimeFormatter.ofPattern("uuuu-MM-dd HH:mm:ss.SSSSSS", Locale.ROOT);

    /** 运行端口、时区和上传目录的配置来源。 */
    private final BlogSettings settings;

    /** 结构化 JSON 与数据库和页面数据之间的转换器。 */
    private final ObjectMapper objectMapper;

    /** 当前连接是否使用 PostgreSQL 的标志。 */
    private final boolean postgres;

    /** 根据站点配置生成的 PostgreSQL 或 SQLite JDBC 连接地址。 */
    private final String url;

    /** 创建 PostgreSQL 连接时所用的账号参数。 */
    private final Properties credentials = new Properties();

    /** 线程内复用的事务连接，提交或回滚后须释放。 */
    private final ThreadLocal<Connection> transaction = new ThreadLocal<>();

    /**
     * 按数据库配置选择 PostgreSQL 或本地 SQLite，统一管理连接与 JSON 转换。
     *
     * @param settings 提供站点运行参数和路径的配置对象
     * @param objectMapper 站点共享的 Jackson 映射器
     */
    Database(BlogSettings settings, ObjectMapper objectMapper) {
        this.settings = settings;
        this.objectMapper = objectMapper;
        var command = settings.property("blog.command");
        var host = settings.get("POSTGRES_HOST", "");
        postgres = !host.isBlank();
        if (postgres) {
            var port = settings.get("POSTGRES_PORT", "5432");
            var name = settings.get("POSTGRES_DB", "baiyu");
            url = "jdbc:postgresql://" + host + ":" + port + "/" + name;
            credentials.setProperty("user", settings.get("POSTGRES_USER", "baiyu"));
            credentials.setProperty("password", settings.get("POSTGRES_PASSWORD", ""));
            credentials.setProperty("stringtype", "unspecified");
            credentials.setProperty("connectTimeout", "4");
        } else {
            var database = settings.data().resolve("blog.sqlite3");
            if (!Files.isRegularFile(database) && !"init_db".equals(command)) {
                throw new IllegalStateException("未找到站点数据库：" + database);
            }
            if ("init_db".equals(command)) {
                try {
                    Files.createDirectories(settings.data());
                } catch (java.io.IOException cause) {
                    throw new IllegalStateException("无法创建数据目录：" + settings.data(), cause);
                }
            }
            url = "jdbc:sqlite:" + database;
        }
        try {
            if ("init_db".equals(command)) {
                DatabaseSetup.initialize(this);
            }
            if ("upgrade_db".equals(command)) {
                DatabaseSetup.upgrade(this);
            }
            if (optional("select id from blog_site where id = 1") == null) {
                throw new IllegalStateException("站点数据库缺少已有的站点设置。");
            }
            if (DatabaseSetup.hasRetiredMedia(this)) {
                throw new IllegalStateException("已有数据库仍包含旧媒体结构，请先备份并运行 upgrade_db。");
            }
            execute(
                    """
                    create table if not exists blog_audit_event(
                      id varchar(36) primary key, occurred_at varchar(40) not null,
                      actor_id bigint not null, actor varchar(150) not null, action varchar(40) not null,
                      subject varchar(50) not null, detail varchar(240) not null)
                    """);
            execute("create index if not exists blog_audit_time on blog_audit_event(occurred_at)");
            execute(
                    """
                    create table if not exists blog_site_presentation(
                      id integer primary key check(id=1), title_template varchar(100) not null,
                      description varchar(240) not null, notice varchar(280) not null,
                      maintenance boolean not null default false)
                    """);
            execute(
                    """
                    create table if not exists blog_slug_redirect(
                      model varchar(32) not null, old_slug varchar(100) not null,
                      target varchar(200) not null, primary key(model,old_slug))
                    """);
            execute(
                    "create table if not exists blog_site_category_binding(binding varchar(32) primary key,category_id bigint not null)");
            execute(
                    "insert into blog_site_category_binding(binding,category_id) select 'reading',id"
                            + " from blog_category where slug='reading' on conflict(binding) do nothing");
            if (postgres) {
                execute(
                        "alter table blog_site_presentation add column if not exists maintenance"
                            + " boolean not null default false");
            } else if (optional(
                            "select name from pragma_table_info('blog_site_presentation') where"
                                + " name='maintenance'")
                    == null) {
                execute(
                        "alter table blog_site_presentation add column maintenance boolean not null"
                            + " default false");
            }
            optional("select library_book_id from blog_post where 1 = 0");
        } catch (DatabaseException e) {
            throw new IllegalStateException("无法读取已有博客数据库，请检查数据库配置和版本。", e);
        }
    }

    /**
     * 建立数据库连接并设置时区或 SQLite 锁等待策略。
     *
     * @return 已完成当前数据库会话初始化的连接，由调用方关闭
     * @throws SQLException 连接失败或数据库会话初始化失败时
     */
    private Connection open() throws SQLException {
        var connection = DriverManager.getConnection(url, credentials);
        try (var statement = connection.createStatement()) {
            if (postgres) {
                statement.execute("set time zone 'UTC'");
            } else {
                statement.execute("pragma busy_timeout=" + SQLITE_BUSY_TIMEOUT_MILLIS);
                statement.execute("pragma foreign_keys=on");
            }
        } catch (SQLException e) {
            connection.close();
            throw e;
        }
        return connection;
    }

    /**
     * 封装一次 JDBC 工作单元。连接由调用方管理，回调不得提交、回滚或关闭连接。
     *
     * <p>创建日期 2026-12-09。
     *
     * @param <T> JDBC 操作完成后交给调用方的类型
     * @author Codex
     * @since 1.0.0
     */
    interface Work<T> {
        /**
         * 在调用方提供的连接上完成一次 JDBC 操作，实现方不得自行关闭连接。
         *
         * @param connection 当前事务或短期操作持有的 JDBC 连接
         * @return 本次操作产生的值，由外层连接管理器原样返回
         * @throws SQLException 操作中的 JDBC 调用失败时，由外层连接管理器转换为数据库异常
         */
        T run(Connection connection) throws SQLException;
    }

    /**
     * 封装一组需要在同一事务中完成的业务步骤。嵌套调用沿用当前线程的连接。
     *
     * <p>创建日期 2026-12-09。
     *
     * @param <T> 事务完成后返回给业务层的类型
     * @author Codex
     * @since 1.0.0
     */
    interface Task<T> {
        /**
         * 执行共享当前事务的业务步骤，抛出运行时异常将触发外层回滚。
         *
         * @return 步骤完成后交付给事务调用方的值
         */
        T run();
    }

    /**
     * 事务中复用连接，否则在操作完成后关闭新连接。
     *
     * @param <T> 连接回调的返回类型
     * @param work 仅在连接有效期内执行的 JDBC 操作
     * @return 回调计算出的结果，SQL 异常包装为数据库异常
     * @throws DatabaseException 连接或 JDBC 操作失败时
     */
    private <T> T connection(Work<T> work) {
        try {
            var current = transaction.get();
            if (current != null) {
                return work.run(current);
            }
            try (var connection = open()) {
                return work.run(connection);
            }
        } catch (SQLException e) {
            throw new DatabaseException(e);
        }
    }

    /**
     * 在同一连接中执行事务，嵌套调用由最外层决定提交或回滚。
     *
     * @param <T> 业务事务的返回类型
     * @param handler 需要原子完成的业务步骤
     * @return 业务回调正常结束时的结果
     * @throws DatabaseException 创建连接、提交或回滚事务失败时
     */
    <T> T transaction(Task<T> handler) {

        // 复用最外层事务的连接，内部调用不能提前提交其他步骤的修改。
        if (transaction.get() != null) {
            return handler.run();
        }
        try (var connection = open()) {
            connection.setAutoCommit(false);
            transaction.set(connection);
            try {
                T result = handler.run();
                connection.commit();
                return result;
            } catch (RuntimeException | SQLException e) {
                connection.rollback();
                throw e;
            } finally {
                // 解除线程与连接的绑定，防止下一个请求复用已关闭的连接。
                transaction.remove();
            }
        } catch (SQLException e) {
            throw new DatabaseException(e);
        }
    }

    /**
     * 需要审计的业务语句与日志共享事务，其余查询或运维命令沿用原连接方式。
     *
     * @param <T> JDBC 操作返回类型
     * @param sql 内部 SQL 语句
     * @param action 当前 JDBC 操作
     * @return JDBC 执行结果
     */
    private <T> T auditedConnection(String sql, Work<T> action) {
        return AuditTrail.watches(sql) && transaction.get() == null
                ? transaction(() -> connection(action))
                : connection(action);
    }

    /**
     * 绑定 SQL 参数并转换查询结果中的数据库专有类型。
     *
     * @param sql 包含参数占位符的查询语句
     * @param values 按占位符顺序绑定的参数
     * @return 按查询顺序返回的行，每行以列标签为键
     */
    List<Map<String, Object>> rows(String sql, Object... values) {
        return auditedConnection(
                sql,
                connection -> {
                    try (var statement = prepare(connection, sql, values);
                            var result = statement.executeQuery()) {
                        var rows = new ArrayList<Map<String, Object>>();
                        var metadata = result.getMetaData();
                        while (result.next()) {
                            Map<String, Object> row = new LinkedHashMap<>();
                            for (int i = 1; i <= metadata.getColumnCount(); i++) {
                                var value = result.getObject(i);
                                if (value instanceof org.postgresql.util.PGobject pg) {
                                    value = pg.getValue();
                                }
                                if (value instanceof UUID uuid) {
                                    value = uuid.toString();
                                }
                                if (value instanceof Timestamp time) {
                                    value = sqlTime(time.toInstant());
                                }
                                if (value instanceof java.sql.Date date) {
                                    value = date.toString();
                                }
                                if (value instanceof Integer integer) {
                                    value = integer.longValue();
                                }
                                row.put(metadata.getColumnLabel(i), value);
                            }
                            rows.add(row);
                        }
                        if (!rows.isEmpty()) {
                            AuditTrail.mutation(
                                    connection, sql, rows.size(), rows.getFirst().get("id"));
                        }
                        return rows;
                    }
                });
    }

    /**
     * 取回第一条查询结果，缺失时返回空值。
     *
     * @param sql 查询语句
     * @param values 按占位符顺序绑定的参数
     * @return 第一行的列值映射，未命中时返回 {@code null}
     */
    Map<String, Object> optional(String sql, Object... values) {
        return rows(sql, values).stream().findFirst().orElse(null);
    }

    /**
     * 执行带参数的 SQL 并报告受影响行数。
     *
     * @param sql 要执行的参数化写入语句
     * @param values 待绑定的更新值和条件参数
     * @return JDBC 报告的受影响行数
     */
    int execute(String sql, Object... values) {
        return auditedConnection(
                sql,
                connection -> {
                    try (var statement = prepare(connection, sql, values)) {
                        int affected = statement.executeUpdate();
                        AuditTrail.mutation(connection, sql, affected, null);
                        return affected;
                    }
                });
    }

    /**
     * 在当前事务执行由仓库维护的建表或升级语句。
     *
     * @param sql 来自项目建表或升级脚本的单条 DDL
     */
    void executeDdl(String sql) {
        connection(
                connection -> {
                    try (var statement = connection.createStatement()) {
                        statement.execute(sql);
                        return null;
                    }
                });
    }

    /**
     * 插入一行并返回生成的主键。
     *
     * @param table 目标表名
     * @param columns 需要插入的列及对应的值
     * @return 数据库生成的行主键
     */
    long insert(String table, Map<String, Object> columns) {
        var keys = String.join(", ", columns.keySet().stream().map(Database::identifier).toList());
        var placeholders = String.join(", ", Collections.nCopies(columns.size(), "?"));
        return number(
                optional(
                                "insert into "
                                        + identifier(table)
                                        + " ("
                                        + keys
                                        + ") values ("
                                        + placeholders
                                        + ") returning id",
                                columns.values().toArray())
                        .get("id"));
    }

    /**
     * 按主键更新给定列，保留其余字段。
     *
     * @param table 目标表名
     * @param id 待修改记录的主键
     * @param columns 仅包含要更新的列和值
     */
    void update(String table, long id, Map<String, Object> columns) {
        var assignments =
                String.join(
                        ", ",
                        columns.keySet().stream().map(key -> identifier(key) + " = ?").toList());
        var values = new ArrayList<>(columns.values());
        values.add(id);
        execute(
                "update " + identifier(table) + " set " + assignments + " where id = ?",
                values.toArray());
    }

    /**
     * 校验动态表名或列名后应用 SQL 标识符引号。
     *
     * @param value 未经引用的表名或列名
     * @return 加上双引号的合法标识符
     * @throws IllegalArgumentException 表名或列名不符合程序支持的标识符格式时
     */
    private static String identifier(String value) {
        if (!value.matches("[a-z][a-z0-9_]*")) {
            throw new IllegalArgumentException("Invalid identifier");
        }
        return "\"" + value + "\"";
    }

    /**
     * 绑定查询参数并按 UTC 转换 Java 时间值。
     *
     * @param connection 当前 JDBC 连接
     * @param sql 含占位符的 SQL 语句
     * @param values 按占位符顺序排列的参数
     * @return 已完成参数绑定的语句，由执行方关闭
     * @throws SQLException 预编译语句或绑定参数失败时
     */
    private PreparedStatement prepare(Connection connection, String sql, Object... values)
            throws SQLException {
        var statement = connection.prepareStatement(sql);
        for (int i = 0; i < values.length; i++) {
            Object value = values[i];
            if (value instanceof Instant time) {
                value = sqlTime(time);
            }
            statement.setObject(i + 1, value);
        }
        return statement;
    }

    /**
     * 将数据库或请求中的 JSON 解析为对象。
     *
     * @param raw 保存在字段中的 JSON 对象文本
     * @return 对象的字段映射，输入为空或无法解析时返回空映射
     */
    Map<String, Object> jsonMap(Object raw) {
        return json(raw, new TypeReference<>() {}, Map.of());
    }

    /**
     * 将数据库中的 JSON 解析为对象列表。
     *
     * @param raw 保存在字段中的 JSON 数组文本
     * @return 对象列表，输入为空或无法解析时返回空列表
     */
    List<Map<String, Object>> jsonList(Object raw) {
        return json(raw, new TypeReference<>() {}, List.of());
    }

    /**
     * 按指定类型读取 JSON，兼容旧数据中未填写或不可解析的字段。
     *
     * @param <T> JSON 解析得到的目标类型
     * @param raw 待解析的字段值
     * @param type 包含泛型参数的 Jackson 类型描述
     * @param alternate 缺失或解析失败时的后备值
     * @return 成功时返回目标类型的实例，否则返回后备值
     */
    private <T> T json(Object raw, TypeReference<T> type, T alternate) {
        if (raw == null || raw.toString().isBlank()) {
            return alternate;
        }
        try {
            return objectMapper.readValue(raw.toString(), type);
        } catch (Exception ignored) {
            return alternate;
        }
    }

    /**
     * 将对象编码为 JSON，转义小于号以便放入页面数据脚本。
     *
     * @param value 待序列化的数据
     * @return 可写入数据库或页面的 JSON 文本
     */
    String json(Object value) {
        try {
            return objectMapper.writeValueAsString(value).replace("<", "\\u003c");
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    /**
     * 判断当前连接是否使用 PostgreSQL。
     *
     * @return 当前数据源是否采用 PostgreSQL 方言
     */
    boolean postgres() {
        return postgres;
    }

    /**
     * 按现有数据库列所需的格式表示 UUID。
     *
     * @param uuid 需要跨数据库保存的标识
     * @return PostgreSQL 使用带连字符的标准形式，SQLite 使用连续十六进制字符
     */
    String uuid(UUID uuid) {
        return postgres ? uuid.toString() : uuid.toString().replace("-", "");
    }

    /**
     * 将 Java 时间格式化为兼容历史表的 UTC 文本。
     *
     * @param date 待持久化的绝对时间
     * @return 精确到微秒的 UTC 日期时间字符串
     */
    static String sqlTime(Instant date) {
        return SQL_DATE.format(LocalDateTime.ofInstant(date, ZoneOffset.UTC));
    }

    /**
     * 将旧数据库时间字符串还原成 UTC 时间点。
     *
     * @param value JDBC 时间值或历史日期文本
     * @return 显式偏移量对应的时间点，无偏移时按 UTC 解释，空输入返回 {@code null}
     */
    static Instant instant(Object value) {
        if (value == null || value.toString().isBlank()) {
            return null;
        }
        String text = value.toString().replace(' ', 'T');
        if (text.endsWith("Z") || text.matches(".*[+-]\\d\\d:\\d\\d$")) {
            return OffsetDateTime.parse(text).toInstant();
        }
        return LocalDateTime.parse(text).toInstant(ZoneOffset.UTC);
    }

    /**
     * 将数据库空值转换为供表单和模板使用的空字符串。
     *
     * @param value 可能为空的字段值
     * @return 非空值的文本表示，空值返回空字符串
     */
    static String string(Object value) {
        return value == null ? "" : value.toString();
    }

    /**
     * 将 JDBC 数值或字符串主键转换为长整数。
     *
     * @param value 数据库主键或其他整数值
     * @return 数字值或十进制文本对应的长整数
     * @throws NumberFormatException 非数值字段无法按十进制整数解析时
     */
    static long number(Object value) {
        return value instanceof Number n ? n.longValue() : Long.parseLong(string(value));
    }

    /**
     * 将兼容不同数据库的布尔表示转换为 Java 布尔值。
     *
     * @param value 不同数据库返回的布尔字段值
     * @return 布尔真值、非零数值或字符串 {@code true} 对应真
     */
    static boolean flag(Object value) {
        return value instanceof Boolean b
                ? b
                : value instanceof Number n ? n.longValue() != 0 : "true".equals(value);
    }

    /**
     * 按传入顺序组装允许空值的页面数据。
     *
     * @param values 交替排列的字段名和字段值，数量必须为偶数
     * @return 保持字段插入顺序的映射
     */
    static Map<String, Object> map(Object... values) {
        Map<String, Object> result = new LinkedHashMap<>();
        for (int i = 0; i < values.length; i += 2) {
            result.put((String) values[i], values[i + 1]);
        }
        return result;
    }

    /**
     * 将底层数据库错误交给服务边界统一处理。
     *
     * <p>创建日期 2026-12-09。
     *
     * @author Codex
     * @since 1.0.0
     */
    static class DatabaseException extends RuntimeException {
        /** 固定异常对象的序列化版本。 */
        @java.io.Serial private static final long serialVersionUID = 1L;

        /**
         * 保留 JDBC 异常作为原因，向业务层报告统一的数据库错误。
         *
         * @param cause 触发失败的底层 SQL 异常
         */
        DatabaseException(SQLException cause) {
            super("数据库操作失败。", cause);
        }
    }
}
