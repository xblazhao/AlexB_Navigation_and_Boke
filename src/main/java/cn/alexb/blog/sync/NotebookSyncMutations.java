package cn.alexb.blog.sync;

import static cn.alexb.blog.dao.Database.*;

import cn.alexb.blog.dao.Database;
import cn.alexb.blog.manager.AssetStore;
import cn.alexb.blog.security.SessionGate.Account;
import cn.alexb.blog.service.HomeTools;
import cn.alexb.blog.service.PostDeletion;
import cn.alexb.blog.service.PostDrafts;
import cn.alexb.blog.service.PostEditing;
import cn.alexb.blog.service.Projects;
import cn.alexb.blog.service.SitePresentation;
import cn.alexb.blog.web.CommentThreads;
import cn.alexb.blog.web.ReaderPages;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.*;

/**
 * 在独立事务中执行单批最多 50 条同步写入，负责行锁优先的 CAS、幂等回放、客户端键映射与重试。
 *
 * <p>锁顺序始终先锁业务主表行，再读取 blog_sync_entity_state 版本，不获取全局 advisory 锁。
 *
 * <p>创建日期 2026-12-30。
 *
 * @author AlexB
 */
@Component
public class NotebookSyncMutations {
    /** Mapper 命名空间前缀。 */
    private static final String M = "NotebookSyncMapper.";

    /** 单批变更条数上限。 */
    private static final int MAX_BATCH = 50;

    /** 变更日志记录器。 */
    private static final Logger LOG = LoggerFactory.getLogger(NotebookSyncMutations.class);

    /** 具有数字 id 主键的可写业务表映射。 */
    private static final Map<String, String> NUMERIC_TABLES =
            Map.of(
                    "post", "blog_post",
                    "category", "blog_category",
                    "tag", "blog_tag",
                    "library_book", "blog_librarybook",
                    "page", "blog_page",
                    "project", "blog_project",
                    "link", "blog_link",
                    "comment", "blog_comment",
                    "drive_file", "blog_drivefile");

    /** 允许写入重定向表的模型键集合。 */
    private static final Set<String> REDIRECT_MODELS =
            Set.of("category", "tag", "librarybook", "page", "series");

    /** PostgreSQL 数据访问对象。 */
    private final Database db;

    /** 权威 SyncItem 读取器。 */
    private final NotebookSyncStore store;

    /** 博客文章校验与保存业务服务。 */
    private final PostEditing editing;

    /** 永久删除文章业务服务。 */
    private final PostDeletion deletion;

    /** 首页工具与专栏保存服务。 */
    private final HomeTools homeTools;

    /** 站点展示配置保存服务。 */
    private final SitePresentation presentation;

    /** 评论审核、撤回与回复规则服务。 */
    private final CommentThreads comments;

    /** 编辑器工作副本服务。 */
    private final PostDrafts drafts;

    /** 网盘磁盘文件保存与清理服务。 */
    private final AssetStore assets;

    /**
     * 单条变更的解析后参数。
     *
     * <p>创建日期 2026-12-30。
     *
     * @param mutationId 客户端幂等变更编号
     * @param clientKey 本地稳定新建映射键
     * @param type 同步实体类型
     * @param id 远端实体字符串键
     * @param op 变更操作 upsert、delete 或 withdraw
     * @param baseVersion 客户端持有的基线版本号
     * @param confirm 是否确认破坏性删除
     * @param data 变更数据字段
     * @author AlexB
     */
    private record Change(
            String mutationId,
            String clientKey,
            String type,
            String id,
            String op,
            long baseVersion,
            boolean confirm,
            Map<String, Object> data) {}

    /**
     * 业务行加锁后解析出的目标状态。
     *
     * <p>创建日期 2026-12-30。
     *
     * @param entityId 解析后的同步实体键，纯新建且未落库时可为 null
     * @param exists 目标业务对象当前是否存在
     * @param row 已锁定或读取的业务行，可为 null
     * @author AlexB
     */
    private record LockTarget(String entityId, boolean exists, Map<String, Object> row) {}

    /**
     * 单类型业务写入结果。
     *
     * <p>创建日期 2026-12-30。
     *
     * @param entityId 写入后实体的规范字符串键
     * @param duplicate 是否命中已有同名标签等合并结果
     * @param cleanupBlob 事务提交后需要清理的网盘磁盘文件名，无则为 null
     * @author AlexB
     */
    private record WriteOutcome(String entityId, boolean duplicate, String cleanupBlob) {}

    /**
     * 内部版本冲突信号，抛出以回滚当前单条变更事务。
     *
     * <p>创建日期 2026-12-30。
     *
     * @author AlexB
     */
    private static final class VersionConflictException extends RuntimeException {
        /** 异常序列化版本。 */
        private static final long serialVersionUID = 1L;

        /** 冲突对应的规范实体键。 */
        private final String entityId;

        /** 事务内读到的最新版本号。 */
        private final long currentVersion;

        /**
         * 创建版本冲突异常。
         *
         * @param entityId 冲突实体字符串键
         * @param currentVersion 最新版本号
         */
        VersionConflictException(String entityId, long currentVersion) {
            super("远端对象已被其他客户端修改。");
            this.entityId = entityId;
            this.currentVersion = currentVersion;
        }
    }

    /**
     * 注入同步写入复用的各项业务服务。
     *
     * @param db PostgreSQL 数据访问对象
     * @param store 权威同步数据读取器
     * @param editing 文章编辑保存服务
     * @param deletion 文章永久删除服务
     * @param homeTools 首页工具配置服务
     * @param presentation 站点展示配置服务
     * @param comments 评论规则服务
     * @param drafts 工作副本服务
     * @param assets 网盘文件存储服务
     */
    public NotebookSyncMutations(
            Database db,
            NotebookSyncStore store,
            PostEditing editing,
            PostDeletion deletion,
            HomeTools homeTools,
            SitePresentation presentation,
            CommentThreads comments,
            PostDrafts drafts,
            AssetStore assets) {
        this.db = db;
        this.store = store;
        this.editing = editing;
        this.deletion = deletion;
        this.homeTools = homeTools;
        this.presentation = presentation;
        this.comments = comments;
        this.drafts = drafts;
        this.assets = assets;
    }

    /**
     * 执行一批变更，单项失败只回滚该项自身事务，不影响批次内其它项。
     *
     * @param account 当前工作人员账号
     * @param body 包含 deviceId 与 mutations 数组的请求体
     * @param originFallback 未提供 deviceId 时的来源标记
     * @return 形如 results 数组的结果映射
     */
    public Map<String, Object> applyBatch(
            Account account, Map<String, Object> body, String originFallback) {
        if (!account.staff()) {
            throw new NotebookSyncService.ForbiddenException("笔记本同步仅对工作人员开放。");
        }
        Object rawList = body.get("mutations");
        if (!(rawList instanceof List<?> list)) {
            throw new IllegalArgumentException("mutations 必须是数组。");
        }
        if (list.size() > MAX_BATCH) {
            throw new IllegalArgumentException("每批 mutations 最多 50 项。");
        }
        String deviceId = string(body.get("deviceId")).strip();
        String origin =
                !deviceId.isEmpty()
                        ? "device:" + limit(deviceId, 60)
                        : originFallback != null && !originFallback.isBlank()
                                ? limit(originFallback, 120)
                                : "server";
        var results = new ArrayList<Map<String, Object>>();
        for (Object entry : list) {
            if (!(entry instanceof Map<?, ?> rawMap)) {
                results.add(failure(null, null, "VALIDATION_ERROR", "变更项必须是 JSON 对象。"));
                continue;
            }
            @SuppressWarnings("unchecked")
            var item = (Map<String, Object>) rawMap;
            results.add(applyOneSafe(account, item, origin));
        }
        return map("results", results);
    }

    /**
     * 执行单条变更并在死锁或序列化冲突时最多重试两次。
     *
     * @param account 当前账号
     * @param raw 原始变更对象
     * @param origin 本事务写入触发器的同步来源
     * @return 单条变更结果映射
     */
    private Map<String, Object> applyOneSafe(
            Account account, Map<String, Object> raw, String origin) {
        String mutationId = string(raw.get("mutationId")).strip();
        // mutationId 标记一次提交，文章编号标记一篇文章。网络超时后重发同一次提交，应沿用原提交编号。
        if (mutationId.isEmpty()) {
            mutationId = UUID.randomUUID().toString();
        }
        String clientKey = string(raw.get("clientKey"));
        String type = string(raw.get("type")).strip();
        String id = string(raw.get("id"));
        for (int attempt = 0; ; attempt++) {
            String[] cleanupHolder = new String[1];
            try {
                final String mid = mutationId;
                var result = db.transaction(
                        () -> applyInTransaction(account, mid, clientKey, type, id, raw, origin, cleanupHolder));
                // 磁盘文件不能随数据库事务一起回滚，等数据库确认删除成功后再尝试清理文件。
                if (cleanupHolder[0] != null) {
                    try {
                        assets.deleteDrive(cleanupHolder[0]);
                    } catch (RuntimeException cleanupFailure) {
                        LOG.warn("网盘文件数据库已删除，磁盘文件稍后由维护任务处理：{}", cleanupFailure.getMessage());
                    }
                }
                return result;
            } catch (RuntimeException failure) {
                String code = sqlState(failure);
                if (isRetryableSql(code) && attempt < 2) {
                    sleepQuietly(attempt == 0 ? 50L : 120L);
                    continue;
                }
                return mapFailure(account, mutationId, clientKey, type, id, failure);
            }
        }
    }

