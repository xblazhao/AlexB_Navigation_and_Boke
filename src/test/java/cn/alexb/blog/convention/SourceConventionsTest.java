package cn.alexb.blog.convention;

import static org.junit.jupiter.api.Assertions.assertTrue;

import com.sun.source.doctree.DocCommentTree;
import com.sun.source.doctree.DocTree;
import com.sun.source.doctree.ParamTree;
import com.sun.source.doctree.ThrowsTree;
import com.sun.source.tree.ClassTree;
import com.sun.source.tree.CompilationUnitTree;
import com.sun.source.tree.MethodTree;
import com.sun.source.tree.Tree;
import com.sun.source.tree.VariableTree;
import com.sun.source.util.DocTrees;
import com.sun.source.util.JavacTask;
import com.sun.source.util.TreePathScanner;

import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.DateTimeException;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

import javax.lang.model.element.Modifier;
import javax.tools.ToolProvider;

/**
 * 使用 JDK 自带的语法树检查生产与测试源码的注释，避免把字符串、局部变量和普通行注释当成 Javadoc。
 *
 * <p>使用 JDK 的文档树区分声明文档和方法体注释。执行 Maven 测试时会同时遍历生产与测试 Java 源码。
 *
 * <p>创建日期 2026-12-15。
 *
 * @author Codex
 * @since 1.0.0
 */
class SourceConventionsTest {
    /** 由 JUnit 创建源码规约检查实例。 */
    SourceConventionsTest() {}

    /**
     * 解析两棵源码树，一次报告全部缺少说明的声明，不依赖应用启动或数据库。
     *
     * @throws IOException 读取源码目录或解析编译单元失败时
     */
    @Test
    void declarationsHaveJavadoc() throws IOException {
        var compiler = ToolProvider.getSystemJavaCompiler();
        var problems = new ArrayList<String>();
        try (var files = compiler.getStandardFileManager(null, null, StandardCharsets.UTF_8)) {
            for (String scope : List.of("main", "test")) {
                try (var paths = Files.walk(Path.of("src", scope, "java"))) {
                    var sources =
                            paths.filter(p -> p.toString().endsWith(".java")).sorted().toList();
                    var task =
                            (JavacTask)compiler.getTask(
                                            null,
                                            files,
                                            null,
                                            List.of("-proc:none"),
                                            null,
                                            files.getJavaFileObjectsFromPaths(sources));
                    var docs = DocTrees.instance(task);
                    for (var unit : task.parse()) {
                        // 包名应与源码相对路径一致，避免重构后出现同名类和错误的组件扫描范围。
                        var file = Path.of(unit.getSourceFile().toUri());
                        if (!file.getFileName().toString().matches("[A-Z][A-Za-z0-9]*[.]java")) {
                            problems.add(file + " 文件名应采用大驼峰命名");
                        }
                        for (var declaration : unit.getTypeDecls()) {
                            if (declaration instanceof ClassTree type
                                    && !file.endsWith(type.getSimpleName() + ".java")) {
                                problems.add(file + " 顶层类型 " + type.getSimpleName() + " 应放在同名文件中");
                            }
                        }
                        int lineNumber = 0;
                        for (String line : Files.readAllLines(file)) {
                            lineNumber++;
                            if (line.length() > 120 || line.indexOf('\t') >= 0) {
                                problems.add(file + ":" + lineNumber + " 请使用空格缩进，单行最多 120 字符");
                            }
                        }
                        String packageName = unit.getPackageName().toString();
                        var directory = Path.of("src", scope, "java", packageName.replace('.', '/'));
                        if (!file.getParent().endsWith(directory)
                                || !packageName.matches("cn[.]alexb[.]blog([.][a-z]+)*")) {
                            problems.add(file + " 包名和目录不一致");
                        }
                        if (scope.equals("main") && packageName.equals("cn.alexb.blog")
                                && !file.getFileName().toString().equals("BlogApplication.java")) {
                            problems.add(file + " 请按职责放入子包");
                        }
                        new DocumentationScanner(docs, unit, problems).scan(unit, null);
                    }
                }
            }
        }
        assertTrue(problems.isEmpty(), () -> String.join(System.lineSeparator(), problems));
    }

