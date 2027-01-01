package cn.alexb.blog.manager;

import static cn.alexb.blog.dao.Database.*;

import cn.alexb.blog.config.BlogSettings;
import cn.alexb.blog.dao.Database;
import cn.alexb.blog.view.Pages;

import jakarta.annotation.PreDestroy;

import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Component;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.Map;
import java.util.concurrent.*;

/**
 * 管理 Java 到公式工作进程的请求、超时与关闭。
 *
 * <p>本类与 {@code math/equation.cjs} 共用逐行 JSON 协议。调试信息写入标准错误，单条表达式出错时保留原文。
 *
 * <p>创建日期 2026-12-10。
 *
 * @author Codex
 * @since 1.0.0
 */
@Component
public class EquationRenderer {
    /** 每次管道请求等待公式响应的秒数。 */
    private static final long RESPONSE_TIMEOUT_SECONDS = 8L;

    /** 负责 Java 与 Node.js 之间逐行 JSON 编解码的数据库工具。 */
    private final Database json;

    /** 启动 KaTeX 公式进程使用的 Node.js 可执行文件路径。 */
    private final String node;

    /** 串行读写渲染管道的执行器，所有公式共用同一个 Node.js 工作进程。 */
    private final ExecutorService input =
            new ThreadPoolExecutor(
                    1,
                    1,
                    0L,
                    TimeUnit.MILLISECONDS,
                    new ArrayBlockingQueue<>(1),
                    Thread.ofVirtual().name("vue-renderer-", 0).factory(),
                    new ThreadPoolExecutor.AbortPolicy());

    /** 由 KaTeX 库和 equation.cjs 拼接而成的临时 Node.js 脚本。 */
    private Path script;

    /** 当前 KaTeX 公式进程，关闭后可在后续请求重建。 */
    private volatile Process worker;

    /** 发送 JSON 行给渲染进程的 UTF-8 管道。 */
    private BufferedWriter requests;

    /** 读取渲染进程 JSON 响应的 UTF-8 管道。 */
    private BufferedReader results;

    /**
     * 从站点设置选择 Node.js 可执行文件，首次渲染时再启动工作进程。
     *
     * @param json 处理渲染协议消息的 JSON 编解码服务
     * @param settings 提供站点运行参数和路径的配置对象
     */
    EquationRenderer(Database json, BlogSettings settings) {
        this.json = json;
        node = settings.get("BLOG_NODE", "node");
    }

    /**
     * 查看当前的渲染子进程，避免在检测时启动新的工作进程。
     *
     * @return 已启动的 Node.js 渲染进程仍在运行时为真
     */
    boolean running() {
        var current = worker;
        return current != null && current.isAlive();
    }

    /**
     * 将写作公式转为 MathML，排版错误时回退到安全文本。
     *
     * @param expression 不带定界符的公式内容
     * @param display 是否按独立块级公式排版
     * @return 公式的 MathML，排版失败时返回已转义的公式原文
     * @throws RendererException 工作进程启动失败、通信中断或响应超时
     */
    public String equation(String expression, boolean display) {
        try {
            return request(map("equation", expression, "display", display));
        } catch (RendererException e) {
            if (!e.startup) {
                return Pages.escape(expression);
            }
            throw e;
        }
    }

    /**
     * 串行向工作进程发送一行消息，在八秒内等待响应。
     *
     * @param message 发送给渲染进程的公式请求
     * @return 工作进程返回的公式标记
     * @throws RendererException 工作进程异常、渲染失败、线程中断或响应超时时
     */
    private synchronized String request(Map<String, Object> message) {
        try {
            if (worker == null || !worker.isAlive()) {
                start();
            }
            var source = requests;
            var sink = results;

            // 每个请求和响应各占一行，写入与读取必须串行配对。超时后重建进程，避免错读上一条响应。
            var line =
                    input.submit(
                                    () -> {
                                        source.write(json.json(message));
                                        source.newLine();
                                        source.flush();
                                        return sink.readLine();
                                    })
                            .get(RESPONSE_TIMEOUT_SECONDS, TimeUnit.SECONDS);
            if (line == null) {
                throw new IOException("Equation worker closed its output");
            }
            // 正常响应中的渲染错误属于当前输入，管道建立失败由下方统一重置。
            var result = json.jsonMap(line);
            if (result.get("html") instanceof String html) {
                return html;
            }
            throw new RendererException(
                    false, "Vue renderer: " + string(result.get("error")), null);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            reset();
            throw new RendererException(true, "Vue renderer interrupted", e);
        } catch (IOException
                | ExecutionException
                | TimeoutException
                | RejectedExecutionException e) {
            reset();
            throw new RendererException(true, "无法启动公式进程。请检查 Node.js 和 BLOG_NODE 配置。", e);
        }
    }

    /**
     * 从已打包资源取出脚本并启动 Node.js 渲染器。
     *
     * @throws IOException 无法释放渲染脚本、启动 Node.js 或打开通信管道时
     */
    private void start() throws IOException {
        reset();
        if (script == null) {
            script = Files.createTempFile("alexb-equation-", ".cjs");
            try (var output = Files.newOutputStream(script);
                    var library = new ClassPathResource("math/katex.min.js").getInputStream();
                    var workerScript = new ClassPathResource("math/equation.cjs").getInputStream()) {
                library.transferTo(output);
                output.write(10);
                workerScript.transferTo(output);
            } catch (IOException e) {
                Files.deleteIfExists(script);
                script = null;
                throw e;
            }
            script.toFile().deleteOnExit();
        }
        worker =
                new ProcessBuilder(node, script.toString())
                        .redirectError(ProcessBuilder.Redirect.INHERIT)
                        .start();
        requests = worker.outputWriter(StandardCharsets.UTF_8);
        results = worker.inputReader(StandardCharsets.UTF_8);
    }

    /** 终止异常或已不用的渲染子进程并置空管道。 */
    private void reset() {
        if (worker != null) {
            worker.destroyForcibly();
        }
        worker = null;
        requests = null;
        results = null;
    }

    /** 在应用关闭时释放进程、执行器和临时脚本。 */
    @PreDestroy
    synchronized void close() {
        reset();
        input.shutdownNow();
        if (script != null) {
            try {
                Files.deleteIfExists(script);
            } catch (IOException ignored) {
                // 工作进程和线程池已停止，临时脚本删除失败不应阻止容器关闭。
            }
        }
    }

    /**
     * 区分渲染内容错误与 Node.js 进程故障，供公式降级与工作进程重建使用。
     *
     * <p>创建日期 2026-12-10。
     *
     * @author Codex
     * @since 1.0.0
     */
    private static class RendererException extends RuntimeException {
        /** 固定异常对象的序列化版本。 */
        @java.io.Serial private static final long serialVersionUID = 1L;

        /** 是否属于工作进程启动或通信失败的标志。 */
        private final boolean startup;

        /**
         * 区分工作进程故障和模板内容错误，供公式降级与进程重启判断。
         *
         * @param startup 是否发生启动或通信故障
         * @param message 当前渲染步骤的失败说明
         * @param cause 原始异常，工作进程直接返回错误时可以为空
         */
        RendererException(boolean startup, String message, Throwable cause) {
            super(message, cause);
            this.startup = startup;
        }
    }
}
