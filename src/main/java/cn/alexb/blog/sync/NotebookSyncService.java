package cn.alexb.blog.sync;

import static cn.alexb.blog.dao.Database.*;

import cn.alexb.blog.config.BlogSettings;
import cn.alexb.blog.dao.Database;
import cn.alexb.blog.security.AccountDevices;
import cn.alexb.blog.security.SessionGate;
import cn.alexb.blog.security.SessionGate.Account;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.stereotype.Service;

import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.time.Instant;
import java.util.*;

/**
 * 提供同步会话能力、快照与防漏增量游标分页，以及网页端令牌、设备和信号状态逻辑。
 *
 * <p>游标按 xid 重叠窗口加 (entity_type, entity_id) keyset 分组分页，确保长事务延迟提交不被跳过。
 *
 * <p>创建日期 2026-12-30。
 *
 * @author AlexB
 */
@Service
public class NotebookSyncService {
    /** Mapper 命名空间前缀。 */
    private static final String M = "NotebookSyncMapper.";

    /** 令牌原文随机字节来源。 */
    private static final SecureRandom RANDOM = new SecureRandom();

    /** 增量游标编码使用的字符集。 */
    private static final Charset UTF8 = StandardCharsets.UTF_8;

    /** PostgreSQL 数据访问对象。 */
    private final Database db;

    /** 权威同步数据装载器。 */
    private final NotebookSyncStore store;

    /** 游标 JSON 编解码器。 */
    private final ObjectMapper json;

    /** 站点配置与公开来源解析。 */
    private final BlogSettings settings;

    /** 后台权限与令牌创建限流服务。 */
    private final SessionGate access;

    /**
     * 同步令牌权限不足异常。
     *
     * <p>创建日期 2026-12-30。
     *
     * @author AlexB
     */
    public static class ForbiddenException extends RuntimeException {
        /** 异常序列化版本。 */
        private static final long serialVersionUID = 1L;

        /**
         * 创建带中文说明的权限异常。
         *
         * @param message 拒绝原因
         */
        public ForbiddenException(String message) {
            super(message);
        }
    }

    /**
     * 同步目标不存在异常。
     *
     * <p>创建日期 2026-12-30。
     *
     * @author AlexB
     */
    public static class NotFoundException extends RuntimeException {
        /** 异常序列化版本。 */
        private static final long serialVersionUID = 1L;

        /**
         * 创建带中文说明的未找到异常。
         *
         * @param message 未找到说明
         */
        public NotFoundException(String message) {
            super(message);
        }
    }

    /**
     * 设备归属或状态冲突异常。
     *
     * <p>创建日期 2026-12-30。
     *
     * @author AlexB
     */
    public static class ConflictException extends RuntimeException {
        /** 异常序列化版本。 */
        private static final long serialVersionUID = 1L;

        /**
         * 创建带中文说明的冲突异常。
         *
         * @param message 冲突说明
         */
        public ConflictException(String message) {
            super(message);
        }
    }

    /**
     * 注入同步所需的存储、配置与权限服务。
     *
     * @param db PostgreSQL 数据访问对象
     * @param store 权威同步数据装载器
     * @param json 游标编解码器
     * @param settings 站点运行配置
     * @param access 后台身份与限流服务
     */
    public NotebookSyncService(
            Database db,
            NotebookSyncStore store,
            ObjectMapper json,
            BlogSettings settings,
            SessionGate access) {
        this.db = db;
        this.store = store;
        this.json = json;
        this.settings = settings;
        this.access = access;
    }

