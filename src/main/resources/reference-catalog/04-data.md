# SQL 与数据持久化

## relational-sql | SQL、PostgreSQL、MySQL 与数据库建模
学习外键、唯一约束、连接、聚合、窗口函数和索引。

```sql
SELECT n.id, n.title, n.created_at
FROM note n
JOIN note_tag nt ON nt.note_id = n.id
WHERE nt.tag_id = :tag_id
ORDER BY n.created_at DESC, n.id DESC
LIMIT 20;
```

同时给关联表加唯一约束并考虑用于反向查询的索引。检查计划时先看扫描行数、过滤行数与排序，再决定索引顺序。`EXPLAIN ANALYZE` 会实际执行语句，生产环境分析修改语句要先确认执行影响。SQL 参数使用驱动绑定；排序列、方向等结构用预先定义的选项映射。

继续查阅：[PostgreSQL 入门](https://www.postgresql.org/docs/current/tutorial.html) · [PostgreSQL EXPLAIN](https://www.postgresql.org/docs/current/using-explain.html) · [MySQL 8.4 手册](https://dev.mysql.com/doc/refman/8.4/en/)

## jdbc-mybatis | JDBC、HikariCP 与 MyBatis
了解连接池、参数绑定、映射文件、分页和 MyBatis-Plus。

JDBC 基础练习是拿到 `Connection`，用 `PreparedStatement` 绑定值，读取 `ResultSet`，并用 try-with-resources 归还连接。MyBatis 可把清晰的 SQL 与结果映射结合起来，`#{...}` 用于参数绑定。使用 MyBatis-Plus 时仍要检查生成 SQL、分页行为和写入条件。

连接泄漏会逐渐耗尽连接池。先核对长事务、连接获取耗时和查询时间，再评估池容量；应用实例数乘以每实例的最大连接数，应留在数据库预算之内。

继续查阅：[JDBC API](https://docs.oracle.com/en/java/javase/21/docs/api/java.sql/java/sql/package-summary.html) · [MyBatis 中文文档](https://mybatis.org/mybatis-3/zh_CN/index.html) · [MyBatis-Plus 文档](https://baomidou.com/) · [HikariCP](https://github.com/brettwooldridge/HikariCP)

## jpa-hibernate | JPA、Hibernate 和 Spring Data JPA
查阅实体生命周期、持久化上下文、懒加载、N+1 和乐观锁。

加载 20 条笔记并读取每条的标签，记录实际 SQL 数量。若发生 N+1，用投影、批量加载或明确的 fetch 策略改善，再检查分页和重复行。API 响应可以映射成 DTO，避免序列化时意外触发查询。

给可并发修改的实体加版本字段，两个事务读取同一版本后分别保存，验证过时更新能被发现。需要组合查询时比较派生查询、JPQL、规约和原生 SQL 的可读性。

继续查阅：[Spring Data JPA](https://docs.spring.io/spring-data/jpa/reference/) · [Hibernate ORM 文档](https://hibernate.org/orm/documentation/)

## db-migrations | Flyway、Liquibase、迁移与备份
管理可追踪的数据库结构变更，演练扩展、回填、收缩和恢复。

1. 给新增字段编写前向迁移，在全新库和现有版本样例库分别验证。
2. 先增加兼容字段，再部署能读写新旧结构的代码。批量回填完成后，单独增加约束或移走旧结构。
3. 在 SQL 变更前确认锁、执行时间和磁盘影响。大表维护选低峰期并准备观察指标。
4. 把备份恢复到独立测试库，执行应用读写并记录恢复时间、数据时间点和验证清单。

继续查阅：[Flyway 文档](https://documentation.red-gate.com/fd) · [Liquibase 文档](https://docs.liquibase.com/) · [PostgreSQL 备份与恢复](https://www.postgresql.org/docs/current/backup.html)

## redis-cache | Redis、Caffeine 与缓存策略
学习缓存模式、TTL、数据结构、缓存穿透、击穿及多实例一致性。

- 高频且可容忍短暂陈旧的查询，可做 cache-aside。读取缺失时查数据库并写缓存，更新数据库后使缓存失效。
- 热点键到期用合并回源和带抖动的 TTL 减轻冲击。给未找到结果短暂缓存时，考虑新建数据后的失效。
- Caffeine 在进程内，适合非常短的低延迟数据。Redis 可供多实例共享，增加网络和故障处理成本。
- 让数据库约束保证唯一性，缓存用于性能。为 Redis 降级、超时和并发回源专门编写测试。

继续查阅：[Redis 文档](https://redis.io/docs/latest/) · [Spring Data Redis](https://docs.spring.io/spring-data/redis/reference/) · [Caffeine 文档](https://github.com/ben-manes/caffeine/wiki)

## mongo-search | MongoDB、全文检索与多种存储
理解文档边界、复合索引、搜索分词、对象存储和数据源职责。

| 需求 | 常见起点 | 验证点 |
| --- | --- | --- |
| 文档随业务整体读写 | MongoDB | 访问路径、文档膨胀、内嵌与引用 |
| 中文分词、多字段排序与高亮 | Elasticsearch 或 OpenSearch | 查询词与文档的分词、失效重建、索引同步 |
| 低规模正文搜索 | PostgreSQL | 分词配置、索引和查询实际耗时 |
| 大型图片及附件 | S3 兼容对象存储 | 访问权限、生命周期、上传重试 |

从读取模型出发选择结构。写入数据库和搜索索引之间通常存在延迟，前台可提供可理解的状态。索引可以作为可重建的查询副本，备份重点保留权威数据。

继续查阅：[MongoDB Java Driver](https://www.mongodb.com/docs/drivers/java/sync/current/) · [Elasticsearch 文档](https://www.elastic.co/docs) · [OpenSearch 文档](https://docs.opensearch.org/latest/) · [Amazon S3 用户指南](https://docs.aws.amazon.com/AmazonS3/latest/userguide/Welcome.html)