    /**
     * 在单个事务中完成幂等检查、行锁、版本 CAS、业务写入与结果持久化。
     *
     * @param account 当前账号
     * @param mutationId 幂等编号
     * @param clientKey 本地新建稳定键
     * @param type 实体类型
     * @param id 客户端提交实体键
     * @param raw 原始变更字段
     * @param origin 同步来源标记
     * @param cleanupHolder 用于带出提交后磁盘清理文件名的容器
     * @return 写入成功结果或重复请求已存结果
     */
    private Map<String, Object> applyInTransaction(
            Account account,
            String mutationId,
            String clientKey,
            String type,
            String id,
            Map<String, Object> raw,
            String origin,
            String[] cleanupHolder) {
        db.optional(M + "setOrigin", origin);
        if (mutationId.length() > 64) {
            throw new IllegalArgumentException("mutationId 最多 64 个字符。");
        }
        if (!NotebookSyncStore.TYPES.contains(type)) {
            throw new IllegalArgumentException("不支持的同步类型：" + type);
        }
        if (clientKey.length() > 64) {
            throw new IllegalArgumentException("clientKey 最多 64 个字符。");
        }
        String op = string(raw.getOrDefault("op", "upsert")).strip();
        if (op.isEmpty()) {
            op = "upsert";
        }
        if (!Set.of("upsert", "delete", "withdraw").contains(op)) {
            throw new IllegalArgumentException("不支持的变更操作：" + op);
        }
        long baseVersion = parseBaseVersion(raw.get("baseVersion"));
        boolean confirm = flag(raw.get("confirm"));
        Map<String, Object> data =
                raw.get("data") instanceof Map<?, ?> m
                        ? toStringMap(m)
                        : new LinkedHashMap<>();
        var change = new Change(mutationId, clientKey, type, id, op, baseVersion, confirm, data);

        if (db.execute(M + "claimMutation", mutationId, account.id(), type) == 0) {
            var prior = db.optional(M + "mutationSelect", mutationId);
            if (number(prior.get("owner_id")) != account.id()) {
                throw new NotebookSyncService.ForbiddenException("mutationId 已被其他账号使用。");
            }
            if (!type.equals(prior.get("entity_type"))) {
                throw new IllegalArgumentException("mutationId 已用于其他同步类型。");
            }
            if (!NotebookSyncStore.canReadType(type, account)
                    || !store.ownedByAccount(type, string(prior.get("entity_id")), account)) {
                throw new NotebookSyncService.ForbiddenException("当前账号无权读取此前的同步结果。");
            }
            return db.jsonMap(prior.get("result"));
        }

        boolean isNewId = isNewId(id);
        if (!clientKey.isEmpty() && isNewId && "upsert".equals(op)) {
            // 保留创建键至事务提交，防止并行请求各自创建同一篇本地笔记。
            db.execute(M + "clientMapInsert", account.id(), type, clientKey, "");
            var mapped = db.optional(M + "clientMapSelect", account.id(), type, clientKey);
            String remoteId = string(mapped.get("remote_id"));
            if (!remoteId.isEmpty()) {
                if (!NotebookSyncStore.canReadType(type, account) || !store.ownedByAccount(type, remoteId, account)) {
                    throw new NotebookSyncService.ForbiddenException("当前账号无权读取此前创建的对象。");
                }
                var item = store.loadCurrent(type, remoteId, account);
                if (flag(item.get("deleted"))) {
                    throw new NotebookSyncService.NotFoundException("此前创建的博客对象已删除。");
                }
                var result =
                        map(
                                "mutationId", mutationId,
                                "clientKey", clientKey,
                                "ok", true,
                                "item", item,
                                "duplicate", true);
                saveMutationRecord(change, remoteId, result);
                return result;
            }
        }

        LockTarget lock = lockTarget(account, change, isNewId);
        if (!lock.exists()) {
            if (baseVersion != 0L) {
                throw new VersionConflictException(
                        lock.entityId() == null ? id : lock.entityId(),
                        store.stateVersion(type, lock.entityId() == null ? id : lock.entityId(), 0L));
            }
        } else if (lock.entityId() != null) {
            db.execute(M + "ensureState", type, lock.entityId());
            // 客户端编辑期间，网页端可能也保存过。锁定后再读当前版本，才能判断客户端基于哪一版做的修改。
            long currentVersion = store.stateVersion(type, lock.entityId(), 1L);
            if (currentVersion != baseVersion) {
                throw new VersionConflictException(lock.entityId(), currentVersion);
            }
        }
        if (!lock.exists() && !isNewId && NUMERIC_TABLES.containsKey(type)
                && !"site".equals(type) && !"site_presentation".equals(type)) {
            throw new NotebookSyncService.NotFoundException("目标记录不存在或已被永久删除。");
        }

        WriteOutcome outcome = write(account, change, lock, isNewId);
        if (cleanupHolder != null) {
            cleanupHolder[0] = outcome.cleanupBlob();
        }
        var item = store.loadCurrent(type, outcome.entityId(), account);
        var result = map("mutationId", mutationId, "clientKey", clientKey, "ok", true, "item", item);
        if (outcome.duplicate()) {
            result.put("duplicate", true);
        }
        if (!clientKey.isEmpty()) {
            db.execute(M + "clientMapInsert", account.id(), type, clientKey, outcome.entityId());
        }
        saveMutationRecord(change, outcome.entityId(), result);
        return result;
    }

    /**
     * 持久化单条非秘密变更结果用于后续同 mutationId 重放。
     *
     * @param change 变更参数
     * @param entityId 实体键
     * @param result 结果映射
     */
    private void saveMutationRecord(Change change, String entityId, Map<String, Object> result) {
        db.execute(
                M + "finishMutation",
                change.mutationId(),
                entityId,
                db.json(result));
    }

    /**
     * 将异常映射为契约规定的单项失败结构。
     *
     * @param account 当前账号，用于冲突后读取最新远端项
     * @param mutationId 变更编号
     * @param clientKey 客户端键
     * @param type 实体类型
     * @param requestedId 原始请求实体键
     * @param failure 捕获的运行时异常
     * @return 单项失败结果
     */
    private Map<String, Object> mapFailure(
            Account account,
            String mutationId,
            String clientKey,
            String type,
            String requestedId,
            RuntimeException failure) {
        try {
            if (failure instanceof VersionConflictException conflict) {
                String key = conflict.entityId == null ? requestedId : conflict.entityId;
                var current = safeLoad(type, key, account);
                long version =
                        current != null && current.get("version") != null
                                ? number(current.get("version"))
                                : safeVersion(type, key, conflict.currentVersion);
                return conflictResult(mutationId, clientKey, version, current, failure.getMessage());
            }
            if (failure instanceof PostDrafts.StaleArticle stale) {
                var current = safeLoad(type, requestedId, account);
                long version = current == null ? safeVersion(type, requestedId, 0L) : number(current.get("version"));
                return conflictResult(mutationId, clientKey, version, current, stale.getMessage());
            }
            if (failure instanceof NotebookSyncService.ForbiddenException forbidden) {
                return failure(mutationId, clientKey, "FORBIDDEN", forbidden.getMessage());
            }
            if (failure instanceof NotebookSyncService.NotFoundException missing) {
                String detail = missing.getMessage();
                String message = "博客上的该内容已被删除或不存在。";
                if (detail != null && !detail.isBlank() && !detail.contains("已被删除或不存在")) {
                    message = "博客上的该内容已被删除或不存在（" + limit(detail, 120) + "）";
                }
                return failureWithCurrent(
                        mutationId, clientKey, "NOT_FOUND", message, type, requestedId, account);
            }
            if (NotebookSyncSqlErrors.isConstraintViolation(failure)) {
                return failureWithCurrent(
                        mutationId,
                        clientKey,
                        "VALIDATION_ERROR",
                        NotebookSyncSqlErrors.validationMessage(failure),
                        type,
                        requestedId,
                        account);
            }
            if (isRetryableSql(sqlState(failure))) {
                return failureWithCurrent(
                        mutationId,
                        clientKey,
                        "VALIDATION_ERROR",
                        "数据库并发写入冲突，请稍后重试。",
                        type,
                        requestedId,
                        account);
            }
            if (failure instanceof IllegalArgumentException argument) {
                return failureWithCurrent(
                        mutationId,
                        clientKey,
                        "VALIDATION_ERROR",
                        safeMessage(argument),
                        type,
                        requestedId,
                        account);
            }
        } catch (RuntimeException mappingFailure) {
            LOG.warn("笔记本同步失败结果补查异常：{}", mappingFailure.toString());
        }
        LOG.warn("笔记本同步单项写入失败：{}", failure.toString());
        return failure(mutationId, clientKey, "VALIDATION_ERROR", "数据写入失败，请检查字段格式与取值。");
    }

    /**
     * 组装附带当前远端版本与 canonical 项的失败结果，补查失败不影响原失败返回。
     *
     * @param mutationId 变更编号
     * @param clientKey 客户端键
     * @param code 契约错误代码
     * @param message 中文错误说明
     * @param type 实体类型
     * @param requestedId 请求实体键
     * @param account 当前账号
     * @return 失败结果映射
     */
    private Map<String, Object> failureWithCurrent(
            String mutationId,
            String clientKey,
            String code,
            String message,
            String type,
            String requestedId,
            Account account) {
        var result = failure(mutationId, clientKey, code, message);
        try {
            String key = requestedId == null ? "" : requestedId.strip();
            var current = key.isEmpty() || isNewId(key) ? null : safeLoad(type, key, account);
            long version = current != null && current.get("version") != null
                    ? number(current.get("version"))
                    : key.isEmpty() || isNewId(key) ? 0L : safeVersion(type, key, 0L);
            result.put("currentVersion", version);
            result.put("currentItem", current);
        } catch (RuntimeException ignored) {
            // 当前项补查失败时仅返回基础错误字段，绝不把整批请求变成 500。
        }
        return result;
    }

    /**
     * 安全读取 state 版本号。
     *
     * @param type 实体类型
     * @param id 实体键
     * @param fallback 回退版本号
     * @return 当前 state 版本号
     */
    private long safeVersion(String type, String id, long fallback) {
        try {
            return store.stateVersion(type, id, fallback);
        } catch (RuntimeException ignored) {
            return fallback;
        }
    }

    /**
     * 组装版本冲突返回项。
     *
     * @param mutationId 变更编号
     * @param clientKey 客户端键
     * @param version 当前版本号
     * @param current 当前远端项
     * @param message 冲突说明
     * @return VERSION_CONFLICT 结果
     */
    private static Map<String, Object> conflictResult(
            String mutationId, String clientKey, long version, Object current, String message) {
        return map(
                "mutationId", mutationId,
                "clientKey", clientKey,
                "ok", false,
                "code", "VERSION_CONFLICT",
                "message", message == null ? "远端版本已变化。" : message,
                "currentVersion", version,
                "currentItem", current);
    }

    /**
     * 组装普通单项失败结果。
     *
     * @param mutationId 变更编号
     * @param clientKey 客户端键
     * @param code 错误代码
     * @param message 中文错误说明
     * @return 失败结果映射
     */
    private static Map<String, Object> failure(
            String mutationId, String clientKey, String code, String message) {
        return map(
                "mutationId", mutationId,
                "clientKey", clientKey,
                "ok", false,
                "code", code,
                "message", message == null ? "操作未成功。" : message);
    }

    /**
     * 事务外安全重读当前远端项，失败时返回 null。
     *
     * @param type 实体类型
     * @param id 实体键
     * @param account 当前账号
     * @return 当前 SyncItem 或 null
     */
    private Map<String, Object> safeLoad(String type, String id, Account account) {
        try {
            if (id == null || id.isBlank() || !NotebookSyncStore.canReadType(type, account)) {
                return null;
            }
            var item = store.loadCurrent(type, id, account);
            if (item == null || Boolean.TRUE.equals(item.get("deleted")) || item.get("data") == null) {
                return null;
            }
            return item;
        } catch (RuntimeException ignored) {
            return null;
        }
    }

