package cn.alexb.blog.dao;

import cn.alexb.blog.config.BlogSettings;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.zaxxer.hikari.HikariConfig;
import com.zaxxer.hikari.HikariDataSource;

import org.springframework.stereotype.Repository;

import org.apache.ibatis.builder.xml.XMLMapperBuilder;
import org.apache.ibatis.datasource.unpooled.UnpooledDataSource;
import org.apache.ibatis.exceptions.PersistenceException;
import org.apache.ibatis.mapping.Environment;
import org.apache.ibatis.session.Configuration;
import org.apache.ibatis.session.SqlSession;
import org.apache.ibatis.session.SqlSessionFactory;
import org.apache.ibatis.session.SqlSessionFactoryBuilder;
import org.apache.ibatis.transaction.managed.ManagedTransactionFactory;
import org.apache.ibatis.type.JdbcType;
import org.springframework.core.io.support.PathMatchingResourcePatternResolver;

import java.io.IOException;
import java.sql.*;
import java.time.*;
import java.time.format.DateTimeFormatter;
import java.util.*;

/**
 * 通过 JDBC 访问现有 PostgreSQL 表并兼容历史数据类型。
 *
 * <p>事务连接绑定到当前线程，嵌套业务步骤由最外层事务提交。新增持久化逻辑时，核对 PostgreSQL 的时间、布尔值和生成键处理。
 *
 * <p>创建日期 2026-12-09。
 *
 * @author Codex
 * @since 1.0.0
 */
@Repository
public class Database implements AutoCloseable {
    /** 数据库连接建立的最长等待秒数。 */
    private static final String CONNECT_TIMEOUT = "4";

    /** 默认每实例允许并行使用的数据库连接数量。 */
    private static final String DEFAULT_POOL_SIZE = "12";

    /** 从池中获取连接时允许等待的毫秒数。 */
    private static final long ACQUIRE_TIMEOUT_MILLIS = 5000L;

    /** 以 UTC 保存历史时间值的格式，精确到微秒。 */
    static final DateTimeFormatter SQL_DATE =
            DateTimeFormatter.ofPattern("uuuu-MM-dd HH:mm:ss.SSSSSS", Locale.ROOT);

    /** 结构化 JSON 与数据库和页面数据之间的转换器。 */
    private final ObjectMapper objectMapper;

    /** 每个站点实例独享连接池，事务外的短查询执行完立即归还连接。 */
    private final HikariDataSource pool;

    /** 线程内复用的事务连接，提交或回滚后须释放。 */
    private final ThreadLocal<Connection> transaction = new ThreadLocal<>();

