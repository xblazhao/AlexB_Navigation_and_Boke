package cn.alexb.blog.web;

import static cn.alexb.blog.dao.Database.map;
import static cn.alexb.blog.dao.Database.string;

import cn.alexb.blog.dao.Database;
import cn.alexb.blog.security.SessionGate;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 首页待办与笔记本独立任务共用账号清单。身份来自会话或同步令牌，旧版本提交需重新合并。
 *
 * <p>创建日期 2027-01-01。
 *
 * @author Codex
 */
@RestController
final class PersonalTasks {
    /** 站点 PostgreSQL 实例。 */
    private final Database db;
    /** 沿用首页账号与笔记本同步身份校验。 */
    private final SessionGate access;

    /**
     * 与个人导航相同，新旧站点首次启动都创建所需的表。
     *
     * @param db 站点数据库
     * @param access 当前请求身份服务
     */
    PersonalTasks(Database db, SessionGate access) {
        this.db = db;
        this.access = access;
        db.execute("HomeAccountsMapper.initializePersonalTasks");
    }

    /**
     * 仅向登录的本人返回待办，不随公开首页或常规笔记快照下发。
     *
     * @param request 当前请求
     * @return 账号、修订号和有序任务清单
     */
    @GetMapping({"/account/tasks/", "/notebook-sync/v1/tasks"})
    ResponseEntity<?> read(HttpServletRequest request) {
        long owner = access.user(request).id();
        if (owner <= 0) {
            return error(401, "请先登录。");
        }
        // 每个账号保存一整份清单。首次读取还没有数据库记录，返回空数组和版本 0，让两端使用相同的起点。
        var row = db.optional("HomeAccountsMapper.personalTasks", owner);
        return ResponseEntity.ok(map(
                "owner", Long.toString(owner),
                "revision", row == null ? "0" : string(row.get("revision")),
                "items", row == null ? List.of() : db.jsonList(row.get("items"))));
    }

    /**
     * 按账号及版本原子写入整份清单，未收到确认的请求可在再次读取后安全合并。
     *
     * @param request 当前请求
     * @param payload 包含原账号、修订号和完整任务列表
     * @return 新版本，或需重新拉取的冲突提示
     */
    @PostMapping({"/account/tasks/", "/notebook-sync/v1/tasks"})
    ResponseEntity<?> save(HttpServletRequest request, @RequestBody Map<String, Object> payload) {
        long owner = access.user(request).id();
        if (owner <= 0) {
            return error(401, "请先登录。");
        }
        // 实际写入哪个账号由登录身份决定。请求里的 owner 只用于发现页面打开后发生的账号切换。
        if (!Long.toString(owner).equals(payload.get("owner"))) {
            return error(409, "登录账号已切换，请重新登录。");
        }
        long revision;
        try {
            revision = Long.parseLong(string(payload.get("revision")));
        } catch (NumberFormatException ex) {
            return error(400, "待办版本无效。");
        }
        if (revision < 0 || revision == Long.MAX_VALUE ||
                !(payload.get("items") instanceof List<?> items) || items.size() > 2000) {
            return error(400, "请检查版本，单个账号最多保存 2000 项任务。");
        }
        var cleaned = new ArrayList<Map<String, Object>>();
        var seen = new HashSet<String>();
        for (Object raw : items) {
            if (!(raw instanceof Map<?, ?> item)
                    || !(item.get("id") instanceof String id) || !id.matches("[a-zA-Z0-9_-]{1,96}")
                    || !seen.add(id) || !(item.get("text") instanceof String text)
                    || text.isBlank() || text.length() > 200 || !(item.get("done") instanceof Boolean done)
                    || !(item.get("priority") instanceof String priority)
                    || !Set.of("high", "normal", "low").contains(priority)
                    || !(item.get("due") instanceof String due) || !validDate(due)) {
                return error(400, "任务内容、日期、优先级或标识无效。");
            }
            cleaned.add(map("id", id, "text", text, "due", due, "done", done, "priority", priority));
        }
        // 只保存上面校验过的字段。若新增任务属性，网页、笔记本的 task-list.js 和这里要一起更新。
        String value = db.json(cleaned);
        int written = revision == 0
                ? db.execute("HomeAccountsMapper.insertPersonalTasks", owner, value)
                : db.execute("HomeAccountsMapper.updatePersonalTasks", value, owner, revision);
        // 两台设备可能同时读到版本 3。第一台提交后变成 4，另一台再用 3 更新会影响零行，需要重新拉取再合并。
        if (written != 1) {
            return error(409, "其他设备已修改清单，请刷新重试。");
        }
        return ResponseEntity.ok(map("owner", Long.toString(owner), "revision", Long.toString(revision + 1)));
    }

    /**
     * 检查不带时区的本地日历日期。
     *
     * @param value 可空的截止日
     * @return 是否为有效日期
     */
    private static boolean validDate(String value) {
        try {
            return value.isEmpty() || value.length() == 10 && LocalDate.parse(value).getYear() > 0;
        } catch (DateTimeParseException ex) {
            return false;
        }
    }

    /**
     * 两种客户端使用统一错误消息。
     *
     * @param status HTTP 状态
     * @param message 面向用户的提示
     * @return JSON 错误响应
     */
    private static ResponseEntity<?> error(int status, String message) {
        return ResponseEntity.status(status).body(map("message", message, "error", message));
    }
}