    /**
     * 解析客户端基线版本号。
     *
     * @param raw 请求中的 baseVersion 值
     * @return 非负长整数版本
     */
    private static long parseBaseVersion(Object raw) {
        if (raw == null || string(raw).isBlank()) {
            return 0L;
        }
        try {
            long value = raw instanceof Number n ? n.longValue() : Long.parseLong(string(raw));
            if (value < 0) {
                throw new IllegalArgumentException();
            }
            return value;
        } catch (NumberFormatException failure) {
            throw new IllegalArgumentException("baseVersion 必须是非负整数。");
        }
    }

    /**
     * 先锁业务主表行，再读取业务行内容，绝不先锁 state 行。
     *
     * @param account 当前账号
     * @param change 变更参数
     * @param isNewId 原始 id 是否表示新建
     * @return 加锁后的目标描述
     */
    private LockTarget lockTarget(Account account, Change change, boolean isNewId) {
        String type = change.type();
        switch (type) {
            case "site" -> {
                db.optional(M + "lockFixedOne", "blog_site");
                var row = rowById("blog_site", 1L);
                return new LockTarget("1", row != null || !isNewId, row);
            }
            case "home_tools" -> {
                db.optional(M + "lockFixedOne", "blog_site");
                db.optional(M + "lockFixedOne", "blog_home_profile");
                db.optional(M + "lockFixedOne", "blog_home_tools");
                return new LockTarget("1", true, rowById("blog_home_tools", 1L));
            }
            case "site_presentation" -> {
                db.optional(M + "lockFixedOne", "blog_site_presentation");
                var row = rowById("blog_site_presentation", 1L);
                return new LockTarget("1", row != null || !isNewId, row);
            }
            case "navigation" -> {
                long owner = account.id();
                db.optional(M + "lockNavigation", owner);
                var row = db.optional(M + "rowNavigation", owner);
                return new LockTarget(Long.toString(owner), row != null, row);
            }
            case "reader_progress" -> {
                String itemKey = progressItemKey(change);
                String entityId = account.id() + ":" + itemKey;
                db.optional(M + "lockProgress", account.id(), itemKey);
                var row = db.optional(M + "rowProgress", account.id(), itemKey);
                return new LockTarget(entityId, row != null, row);
            }
            case "editor_draft" -> {
                long postKey = draftPostKey(change);
                String entityId = account.id() + ":" + postKey;
                db.optional(M + "lockDraft", account.id(), postKey);
                var row = db.optional(M + "rowDraft", account.id(), postKey);
                return new LockTarget(entityId, row != null, row);
            }
            case "redirect" -> {
                String model = redirectModel(change.data(), change.id());
                String oldSlug = redirectOldSlug(change.data(), change.id(), model);
                db.optional(M + "lockRedirect", model, oldSlug);
                var row = db.optional(M + "redirectRow", model, oldSlug);
                return new LockTarget(model + ":" + oldSlug, row != null, row);
            }
            default -> {
                String table = NUMERIC_TABLES.get(type);
                if (isNewId) {
                    return new LockTarget(null, false, null);
                }
                long pk = parsePositive(change.id(), "id");
                db.optional(M + "lockById", table, pk);
                var row = rowById(table, pk);
                return new LockTarget(Long.toString(pk), row != null, row);
            }
        }
    }

    /**
     * 按实体类型分派白名单写入逻辑。
     *
     * @param account 当前账号
     * @param change 变更参数
     * @param lock 已锁定目标
     * @param isNewId 原始 id 是否新建形式
     * @return 写入结果描述
     */
    private WriteOutcome write(Account account, Change change, LockTarget lock, boolean isNewId) {
        return switch (change.type()) {
            case "post" -> writePost(account, change, lock, isNewId);
            case "category" -> writeCategory(account, change, lock, isNewId);
            case "tag" -> writeTag(account, change, lock, isNewId);
            case "library_book" -> writeBook(account, change, lock, isNewId);
            case "page" -> writePage(account, change, lock, isNewId);
            case "project" -> writeProject(account, change, lock, isNewId);
            case "link" -> writeLink(account, change, lock, isNewId);
            case "site" -> writeSite(account, change, lock);
            case "site_presentation" -> writePresentation(account, change);
            case "home_tools" -> writeHomeTools(account, change);
            case "navigation" -> writeNavigation(account, change, lock);
            case "comment" -> writeComment(account, change, lock, isNewId);
            case "reader_progress" -> writeProgress(account, change, lock);
            case "editor_draft" -> writeDraft(account, change, lock);
            case "version" -> throw new NotebookSyncService.ForbiddenException("历史版本只读，请通过恢复文章生成新版本。");
            case "drive_file" -> writeDrive(account, change, lock);
            case "redirect" -> writeRedirect(account, change, lock);
            default -> throw new IllegalArgumentException("不支持的实体类型。");
        };
    }

    /**
     * 写入或永久删除文章，合并白名单字段并支持 tag_names 自动匹配或新建标签。
     *
     * @param account 当前账号
     * @param change 变更参数
     * @param lock 已锁定文章行
     * @param isNewId 是否新建文章
     * @return 写入结果
     */
    private WriteOutcome writePost(
            Account account, Change change, LockTarget lock, boolean isNewId) {
        if ("delete".equals(change.op())) {
            require(account.can("delete_post"), "没有永久删除文章的权限。");
            if (!change.confirm()) {
                throw new IllegalArgumentException("永久删除文章需要 confirm=true 明确确认。");
            }
            if (lock.row() == null) {
                throw new NotebookSyncService.NotFoundException("文章不存在。");
            }
            long pk = number(lock.row().get("id"));
            deletion.deletePermanently(Map.of(pk, string(lock.row().get("updated"))), false);
            return new WriteOutcome(Long.toString(pk), false, null);
        }
        long targetId = isNewId ? 0L : parsePositive(change.id(), "id");
        if (lock.row() != null) {
            targetId = number(lock.row().get("id"));
        }
        boolean adding = targetId == 0L;
        require(adding ? account.can("add_post") : account.can("change_post"), "没有保存文章的权限。");
        Map<String, Object> current =
                targetId == 0L ? null : store.readData("post", Long.toString(targetId), account);
        var values =
                map(
                        "title", pickString(change.data(), "title", current, "title", ""),
                        "slug", pickString(change.data(), "slug", current, "slug", ""),
                        "excerpt", pickString(change.data(), "excerpt", current, "excerpt", ""),
                        "body", pickString(change.data(), "body", current, "body", ""),
                        "kind", cn.alexb.blog.service.BlogContent.importKind(
                                pickString(change.data(), "kind", current, "kind", "article")),
                        "status", pickString(change.data(), "status", current, "status", "draft"),
                        "pinned", pickBoolean(change.data(), "pinned", current, "pinned", false),
                        "allow_comments",
                                pickBoolean(change.data(), "allow_comments", current, "allow_comments", true),
                        "category_id",
                                change.data().containsKey("category_id")
                                        ? toLongObject(change.data().get("category_id"))
                                        : current == null ? null : toLongObject(current.get("category_id")),
                        "library_book_id",
                                change.data().containsKey("library_book_id")
                                        ? toLongObject(change.data().get("library_book_id"))
                                        : current == null ? null : toLongObject(current.get("library_book_id")),
                        "tag_ids",
                                change.data().containsKey("tag_ids")
                                        ? toLongList(change.data().get("tag_ids"))
                                        : current == null ? List.of() : toLongList(current.get("tag_ids")),
                        "publish_at",
                                change.data().containsKey("publish_at")
                                        ? toInstant(change.data().get("publish_at"))
                                        : current == null ? null : toInstant(current.get("publish_at")));
        Set<Long> tagIds = new LinkedHashSet<>(toLongList(values.get("tag_ids")));
        for (String name : stringList(change.data().get("tag_names"))) {
            String clean = name.strip();
            if (clean.isEmpty()) {
                continue;
            }
            if (clean.codePointCount(0, clean.length()) > 50) {
                throw new IllegalArgumentException("标签名称最多 50 个字符。");
            }
            var tag = db.optional(M + "tagByName", clean);
            long tagId;
            if (tag != null) {
                tagId = number(tag.get("id"));
            } else {
                require(account.can("add_tag"), "没有新增标签权限，无法创建标签：" + clean);
                tagId = createTag(clean);
            }
            tagIds.add(tagId);
        }
        values.put("tag_ids", List.copyOf(tagIds));
        var errors = new LinkedHashMap<String, Object>();
        editing.validate(values, errors, targetId);
        if (!errors.isEmpty()) {
            throw new IllegalArgumentException(joinErrors(errors));
        }
        if ("published".equals(values.get("status"))) {
            // 与 PostEditing.fromForm 完全对齐：立即发布未填日期时补当前时间，否则公开查询 publish_at<=now 会漏掉 NULL。
            Instant publishedAt = values.get("publish_at") instanceof Instant instant ? instant : null;
            if (publishedAt == null) {
                values.put("publish_at", Instant.now());
            } else if (publishedAt.isAfter(Instant.now())) {
                throw new IllegalArgumentException(
                        "publish_at: 未来日期请使用“定时发布”。立即发布时可清空日期。");
            }
        }
        long saved = editing.save(targetId, values);
        return new WriteOutcome(Long.toString(saved), false, null);
    }

    /**
     * 新建标签并生成不冲突的地址片段。
     *
     * @param name 标签名称
     * @return 新标签主键
     */
    private long createTag(String name) {
        String base = PostEditing.slugify(name);
        if (base.isBlank()) {
            base = "tag";
        }
        base = limit(base, 60);
        String slug = base;
        for (int i = 0; i < 20 && db.optional(M + "tagBySlug", slug) != null; i++) {
            slug = base + "-" + UUID.randomUUID().toString().substring(0, 6);
        }
        if (slug.length() > 70) {
            slug = slug.substring(0, 63) + "-" + UUID.randomUUID().toString().substring(0, 6);
        }
        return db.insert("blog_tag", map("name", name, "slug", slug));
    }

