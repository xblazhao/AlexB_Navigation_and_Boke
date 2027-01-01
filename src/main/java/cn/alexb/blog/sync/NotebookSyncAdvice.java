package cn.alexb.blog.sync;

import cn.alexb.blog.dao.Database.DatabaseException;
import cn.alexb.blog.sync.NotebookSyncService.*;

import jakarta.servlet.http.HttpServletResponse;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.MissingServletRequestParameterException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.multipart.MaxUploadSizeExceededException;
import org.springframework.web.servlet.resource.NoResourceFoundException;

import java.util.Map;

/**
 * 统一把同步包控制器异常转换为无页面模型、无 X-Blog-View 的 JSON 错误响应。
 *
 * <p>创建日期 2026-12-30。
 *
 * @author AlexB
 */
@RestControllerAdvice(basePackages = "cn.alexb.blog.sync")
public class NotebookSyncAdvice {
    /** 日志记录器。 */
    private static final Logger LOG = LoggerFactory.getLogger(NotebookSyncAdvice.class);

    /**
     * 参数或业务校验错误映射为 400。
     *
     * @param failure 参数异常
     * @return 中文 message JSON
     */
    @ExceptionHandler({IllegalArgumentException.class, MaxUploadSizeExceededException.class})
    public ResponseEntity<Map<String, Object>> badRequest(Exception failure) {
        String message =
                failure.getMessage() == null || failure.getMessage().isBlank()
                        ? "提交的数据参数不正确。"
                        : failure.getMessage();
        return ResponseEntity.status(HttpStatus.BAD_REQUEST)
                .contentType(MediaType.APPLICATION_JSON)
                .header(HttpHeaders.CACHE_CONTROL, "no-store")
                .body(Map.of("code", "VALIDATION_ERROR", "message", message));
    }

    /**
     * 数据库约束异常展开底层 PostgreSQL SQLState 后映射为 400 VALIDATION_ERROR。
     *
     * @param failure 数据库包装异常
     * @return 具体中文约束错误或 500 响应
     */
    @ExceptionHandler(DatabaseException.class)
    public ResponseEntity<Map<String, Object>> database(DatabaseException failure) {
        String constraintMessage = NotebookSyncSqlErrors.validationMessage(failure);
        if (constraintMessage != null) {
            return ResponseEntity.status(HttpStatus.BAD_REQUEST)
                    .contentType(MediaType.APPLICATION_JSON)
                    .header(HttpHeaders.CACHE_CONTROL, "no-store")
                    .body(Map.of("code", "VALIDATION_ERROR", "message", constraintMessage));
        }
        LOG.warn("笔记本同步数据库写入失败：{}", failure.toString());
        return error(HttpStatus.INTERNAL_SERVER_ERROR, "数据库操作暂时失败，请稍后重试。");
    }

    /**
     * 请求体或查询参数格式错误映射为 400。
     *
     * @param failure 参数绑定异常
     * @return 中文 message JSON
     */
    @ExceptionHandler({
        HttpMessageNotReadableException.class,
        MissingServletRequestParameterException.class,
        MethodArgumentTypeMismatchException.class
    })
    public ResponseEntity<Map<String, Object>> unreadable(Exception failure) {
        return error(HttpStatus.BAD_REQUEST, "请求参数缺失或 JSON 格式不正确。");
    }

    /**
     * 权限不足映射为 403。
     *
     * @param failure 权限异常
     * @return 中文 message JSON
     */
    @ExceptionHandler(ForbiddenException.class)
    public ResponseEntity<Map<String, Object>> forbidden(ForbiddenException failure) {
        return error(HttpStatus.FORBIDDEN, failure.getMessage());
    }

    /**
     * 目标不存在映射为 404。
     *
     * @param failure 未找到异常
     * @return 中文 message JSON
     */
    @ExceptionHandler({NotFoundException.class, NoResourceFoundException.class})
    public ResponseEntity<Map<String, Object>> missing(Exception failure) {
        return error(HttpStatus.NOT_FOUND, "请求的资源不存在。");
    }

    /**
     * 状态或归属冲突映射为 409。
     *
     * @param failure 冲突异常
     * @return 中文 message JSON
     */
    @ExceptionHandler(ConflictException.class)
    public ResponseEntity<Map<String, Object>> conflict(ConflictException failure) {
        return error(HttpStatus.CONFLICT, failure.getMessage());
    }

    /**
     * 频率限制映射为 429。
     *
     * @param failure 限流异常
     * @return 中文 message JSON
     */
    @ExceptionHandler(RateLimitedException.class)
    public ResponseEntity<Map<String, Object>> limited(RateLimitedException failure) {
        return error(HttpStatus.TOO_MANY_REQUESTS, failure.getMessage());
    }

    /**
     * 浏览器切换页面后旧的事件流可能在下一次推送时断开，已提交的流无法再写入 JSON 错误。
     *
     * @param failure 连接读写异常
     * @param response 当前响应
     * @return 已发送的事件流结束，其他 I/O 错误仍交给常规错误处理
     */
    @ExceptionHandler(java.io.IOException.class)
    public ResponseEntity<Map<String, Object>> streamClosed(
            java.io.IOException failure, HttpServletResponse response) {
        if (response.isCommitted() && response.getContentType() != null
                && response.getContentType().startsWith(MediaType.TEXT_EVENT_STREAM_VALUE)) {
            LOG.debug("同步事件流连接已结束。", failure);
            return null;
        }
        return serverError(failure);
    }

    /**
     * 兜底服务器异常映射为 500 JSON，避免跳转到渲染页面模型的 /error。
     *
     * @param failure 未预期异常
     * @return 中文 message JSON
     */
    @ExceptionHandler(Exception.class)
    public ResponseEntity<Map<String, Object>> serverError(Exception failure) {
        LOG.warn("笔记本同步请求处理失败：{}", failure.toString());
        return error(HttpStatus.INTERNAL_SERVER_ERROR, "笔记本同步服务暂时无法完成请求，请稍后重试。");
    }

    /**
     * 构造统一的 JSON 错误响应实体。
     *
     * @param status HTTP 状态码
     * @param message 中文提示文本
     * @return 响应实体
     */
    private static ResponseEntity<Map<String, Object>> error(HttpStatus status, String message) {
        return ResponseEntity.status(status)
                .contentType(MediaType.APPLICATION_JSON)
                .header(HttpHeaders.CACHE_CONTROL, "no-store")
                .body(Map.of("message", message == null ? "请求无法处理。" : message));
    }
}