    /**
     * 返回客户端初始化所需的账号、模型权限及能力标志。
     *
     * @param account 当前工作人员账号
     * @return session 接口响应对象
     */
    public Map<String, Object> session(Account account) {
        var permissions = new TreeSet<String>(account.permissions());
        return map(
                "apiVersion", 1L,
                "serverId", store.serverId(),
                "idempotentActions", List.of("commentReply"),
                "serverTime", Instant.now().toString(),
                "user",
                        map(
                                "id", account.id(),
                                "name", account.name(),
                                "staff", account.staff(),
                                "superuser", account.superuser(),
                                "permissions", List.copyOf(permissions)),
                "capabilities",
                        map(
                                "personalTasks", true,
                                "canEditPosts", account.can("change_post"),
                                "canPublish", account.can("change_post"),
                                "canDeletePosts", account.can("delete_post"),
                                "canViewComments", account.view("comment"),
                                "canModerateComments", account.can("change_comment"),
                                "canEditSite", account.can("change_site"),
                                "canEditCategories", account.can("change_category"),
                                "canEditTags", account.can("change_tag"),
                                "canEditBooks", account.can("change_librarybook"),
                                "canEditPages", account.can("change_page"),
                                "canEditProjects", account.can("change_project"),
                                "canEditLinks", account.can("change_link"),
                                "canViewDrive", account.view("drivefile"),
                                "canUploadDrive", account.can("add_drivefile"),
                                "isSuperuser", account.superuser(),
                                "serverOrigin", serverOrigin()),
                "cursorHighWater", store.highWater());
    }

    /**
     * 计算用于展示的公网来源地址。
     *
     * @return 配置的公网根地址或空字符串
     */
    private String serverOrigin() {
        String configured = settings.get("SITE_URL", "").strip();
        return (configured.isEmpty() ? settings.property("blog.site-url") : configured).replaceAll("/+$", "");
    }

    /**
     * 按实体状态表 keyset 分页返回快照，包含墓碑并为无权查看的墓碑返回通用形态。
     *
     * @param afterType 上一页最后扫描到的实体类型
     * @param afterId 上一页最后扫描到的实体键
     * @param limit 单页最多扫描的状态行数
     * @param highWater 本轮快照高水位，空表示新一轮
     * @param account 当前工作人员账号
     * @return 快照分页响应
     */
    public Map<String, Object> snapshot(
            String afterType, String afterId, int limit, String highWater, Account account) {
        return db.transaction(() -> {
            db.execute(M + "setReadSnapshot");
            return snapshotPage(afterType, afterId, limit, highWater, account);
        });
    }

    /**
     * 在同一个数据库快照中读取版本和正文，防止并发提交导致版本及负载错配。
     *
     * @param afterType 上一页最后扫描的类型
     * @param afterId 上一页最后扫描的实体键
     * @param limit 单页最大扫描数
     * @param highWater 首次读取时取得的同步水位
     * @param account 当前工作人员
     * @return 快照分页响应
     */
    private Map<String, Object> snapshotPage(
            String afterType, String afterId, int limit, String highWater, Account account) {
        int pageSize = limit <= 0 ? 200 : Math.min(limit, 500);
        String startType = afterType == null ? "" : afterType;
        String startId = afterId == null ? "" : afterId;
        String water = highWater == null || highWater.isBlank() ? store.highWater() : highWater;
        var rows = db.rows(M + "statePage", startType, startId, pageSize + 1);
        int scanned = Math.min(pageSize, rows.size());
        var items = new ArrayList<Map<String, Object>>();
        for (int i = 0; i < scanned; i++) {
            var row = rows.get(i);
            String type = string(row.get("entity_type"));
            String id = string(row.get("entity_id"));
            long version = number(row.get("version"));
            if ("site_presentation".equals(type) && !account.superuser()) {
                continue;
            }
            if (!store.ownedByAccount(type, id, account)) {
                continue;
            }
            try {
                if (!store.existsRow(type, id)) {
                    items.add(tombstone(type, id, version));
                    continue;
                }
                var item = store.loadItem(type, id, account, null);
                if (item != null) {
                    items.add(item);
                }
            } catch (NumberFormatException ignored) {
                // 历史脏键不阻塞其余实体同步。
            }
        }
        String nextType = rows.isEmpty() ? startType : string(rows.get(scanned - 1).get("entity_type"));
        String nextId = rows.isEmpty() ? startId : string(rows.get(scanned - 1).get("entity_id"));
        boolean done = rows.size() <= pageSize;
        return map(
                "items", items,
                "nextType", nextType,
                "nextId", nextId,
                "done", done,
                "highWater", water);
    }