    /**
     * 新建、更新或删除分类，处理改名重定向及 reading 分类绑定保留。
     *
     * @param account 当前账号
     * @param change 变更参数
     * @param lock 已锁定分类行
     * @param isNewId 是否新建
     * @return 写入结果
     */
    private WriteOutcome writeCategory(
            Account account, Change change, LockTarget lock, boolean isNewId) {
        if ("delete".equals(change.op())) {
            require(account.can("delete_category"), "没有删除分类的权限。");
            long id = existingPk(lock);
            snapshotRelated("category", id);
            db.execute(M + "clearCategoryFromPosts", id);
            db.execute(M + "deleteCategoryBinding", id);
            db.execute(M + "deleteRowById", "blog_category", id);
            return new WriteOutcome(Long.toString(id), false, null);
        }
        boolean adding = lock.row() == null;
        require(adding ? account.can("add_category") : account.can("change_category"), "没有保存分类的权限。");
        String oldSlug = lock.row() == null ? "" : string(lock.row().get("slug"));
        String name =
                change.data().containsKey("name")
                        ? string(change.data().get("name")).strip()
                        : string(lock.row().get("name")).strip();
        requireText(name, 50, "分类名称", true);
        String slug =
                change.data().containsKey("slug")
                        ? string(change.data().get("slug")).strip()
                        : lock.row() == null ? "" : oldSlug;
        if (slug.isEmpty()) {
            slug = PostEditing.slugify(name);
        }
        if (slug.isEmpty()) {
            slug = "category-" + UUID.randomUUID().toString().substring(0, 8);
        }
        slug = limit(slug, 70);
        requireText(slug, 70, "分类链接标识", true);
        long exclude = lock.row() == null ? 0L : number(lock.row().get("id"));
        requireSlugFree("blog_category", slug, exclude, "分类链接标识已被占用。");
        var columns = map("name", name, "slug", slug);
        long id = lock.row() == null ? db.insert("blog_category", columns) : number(lock.row().get("id"));
        if (lock.row() != null) {
            db.update("blog_category", id, columns);
        }
        if (!oldSlug.isEmpty() && !oldSlug.equals(slug)) {
            writeSlugRedirect("category", oldSlug, slug);
        }
        if ("reading".equals(oldSlug) || "reading".equals(slug)) {
            db.execute("StudioModelsMapper.saveInsertSiteCategoryBinding", id);
        }
        return new WriteOutcome(Long.toString(id), false, null);
    }

    /**
     * 新建、更新或删除标签，新建同名标签按合并语义返回已有项。
     *
     * @param account 当前账号
     * @param change 变更参数
     * @param lock 已锁定标签行
     * @param isNewId 是否新建
     * @return 写入结果
     */
    private WriteOutcome writeTag(Account account, Change change, LockTarget lock, boolean isNewId) {
        if ("delete".equals(change.op())) {
            require(account.can("delete_tag"), "没有删除标签的权限。");
            long id = existingPk(lock);
            snapshotRelated("tag", id);
            db.execute(M + "deletePostTagsByTag", id);
            db.execute(M + "deleteRowById", "blog_tag", id);
            return new WriteOutcome(Long.toString(id), false, null);
        }
        boolean adding = lock.row() == null;
        require(adding ? account.can("add_tag") : account.can("change_tag"), "没有保存标签的权限。");
        String oldSlug = lock.row() == null ? "" : string(lock.row().get("slug"));
        String name =
                change.data().containsKey("name")
                        ? string(change.data().get("name")).strip()
                        : lock.row() == null ? "" : string(lock.row().get("name")).strip();
        requireText(name, 50, "标签名称", true);
        if (lock.row() == null) {
            var existingName = db.optional(M + "tagByName", name);
            if (existingName != null) {
                return new WriteOutcome(string(number(existingName.get("id"))), true, null);
            }
        }
        String slug =
                change.data().containsKey("slug")
                        ? string(change.data().get("slug")).strip()
                        : oldSlug;
        if (slug.isEmpty()) {
            slug = PostEditing.slugify(name);
        }
        if (slug.isEmpty()) {
            slug = "tag-" + UUID.randomUUID().toString().substring(0, 8);
        }
        slug = limit(slug, 70);
        requireText(slug, 70, "标签链接标识", true);
        long exclude = lock.row() == null ? 0L : number(lock.row().get("id"));
        requireSlugFree("blog_tag", slug, exclude, "标签链接标识已被占用。");
        var columns = map("name", name, "slug", slug);
        long id = lock.row() == null ? db.insert("blog_tag", columns) : number(lock.row().get("id"));
        if (lock.row() != null) {
            db.update("blog_tag", id, columns);
        }
        if (!oldSlug.isEmpty() && !oldSlug.equals(slug)) {
            writeSlugRedirect("tag", oldSlug, slug);
        }
        return new WriteOutcome(Long.toString(id), false, null);
    }

    /**
     * 新建、更新或删除书目，删除前保留关联文章快照。
     *
     * @param account 当前账号
     * @param change 变更参数
     * @param lock 已锁定书目行
     * @param isNewId 是否新建
     * @return 写入结果
     */
    private WriteOutcome writeBook(
            Account account, Change change, LockTarget lock, boolean isNewId) {
        if ("delete".equals(change.op())) {
            require(account.can("delete_librarybook"), "没有删除书目的权限。");
            long id = existingPk(lock);
            snapshotRelated("librarybook", id);
            db.execute(M + "clearBookFromPosts", id);
            db.execute(M + "deleteRowById", "blog_librarybook", id);
            return new WriteOutcome(Long.toString(id), false, null);
        }
        boolean adding = lock.row() == null;
        require(adding ? account.can("add_librarybook") : account.can("change_librarybook"), "没有保存书目的权限。");
        String oldSlug = lock.row() == null ? "" : string(lock.row().get("slug"));
        String title =
                change.data().containsKey("title")
                        ? string(change.data().get("title")).strip()
                        : lock.row() == null ? "" : string(lock.row().get("title")).strip();
        requireText(title, 140, "书名", true);
        String slug =
                change.data().containsKey("slug")
                        ? string(change.data().get("slug")).strip()
                        : oldSlug;
        if (slug.isEmpty()) {
            slug = PostEditing.slugify(title);
        }
        if (slug.isEmpty()) {
            slug = "book-" + UUID.randomUUID().toString().substring(0, 8);
        }
        slug = limit(slug, 100);
        requireText(slug, 100, "书目链接标识", true);
        long exclude = lock.row() == null ? 0L : number(lock.row().get("id"));
        requireSlugFree("blog_librarybook", slug, exclude, "书目链接标识已被占用。");
        String status =
                change.data().containsKey("reading_status")
                        ? string(change.data().get("reading_status")).strip()
                        : lock.row() == null ? "planned" : string(lock.row().get("reading_status"));
        if (!Set.of("planned", "reading", "finished").contains(status)) {
            throw new IllegalArgumentException("阅读状态须为 planned、reading 或 finished。");
        }
        String author =
                change.data().containsKey("author")
                        ? string(change.data().get("author")).strip()
                        : lock.row() == null ? "" : string(lock.row().get("author"));
        String recommendation =
                change.data().containsKey("recommendation")
                        ? string(change.data().get("recommendation"))
                        : lock.row() == null ? "" : string(lock.row().get("recommendation"));
        requireLength(author, 100, "作者", false);
        requireLength(recommendation, 600, "推荐理由", false);
        var columns =
                map("title", title, "slug", slug, "author", author,
                        "reading_status", status, "recommendation", recommendation);
        long id = lock.row() == null ? db.insert("blog_librarybook", columns) : number(lock.row().get("id"));
        if (lock.row() != null) {
            db.update("blog_librarybook", id, columns);
        }
        if (!oldSlug.isEmpty() && !oldSlug.equals(slug)) {
            writeSlugRedirect("librarybook", oldSlug, slug);
        }
        return new WriteOutcome(Long.toString(id), false, null);
    }

    /**
     * 新建、更新或删除独立页面并维护完整站内路径的重定向。
     *
     * @param account 当前账号
     * @param change 变更参数
     * @param lock 已锁定页面行
     * @param isNewId 是否新建
     * @return 写入结果
     */
    private WriteOutcome writePage(
            Account account, Change change, LockTarget lock, boolean isNewId) {
        if ("delete".equals(change.op())) {
            require(account.can("delete_page"), "没有删除页面的权限。");
            long id = existingPk(lock);
            db.execute(M + "deleteRowById", "blog_page", id);
            return new WriteOutcome(Long.toString(id), false, null);
        }
        boolean adding = lock.row() == null;
        require(adding ? account.can("add_page") : account.can("change_page"), "没有保存页面的权限。");
        String oldSlug = lock.row() == null ? "" : string(lock.row().get("slug"));
        String title =
                change.data().containsKey("title")
                        ? string(change.data().get("title")).strip()
                        : lock.row() == null ? "" : string(lock.row().get("title")).strip();
        requireText(title, 100, "页面标题", true);
        String slug =
                change.data().containsKey("slug")
                        ? string(change.data().get("slug")).strip()
                        : oldSlug;
        if (slug.isEmpty()) {
            slug = PostEditing.slugify(title);
        }
        if (slug.isEmpty()) {
            slug = "page-" + UUID.randomUUID().toString().substring(0, 8);
        }
        slug = limit(slug, 80);
        requireText(slug, 80, "页面链接标识", true);
        long exclude = lock.row() == null ? 0L : number(lock.row().get("id"));
        requireSlugFree("blog_page", slug, exclude, "页面链接标识已被占用。");
        if (!oldSlug.equals(slug)
                && db.optional(M + "redirectRow", "page", slug) != null) {
            throw new IllegalArgumentException("页面链接与已有历史重定向冲突。");
        }
        String description =
                change.data().containsKey("description")
                        ? string(change.data().get("description"))
                        : lock.row() == null ? "" : string(lock.row().get("description"));
        String body =
                change.data().containsKey("body")
                        ? string(change.data().get("body"))
                        : lock.row() == null ? "" : string(lock.row().get("body"));
        requireLength(description, 220, "页面摘要", false);
        requireLength(body, 200_000, "页面正文", false);
        boolean isPublic =
                change.data().containsKey("public")
                        ? flag(change.data().get("public"))
                        : lock.row() == null || flag(lock.row().get("public"));
        var columns =
                map("title", title, "slug", slug, "description", description, "body", body,
                        "public", isPublic, "updated", Instant.now());
        long id = lock.row() == null ? db.insert("blog_page", columns) : number(lock.row().get("id"));
        if (lock.row() != null) {
            db.update("blog_page", id, columns);
        }
        if (!oldSlug.isEmpty() && !oldSlug.equals(slug)) {
            writeSlugRedirect("page", oldSlug, slug);
        }
        return new WriteOutcome(Long.toString(id), false, null);
    }

