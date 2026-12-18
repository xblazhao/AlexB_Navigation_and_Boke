# 开发工具与构建

## git-workflow | Git、GitHub 与代码评审
覆盖提交、分支、冲突、revert、工作树和 Pull Request。

```shell
git status --short
git log --oneline --graph -12
git diff --staged
git switch -c feature/note-search
```

每次提交完成一件可描述的事。提交前检查暂存区，评审时说明行为变化和验证命令。共享分支上撤销既有提交可以用 `git revert` 生成反向提交。碰到冲突先读两边改动的目的，合并后跑受影响的测试。

练习：建两个分支改同一行，解决冲突后开一个 Pull Request，添加验证结果与复审说明。

继续查阅：[Pro Git 中文版](https://git-scm.com/book/zh/v2) · [GitHub Pull Request 文档](https://docs.github.com/en/pull-requests)

## maven-gradle | Maven、Gradle、Wrapper 与依赖排查
查阅生命周期、依赖树、BOM、版本目录和多模块构建。

```shell
./mvnw verify
./mvnw dependency:tree
./gradlew build
./gradlew dependencyInsight --dependency jackson-databind
```

Windows 选择 `mvnw.cmd` 或 `gradlew.bat`。Wrapper 固定团队使用的构建工具版本。Maven BOM 与 Gradle platform 可统一依赖版本约束。定位重复依赖先读解析结果和传递路径，再决定升级、约束或排除。构建缓存与依赖缓存含义不同，先比较输入是否相同。

继续查阅：[Maven 入门](https://maven.apache.org/guides/getting-started/) · [Gradle 用户手册](https://docs.gradle.org/current/userguide/userguide.html)

## developer-tooling | IDE、命令行、HTTP 调试与代码质量
用 Java 调试器、curl、PowerShell、Bash 和代码检查建立可复现工作流。

1. 使用 `java -version`、构建工具版本与 Wrapper 确认运行环境。
2. 从 IDE 断点看局部变量、调用栈和异常。问题发生在测试中时，单独运行那条测试。
3. 用 `curl -i http://localhost:8080/api/notes` 查看状态、响应头和正文，再对照浏览器 Network。
4. 在 CI 同时运行格式检查、编译和测试。用 Checkstyle 约束规则，用 SpotBugs 补充静态检查。

练习：写一份含 JDK、端口、配置文件和最小请求的复现记录，让另一台机器按记录跑通。

继续查阅：[IntelliJ 调试](https://www.jetbrains.com/help/idea/debugging-code.html) · [curl 手册](https://curl.se/docs/manpage.html) · [Checkstyle](https://checkstyle.org/) · [SpotBugs](https://spotbugs.readthedocs.io/)

## libraries | Jackson、Bean Validation、MapStruct、Lombok 与日志
了解常用 Java 库的边界、序列化契约和注解处理。

- 用输入 DTO 表达请求字段，用 Bean Validation 校验格式。库存和所有权等约束在业务层和数据库进一步落实。
- Jackson 负责 JSON 绑定。用测试固定空值、时间格式、枚举和向后兼容行为。
- MapStruct 适合稳定的 DTO 映射。Lombok 会生成方法，谨慎给 ORM 实体统一生成 `equals`、`hashCode` 和 `toString`。
- SLF4J 是日志门面，Logback 等实现负责输出。记录请求 ID、业务对象 ID 和必要状态，避免写入密钥、令牌或完整隐私字段。

继续查阅：[Jackson](https://github.com/FasterXML/jackson) · [Hibernate Validator](https://hibernate.org/validator/documentation/) · [MapStruct](https://mapstruct.org/documentation/stable/reference/html/) · [Lombok 文档](https://projectlombok.org/features/) · [SLF4J 手册](https://www.slf4j.org/manual.html)
