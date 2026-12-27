package cn.alexb.blog;

import static cn.alexb.blog.Database.*;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.*;

/**
 * 按账号分别保存阅读记录和专栏订阅。取消收藏或移出稍后读也保留变更时间，防止离线设备恢复旧状态。
 *
 * <p>创建日期 2026-12-14。
 *
 * @author AlexB
 * @since 1.0.0
 */
@RestController
class ReaderSync {
    /** 一条阅读状态的最大字符串长度，正文不随进度上传。 */
    private static final int MAX_PROGRESS_LENGTH = 4096;

    /** 允许设备时钟最多快五分钟，防止未来时间覆盖后续修改。 */
    private static final long CLOCK_TOLERANCE_MILLIS = 300_000L;

    /** 按账号和条目标识保存阅读快照的数据库访问服务。 */
    private final Database db;

    /** 会话决定所属账号，客户端不能传入其他用户的编号。 */
    private final SessionGate access;

    /**
     * 补建独立进度表，不改写历史业务表。
     *
     * @param db 站点业务数据的 JDBC 访问服务
     * @param access 当前账号和后台访问权限的查询入口
     */
    ReaderSync(Database db, SessionGate access) {
        this.db = db;
        this.access = access;
        db.execute(
                """
                create table if not exists blog_reader_progress(
                  owner_id bigint not null references auth_user(id) on delete cascade,
                  item varchar(100) not null, changed bigint not null, payload text not null,
                  primary key(owner_id,item))
                """);
    }

    /**
     * 查询当前账号的快照，首屏脚本在恢复阅读位置前合并。
     *
     * @param owner 当前已登录账号的主键
     * @return 该用户全部进度条目及其最后修改时间
     */
    List<Map<String, Object>> records(long owner) {
        return db.rows(
                        "select item,changed,payload from blog_reader_progress where owner_id=?",
                        owner)
                .stream()
                .filter(
                        row -> {
                            String item = string(row.get("item"));
                            if (item.startsWith("series:")) {
                                return true;
                            }
                            String[] parts = item.split(":", 2);
                            if (parts.length != 2) {
                                return false;
                            }
                            try {
                                return db.optional(
                                                "select id from blog_post where id=? and "
                                                        + BlogContent.PUBLIC,
                                                Long.parseLong(parts[1]),
                                                java.time.Instant.now())
                                        != null;
                            } catch (NumberFormatException ex) {
                                return false;
                            }
                        })
                .toList();
    }

    /**
     * 保存专栏订阅状态。重新加载目录时可在任意设备看到更新。
     *
     * @param owner 当前账号
     * @param slug 已确认存在的专栏标识
     * @param subscribe 当前是否订阅
     */
    void subscribe(long owner, String slug, boolean subscribe) {
        db.execute(
                """
                insert into blog_reader_progress(owner_id,item,changed,payload) values(?,?,?,?)
                on conflict(owner_id,item) do update set changed=excluded.changed,payload=excluded.payload
                """,
                owner,
                "series:" + slug,
                System.currentTimeMillis(),
                Boolean.toString(subscribe));
    }

    /**
     * 按服务端接收顺序保存读者进度，避免客户端时钟偏差静默丢弃修改。
     *
     * @param request 当前 HTTP 请求
     * @param item 文章的同步键
     * @param changed 浏览器记录的修改时间，仅用于格式和时钟范围校验
     * @param payload 文章阅读状态的 JSON 文本
     * @param owner 新客户端发送当前页面的账号编号，防止换号后提交旧记录
     * @return 接收成功返回 204，数据无效返回 400，无权同步返回 403
     */
    @PostMapping({"/account/reader-progress/", "/admin/reader-progress/"})
    ResponseEntity<Void> save(
            HttpServletRequest request,
            @RequestParam String item,
            @RequestParam long changed,
            @RequestParam String payload,
            @RequestParam(name = "owner", required = false) Long owner) {
        var user = access.user(request);
        if (user.id() <= 0) {
            return ResponseEntity.status(403).build();
        }
        if ("/account/reader-progress/".equals(request.getRequestURI())
                && (owner == null || owner != user.id())) {
            return ResponseEntity.status(409).build();
        }
        if (payload.length() > MAX_PROGRESS_LENGTH
                || changed <= 0
                || changed > System.currentTimeMillis() + CLOCK_TOLERANCE_MILLIS
                || !item.matches("(read|star|later):[0-9]{1,19}")) {
            return ResponseEntity.badRequest().build();
        }
        var entry = db.jsonMap(payload);
        long postId;
        try {
            postId = Long.parseLong(item.split(":")[1]);
        } catch (NumberFormatException e) {
            return ResponseEntity.badRequest().build();
        }
        if (!string(entry.get("path")).matches("/post/[^/?#\\\\]+/")
                || db.optional(
                                "select id from blog_post where id=? and " + BlogContent.PUBLIC,
                                postId,
                                java.time.Instant.now())
                        == null) {
            return ResponseEntity.badRequest().build();
        }
        long accepted = System.currentTimeMillis();
        db.execute(
                """
                insert into blog_reader_progress(owner_id,item,changed,payload) values(?,?,?,?)
                on conflict(owner_id,item) do update set changed=excluded.changed,payload=excluded.payload
                """,
                user.id(),
                item,
                accepted,
                payload);
        return ResponseEntity.noContent().build();
    }
}