    /**
     * 新建、更新或删除项目，忽略客户端提交的 GitHub 同步元数据。
     *
     * @param account 当前账号
     * @param change 变更参数
     * @param lock 已锁定项目行
     * @param isNewId 是否新建
     * @return 写入结果
     */
    private WriteOutcome writeProject(
            Account account, Change change, LockTarget lock, boolean isNewId) {
        if ("delete".equals(change.op())) {
            require(account.can("delete_project"), "没有删除项目的权限。");
            long id = existingPk(lock);
            db.execute(M + "deleteRowById", "blog_project", id);
            return new WriteOutcome(Long.toString(id), false, null);
        }
        boolean adding = lock.row() == null;
        require(adding ? account.can("add_project") : account.can("change_project"), "没有保存项目的权限。");
        String name =
                change.data().containsKey("name")
                        ? string(change.data().get("name")).strip()
                        : lock.row() == null ? "" : string(lock.row().get("name")).strip();
        requireText(name, 90, "项目名称", true);
        String description =
                change.data().containsKey("description")
                        ? string(change.data().get("description"))
                        : lock.row() == null ? "" : string(lock.row().get("description"));
        requireLength(description, 300, "项目简介", false);
        String repository =
                change.data().containsKey("repository")
                        ? string(change.data().get("repository")).strip()
                        : lock.row() == null ? "" : string(lock.row().get("repository"));
        if (!repository.isEmpty()) {
            if (repository.length() > HomeTools.MAX_URL) {
                throw new IllegalArgumentException("GitHub 仓库地址过长。");
            }
            repository = Projects.normalizeRepository(repository);
            if (!Projects.validRepository(repository) || repository.length() > 140) {
                throw new IllegalArgumentException("请填写 GitHub 仓库首页链接或用户名/仓库名。");
            }
        }
        String demoUrl =
                change.data().containsKey("demo_url")
                        ? string(change.data().get("demo_url")).strip()
                        : lock.row() == null ? "" : string(lock.row().get("demo_url"));
        if (!demoUrl.isEmpty()) {
            demoUrl = Projects.normalizeUsageUrl(demoUrl);
            if (!Projects.validUsageUrl(demoUrl) || demoUrl.length() > 200) {
                throw new IllegalArgumentException("请填写有效的 HTTP、HTTPS 网址或以 / 开头的站内路径。");
            }
        }
        String technology =
                change.data().containsKey("technology")
                        ? string(change.data().get("technology"))
                        : lock.row() == null ? "" : string(lock.row().get("technology"));
        requireLength(technology, 120, "技术栈", false);
        long order = nonNegativeInt(change.data(), "order", lock.row() == null ? 0L : number(lock.row().get("order")));
        boolean isPublic =
                change.data().containsKey("public")
                        ? flag(change.data().get("public"))
                        : lock.row() == null || flag(lock.row().get("public"));
        var columns =
                map("name", name, "description", description, "repository", repository,
                        "demo_url", demoUrl, "technology", technology, "order", order, "public", isPublic,
                        "github", lock.row() == null || lock.row().get("github") == null
                                ? "{}" : string(lock.row().get("github")));
        long id = lock.row() == null ? db.insert("blog_project", columns) : number(lock.row().get("id"));
        if (lock.row() != null) {
            db.update("blog_project", id, columns);
        }
        return new WriteOutcome(Long.toString(id), false, null);
    }

    /**
     * 新建、更新或删除友情链接。
     *
     * @param account 当前账号
     * @param change 变更参数
     * @param lock 已锁定友链行
     * @param isNewId 是否新建
     * @return 写入结果
     */
    private WriteOutcome writeLink(
            Account account, Change change, LockTarget lock, boolean isNewId) {
        if ("delete".equals(change.op())) {
            require(account.can("delete_link"), "没有删除友链的权限。");
            long id = existingPk(lock);
            db.execute(M + "deleteRowById", "blog_link", id);
            return new WriteOutcome(Long.toString(id), false, null);
        }
        boolean adding = lock.row() == null;
        require(adding ? account.can("add_link") : account.can("change_link"), "没有保存友链的权限。");
        String name =
                change.data().containsKey("name")
                        ? string(change.data().get("name")).strip()
                        : lock.row() == null ? "" : string(lock.row().get("name")).strip();
        requireText(name, 70, "友链名称", true);
        String url =
                change.data().containsKey("url")
                        ? string(change.data().get("url")).strip()
                        : lock.row() == null ? "" : string(lock.row().get("url"));
        if (url.length() > 200 || !HomeTools.validUrl(url)) {
            throw new IllegalArgumentException("友链网址必须是长度不超过 200 的有效 HTTP/HTTPS 地址。");
        }
        String description =
                change.data().containsKey("description")
                        ? string(change.data().get("description"))
                        : lock.row() == null ? "" : string(lock.row().get("description"));
        requireLength(description, 180, "友链简介", false);
        long order = nonNegativeInt(change.data(), "order", lock.row() == null ? 0L : number(lock.row().get("order")));
        var columns = map("name", name, "url", url, "description", description, "order", order);
        long id = lock.row() == null ? db.insert("blog_link", columns) : number(lock.row().get("id"));
        if (lock.row() != null) {
            db.update("blog_link", id, columns);
        }
        return new WriteOutcome(Long.toString(id), false, null);
    }

    /**
     * 更新站点基础设置及导航社交链接数组。
     *
     * @param account 当前账号
     * @param change 变更参数
     * @param lock 已锁定站点行
     * @return 写入结果
     */
    private WriteOutcome writeSite(Account account, Change change, LockTarget lock) {
        require(account.can("change_site"), "没有修改站点设置的权限。");
        if ("delete".equals(change.op())) {
            throw new IllegalArgumentException("站点设置不支持删除。");
        }
        var row = rowById("blog_site", 1L);
        if (row == null) {
            throw new NotebookSyncService.NotFoundException("站点设置行不存在。");
        }
        String name = pickString(change.data(), "name", row, "name", string(row.get("name"))).strip();
        String author = pickString(change.data(), "author", row, "author", string(row.get("author"))).strip();
        String description =
                pickString(change.data(), "description", row, "description", string(row.get("description")));
        String introduction =
                pickString(change.data(), "introduction", row, "introduction", string(row.get("introduction")));
        String footer = pickString(change.data(), "footer", row, "footer", string(row.get("footer")));
        requireText(name, 28, "站点名称", true);
        requireText(author, 50, "作者名称", true);
        requireLength(description, 220, "站点简介", false);
        requireLength(introduction, 200_000, "关于我介绍", false);
        requireLength(footer, 130, "页脚说明", false);
        String navigation =
                change.data().containsKey("navigation")
                        ? db.json(validatedLinkRows(change.data().get("navigation")))
                        : string(row.get("navigation"));
        String social =
                change.data().containsKey("social")
                        ? db.json(validatedLinkRows(change.data().get("social")))
                        : string(row.get("social"));
        db.update(
                "blog_site", 1L,
                map("name", name, "author", author, "description", description,
                        "introduction", introduction, "navigation", navigation,
                        "social", social, "footer", footer));
        if (change.data().containsKey("reading_category_id")) {
            Long categoryId = toLongObject(change.data().get("reading_category_id"));
            if (categoryId == null) {
                db.execute(M + "deleteReadingBinding");
            } else {
                if (rowById("blog_category", categoryId) == null) {
                    throw new IllegalArgumentException("reading 栏目绑定的分类不存在。");
                }
                db.execute(M + "upsertReadingBinding", categoryId);
            }
        }
        return new WriteOutcome("1", false, null);
    }

    /**
     * 仅超级管理员可修改的站点公告与维护设置，直接复用 SitePresentation.save。
     *
     * @param account 当前账号
     * @param change 变更参数
     * @return 写入结果
     */
    private WriteOutcome writePresentation(Account account, Change change) {
        require(account.superuser(), "站点展示设置仅超级管理员可修改。");
        if ("delete".equals(change.op())) {
            throw new IllegalArgumentException("站点展示设置不支持删除。");
        }
        var current = presentation.read();
        String template = string(change.data().getOrDefault("title_template", current.get("title_template")));
        String description = string(change.data().getOrDefault("description", current.get("description")));
        String notice = string(change.data().getOrDefault("notice", current.get("notice")));
        boolean maintenance = change.data().containsKey("maintenance")
                ? flag(change.data().get("maintenance"))
                : flag(current.get("maintenance"));
        presentation.save(template, description, notice, maintenance);
        return new WriteOutcome("1", false, null);
    }

    /**
     * 保存首页快捷链接、搜索模式和专栏列表，并写入同名专栏 slug 变更重定向。
     *
     * @param account 当前账号
     * @param change 变更参数
     * @return 写入结果
     */
    private WriteOutcome writeHomeTools(Account account, Change change) {
        require(account.can("change_site"), "没有修改首页工具的权限。");
        if ("delete".equals(change.op())) {
            throw new IllegalArgumentException("首页工具配置不支持删除。");
        }
        var current = homeTools.read();
        List<HomeTools.Link> links = current.links();
        if (change.data().containsKey("links")) {
            links = parseHomeLinks(change.data().get("links"));
        }
        HomeTools.Mode mode = current.mode();
        if (change.data().containsKey("search_mode")) {
            mode = HomeTools.Mode.from(string(change.data().get("search_mode")).strip().toLowerCase(Locale.ROOT));
            if (mode == null) {
                throw new IllegalArgumentException("搜索模式须为 all、both、google、baidu 或 off。");
            }
        }
        HomeTools.Engine engine = current.preferred();
        if (change.data().containsKey("default_engine")) {
            engine =
                    HomeTools.Engine.from(
                            string(change.data().get("default_engine")).strip().toLowerCase(Locale.ROOT));
            if (engine == null) {
                throw new IllegalArgumentException("默认搜索引擎无效。");
            }
        }
        Map<String, Object> nested =
                change.data().get("profile") instanceof Map<?, ?> m ? toStringMap(m) : Map.of();
        var oldProfile = current.profile();
        Object layoutRaw = change.data().containsKey("layout") ? change.data().get("layout") : nested.get("layout");
        String layout = layoutRaw == null ? oldProfile.layout() : string(layoutRaw);
        Object modulesRaw = change.data().containsKey("modules") ? change.data().get("modules") : nested.get("modules");
        List<String> modules =
                modulesRaw instanceof List<?> list
                        ? list.stream().map(item -> string(item)).toList()
                        : oldProfile.modules();
        Object rotationRaw =
                change.data().containsKey("rotation") ? change.data().get("rotation") : nested.get("rotation");
        String rotation = rotationRaw == null ? oldProfile.rotation() : string(rotationRaw);
        Object seriesRaw = change.data().containsKey("series") ? change.data().get("series") : nested.get("series");
        List<HomeTools.Series> series = seriesRaw instanceof List<?> list ? parseSeries(list) : oldProfile.series();
        var draftProfile =
                new HomeTools.Profile(layout, modules, rotation, series);
        var profileMap =
                map("layout", draftProfile.layout(), "modules", draftProfile.modules(),
                        "rotation", draftProfile.rotation(), "series", seriesRecords(draftProfile.series()));
        HomeTools.Profile nextProfile = homeTools.parse(db.json(profileMap));
        saveSeriesRedirects(oldProfile, nextProfile);
        homeTools.save(new HomeTools.Settings(links, mode, engine, nextProfile));
        return new WriteOutcome("1", false, null);
    }