    /**
     * 构造快照中账号无查看权限或已物理删除行的通用墓碑。
     *
     * @param type 实体类型
     * @param id 实体字符串键
     * @param version 状态版本号
     * @return 通用墓碑 SyncItem
     */
    public static Map<String, Object> tombstone(String type, String id, long version) {
        return map(
                "type", type,
                "id", id,
                "version", version,
                "deleted", true,
                "seq", 0L,
                "origin", "tombstone",
                "data", null);
    }

    /**
     * 按实体类型和主键分页读取变更。续页沿用首页快照的 xmin，末页将它作为下一轮起点。
     * 后续快照可能读到新提交的实体，下一轮允许重复返回，以免跳过延迟提交的事务。
     *
     * @param after 首次同步可留空，之后传入上次响应的数字水位或续页游标
     * @param pageToken 可选显式续页参数
     * @param limit 单页实体组数，非正数采用 200，最多 500
     * @param account 当前工作人员账号
     * @return 当前账号可读的实体和下一页游标，水位失效时要求重新获取快照
     */
    public Map<String, Object> changes(
            String after, String pageToken, int limit, Account account) {
        return db.transaction(() -> {
            db.execute(M + "setReadSnapshot");
            return changesPage(after, pageToken, limit, account);
        });
    }

    /**
     * 在同一个数据库快照中读取增量页及实体版本。
     *
     * @param after 起始水位或续页游标
     * @param pageToken 可选显式续页游标
     * @param limit 单页最大实体组数
     * @param account 当前工作人员
     * @return 增量分页响应
     */
    private Map<String, Object> changesPage(
            String after, String pageToken, int limit, Account account) {
        int pageSize = limit <= 0 ? 200 : Math.min(limit, 500);
        String token = pageToken != null && !pageToken.isBlank() ? pageToken : after;
        long sinceXid;
        long toXid;
        String lastType = "";
        String lastId = "";
        long currentWater = Long.parseLong(store.highWater());
        if (token == null || token.isBlank() || token.matches("[0-9]+")) {
            sinceXid = token == null || token.isBlank() ? 0L : parseUnsigned(token);
            toXid = currentWater;
        } else {
            var state = decodeCursor(token);
            sinceXid = longField(state.get("sinceXid"));
            toXid = longField(state.get("toXid"));
            lastType = string(state.get("lastType"));
            lastId = string(state.get("lastId"));
        }
        var pruned = db.optional(M + "metaGet", "pruned_before_xid");
        if (sinceXid > toXid || toXid > currentWater
                || (pruned != null && sinceXid < Long.parseLong(string(pruned.get("value"))))) {
            return map(
                    "items", List.of(),
                    "nextCursor", Long.toString(currentWater),
                    "hasMore", false,
                    "resetRequired", true);
        }
        // 同一篇文章可能保存了多次，先按实体分组。额外多取一组只用来判断是否还有下一页。
        var groups = db.rows(M + "changeGroups", sinceXid, lastType, lastId, pageSize + 1);
        int count = Math.min(pageSize, groups.size());
        Map<Long, Map<String, Object>> representatives = new HashMap<>();
        if (count > 0) {
            var seqs = new ArrayList<Long>();
            for (int i = 0; i < count; i++) {
                seqs.add(number(groups.get(i).get("max_seq")));
            }
            for (var change : db.rows(M + "changesBySeqs", seqs)) {
                representatives.put(number(change.get("seq")), change);
            }
        }
        var items = new ArrayList<Map<String, Object>>();
        for (int i = 0; i < count; i++) {
            var group = groups.get(i);
            String type = string(group.get("entity_type"));
            String id = string(group.get("entity_id"));
            var rep = representatives.get(number(group.get("max_seq")));
            try {
                var item = store.loadItem(type, id, account, rep);
                if (item != null) {
                    items.add(item);
                }
            } catch (NumberFormatException ignored) {
                // 无效历史键跳过，游标仍按组边界推进。
            }
        }
        // 有些记录会因权限等原因被跳过。是否翻页看扫描到的分组数，不能只看返回给客户端的条数。
        boolean hasMore = groups.size() > pageSize;
        String nextCursor;
        if (hasMore && count > 0) {
            var tail = groups.get(count - 1);
            nextCursor =
                    encodeCursor(
                            map(
                                    "sinceXid", Long.toString(sinceXid),
                                    "toXid", Long.toString(toXid),
                                    "lastType", string(tail.get("entity_type")),
                                    "lastId", string(tail.get("entity_id"))));
        } else {
            // 末页不再需要记住上一条记录的类型和编号，只保留下一轮从哪个事务号开始查。
            nextCursor = Long.toString(toXid);
        }
        return map(
                "items", items,
                "nextCursor", nextCursor,
                "hasMore", hasMore,
                "resetRequired", false);
    }

