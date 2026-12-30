package cn.alexb.blog.support;

import org.springframework.mock.env.MockEnvironment;

import java.io.IOException;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * 在 JUnit 临时目录创建仅监听回环地址的 PostgreSQL，测试不读取站点连接参数。
 *
 * <p>创建日期 2026-12-30。
 *
 * @author Codex
 */
public final class PostgresFixture implements AutoCloseable {
    /** PostgreSQL 命令所在目录，空字符串表示使用 PATH。 */
    private final String bin = System.getenv().getOrDefault("PG_BIN",
            Files.isExecutable(Path.of("C:/Program Files/PostgreSQL/18/bin/initdb.exe"))
                    ? "C:/Program Files/PostgreSQL/18/bin" : "");

    /** 独立的数据库实例目录。 */
    private final Path cluster;

    /** 仅当前测试实例使用的端口。 */
    private final int port;

    /** 临时数据库的随机凭据。 */
    private final String password = UUID.randomUUID().toString();

    /**
     * 初始化测试集群并等待服务可连接。
     *
     * @param directory JUnit 分配的独立目录
     * @throws IOException 数据目录或 PostgreSQL 工具不可用时
     * @throws InterruptedException 启动等待被中断时
     */
    public PostgresFixture(Path directory) throws IOException, InterruptedException {
        cluster = directory.resolve("cluster");
        try (var socket = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) {
            port = socket.getLocalPort();
        }
        Path secret = Files.createTempFile(directory, "init", ".tmp");
        try {
            Files.writeString(secret, password);
            run("initdb", "-U", "blogtest", "-A", "scram-sha-256", "--pwfile=" + secret,
                    "--locale=C", "-E", "UTF8");
        } finally {
            Files.deleteIfExists(secret);
        }
        run("pg_ctl", "-w", "-l", directory.resolve("postgres.log").toString(),
                "-o", "-p " + port + " -h 127.0.0.1", "start");
    }

    /**
     * 直接传递各参数，支持带空格的工具路径和临时目录。
     *
     * @param tool PostgreSQL 工具名
     * @param args 命令参数
     * @throws IOException 工具缺失或命令失败时
     * @throws InterruptedException 进程等待被中断时
     */
    private void run(String tool, String... args) throws IOException, InterruptedException {
        String executable = bin.isBlank() ? tool : Path.of(bin, tool).toString();
        var command = new ArrayList<>(List.of(executable, "-D", cluster.toString()));
        command.addAll(List.of(args));
        Path log = cluster.resolveSibling("pg-tools.log");
        var process = new ProcessBuilder(command).redirectErrorStream(true)
                .redirectOutput(ProcessBuilder.Redirect.appendTo(log.toFile())).start();
        if (process.waitFor() != 0) {
            throw new IOException(tool + " 执行失败，请检查 PG_BIN 和运行权限。" + Files.readString(log));
        }
    }

    /**
     * 返回独立 Spring 应用的数据库参数。
     *
     * @return 可传给 SpringApplication 的命令行参数
     */
    public String[] options() {
        return new String[] {"--POSTGRES_HOST=127.0.0.1", "--POSTGRES_PORT=" + port,
                "--POSTGRES_DB=postgres", "--POSTGRES_USER=blogtest", "--POSTGRES_PASSWORD=" + password};
    }

    /**
     * 将本实例连接信息绑定到模拟环境。
     *
     * @return 仅使用临时数据库的环境
     */
    public MockEnvironment environment() {
        return new MockEnvironment().withProperty("POSTGRES_HOST", "127.0.0.1")
                .withProperty("POSTGRES_PORT", Integer.toString(port))
                .withProperty("POSTGRES_DB", "postgres").withProperty("POSTGRES_USER", "blogtest")
                .withProperty("POSTGRES_PASSWORD", password);
    }

    /**
     * 供旧库用例在启动应用前写入历史数据。
     *
     * @return 由调用方关闭的临时连接
     * @throws SQLException 连接测试实例失败时
     */
    public Connection connect() throws SQLException {
        return DriverManager.getConnection("jdbc:postgresql://127.0.0.1:" + port
                + "/postgres?stringtype=unspecified", "blogtest", password);
    }

    /** 停止本用例创建的临时集群。 */
    @Override
    public void close() {
        try {
            run("pg_ctl", "-w", "-m", "fast", "stop");
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(ex);
        } catch (IOException ex) {
            throw new IllegalStateException(ex);
        }
    }
}