    /**
     * 保存当前用户私有导航偏好并递增 revision。
     *
     * @param account 当前账号
     * @param change 变更参数
     * @param lock 已锁定导航行
     * @return 写入结果
     */
    private WriteOutcome writeNavigation(Account account, Change change, LockTarget lock) {
        if ("delete".equals(change.op())) {
            throw new IllegalArgumentException("个人导航请通过清空偏好保存，不支持物理删除。");
        }
        if ("withdraw".equals(change.op())) {
            throw new IllegalArgumentException("个人导航不支持撤回操作。");
        }
        Object rawPrefs = change.data().get("preferences");
        if (rawPrefs == null && lock.row() != null) {
            String existing = string(lock.row().get("preferences"));
            return writeNavigationValue(account.id(), existing);
        }
        if (!(rawPrefs instanceof Map<?, ?> rawMap)) {
            throw new IllegalArgumentException("preferences 必须是对象。");
        }
        var prefs = toStringMap(rawMap);
        if (prefs.get("extra") instanceof List<?> extra) {
            if (extra.size() > 50) {
                throw new IllegalArgumentException("个人导航自定义链接最多 50 条。");
            }
            for (Object item : extra) {
                if (item instanceof Map<?, ?> link && link.get("url") != null) {
                    String url = string(link.get("url"));
                    if (!url.startsWith("/") && !HomeTools.validUrl(url)) {
                        throw new IllegalArgumentException("个人导航包含无效链接地址。");
                    }
                }
            }
        }
        String json = db.json(prefs);
        if (json.getBytes(StandardCharsets.UTF_8).length > 32_768) {
            throw new IllegalArgumentException("个人导航数据不能超过 32 KB。");
        }
        return writeNavigationValue(account.id(), json);
    }

    /**
     * 按 CAS 修订号把序列化后的导航 JSON 写入当前账号行。
     *
     * @param ownerId 当前账号主键
     * @param json 已校验序列化 JSON
     * @return 导航实体写入结果
     */
    private WriteOutcome writeNavigationValue(long ownerId, String json) {
        var current = db.optional(M + "rowNavigation", ownerId);
        if (current == null) {
            if (db.execute(M + "navInsert", ownerId, json) != 1) {
                throw new NotebookSyncService.ConflictException("个人导航已被并发创建。");
            }
        } else {
            long revision = number(current.get("revision"));
            if (db.execute(M + "navUpdate", json, ownerId, revision) != 1) {
                throw new NotebookSyncService.ConflictException("个人导航已被并发更新。");
            }
        }
        return new WriteOutcome(Long.toString(ownerId), false, null);
    }

    /**
     * 处理评论新建待审、审核状态修改、本人撤回与确认删除整棵回复树。
     *
     * @param account 当前账号
     * @param change 变更参数
     * @param lock 已锁定评论行
     * @param isNewId 是否新建
     * @return 写入结果
     */
    private WriteOutcome writeComment(
            Account account, Change change, LockTarget lock, boolean isNewId) {
        if ("withdraw".equals(change.op())) {
            var row = lock.row();
            if (row == null) {
                throw new NotebookSyncService.NotFoundException("评论不存在或已删除。");
            }
            boolean ok =
                    comments.withdraw(
                            number(row.get("post_id")), number(row.get("id")), account.id());
            if (!ok) {
                throw new NotebookSyncService.ForbiddenException("只能撤回本人尚未撤回的评论。");
            }
            return new WriteOutcome(string(number(row.get("id"))), false, null);
        }
        if ("delete".equals(change.op())) {
            require(account.can("delete_comment"), "没有永久删除评论的权限。");
            if (!change.confirm()) {
                throw new IllegalArgumentException("永久删除评论需要 confirm=true。");
            }
            long id = existingPk(lock);
            db.execute(M + "deleteCommentChildren", id);
            db.execute(M + "deleteRowById", "blog_comment", id);
            return new WriteOutcome(Long.toString(id), false, null);
        }
        if (lock.row() != null) {
            require(account.can("change_comment"), "没有审核评论的权限。");
            String status =
                    change.data().containsKey("status")
                            ? string(change.data().get("status")).strip()
                            : string(lock.row().get("status"));
            if (!Set.of("pending", "approved", "rejected").contains(status)) {
                throw new IllegalArgumentException("评论状态须为 pending、approved 或 rejected。");
            }
            if (!comments.moderate(number(lock.row().get("id")), status)) {
                throw new IllegalArgumentException("评论审核状态未能更新。");
            }
            return new WriteOutcome(string(number(lock.row().get("id"))), false, null);
        }
        Long postId = toLongObject(change.data().get("post_id"));
        if (postId == null) {
            throw new IllegalArgumentException("新建评论必须指定 post_id。");
        }
        String body = string(change.data().get("body")).strip();
        if (body.isEmpty() || body.codePointCount(0, body.length()) > CommentThreads.MAX_BODY) {
            throw new IllegalArgumentException("评论正文长度须为 1～1500 字。");
        }
        if (!comments.lockArticle(postId)) {
            throw new IllegalArgumentException("目标文章未公开开放评论或不存在。");
        }
        Long parentId = toLongObject(change.data().get("parent_id"));
        if (parentId != null && !comments.canUseParent(postId, parentId, true)) {
            throw new IllegalArgumentException("父评论不存在、未通过审核或不是顶级评论。");
        }
        String name = string(change.data().get("name")).strip();
        if (name.isEmpty()) {
            name = CommentThreads.displayName(account.name());
        } else {
            name = CommentThreads.displayName(name);
        }
        var emailRow = db.optional(M + "userEmail", account.id());
        String email = emailRow == null ? "" : string(emailRow.get("email"));
        long id =
                db.insert(
                        "blog_comment",
                        map("name", name, "email", email, "body", body, "status", "pending",
                                "created", Instant.now(), "post_id", postId, "parent_id", parentId));
        comments.remember(id, account.id());
        return new WriteOutcome(Long.toString(id), false, null);
    }

    /**
     * 写入或物理删除当前账号的阅读进度，使用单调递增毫秒时间防乱序覆盖。
     *
     * @param account 当前账号
     * @param change 变更参数
     * @param lock 已锁定进度行
     * @return 写入结果
     */
    private WriteOutcome writeProgress(Account account, Change change, LockTarget lock) {
        String itemKey = progressItemKey(change);
        String entityId = account.id() + ":" + itemKey;
        if ("delete".equals(change.op())) {
            db.execute(M + "deleteProgress", account.id(), itemKey);
            return new WriteOutcome(entityId, false, null);
        }
        if (!itemKey.matches("(read|star|later):[0-9]{1,19}|series:[A-Za-z0-9][A-Za-z0-9_-]{0,79}")) {
            throw new IllegalArgumentException("阅读进度 item 格式无效。");
        }
        if (itemKey.startsWith("series:")) {
            String slug = itemKey.substring(7);
            boolean exists =
                    homeTools.read().profile().series().stream()
                            .anyMatch(column -> column.slug().equals(slug));
            if (!exists) {
                throw new IllegalArgumentException("订阅的专栏不存在。");
            }
        } else {
            long postId = Long.parseLong(itemKey.split(":", 2)[1]);
            if (rowById("blog_post", postId) == null) {
                throw new NotebookSyncService.NotFoundException("进度对应的文章不存在。");
            }
        }
        String payloadJson = db.json(change.data().get("payload"));
        if (payloadJson.getBytes(StandardCharsets.UTF_8).length > 4096) {
            throw new IllegalArgumentException("阅读进度 payload 序列化后不能超过 4096 字节。");
        }
        long oldChanged = lock.row() == null ? 0L : number(lock.row().get("changed"));
        long changed = Math.max(System.currentTimeMillis(), oldChanged + 1L);
        db.execute(M + "upsertProgress", account.id(), itemKey, changed, payloadJson);
        return new WriteOutcome(entityId, false, null);
    }

    /**
     * 保存或完成当前账号的编辑器工作副本，StaleArticle 由外层映射为 VERSION_CONFLICT。
     *
     * @param account 当前账号
     * @param change 变更参数
     * @param lock 已锁定工作副本行
     * @return 写入结果
     */
    private WriteOutcome writeDraft(Account account, Change change, LockTarget lock) {
        require(account.can("add_post") || account.can("change_post"), "没有使用编辑器工作副本的权限。");
        long postKey = draftPostKey(change);
        String entityId = account.id() + ":" + postKey;
        if ("delete".equals(change.op())) {
            String revision = lock.row() == null ? "" : string(lock.row().get("revision"));
            if (revision.isEmpty()) {
                revision = string(change.data().get("revision"));
            }
            if (revision.isEmpty()) {
                db.execute(M + "deleteDraftAll", account.id(), postKey);
            } else {
                drafts.finish(account.id(), postKey, revision);
            }
            return new WriteOutcome(entityId, false, null);
        }
        Map<String, Object> fields =
                change.data().get("fields") instanceof Map<?, ?> m
                        ? toStringMap(m)
                        : lock.row() == null ? new LinkedHashMap<>() : db.jsonMap(lock.row().get("fields"));
        String currentRevision = lock.row() == null ? "" : string(lock.row().get("revision"));
        if (change.data().get("revision") instanceof String requested
                && !requested.isEmpty()
                && lock.row() != null) {
            currentRevision = requested.equals(currentRevision) ? currentRevision : requested;
        }
        String baseUpdated =
                change.data().get("base_updated") != null
                        ? string(change.data().get("base_updated"))
                        : lock.row() != null ? string(lock.row().get("base_updated")) : "";
        if (baseUpdated.isEmpty() && postKey > 0) {
            var post = rowById("blog_post", postKey);
            if (post != null) {
                baseUpdated = ReaderPages.time(post.get("updated"));
            }
        }
        String saved = drafts.save(account.id(), postKey, currentRevision, baseUpdated, fields);
        if (saved.isEmpty()) {
            long version = store.stateVersion(change.type(), entityId, lock.row() == null ? 0L : 1L);
            throw new VersionConflictException(entityId, version);
        }
        return new WriteOutcome(entityId, false, null);
    }