    /**
     * 检查显式声明的类型、方法和字段。record 的组件由类型文档中的参数标签说明。
     *
     * <p>创建日期 2026-12-15。
     *
     * @author Codex
     * @since 1.0.0
     */
    private static final class DocumentationScanner extends TreePathScanner<Void, Void> {
        /** 用原始注释匹配日期，避免文档树输出转义中文。 */
        private static final Pattern CREATED = Pattern.compile("创建日期\\s*(\\d{4}-\\d{2}-\\d{2})(?!\\d)");

        /** 当前编译任务的文档树与源码坐标服务。 */
        private final DocTrees docs;

        /** 当前检查的源文件。 */
        private final CompilationUnitTree unit;

        /** 跨文件收集的错误位置及原因。 */
        private final List<String> problems;

        /**
         * 为一个源文件绑定文档查询及结果收集器。
         *
         * @param docs 当前 javac 任务的注释解析器
         * @param unit 待遍历的编译单元
         * @param problems 接收所有违规声明的共享列表
         */
        private DocumentationScanner(
                DocTrees docs, CompilationUnitTree unit, List<String> problems) {
            this.docs = docs;
            this.unit = unit;
            this.problems = problems;
        }

        /**
         * 跳过匿名类外壳，仍然检查其中显式编写的方法和字段。
         *
         * @param tree 当前类、接口、枚举或记录类型
         * @param ignored 扫描器未使用附加参数
         * @return 继续扫描子节点的结果
         */
        @Override
        public Void visitClass(ClassTree tree, Void ignored) {
            if (!tree.getSimpleName().isEmpty()) {
                var doc = documentation(tree);
                if (doc != null) {
                    if (!hasTag(doc, "author")) {
                        report(tree, "类型缺少 @author");
                    }
                    var date = CREATED.matcher(docs.getDocComment(getCurrentPath()));
                    if (!date.find()) {
                        report(tree, "类型缺少创建日期");
                    } else {
                        try {
                            LocalDate.parse(date.group(1));
                        } catch (DateTimeException invalid) {
                            report(tree, "无效的创建日期 " + date.group(1));
                        }
                    }
                    var names = new HashSet<String>();
                    for (var parameter : tree.getTypeParameters()) {
                        names.add("<" + parameter.getName() + ">");
                    }
                    if (tree.getKind() == Tree.Kind.RECORD) {
                        for (var member : tree.getMembers()) {
                            if (member instanceof VariableTree component
                                    && !component.getModifiers().getFlags().contains(Modifier.STATIC)) {
                                names.add(component.getName().toString());
                            }
                        }
                    }
                    checkParams(doc, tree, names);
                }
            }
            return super.visitClass(tree, ignored);
        }

        /**
         * 核对普通参数、泛型参数、非空返回类型和声明抛出的异常。
         *
         * @param tree 待检查的方法或构造器
         * @param ignored 扫描器未使用附加参数
         * @return 继续扫描方法体中嵌套声明的结果
         */
        @Override
        public Void visitMethod(MethodTree tree, Void ignored) {
            var doc = documentation(tree);
            if (doc != null) {
                var names = new HashSet<String>();
                for (var parameter : tree.getTypeParameters()) {
                    names.add("<" + parameter.getName() + ">");
                }
                for (var parameter : tree.getParameters()) {
                    names.add(parameter.getName().toString());
                }
                checkParams(doc, tree, names);
                boolean returns = tree.getReturnType() != null && !"void".equals(tree.getReturnType().toString());
                if (returns && !hasTag(doc, "return")) {
                    report(tree, "缺少 @return");
                }
                long returnTags = doc.getBlockTags().stream()
                        .filter(tag -> tag.getKind() == DocTree.Kind.RETURN).count();
                if (returnTags > (returns ? 1 : 0)) {
                    report(tree, "多余的 @return");
                }
                for (var exception : tree.getThrows()) {
                    String type = simpleName(exception.toString());
                    if (doc.getBlockTags().stream()
                            .noneMatch(
                                    tag ->
                                            tag instanceof ThrowsTree declared
                                                    && simpleName(
                                                                    declared.getExceptionName()
                                                                            .toString())
                                                            .equals(type)
                                                    && !declared.getDescription().isEmpty())) {
                        report(tree, "缺少 @throws " + type);
                    }
                }
            }
            return super.visitMethod(tree, ignored);
        }

