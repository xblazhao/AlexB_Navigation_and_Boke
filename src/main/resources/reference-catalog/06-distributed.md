# 分布式系统与中间件

## service-design | 模块化单体、微服务、DDD 与接口边界
学习业务边界、模块依赖、聚合、API 兼容和拆服务的成本。

以笔记、账号和统计为例，先给每个模块定义写入职责和对外 API。在同一应用内用模块边界测试约束依赖。需要独立发布、团队边界或扩缩容时，再比较拆分带来的收益以及远程失败的处理成本。

用 DDD 划定术语和一致性边界。核心业务约束由聚合和存储共同维护。API 演进优先添加可选字段，修改语义时验证旧客户端和契约。跨模块异步流程应能观察、补偿和重试。

继续查阅：[Spring Modulith](https://docs.spring.io/spring-modulith/reference/) · [Martin Fowler 的 Bounded Context](https://martinfowler.com/bliki/BoundedContext.html)

## spring-cloud | Spring Cloud、Nacos、Gateway、限流与熔断
把注册发现、配置中心、网关、负载均衡和可恢复失败串起来学习。

- 先启动两个本地服务，用明确的 timeout 调用下游。测量慢响应、连接不到和 5xx 三种失败。
- 将地址解析交给服务发现，把可变业务配置放入配置中心，限制配置变更的发布范围。
- 网关可集中配置路由和基础流量策略。资源授权仍在服务内执行。
- 有限重试要考虑幂等性、总时间预算和抖动。熔断用于隔离持续失败。可结合 Resilience4j 或 Sentinel 验证降级行为。

继续查阅：[Spring Cloud](https://spring.io/projects/spring-cloud) · [Spring Cloud Alibaba 中文](https://sca.aliyun.com/docs/2025.x/overview/what-is-sca/) · [Nacos 中文](https://nacos.io/docs/latest/overview/) · [Resilience4j](https://resilience4j.readme.io/) · [Sentinel](https://sentinelguard.io/zh-cn/)

## rpc-protocols | REST、gRPC、Apache Dubbo 与 Netty
比较 JSON、协议缓冲、流式 RPC、自定义协议和浏览器边界。

| 场景 | 常用起点 |
| --- | --- |
| 公开 Web API | HTTP / JSON 与 OpenAPI |
| 多语言内部强类型调用与流式传输 | gRPC 与 Protobuf |
| Java 服务治理和 RPC 集成 | Apache Dubbo |
| 自定义长连接协议 | Netty，先核对帧边界、超时和内存管理 |

编辑 Protobuf 时保留删除字段的编号，增量演进并做兼容验证。链路设置截止时间，服务端应及时释放已取消请求关联的工作。通过压测比较序列化、连接复用与尾延迟。

继续查阅：[gRPC Java 快速入门](https://grpc.io/docs/languages/java/quickstart/) · [Protobuf 文档](https://protobuf.dev/) · [Dubbo 中文](https://dubbo.apache.org/zh-cn/overview/) · [Netty 文档](https://netty.io/wiki/)

## message-delivery | Kafka、RabbitMQ、RocketMQ 与消息交付
查阅主题、分区、队列、ACK、消费位点、死信和幂等。

1. 选择 `noteId` 作为事件分区依据，验证同一笔记的事件顺序和跨分区的独立性。
2. 在数据库写入完成之后确认消费。模拟确认前的进程中断，观察重复投递。
3. 使用事件 ID 去重，并让去重状态与业务写入位于相同本地事务。
4. 有限重试后送入可排查的位置，记录原因与原始事件标识。重放之前先验证幂等。

Kafka 常用作可保留和重放的事件日志，RabbitMQ 提供队列与交换机路由，RocketMQ 提供相应的消息、消费和交付能力。顺序和交付保证依赖具体拓扑、客户端和配置。

继续查阅：[Apache Kafka 文档](https://kafka.apache.org/documentation/) · [RabbitMQ 教程](https://www.rabbitmq.com/tutorials) · [Apache RocketMQ 文档](https://rocketmq.apache.org/docs/)

## consistency-scaling | 分布式一致性、CDC、Saga 与数据库扩容
查阅幂等键、Outbox、Debezium、Seata、读写分离与 ShardingSphere。

把创建记录和待发送事件写入同一事务，由轮询任务或 CDC 读取完整提交的变更。用唯一约束保存幂等键。跨服务流程可设计 Saga 与可重试的补偿步骤，练习重复、乱序和补偿失败。使用 Seata 等框架前先明确受支持资源和部署成本。

分库分表前记录真实瓶颈，检查索引、事务持续时间和缓存命中。引入读副本时验证刚写入的数据视图。选分片键时同时考虑写入分布、主查询和跨片操作。

继续查阅：[Debezium 文档](https://debezium.io/documentation/) · [Apache Seata](https://seata.apache.org/docs/overview/what-is-seata/) · [ShardingSphere 中文](https://shardingsphere.apache.org/document/current/cn/overview/)

## java-jobs | Spring Batch、Quartz 与分布式任务
区分定时触发、批处理、任务持久化、重跑和错过执行窗口。

让任务按业务键支持重复执行，保存执行状态和进度。批处理用分块提交处理大量记录；每块失败时只重试相应范围。多实例执行定时任务时验证集群互斥、实例崩溃与租约过期。明确重试政策和时区，并用可控时间测试夏令时或跨天参数。

继续查阅：[Spring Batch](https://docs.spring.io/spring-batch/reference/) · [Quartz 文档](https://www.quartz-scheduler.org/documentation/) · [Spring Scheduling](https://docs.spring.io/spring-framework/reference/integration/scheduling.html)