    /**
     * 把游标状态编码为无填充 base64url JSON。
     *
     * @param state 游标字段映射
     * @return opaque 游标字符串
     */
    private String encodeCursor(Map<String, Object> state) {
        return Base64.getUrlEncoder()
                .withoutPadding()
                .encodeToString(db.json(state).getBytes(UTF8));
    }

    /**
     * 解析续页游标为字段映射，非法编码抛出可读参数错误。
     *
     * @param token base64url 游标
     * @return 游标字段映射
     */
    private Map<String, Object> decodeCursor(String token) {
        try {
            byte[] decoded = Base64.getUrlDecoder().decode(token);
            return json.readValue(decoded, new TypeReference<Map<String, Object>>() {});
        } catch (Exception failure) {
            throw new IllegalArgumentException("同步游标无效，请使用 snapshot 重新同步。");
        }
    }

    /**
     * 解析非负长整数游标字段，兼容 JSON 数字与字符串。
     *
     * @param value JSON 中的数值或字符串
     * @return 非负长整数
     */
    private static long longField(Object value) {
        long parsed = value instanceof Number n ? n.longValue() : Long.parseLong(string(value));
        if (parsed < 0) {
            throw new IllegalArgumentException("游标水位不能为负数。");
        }
        return parsed;
    }

    /**
     * 解析纯数字水位字符串。
     *
     * @param text 纯数字字符串
     * @return 非负长整数
     */
    private static long parseUnsigned(String text) {
        try {
            return longField(text);
        } catch (NumberFormatException failure) {
            throw new IllegalArgumentException("同步水位格式无效。");
        }
    }

    /**
     * 读取当前手动同步信号行及最大变更序号。
     *
     * @return 包含 maxSeq 和 signalSeq 的状态映射
     */
    public Map<String, Object> signalStatus() {
        var row = db.optional(M + "signalStatus");
        return map(
                "maxSeq", row == null ? 0L : number(row.get("max_seq")),
                "signalSeq", row == null ? 0L : number(row.get("signal_seq")));
    }

    /**
     * 读取当前账号和设备可接收的最近同步请求序号。
     *
     * @param ownerId 当前账号
     * @param deviceId 设备标识，网页端传空字符串查看账号请求
     * @return 当前可接收的信号序号
     */
    public long currentSignalSeq(long ownerId, String deviceId) {
        var request = db.optional(M + "latestRequest", ownerId, deviceId);
        return request == null ? 0L : number(request.get("seq"));
    }

