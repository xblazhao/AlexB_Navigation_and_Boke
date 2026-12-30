package cn.alexb.blog.support;

import java.io.IOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.concurrent.TimeUnit;

/**
 * 在临时端口运行前端，复用浏览器组件对 Spring 的 JSON 接口进行页面断言。
 *
 * <p>创建日期 2026-12-30。
 *
 * @author Codex
 */
public final class FrontendFixture implements AutoCloseable {
    /** 同一轮测试仅编译一次 Vue 组件。 */
    private static boolean built;

    /** 当前用例的前端代理。 */
    private final Process process;

    /** 测试客户访问的回环地址。 */
    private final URI origin;

    /**
     * 启动与隔离 API 实例相连的前端。
     *
     * @param port 后端临时端口
     * @throws IOException 编译、进程或地址读取失败时
     * @throws InterruptedException 等待编译时被中断
     */
    public FrontendFixture(int port) throws IOException, InterruptedException {
        build();
        process = new ProcessBuilder("node", "frontend/test/site.js", Integer.toString(port))
                .redirectError(ProcessBuilder.Redirect.INHERIT).start();
        String line = process.inputReader(StandardCharsets.UTF_8).readLine();
        if (line == null || !line.startsWith("Blog frontend http://127.0.0.1:")) {
            process.destroyForcibly();
            throw new IOException("前端测试服务启动失败");
        }
        origin = URI.create(line.substring("Blog frontend ".length()));
    }

    /**
     * 用 Vite 编译生产包与仅供测试使用的组件快照入口。
     *
     * @throws IOException 前端构建失败时
     * @throws InterruptedException 等待 Vite 时被中断
     */
    private static synchronized void build() throws IOException, InterruptedException {
        if (built) {
            return;
        }
        for (String mode : new String[] {"production", "component-test"}) {
            var builder = new ProcessBuilder("node", "node_modules/vite/bin/vite.js", "build", "--mode", mode)
                    .directory(Path.of("frontend").toFile()).redirectErrorStream(true)
                    .redirectOutput(Path.of("target", "vite-" + mode + ".log").toAbsolutePath().toFile());
            if (builder.start().waitFor() != 0) {
                throw new IOException("请检查前端依赖并重新执行构建");
            }
        }
        built = true;
    }

    /**
     * 读取前端服务地址。
     *
     * @return 本次测试的页面根地址
     */
    public URI origin() {
        return origin;
    }

    /** 前端进程不持有业务数据，测试结束立即关闭。 */
    @Override
    public void close() {
        process.destroy();
        try {
            if (!process.waitFor(5, TimeUnit.SECONDS)) {
                process.destroyForcibly();
            }
        } catch (InterruptedException interrupted) {
            process.destroyForcibly();
            Thread.currentThread().interrupt();
        }
    }
}
