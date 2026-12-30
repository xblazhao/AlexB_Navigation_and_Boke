package cn.alexb.blog.convention;

import static org.junit.jupiter.api.Assertions.assertTrue;

import com.sun.source.doctree.DocCommentTree;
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
import java.util.ArrayList;
import java.util.List;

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
                    // 文档树的字符串输出可能转义中文，日期按原始注释文本匹配。
                    if (!docs.getDocComment(getCurrentPath())
                            .matches("(?s).*创建日期\\s*\\d{4}-\\d{2}-\\d{2}.*")) {
                        report(tree, "类型缺少创建日期");
                    }
                    for (var parameter : tree.getTypeParameters()) {
                        checkParam(doc, parameter, parameter.getName().toString(), true);
                    }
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
                for (var parameter : tree.getTypeParameters()) {
                    checkParam(doc, parameter, parameter.getName().toString(), true);
                }
                for (var parameter : tree.getParameters()) {
                    checkParam(doc, parameter, parameter.getName().toString(), false);
                }
                if (tree.getReturnType() != null
                        && !"void".equals(tree.getReturnType().toString())
                        && !hasTag(doc, "return")) {
                    report(tree, "缺少 @return");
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
         * 只检查类型直接声明的字段、枚举值和记录组件。
         *
         * @param tree 变量声明
         * @param ignored 扫描器未使用附加参数
         * @return 继续扫描初始化表达式的结果
         */
        @Override
        public Void visitVariable(VariableTree tree, Void ignored) {
            var parent = getCurrentPath().getParentPath();
            if (parent.getLeaf() instanceof ClassTree type) {
                if (type.getKind() == Tree.Kind.RECORD
                        && !tree.getModifiers().getFlags().contains(Modifier.STATIC)) {
                    var doc = docs.getDocCommentTree(parent);
                    if (doc != null) {
                        checkParam(doc, tree, tree.getName().toString(), false);
                    }
                } else {
                    documentation(tree);
                }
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
         * 区分同名的类型参数与普通参数，并要求标签含有说明文字。
         *
         * @param doc 所属类型或方法的文档
         * @param tree 当前参数节点
         * @param name 参数名
         * @param generic 是否为泛型参数
         */
        private void checkParam(DocCommentTree doc, Tree tree, String name, boolean generic) {
            if (doc.getBlockTags().stream()
                    .noneMatch(
                            tag ->
                                    tag instanceof ParamTree param
                                            && param.isTypeParameter() == generic
                                            && name.equals(param.getName().toString())
                                            && !param.getDescription().isEmpty())) {
                report(tree, "缺少 @param " + (generic ? "<" + name + ">" : name));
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