    /**
     * 组装网页按钮与状态面板需要的状态快照。
     *
     * @param user 当前工作人员账号
     * @param includeTokens 是否返回本账号的配对令牌概况
     * @return status 接口响应
     */
    public Map<String, Object> webStatus(Account user, boolean includeTokens) {
        var devices =
                db.rows(M + "deviceListByOwner", user.id()).stream()
                        .map(
                                row ->
                                        map(
                                                "deviceId", row.get("device_id"),
                                                "label", row.get("label"),
                                                "lastSeenAt", NotebookSyncStore.iso(row.get("last_seen_at")),
                                                "lastSyncAt", NotebookSyncStore.iso(row.get("last_sync_at")),
                                                "state", row.get("state"),
                                                "message", row.get("message"),
                                                "pendingCount", number(row.get("pending_count")),
                                                "conflictCount", number(row.get("conflict_count")),
                                                "signalSeq", number(row.get("signal_seq")),
                                                "requestedSignalSeq", number(row.get("requested_seq")),
                                                "credential", row.get("credential"),
                                                "online", flag(row.get("online"))))
                        .toList();
        var tokens = includeTokens
                ? db.rows(M + "tokenListByOwner", user.id()).stream()
                        .map(
                                row ->
                                        map(
                                                "id", row.get("id"),
                                                "name", row.get("name"),
                                                "deviceId", row.get("device_id"),
                                                "hint", row.get("token_hint"),
                                                "createdAt", NotebookSyncStore.iso(row.get("created_at")),
                                                "lastUsedAt", NotebookSyncStore.iso(row.get("last_used_at")),
                                                "expiresAt", NotebookSyncStore.iso(row.get("expires_at")),
                                                "revokedAt", NotebookSyncStore.iso(row.get("revoked_at"))))
                        .toList()
                : List.of();
        var signal = db.optional(M + "latestRequest", user.id(), "");
        return map(
                "serverTime", Instant.now().toString(),
                "onlineCount", devices.stream().filter(row -> flag(row.get("online"))).count(),
                "devices", devices,
                "signal",
                        signal == null
                                ? map(
                                        "seq", 0L,
                                        "kind", "manual-sync",
                                        "origin", "",
                                        "postId", null,
                                        "changedAt", null)
                                : map(
                                        "seq", number(signal.get("seq")),
                                        "kind", "manual-sync",
                                        "origin", "web:" + user.id(),
                                        "postId", signal.get("post_id"),
                                        "targetDeviceId", signal.get("device_id"),
                                        "changedAt", NotebookSyncStore.iso(signal.get("changed_at"))),
                "tokens", tokens);
    }

    /**
     * 为当前工作人员生成只返回一次的 Bearer 令牌并保存 SHA-256 摘要。
     *
     * @param req 当前 HTTP 请求
     * @param user 当前工作人员账号
     * @param body 名称、可选设备标识和有效天数参数
     * @return 含原文令牌与配对信息的响应
     */
    public Map<String, Object> createToken(
            HttpServletRequest req, Account user, Map<String, Object> body) {
        if (!access.rate(req, "sync-token-create", 20, 3600)) {
            throw new RateLimitedException("令牌创建过于频繁，请一小时后再试。");
        }
        String name = body.get("name") == null ? "本地笔记本" : string(body.get("name")).strip();
        if (name.isEmpty()) {
            name = "本地笔记本";
        }
        if (name.length() > 80) {
            throw new IllegalArgumentException("令牌名称最多 80 个字符。");
        }
        String deviceId =
                body.get("deviceId") == null || string(body.get("deviceId")).isBlank()
                        ? UUID.randomUUID().toString()
                        : string(body.get("deviceId")).strip();
        if (deviceId.length() > 80) {
            throw new IllegalArgumentException("设备标识最多 80 个字符。");
        }
        Integer days = null;
        Object rawDays = body.get("expiresDays");
        if (rawDays != null && !string(rawDays).isBlank()) {
            try {
                int value = Integer.parseInt(string(rawDays));
                if (value < 1 || value > 3650) {
                    throw new NumberFormatException();
                }
                days = value;
            } catch (NumberFormatException failure) {
                throw new IllegalArgumentException("有效天数须为 1 到 3650 的整数。");
            }
        }
        byte[] secret = new byte[32];
        RANDOM.nextBytes(secret);
        String raw = "abn_" + Base64.getUrlEncoder().withoutPadding().encodeToString(secret);
        String id = UUID.randomUUID().toString();
        Instant now = Instant.now();
        Instant expires = days == null ? null : now.plusSeconds(days * 86_400L);
        db.execute(
                M + "tokenInsert",
                id,
                user.id(),
                name,
                deviceId,
                AccountDevices.digest(raw),
                raw.substring(raw.length() - 8),
                now,
                expires);
        String siteUrl = settings.get("SITE_URL", "").replaceAll("/+$", "");
        String serverUrl = siteUrl.isBlank() ? settings.origin(req) : siteUrl;
        return map(
                "token", raw,
                "id", id,
                "deviceId", deviceId,
                "name", name,
                "pairing",
                        map(
                                "serverUrl", serverUrl,
                                "token", raw,
                                "deviceId", deviceId,
                                "name", name));
    }

