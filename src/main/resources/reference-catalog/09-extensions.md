# 生态扩展与专题

## architecture-patterns | Java 设计模式、重构与 API 演进
查阅策略、工厂、适配器、依赖方向和兼容性演练。

对 Markdown、JSON 两种导出格式使用共同接口，让调用方根据格式选择实现。为外部文件存储加适配器，只在业务代码暴露所需能力。重构前固定用例结果；新增实现时测试共同接口的契约。判断是否引入模式，可以问是否已有稳定和重复出现的变化点。

继续查阅：[Martin Fowler 重构目录](https://refactoring.com/catalog/) · [OpenAPI 规范](https://spec.openapis.org/oas/latest.html)

## data-platform | Flink、Spark、ClickHouse 与分析型系统
区分事务、流处理和数据分析，查阅事件时间、水位线和列式存储。

以浏览统计为例：业务库保存用户操作产生的权威数据；事件流水可以在流处理器按文章和小时汇总；面向报表的分析库存储可高效聚合的结果。验证迟到数据、重复到达与回填时的统计口径。比较实时和批处理的延迟、重新计算成本和运维复杂度。

继续查阅：[Apache Flink 文档](https://flink.apache.org/what-is-flink/) · [Apache Spark 文档](https://spark.apache.org/docs/latest/) · [ClickHouse 文档](https://clickhouse.com/docs)

## java-ai | Java AI、向量检索、RAG 与模型集成
从 Spring AI、LangChain4j 与 pgvector 入手构建可引用的知识问答。

1. 将文章分段，为每段保留原文链接、位置和版本。
2. 先建立关键词检索基线，再试向量检索或组合排序。确定嵌入维度与索引配置相符。
3. 让回答带引用，检索空或相关度低时反馈资料不足。私密内容必须在检索前按访问权限过滤。
4. 保存一组常见问题、预期引用和错误案例，比较准确性、延迟和调用成本。

继续查阅：[Spring AI](https://docs.spring.io/spring-ai/reference/) · [LangChain4j](https://docs.langchain4j.dev/) · [pgvector](https://github.com/pgvector/pgvector)

## graalvm-jvm-languages | GraalVM、Kotlin、Scala 与 JVM 扩展
了解 AOT、Native Image、反射配置以及 Java 和 Kotlin 的互操作。

先保留 JVM 版本作为性能基线。尝试原生构建时测量启动、稳定内存和构建成本，并验证序列化、动态代理和反射相关路径。把 Kotlin 加到现有 Java 项目时明确空值注解、构建顺序和测试范围。Scala 在部分数据平台常见，按项目所用版本核对二进制兼容。

继续查阅：[GraalVM Native Image](https://www.graalvm.org/latest/reference-manual/native-image/) · [Kotlin 文档](https://kotlinlang.org/docs/home.html) · [Scala 文档](https://docs.scala-lang.org/)

## mobile-desktop | JavaFX、Android 与桌面/移动客户端
按交付渠道区分 JavaFX 桌面应用、Android 和 Web PWA。

JavaFX 可作为桌面工具练习，重点看场景树、UI 线程与后台任务。Android 客户端先学习生命周期、权限与网络请求，再接入既有 Java 后端。若交付通过浏览器，PWA 可以按需补离线缓存和安装体验。三类终端都应验证登录状态过期、网络断开和数据恢复后的表现。

继续查阅：[OpenJFX 文档](https://openjfx.io/openjfx-docs/) · [Android 开发指南](https://developer.android.com/develop) · [MDN PWA](https://developer.mozilla.org/zh-CN/docs/Web/Progressive_web_apps)