    /**
     * 处理网盘文件确认删除并在事务外清理磁盘文件，元数据本体只读。
     *
     * @param account 当前账号
     * @param change 变更参数
     * @param lock 已锁定网盘行
     * @return 写入结果，可能携带提交后待删 blob 文件名
     */
    private WriteOutcome writeDrive(Account account, Change change, LockTarget lock) {
        if ("delete".equals(change.op())) {
            require(account.can("delete_drivefile"), "没有删除网盘文件的权限。");
            if (!change.confirm()) {
                throw new IllegalArgumentException("删除网盘文件需要 confirm=true。");
            }
            if (lock.row() == null) {
                throw new NotebookSyncService.NotFoundException("网盘文件不存在。");
            }
            long id = number(lock.row().get("id"));
            String blob = string(lock.row().get("blob"));
            db.execute(M + "deleteRowById", "blog_drivefile", id);
            return new WriteOutcome(Long.toString(id), false, blob);
        }
        if (lock.row() == null) {
            throw new IllegalArgumentException("网盘文件请通过 POST /drive 上传接口创建。");
        }
        return new WriteOutcome(string(number(lock.row().get("id"))), false, null);
    }

    /**
     * 写入或删除 slug 重定向记录，target 使用完整站内路径。
     *
     * @param account 当前账号
     * @param change 变更参数
     * @param lock 已锁定重定向行
     * @return 写入结果
     */
    private WriteOutcome writeRedirect(Account account, Change change, LockTarget lock) {
        require(account.can("change_site"), "没有修改重定向规则的权限。");
        String model = redirectModel(change.data(), change.id());
        String oldSlug = redirectOldSlug(change.data(), change.id(), model);
        if ("delete".equals(change.op())) {
            db.execute(M + "deleteRedirect", model, oldSlug);
            return new WriteOutcome(model + ":" + oldSlug, false, null);
        }
        String target = string(change.data().get("target")).strip();
        if (target.isEmpty() && lock.row() != null) {
            target = string(lock.row().get("target"));
        }
        requireLength(oldSlug, 100, "原链接标识", true);
        if (!target.startsWith("/") || target.startsWith("//") || target.length() > 200) {
            throw new IllegalArgumentException("重定向 target 必须是以 / 开头的完整站内路径且不超过 200 字符。");
        }
        db.execute(M + "upsertRedirect", model, oldSlug, target);
        return new WriteOutcome(model + ":" + oldSlug, false, null);
    }

    /**
     * 执行与后台一致的相关文章快照、更新时间触碰，供分类/标签/书目删除前调用。
     *
     * @param modelKey 后台模型键 category、tag 或 librarybook
     * @param id 关联对象主键
     */
    private void snapshotRelated(String modelKey, long id) {
        String statementId =
                switch (modelKey) {
                    case "category" -> "PostMapper.listByCategory";
                    case "librarybook" -> "PostMapper.listByLibraryBook";
                    case "tag" -> "PostMapper.listByTag";
                    default -> "";
                };
        if (statementId.isEmpty()) {
            return;
        }
        Instant now = Instant.now();
        for (var row : db.rows(statementId, id)) {
            long postId = number(row.get("id"));
            editing.snapshot(postId);
            db.execute(M + "touchPost", now, postId);
        }
    }

    /**
     * 按后台规则写入 slug 重定向并删除可能指向新 slug 的旧重定向。
     *
     * @param model 数据库重定向模型键
     * @param oldSlug 旧 slug
     * @param newSlug 新 slug
     */
    private void writeSlugRedirect(String model, String oldSlug, String newSlug) {
        String prefix =
                switch (model) {
                    case "category" -> "/categories/";
                    case "tag" -> "/tags/";
                    case "librarybook" -> "/library/";
                    default -> "/page/";
                };
        db.execute("StudioModelsMapper.saveDeleteSlugRedirect", model, newSlug);
        db.execute("StudioModelsMapper.saveInsertSlugRedirect", model, oldSlug, prefix + newSlug + "/");
    }

    /**
     * 按 HomeToolsPages 逻辑为同名专栏 slug 变更写入重定向。
     *
     * @param previous 修改前列表配置
     * @param next 保存后的列表配置
     */
    private void saveSeriesRedirects(HomeTools.Profile previous, HomeTools.Profile next) {
        for (var old : previous.series()) {
            var replacement =
                    next.series().stream()
                            .filter(item -> item.name().equals(old.name()))
                            .findFirst()
                            .orElse(null);
            if (replacement != null && !old.slug().equals(replacement.slug())) {
                db.execute("HomeToolsPagesMapper.saveSeriesRedirectsDeleteSlugRedirect", replacement.slug());
                db.execute(
                        "HomeToolsPagesMapper.saveSeriesRedirectsInsertSlugRedirect",
                        old.slug(),
                        "/series/" + replacement.slug() + "/");
            }
        }
    }

    /**
     * 解析并校验首页工具快捷链接数组。
     *
     * @param raw links 原始数组值
     * @return HomeTools.Link 列表
     */
    private List<HomeTools.Link> parseHomeLinks(Object raw) {
        if (!(raw instanceof List<?> list) || list.size() > HomeTools.MAX_LINKS) {
            throw new IllegalArgumentException("首页快捷链接须为数组且最多 30 条。");
        }
        var links = new ArrayList<HomeTools.Link>();
        for (Object item : list) {
            if (!(item instanceof Map<?, ?> m)) {
                throw new IllegalArgumentException("首页快捷链接项必须是对象。");
            }
            String label = string(m.get("label")).strip();
            String url = string(m.get("url")).strip();
            String group = string(m.get("group") == null ? "常用" : m.get("group")).strip();
            String health = string(m.get("health") == null ? "" : m.get("health")).strip();
            if (label.isEmpty() || label.length() > HomeTools.MAX_LABEL || group.length() > 40) {
                throw new IllegalArgumentException("快捷链接名称不能为空且最多 40 字，分组最多 40 字。");
            }
            if (!HomeTools.validUrl(url)) {
                throw new IllegalArgumentException("快捷链接地址无效：" + label);
            }
            if (!health.isEmpty() && !HomeTools.validUrl(health)) {
                throw new IllegalArgumentException("状态检查地址无效：" + label);
            }
            links.add(new HomeTools.Link(label, url, group.isEmpty() ? "常用" : group, flag(m.get("members")), health));
        }
        return links;
    }

    /**
     * 解析专栏同步数组为 HomeTools.Series，post_ids 转为 Long 列表。
     *
     * @param list 专栏原始数组
     * @return 专栏对象列表
     */
    private List<HomeTools.Series> parseSeries(List<?> list) {
        if (list.size() > 100) {
            throw new IllegalArgumentException("专栏数量最多 100 个。");
        }
        var result = new ArrayList<HomeTools.Series>();
        for (Object item : list) {
            if (!(item instanceof Map<?, ?> m)) {
                throw new IllegalArgumentException("专栏项必须是对象。");
            }
            List<Long> posts = new ArrayList<>();
            Object rawPosts = m.get("post_ids") != null ? m.get("post_ids") : m.get("posts");
            if (rawPosts instanceof List<?> ids) {
                for (Object id : ids) {
                    Long parsed = toLongObject(id);
                    if (parsed != null) {
                        posts.add(parsed);
                    }
                }
            }
            String name = string(m.get("name")).strip();
            String slug = string(m.get("slug") == null ? "" : m.get("slug")).strip();
            result.add(new HomeTools.Series(name, posts, slug, string(m.get("intro") == null ? "" : m.get("intro"))));
        }
        return result;
    }

    /**
     * 构造用于 HomeTools.parse 校验的专栏字段结构。
     *
     * @param series 专栏列表
     * @return Jackson 可序列化的字段映射列表
     */
    private static List<Map<String, Object>> seriesRecords(List<HomeTools.Series> series) {
        return series.stream()
                .map(s -> map("name", s.name(), "posts", s.posts(), "slug", s.slug(), "intro", s.intro()))
                .toList();
    }

    /**
     * 校验站点导航或社交链接数组并转换为 JSON 对象列表。
     *
     * @param raw 请求中的链接数组
     * @return 规范链接对象列表
     */
    private List<Map<String, Object>> validatedLinkRows(Object raw) {
        if (!(raw instanceof List<?> list) || list.size() > 15) {
            throw new IllegalArgumentException("每组导航或社交链接最多 15 条。");
        }
        var rows = new ArrayList<Map<String, Object>>();
        for (Object item : list) {
            if (!(item instanceof Map<?, ?> m)) {
                throw new IllegalArgumentException("导航链接必须是对象。");
            }
            String label = string(m.get("label")).strip();
            String url = string(m.get("url")).strip();
            if (label.isEmpty() || label.length() > 80) {
                throw new IllegalArgumentException("导航链接标签不能为空且最多 80 字。");
            }
            if (!validSiteUrl(url)) {
                throw new IllegalArgumentException("导航链接地址无效：" + label);
            }
            rows.add(map("label", label, "url", url));
        }
        return rows;
    }

    /**
     * 校验允许站内 / 开头路径的站点链接地址。
     *
     * @param url 链接文本
     * @return 是否为允许的站内路径或 HTTP(S) 地址
     */
    private static boolean validSiteUrl(String url) {
        if (url.startsWith("/") && !url.startsWith("//") && !url.contains("\\") && !url.contains(" ")) {
            return url.length() <= 2048;
        }
        return HomeTools.validUrl(url);
    }

    /**
     * 根据类型与参数解析阅读进度 item 键。
     *
     * @param change 变更参数
     * @return item 字符串
     */
    private static String progressItemKey(Change change) {
        Object raw = change.data().get("item");
        if (raw != null && !string(raw).isBlank()) {
            return string(raw).strip();
        }
        String id = change.id();
        if (id == null) {
            throw new IllegalArgumentException("阅读进度缺少 item 键。");
        }
        int colon = id.indexOf(':');
        return colon > 0 && id.substring(0, colon).matches("[0-9]+")
                ? id.substring(colon + 1)
                : id;
    }

    /**
     * 根据参数解析工作副本 post_key 数字。
     *
     * @param change 变更参数
     * @return post_key 长整数
     */
    private static long draftPostKey(Change change) {
        Object raw = change.data().get("post_key");
        if (raw != null && !string(raw).isBlank()) {
            return parsePositive(string(raw), "post_key");
        }
        String id = change.id();
        if (id != null && id.contains(":")) {
            String tail = id.substring(id.lastIndexOf(':') + 1);
            return parseLongAllowNegative(tail);
        }
        return parseLongAllowNegative(id);
    }

    /**
     * 解析允许负临时键的工作副本 post_key。
     *
     * @param raw 文本值
     * @return 长整数值
     */
    private static long parseLongAllowNegative(String raw) {
        try {
            return Long.parseLong(raw);
        } catch (NumberFormatException failure) {
            throw new IllegalArgumentException("工作副本 post_key 必须是整数。");
        }
    }