    /**
     * 撤销当前账号自己的令牌，超级管理员也可撤销任意令牌。
     *
     * @param user 当前工作人员账号
     * @param body 包含令牌 id 的请求体
     * @return 撤销成功响应
     */
    public Map<String, Object> revokeToken(Account user, Map<String, Object> body) {
        String id = string(body.get("id")).strip();
        if (id.isEmpty()) {
            throw new IllegalArgumentException("请指定要撤销的令牌。");
        }
        int changed = db.execute(M + "tokenRevoke", id, user.id(), user.superuser());
        if (changed == 0) {
            throw new NotFoundException("令牌不存在或无权撤销。");
        }
        return map("ok", true);
    }

    /**
     * 递增手动同步信号序号并记录触发来源与可选文章，SSE 轮询器随后广播 change。
     *
     * @param user 当前工作人员账号
     * @param body 可选文章编号与目标设备标识
     * @return 新信号序号、设备名单与在线状态
     */
    public Map<String, Object> bumpSignal(Account user, Map<String, Object> body) {
        Long postId = null;
        Object rawPost = body.get("postId");
        if (rawPost != null && !string(rawPost).isBlank()) {
            long parsed;
            try {
                parsed = Long.parseLong(string(rawPost));
            } catch (NumberFormatException failure) {
                throw new IllegalArgumentException("postId 必须是正整数。");
            }
            if (!user.view("post") || parsed <= 0 || db.optional(M + "rowById", "blog_post", parsed) == null) {
                throw new NotFoundException("指定的文章不存在。");
            }
            postId = parsed;
        }
        String target = string(body.get("targetDeviceId")).strip();
        var devices = db.rows(M + "deviceListByOwner", user.id());
        var online = devices.stream().filter(row -> flag(row.get("online")))
                .map(row -> string(row.get("device_id"))).toList();
        if (!target.isEmpty() && devices.stream().noneMatch(row -> target.equals(row.get("device_id")))) {
            throw new NotFoundException("当前账号没有这台笔记本设备。");
        }
        var request = db.optional(M + "createSyncRequest", user.id(), target, postId);
        return map(
                "ok", true, "signalSeq", number(request.get("seq")), "onlineCount", online.size(),
                "onlineTargetCount", target.isEmpty() ? online.size() : (online.contains(target) ? 1 : 0),
                "targetDeviceIds", target.isEmpty() ? online : List.of(target));
    }

    /**
     * 更新本设备心跳与同步状态；设备归属其他账号时抛出 409 冲突。
     *
     * @param user 当前工作人员账号
     * @param body 心跳字段
     * @param tokenId 当前认证令牌标识，使用会话时为 null
     * @return 心跳确认响应
     */
    public Map<String, Object> heartbeat(Account user, Map<String, Object> body, Object tokenId) {
        String deviceId = string(body.get("deviceId")).strip();
        if (deviceId.isEmpty() || deviceId.length() > 80) {
            throw new IllegalArgumentException("deviceId 不能为空且最多 80 个字符。");
        }
        long signalSeq = currentSignalSeq(user.id(), deviceId);
        upsertDevice(user, deviceId, body, tokenId, signalSeq);
        return map(
                "ok", true,
                "serverTime", Instant.now().toString(),
                "signalSeq", signalSeq,
                "online", true);
    }

