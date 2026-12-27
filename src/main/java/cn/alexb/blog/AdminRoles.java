package cn.alexb.blog;

import static cn.alexb.blog.Database.flag;
import static cn.alexb.blog.Database.number;
import static cn.alexb.blog.Database.string;

import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 维护账号和角色管理的授权边界，以及用现有模型权限构成的角色模板。
 *
 * <p>创建日期 2026-12-17。
 *
 * @author AlexB
 * @since 1.0.0
 */
@Component
class AdminRoles {
    /** 角色模板采用现有权限代码，已保存的角色以后仍可逐项编辑。 */
    private static final Map<String, List<String>> TEMPLATES =
            Map.of(
                    "contributor", List.of("view_post", "add_post", "change_post"),
                    "editor",
                            List.of(
                                    "view_post",
                                    "add_post",
                                    "change_post",
                                    "view_category",
                                    "view_tag"),
                    "moderator", List.of("view_comment", "change_comment", "view_post", "add_comment"),
                    "operator",
                            List.of(
                                    "view_site",
                                    "change_site",
                                    "view_link",
                                    "add_link",
                                    "change_link",
                                    "delete_link",
                                    "view_page",
                                    "add_page",
                                    "change_page",
                                    "delete_page"));

    /**
     * 为新库和兼容的旧库补齐普通账号和角色的模型权限，复用已有授权编号。
     *
     * @param db 当前业务数据库
     */
    AdminRoles(Database db) {
        db.transaction(
                () -> {
                    for (var model : Studio.MODELS) {
                        db.execute(
                                "insert into django_content_type(app_label,model) values(?,?)"
                                        + " on conflict(app_label,model) do nothing",
                                model.app(),
                                model.key());
                        long id =
                                number(
                                        db.optional(
                                                        "select id from django_content_type where app_label=? and model=?",
                                                        model.app(),
                                                        model.key())
                                                .get("id"));
                        for (String action : List.of("view", "add", "change", "delete")) {
                            db.execute(
                                    "insert into auth_permission(content_type_id,codename,name) values(?,?,?)"
                                            + " on conflict(content_type_id,codename) do nothing",
                                    id,
                                    action + "_" + model.key(),
                                    "Can " + action + " " + model.key());
                        }
                    }
                    return null;
                });
    }

    /**
     * 判断是否可以经后台查看这个账号的资料。
     *
     * @param actor 当前操作的后台账号
     * @param row 被访问的用户记录
     * @return 超级管理员或目标为可委派管理的普通读者时返回真
     */
    static boolean canReadUser(SessionGate.Account actor, Map<String, Object> row) {
        return actor.superuser() || !flag(row.get("is_staff")) && !flag(row.get("is_superuser"));
    }

    /**
     * 用当前行重新确认账号权限。更新操作在 PostgreSQL 上锁住所选账号行。
     *
     * @param db 当前事务数据库
     * @param actor 经过认证的后台账号
     * @param id 目标账号
     */
    static void requireUserWrite(Database db, SessionGate.Account actor, long id) {
        var row =
                db.optional(
                        "select is_staff,is_superuser from auth_user where id=?"
                                + (db.postgres() ? " for update" : ""),
                        id);
        if (row == null || !canReadUser(actor, row)) {
            throw new IllegalArgumentException("该账号的管理权限已变更，请刷新后重试。");
        }
    }

    /**
     * 给角色新增表单返回带用途的预设。
     *
     * @return 模板编号及可读说明
     */
    static List<List<String>> options() {
        return List.of(
                List.of("", "手动选择"),
                List.of("contributor", "撰稿者 · 查看、新建和编辑文章"),
                List.of("editor", "内容编辑 · 编辑文章及查看分类和标签"),
                List.of("moderator", "评论审核 · 审核、回复评论并查看关联文章"),
                List.of("operator", "站点运营 · 编辑站点、友链和独立页面"));
    }

    /**
     * 查找角色模板所对应的现有博客权限编号。
     *
     * @param db 当前业务数据库
     * @param template 已在新增角色表单中登记的模板编号
     * @return 可写入角色关联表的编号列表
     */
    static List<String> templatePermissions(Database db, String template) {
        var codes = TEMPLATES.get(template);
        if (codes == null) {
            throw new IllegalArgumentException("请选择有效的角色模板。");
        }
        var ids = new ArrayList<String>();
        for (var permission :
                db.rows(
                        "select p.id,p.codename from auth_permission p join django_content_type c on c.id=p.content_type_id"
                                + " where c.app_label='blog' order by p.id")) {
            if (codes.contains(string(permission.get("codename")))) {
                ids.add(string(permission.get("id")));
            }
        }
        if (ids.size() != codes.size()) {
            throw new IllegalArgumentException("此模板的模型权限尚未安装，请先运行数据库权限初始化。");
        }
        return ids;
    }

    /**
     * 用应用与模型限定可授予的权限，保留从旧库迁入的已有授权。
     *
     * @param db 当前业务数据库
     * @return 页面可展示的权限编号与名称
     */
    static List<List<String>> permissionOptions(Database db) {
        var choices = new ArrayList<List<String>>();
        for (var row :
                db.rows(
                        "select p.id,p.codename,c.app_label,c.model from auth_permission p"
                                + " join django_content_type c on p.content_type_id=c.id order by c.app_label,c.model,p.codename")) {
            var model = Studio.lookup(string(row.get("app_label")), string(row.get("model")));
            var code = string(row.get("codename"));
            if (model == null
                    || !code.endsWith("_" + model.key())
                    || Set.of("delete_site", "add_site", "delete_user", "add_group", "change_group", "delete_group").contains(code)) {
                continue;
            }
            String operation =
                    switch (code.substring(0, code.indexOf('_'))) {
                        case "add" -> model.key().equals("comment") ? "回复" : "新增";
                        case "change" -> "修改";
                        case "delete" -> "删除";
                        case "view" -> "查看";
                        default -> "";
                    };
            if (!operation.isEmpty()) {
                choices.add(List.of(string(row.get("id")), model.label() + " · " + operation));
            }
        }
        return choices;
    }
}