        /**
         * 检查类型直接声明的字段和枚举值。记录组件已在所属类型的参数标签中核对。
         *
         * @param tree 变量声明
         * @param ignored 扫描器未使用附加参数
         * @return 继续扫描初始化表达式的结果
         */
        @Override
        public Void visitVariable(VariableTree tree, Void ignored) {
            var parent = getCurrentPath().getParentPath();
            if (parent.getLeaf() instanceof ClassTree type
                    && (type.getKind() != Tree.Kind.RECORD
                            || tree.getModifiers().getFlags().contains(Modifier.STATIC))) {
                documentation(tree);
            }
            return super.visitVariable(tree, ignored);
        }

        /**
         * 检查当前声明是否有独立、非空的用途说明。
         *
         * @param tree 需要报告错误位置的声明
         * @return 当前声明的文档树，不存在时返回 {@code null}
         */
        private DocCommentTree documentation(Tree tree) {
            var doc = docs.getDocCommentTree(getCurrentPath());
            if (doc == null || doc.getFullBody().isEmpty()) {
                report(tree, "缺少说明用途的 Javadoc");
            }
            return doc;
        }

        /**
         * 按标签名检查必须提供的非空说明。
         *
         * @param doc 声明的 Javadoc
         * @param name 不带前缀的标签名
         * @return 文档中是否存在包含文字的目标标签
         */
        private boolean hasTag(DocCommentTree doc, String name) {
            return doc.getBlockTags().stream()
                    .map(Object::toString)
                    .anyMatch(
                            value ->
                                    value.startsWith("@" + name + " ")
                                            && !value.substring(name.length() + 1).isBlank());
        }

        /**
         * 双向核对声明和注释，检测改名或删除参数后遗留的标签。类型参数以尖括号与普通参数区分。
         *
         * @param doc 所属类型或方法的文档
         * @param tree 类型或方法声明
         * @param expected 声明中需要逐个说明的参数和记录组件
         */
        private void checkParams(DocCommentTree doc, Tree tree, Set<String> expected) {
            var documented = new HashSet<String>();
            for (var tag : doc.getBlockTags()) {
                if (!(tag instanceof ParamTree param)) {
                    continue;
                }
                String name = param.isTypeParameter() ? "<" + param.getName() + ">" : param.getName().toString();
                if (!expected.contains(name)) {
                    report(tree, "声明中不存在 @param " + name);
                } else if (!documented.add(name)) {
                    report(tree, "重复的 @param " + name);
                } else if (param.getDescription().isEmpty()) {
                    report(tree, "@param " + name + " 缺少说明");
                }
            }
            for (var name : expected) {
                if (!documented.contains(name)) {
                    report(tree, "缺少 @param " + name);
                }
            }
        }

        /**
         * 将异常的限定名与简写转换成相同的比较形式。
         *
         * @param name 源码或注释中的类型名称
         * @return 最后一个点号之后的简单类型名
         */
        private String simpleName(String name) {
            return name.substring(name.lastIndexOf('.') + 1);
        }

        /**
         * 记录可供 IDE 定位的文件名和行号。
         *
         * @param tree 触发规则的源码节点
         * @param reason 未通过的检查及其原因
         */
        private void report(Tree tree, String reason) {
            long offset = docs.getSourcePositions().getStartPosition(unit, tree);
            long line = unit.getLineMap().getLineNumber(offset);
            problems.add(unit.getSourceFile().getName() + ":" + line + " " + reason);
        }
    }
}