    /**
     * SSE 建立连接时登记设备在线时间，已有其他账号同名设备时抛出冲突。
     *
     * @param user 当前工作人员账号
     * @param deviceId 设备标识，为空时跳过设备登记
     * @param label 可选设备显示名称
     * @param tokenId 当前认证令牌标识
     */
    public void touchDeviceOnConnect(Account user, String deviceId, String label, Object tokenId) {
        if (deviceId == null || deviceId.isBlank()) {
            return;
        }
        String clean = deviceId.strip();
        if (clean.length() > 80) {
            throw new IllegalArgumentException("设备标识最多 80 个字符。");
        }
        upsertDevice(user, clean, map("label", label), tokenId, 0L);
    }

    /**
     * 合并现有设备字段后写入设备状态表，严格核对设备归属。
     *
     * @param user 当前账号
     * @param deviceId 设备标识
     * @param body 本次提交的部分字段
     * @param tokenId 当前认证令牌标识
     * @param signalSeq 本设备已收到的最新服务端请求
     */
    private void upsertDevice(
            Account user, String deviceId, Map<String, Object> body, Object tokenId, long signalSeq) {
        Object pending = body.get("pendingCount");
        Object conflicts = body.get("conflictCount");
        Long ack = body.get("signalSeq") == null ? null : nonNegative(body.get("signalSeq"));
        Object lastSyncParam = body.get("lastSyncAt") != null ? instant(body.get("lastSyncAt")) : null;
        int changed = db.execute(
                M + "deviceUpsert",
                deviceId,
                user.id(),
                boundedField(body.get("label"), 120),
                lastSyncParam,
                boundedField(body.get("cursor"), 4000),
                boundedField(body.get("state"), 32),
                boundedField(body.get("message"), 300),
                pending == null ? null : (int) Math.min(Integer.MAX_VALUE, nonNegative(pending)),
                conflicts == null ? null : (int) Math.min(Integer.MAX_VALUE, nonNegative(conflicts)),
                ack == null || ack > signalSeq ? null : ack,
                tokenId);
        if (changed == 0) {
            throw new ConflictException("设备标识已被其他账号使用。");
        }
    }

    /**
     * 保留省略字段的空值，让数据库合并并发的心跳和连接通知。
     *
     * @param value 当前字段值
     * @param max 最大字符数
     * @return 有长度限制的字段，省略时为 null
     */
    private static String boundedField(Object value, int max) {
        return value == null ? null : limit(string(value).strip(), max);
    }

    /**
     * 解析非负整数上报值。
     *
     * @param raw 请求中的数值
     * @return 非负长整数
     */
    private static long nonNegative(Object raw) {
        try {
            long value = raw instanceof Number n ? n.longValue() : Long.parseLong(string(raw));
            return Math.max(0L, value);
        } catch (NumberFormatException failure) {
            throw new IllegalArgumentException("计数与序号字段必须是非负整数。");
        }
    }

    /**
     * 截取字符串前 max 个 UTF-16 字符。
     *
     * @param value 原始字符串
     * @param max 最大长度
     * @return 截取后的字符串
     */
    private static String limit(String value, int max) {
        if (value == null) {
            return "";
        }
        return value.length() <= max ? value : value.substring(0, max);
    }

    /**
     * 限流超出的内部信号，映射为 HTTP 429。
     *
     * <p>创建日期 2026-12-30。
     *
     * @author AlexB
     */
    public static class RateLimitedException extends RuntimeException {
        /** 异常序列化版本。 */
        private static final long serialVersionUID = 1L;

        /**
         * 创建限流异常。
         *
         * @param message 提示文字
         */
        public RateLimitedException(String message) {
            super(message);
        }
    }
}