    /**
     * 连接 PostgreSQL，按维护命令建库或升级，并检查应用依赖的表结构。
     *
     * @param settings 提供站点运行参数和路径的配置对象
     * @param objectMapper 站点共享的 Jackson 映射器
     * @throws IllegalStateException 缺少数据库配置、站点记录或仍需显式升级时
     */
    public Database(BlogSettings settings, ObjectMapper objectMapper) {
        this.objectMapper = objectMapper;
        var command = settings.property("blog.command");
        var host = settings.get("POSTGRES_HOST", "");
        if (host.isBlank()) {
            throw new IllegalStateException("请配置 POSTGRES_HOST，并指定已创建的 PostgreSQL 数据库。");
        }
        var config = new HikariConfig();
        String port = settings.get("POSTGRES_PORT", "5432");
        String name = settings.get("POSTGRES_DB", "baiyu");
        config.setJdbcUrl("jdbc:postgresql://" + host + ":" + port + "/" + name);
        config.setUsername(settings.get("POSTGRES_USER", "baiyu"));
        config.setPassword(settings.get("POSTGRES_PASSWORD", ""));
        config.addDataSourceProperty("stringtype", "unspecified");
        config.addDataSourceProperty("connectTimeout", CONNECT_TIMEOUT);
        config.setConnectionInitSql(SESSIONS.getConfiguration()
                .getMappedStatement("DatabaseMapper.configurePostgres").getBoundSql(null).getSql());
        config.setMaximumPoolSize(Integer.parseInt(settings.get("BLOG_DB_POOL_SIZE", DEFAULT_POOL_SIZE)));
        config.setMinimumIdle(1);
        config.setConnectionTimeout(ACQUIRE_TIMEOUT_MILLIS);
        pool = new HikariDataSource(config);
        try {
            if ("init_db".equals(command)) {
                DatabaseSetup.initialize(this);
            }
            if ("upgrade_db".equals(command)) {
                DatabaseSetup.upgrade(this);
            }
            if (optional("DatabaseMapper.initializeSelectSite") == null) {
                throw new IllegalStateException("站点数据库缺少已有的站点设置。");
            }
            if (DatabaseSetup.hasRetiredMedia(this)) {
                throw new IllegalStateException("已有数据库仍包含旧媒体结构，请先备份并运行 upgrade_db。");
            }
            if (optional("DatabaseSetupMapper.checkLegacyDjangoStorage") != null) {
                throw new IllegalStateException("检测到 Django 旧表，请先备份并执行 upgrade_db。");
            }
            execute("DatabaseMapper.initializeCreateAuditEvent");
            execute("DatabaseMapper.createAuditTimeIndex");
            execute("DatabaseMapper.initializeCreateSitePresentation");
            execute("DatabaseMapper.initializeCreateSlugRedirect");
            execute("DatabaseMapper.initializeCreateSiteCategoryBinding");
            execute("DatabaseMapper.initializeInsertSiteCategoryBinding");
            execute("DatabaseMapper.initializeAlterSitePresentation");
            optional("DatabaseMapper.initializeSelectPost");
            if (optional("DatabaseSetupMapper.checkCatalog") != null) {
                throw new IllegalStateException("检测到旧知识库条目，请先备份并执行 upgrade_db 将它们并入文章。");
            }
            execute("EbookMapper.createEbook");
            execute("EbookMapper.createPart");
            execute("EbookMapper.createProgress");
        } catch (RuntimeException e) {
            pool.close();
            if (!(e instanceof DatabaseException)) {
                throw e;
            }
            throw new IllegalStateException("无法读取已有博客数据库，请检查数据库配置和版本。", e);
        }
    }