    /**
     * 解析重定向模型键，校验枚举范围。
     *
     * @param data 请求 data
     * @param id 复合实体键
     * @return 模型键
     */
    private static String redirectModel(Map<String, Object> data, String id) {
        String model =
                data.get("model") != null
                        ? string(data.get("model")).strip()
                        : id != null && id.contains(":") ? id.substring(0, id.indexOf(':')) : "";
        if (!REDIRECT_MODELS.contains(model)) {
            throw new IllegalArgumentException("重定向 model 必须是 category、tag、librarybook、page 或 series。");
        }
        return model;
    }

    /**
     * 解析重定向 old_slug 值。
     *
     * @param data 请求 data
     * @param id 复合实体键
     * @param model 已解析模型键
     * @return 原 slug 字符串
     */
    private static String redirectOldSlug(Map<String, Object> data, String id, String model) {
        String oldSlug =
                data.get("old_slug") != null
                        ? string(data.get("old_slug")).strip()
                        : id != null && id.startsWith(model + ":") ? id.substring(model.length() + 1) : "";
        if (oldSlug.isEmpty()) {
            throw new IllegalArgumentException("重定向缺少 old_slug。");
        }
        return oldSlug;
    }

    /**
     * 判断客户端提交的 id 是否代表新建。
     *
     * @param id 字符串键
     * @return 空、0 或 local: 前缀时为 true
     */
    private static boolean isNewId(String id) {
        return id == null || id.isBlank() || id.equals("0") || id.startsWith("local:");
    }

    /**
     * 校验请求字段并返回非空文本，同时限制码点长度。
     *
     * @param value 字段文本
     * @param max 最大码点数
     * @param label 中文名称
     * @param allowNonBlankOnly 是否必须非空
     */
    private static void requireText(String value, int max, String label, boolean allowNonBlankOnly) {
        requireLength(value, max, label, allowNonBlankOnly);
        if (allowNonBlankOnly && value.isBlank()) {
            throw new IllegalArgumentException(label + "是必填项。");
        }
    }

    /**
     * 限制文本码点长度。
     *
     * @param value 文本
     * @param max 最大码点数
     * @param label 字段名称
     * @param required 是否必填（仅用于参数一致性）
     */
    private static void requireLength(String value, int max, String label, boolean required) {
        if (value != null && value.codePointCount(0, value.length()) > max) {
            throw new IllegalArgumentException(label + "最多 " + max + " 个字符。");
        }
    }

    /**
     * 校验权限条件，不满足时抛出 403 业务异常。
     *
     * @param allowed 是否有权限
     * @param message 拒绝说明
     */
    private static void require(boolean allowed, String message) {
        if (!allowed) {
            throw new NotebookSyncService.ForbiddenException(message);
        }
    }

    /**
     * 解析正整数主键字符串。
     *
     * @param raw 文本主键
     * @param label 字段名
     * @return 正长整数
     */
    private static long parsePositive(String raw, String label) {
        try {
            long value = Long.parseLong(raw);
            if (value <= 0) {
                throw new IllegalArgumentException(label + "必须是正整数。");
            }
            return value;
        } catch (NumberFormatException failure) {
            throw new IllegalArgumentException(label + "必须是正整数。");
        }
    }

    /**
     * 获取已存在锁定行的数字主键，不存在时抛出未找到异常。
     *
     * @param lock 锁定结果
     * @return 行主键
     */
    private static long existingPk(LockTarget lock) {
        if (lock.row() == null) {
            throw new NotebookSyncService.NotFoundException("目标记录不存在或已被删除。");
        }
        return number(lock.row().get("id"));
    }

    /**
     * 检查指定业务表 slug 是否被其它主键记录占用。
     *
     * @param table 业务表名
     * @param slug 待检查 slug
     * @param excludeId 排除的自身主键
     * @param message 冲突提示
     */
    private void requireSlugFree(String table, String slug, long excludeId, String message) {
        if (!slug.matches("(?U)[\\w-]+")) {
            throw new IllegalArgumentException("链接标识只能包含字母、数字、下划线或连字符。");
        }
        if (db.optional(M + "slugTaken", table, slug, excludeId) != null) {
            throw new IllegalArgumentException(message);
        }
    }

    /**
     * 从请求或当前行选取字符串字段。
     *
     * @param data 请求数据
     * @param key 字段名
     * @param current 当前业务数据或行
     * @param currentKey 当前行字段名
     * @param fallback 默认值
     * @return 字符串值
     */
    private static String pickString(
            Map<String, Object> data, String key, Map<String, Object> current, String currentKey, String fallback) {
        if (data.containsKey(key)) {
            return string(data.get(key));
        }
        if (current != null && current.get(currentKey) != null) {
            return string(current.get(currentKey));
        }
        return fallback;
    }

    /**
     * 从请求或当前行选取布尔字段。
     *
     * @param data 请求数据
     * @param key 字段名
     * @param current 当前业务数据
     * @param currentKey 当前字段名
     * @param fallback 默认值
     * @return 布尔值
     */
    private static boolean pickBoolean(
            Map<String, Object> data, String key, Map<String, Object> current, String currentKey, boolean fallback) {
        if (data.containsKey(key)) {
            return flag(data.get(key));
        }
        return current != null ? flag(current.get(currentKey)) : fallback;
    }

    /**
     * 转换可空外键或数字值为 Long。
     *
     * @param value 原始值
     * @return Long 或 null
     */
    private static Long toLongObject(Object value) {
        if (value == null || string(value).isBlank()) {
            return null;
        }
        try {
            long parsed = value instanceof Number n ? n.longValue() : Long.parseLong(string(value).strip());
            return parsed == 0L ? null : parsed;
        } catch (NumberFormatException failure) {
            throw new IllegalArgumentException("外键编号必须是整数。");
        }
    }

    /**
     * 把标签编号集合规范为 Long 列表。
     *
     * @param raw 数组或逗号分隔字符串
     * @return 去重后的 Long 列表
     */
    private static List<Long> toLongList(Object raw) {
        var result = new LinkedHashSet<Long>();
        if (raw instanceof List<?> list) {
            for (Object item : list) {
                Long id = toLongObject(item);
                if (id != null) {
                    result.add(id);
                }
            }
        } else if (raw != null && !string(raw).isBlank()) {
            for (String part : string(raw).split(",")) {
                Long id = toLongObject(part);
                if (id != null) {
                    result.add(id);
                }
            }
        }
        return new ArrayList<>(result);
    }

    /**
     * 把字符串数组请求字段解析为字符串列表。
     *
     * @param raw 原始值
     * @return 字符串列表
     */
    private static List<String> stringList(Object raw) {
        if (raw instanceof List<?> list) {
            return list.stream().map(Database::string).toList();
        }
        if (raw instanceof String text && !text.isBlank()) {
            return Arrays.stream(text.split(",")).toList();
        }
        return List.of();
    }

    /**
     * 把 ISO 字符串或时间对象转换为 Instant。
     *
     * @param value 时间原始值
     * @return Instant 或 null
     */
    private static Instant toInstant(Object value) {
        if (value == null || string(value).isBlank()) {
            return null;
        }
        if (value instanceof Instant instant) {
            return instant;
        }
        try {
            return Instant.parse(string(value).strip());
        } catch (Exception ignored) {
            try {
                return instant(value);
            } catch (Exception failure) {
                throw new IllegalArgumentException("publish_at 时间格式无效。");
            }
        }
    }

    /**
     * 解析非负整数排序字段。
     *
     * @param data 请求数据
     * @param key 字段名
     * @param fallback 默认值
     * @return 非负整数长值
     */
    private static long nonNegativeInt(Map<String, Object> data, String key, long fallback) {
        long value;
        if (!data.containsKey(key)) {
            value = fallback;
        } else {
            Object raw = data.get(key);
            try {
                value = raw instanceof Number n ? n.longValue() : Long.parseLong(string(raw).strip());
            } catch (NumberFormatException failure) {
                throw new IllegalArgumentException("排序值必须是非负整数。");
            }
        }
        if (value < 0 || value > Integer.MAX_VALUE) {
            throw new IllegalArgumentException("排序值须为 0 到 2147483647 的整数。");
        }
        return value;
    }

    /**
     * 将 Map 键统一转换为 String 类型新映射。
     *
     * @param raw 原始映射
     * @return 字符串键 LinkedHashMap
     */
    private static Map<String, Object> toStringMap(Map<?, ?> raw) {
        var result = new LinkedHashMap<String, Object>();
        raw.forEach((key, value) -> result.put(string(key), value));
        return result;
    }

    /**
     * 拼接字段校验错误为可读中文消息。
     *
     * @param errors 字段错误映射
     * @return 分号分隔的错误文本
     */
    private static String joinErrors(Map<String, Object> errors) {
        var parts = new ArrayList<String>();
        for (var entry : errors.entrySet()) {
            parts.add(entry.getKey() + ": " + string(entry.getValue()));
        }
        return String.join("；", parts);
    }

    /**
     * 截取文本前若干字符。
     *
     * @param value 原文本
     * @param max 最大字符数
     * @return 截取后的字符串
     */
    private static String limit(String value, int max) {
        if (value == null) {
            return "";
        }
        return value.length() <= max ? value : value.substring(0, max);
    }

    /**
     * 返回适合客户端展示的异常消息。
     *
     * @param argument 参数异常
     * @return 非空消息
     */
    private static String safeMessage(IllegalArgumentException argument) {
        return argument.getMessage() == null || argument.getMessage().isBlank()
                ? "提交的数据格式不正确。"
                : argument.getMessage();
    }

    /**
     * 遍历异常原因链提取 PostgreSQL SQLState。
     *
     * @param failure 捕获的异常
     * @return SQLState 或 null
     */
    private static String sqlState(Throwable failure) {
        return NotebookSyncSqlErrors.sqlState(failure);
    }

    /**
     * 判断是否为 PostgreSQL 死锁或序列化失败。
     *
     * @param state SQLState
     * @return 40P01 或 40001 时为 true
     */
    private static boolean isRetryableSql(String state) {
        return "40P01".equals(state) || "40001".equals(state);
    }

    /**
     * 短暂退避等待数据库锁冲突恢复。
     *
     * @param millis 等待毫秒数
     */
    private static void sleepQuietly(long millis) {
        try {
            Thread.sleep(millis);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        }
    }

    /**
     * 查询数字主键业务行。
     *
     * @param table 业务表名
     * @param id 数字主键
     * @return 数据行或 null
     */
    private Map<String, Object> rowById(String table, long id) {
        return db.optional(M + "rowById", table, id);
    }
}