    /** 应用退出或测试结束后释放所有池连接。 */
    @Override
    public void close() {
        pool.close();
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
    public interface Task<T> {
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
            try (var connection = pool.getConnection()) {
                return work.run(connection);
            }
        } catch (SQLException | PersistenceException e) {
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
    public <T> T transaction(Task<T> handler) {

        // 复用最外层事务的连接，内部调用不能提前提交其他步骤的修改。
        if (transaction.get() != null) {
            return handler.run();
        }
        try (var connection = pool.getConnection()) {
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
        } catch (SQLException | PersistenceException e) {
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
     * 为现有连接创建会话，调用端持有事务和连接的所有权。
     *
     * @param connection 当前数据库连接
     * @return 使用后须关闭的 MyBatis 会话
     */
    static SqlSession openSession(Connection connection) {
        return SESSIONS.openSession(connection);
    }

    /** 所有映射共享不可变配置，每次操作使用当前事务的连接。 */
    private static final SqlSessionFactory SESSIONS = createSessions();

    /**
     * 注册生产和测试类路径中的 Mapper。连接生命周期由外层事务管理。
     *
     * @return 复用现有连接并保留空列的 MyBatis 会话工厂
     */
    private static SqlSessionFactory createSessions() {
        var factory = new ManagedTransactionFactory();
        var properties = new Properties();
        properties.setProperty("closeConnection", "false");
        factory.setProperties(properties);
        var environment = new Environment("blog", factory, new UnpooledDataSource());
        var configuration = new Configuration(environment);
        configuration.setCallSettersOnNulls(true);
        configuration.setReturnInstanceForEmptyRow(true);
        configuration.setJdbcTypeForNull(JdbcType.NULL);
        var resolver = new PathMatchingResourcePatternResolver();
        try {
            // 新增查询时先在资源目录的 Mapper XML 定义语句，Java 通过“命名空间.语句名”调用，例如 BlogContentMapper.listPublished。
            for (var resource : resolver.getResources("classpath*:mapper/*Mapper.xml")) {
                try (var stream = resource.getInputStream()) {
                    new XMLMapperBuilder(stream, configuration, resource.getDescription(),
                            configuration.getSqlFragments()).parse();
                }
            }
        } catch (IOException failure) {
            throw new IllegalStateException("无法读取 MyBatis 映射文件", failure);
        }
        return new SqlSessionFactoryBuilder().build(configuration);
    }

    /**
     * 将时间参数统一到历史站点的 UTC 格式。
     *
     * @param value 列值或条件值
     * @return 供 MyBatis 类型处理器使用的值
     */
    private static Object parameter(Object value) {
        return value instanceof Instant time ? sqlTime(time) : value;
    }

    /**
     * 统一数据库返回的类型，保持已有模板和 JSON 的字段约定。
     *
     * @param value 查询列值
     * @return 站点使用的标量
     */
    private static Object normalize(Object value) {
        if (value instanceof org.postgresql.util.PGobject pg) {
            return pg.getValue();
        }
        if (value instanceof UUID || value instanceof java.sql.Date) {
            return value.toString();
        }
        if (value instanceof Timestamp time) {
            return sqlTime(time.toInstant());
        }
        return value instanceof Integer integer ? integer.longValue() : value;
    }

    /**
     * 使用映射标识执行列表查询，带返回值的写入和审计共用连接。
     *
     * @param statementId Mapper 命名空间及语句标识
     * @param values 对应映射中的参数
     * @return 保留列顺序和空值的结果行
     */
    public List<Map<String, Object>> rows(String statementId, Object... values) {
        var parameters = parameters(values);
        String sql = SESSIONS.getConfiguration().getMappedStatement(statementId)
                .getBoundSql(parameters).getSql();
        return auditedConnection(sql, connection -> {
            try (var session = openSession(connection)) {
                List<Map<String, Object>> rows = session.selectList(statementId, parameters);
                for (var row : rows) {
                    row.replaceAll((key, value) -> normalize(value));
                }
                if (!rows.isEmpty()) {
                    AuditTrail.mutation(session, sql, rows.size(), rows.getFirst().get("id"));
                }
                return rows;
            }
        });
    }

    /**
     * 将位置参数按原顺序绑定到 Mapper 的 args 数组，统一处理时间值。
     *
     * @param values 按声明顺序传入的参数
     * @return 每次执行独立的参数集合
     */
    private Map<String, Object> parameters(Object[] values) {
        // 语句名不算参数。例如 getPublished 之后依次传入时间和文章编号，XML 中分别取 args[0] 和 args[1]。
        return map("args", Arrays.stream(values).map(Database::parameter).toArray());
    }

    /**
     * 查询首行，兼容允许多行的历史查询。
     *
     * @param statementId Mapper 语句标识
     * @param values 映射参数
     * @return 首行或空值
     */
    public Map<String, Object> optional(String statementId, Object... values) {
        return rows(statementId, values).stream().findFirst().orElse(null);
    }

    /**
     * 使用实际绑定的语句识别审计对象，业务和审计写入共用会话。
     *
     * @param statementId Mapper 写入标识
     * @param values 映射参数
     * @return 实际写入的行数
     */
    public int execute(String statementId, Object... values) {
        var parameters = parameters(values);
        String sql = SESSIONS.getConfiguration().getMappedStatement(statementId)
                .getBoundSql(parameters).getSql();
        return auditedConnection(sql, connection -> {
            try (var session = openSession(connection)) {
                int affected = session.update(statementId, parameters);
                AuditTrail.mutation(session, sql, affected, null);
                return affected;
            }
        });
    }

    /**
     * 执行映射文件中的结构升级或锁定操作。
     *
     * @param statementId 映射标识
     * @param values 结构参数
     */
    public void executeDdl(String statementId, Object... values) {
        execute(statementId, values);
    }

    /**
     * 在初始化事务中执行随应用打包的 PostgreSQL 建表语句。
     *
     * @param statement 从 database/postgresql.sql 拆出的一条语句
     */
    void initializeSchema(String statement) {
        connection(connection -> {
            new org.apache.ibatis.jdbc.SqlRunner(connection).run(statement);
            return null;
        });
    }

    /**
     * 写入已校验的列名与绑定值。
     *
     * @param table 表名
     * @param columns 要写入的字段
     * @return 生成的主键
     */
    public long insert(String table, Map<String, Object> columns) {
        return number(optional("DatabaseMapper.insertRow", table, columns.keySet(),
                columns.values().stream().map(Database::parameter).toList()).get("id"));
    }

    /**
     * 按主键更新指定字段。
     *
     * @param table 表名
     * @param id 主键
     * @param columns 字段与值
     */
    public void update(String table, long id, Map<String, Object> columns) {
        var fields = new LinkedHashMap<String, Object>();
        columns.forEach((key, value) -> fields.put(key, parameter(value)));
        execute("DatabaseMapper.updateRow", table, fields, id);
    }

    /**
     * Mapper 在展开动态表名和列名前调用此方法，业务数据一律走参数绑定。
     *
     * @param value 内部标识符
     * @return 通过校验的标识符
     * @throws IllegalArgumentException 标识符包含非预期字符时
     */
    public static String identifier(String value) {
        if (value == null || !value.matches("[a-z][a-z0-9_]*")) {
            throw new IllegalArgumentException("Invalid identifier");
        }
        return value;
    }

    /**
     * 将数据库或请求中的 JSON 解析为对象。
     *
     * @param raw 保存在字段中的 JSON 对象文本
     * @return 对象的字段映射，输入为空或无法解析时返回空映射
     */
    public Map<String, Object> jsonMap(Object raw) {
        return json(raw, new TypeReference<>() {}, Map.of());
    }

    /**
     * 将数据库中的 JSON 解析为对象列表。
     *
     * @param raw 保存在字段中的 JSON 数组文本
     * @return 对象列表，输入为空或无法解析时返回空列表
     */
    public List<Map<String, Object>> jsonList(Object raw) {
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
    public String json(Object value) {
        try {
            return objectMapper.writeValueAsString(value).replace("<", "\\u003c");
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    /**
     * 按现有数据库列所需的格式表示 UUID。
     *
     * @param uuid 待写入的 UUID
     * @return PostgreSQL 使用带连字符的标准形式
     */
    public String uuid(UUID uuid) {
        return uuid.toString();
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
    public static Instant instant(Object value) {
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
    public static String string(Object value) {
        return value == null ? "" : value.toString();
    }

    /**
     * 将 JDBC 数值或字符串主键转换为长整数。
     *
     * @param value 数据库主键或其他整数值
     * @return 数字值或十进制文本对应的长整数
     * @throws NumberFormatException 非数值字段无法按十进制整数解析时
     */
    public static long number(Object value) {
        return value instanceof Number n ? n.longValue() : Long.parseLong(string(value));
    }

    /**
     * 兼容 PostgreSQL 布尔列和历史快照中的数字、字符串标记。
     *
     * @param value 数据库或历史快照中的字段值
     * @return 布尔真值、非零数值或字符串 {@code true} 对应真
     */
    public static boolean flag(Object value) {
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
    public static Map<String, Object> map(Object... values) {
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
    public static class DatabaseException extends RuntimeException {
        /** 固定异常对象的序列化版本。 */
        @java.io.Serial private static final long serialVersionUID = 1L;

        /**
         * 保留 JDBC 异常作为原因，向业务层报告统一的数据库错误。
         *
         * @param cause 触发失败的底层 SQL 异常
         */
        DatabaseException(Throwable cause) {
            super("数据库操作失败。", cause);
        }
    }
}
