# 部署、运维与可观测性

## linux-network | Linux、网络、DNS、TLS 与 Nginx
从进程和监听端口入手，定位反向代理、域名和证书问题。

```shell
ss -ltn
curl -i http://127.0.0.1:8080/actuator/health
curl -I https://example.com
journalctl -u my-java-app --since '15 minutes ago'
```

由内向外检查：服务健康、进程监听、代理到应用连通、DNS 解析和外部 TLS。502 时看代理有没有连接到上游，超时则核对应用、代理和下游的时间预算。转发协议或真实 IP 标头由可信代理覆盖，应用只在可信链路上接收这些标头。

继续查阅：[Nginx 初学指南](https://nginx.org/en/docs/beginners_guide.html) · [systemd 手册](https://www.freedesktop.org/software/systemd/man/latest/) · [Let's Encrypt 文档](https://letsencrypt.org/docs/)

## docker-compose | Docker、镜像、卷和 Compose
用多阶段构建打包 Java 应用，组合前端、后端与 PostgreSQL。

1. 构建阶段运行 Wrapper，运行阶段只复制产物并用非 root 用户执行。
2. 把数据库和上传文件挂载到持久卷。数据库使用应用专用账号；本地联调按需把端口绑定到回环地址。
3. 将健康检查与启动依赖显式写入 Compose。用空目录启动一次，再重启验证数据仍在。
4. 核对 JVM 内存与容器限制。构建产物、外部配置和业务数据应能独立更新。

继续查阅：[Docker 文档](https://docs.docker.com/get-started/) · [Docker 多阶段构建](https://docs.docker.com/build/building/multi-stage/) · [Compose 文档](https://docs.docker.com/compose/)

## cicd | CI/CD、GitHub Actions 与 Jenkins
建立从提交、测试到发布的流水线，查阅镜像、权限和回滚。

按「检出 → 构建 → 测试 → 打包 → 部署验证」排列步骤。将同一个按摘要识别的镜像推进不同环境。流水线权限和部署凭据限制到目标环境，生产发布用环境保护和必要审批。CI 验证失败时保留测试报告，部署出错时能定位镜像版本与迁移版本。

练习：给一个 Maven 服务建立 GitHub Actions 工作流，PR 跑 `./mvnw verify`，打标签时构建镜像。再用相同步骤写一个 Jenkins Pipeline。

继续查阅：[GitHub Actions](https://docs.github.com/en/actions) · [Jenkins Pipeline 文档](https://www.jenkins.io/doc/book/pipeline/)

## kubernetes | Kubernetes、Helm、探针与滚动更新
理解 Deployment、Service、Ingress、ConfigMap、资源限制和探针。

用本地 Kubernetes 环境将后端包装成 Deployment，通过 Service 获得稳定访问。把流量接入、就绪检查和进程健康区分开：启动探针保护慢启动，就绪决定是否收流量，存活失败可能触发重启。在滚动更新期间实际发请求，验证新老版本能共存。

用 Helm 管理可重复部署的模板和值。记录 CPU、内存请求和限制，并用真实负载验证扩缩容。用持久卷保存状态时，明确卷的生命周期和备份职责。

继续查阅：[Kubernetes 中文入门](https://kubernetes.io/zh-cn/docs/tutorials/kubernetes-basics/) · [Kubernetes 探针](https://kubernetes.io/docs/concepts/configuration/liveness-readiness-startup-probes/) · [Helm 文档](https://helm.sh/docs/)

## observability | Actuator、Micrometer、Prometheus 与 OpenTelemetry
把日志、指标和追踪连起来，查阅 Grafana、P99 和请求链路。

| 信号 | 用来回答 | 示例 |
| --- | --- | --- |
| 指标 | 何时开始、影响范围 | 请求速率、错误率、延迟分布、连接获取等待 |
| 日志 | 单次请求发生什么 | 错误码、业务标识、trace ID |
| 追踪 | 请求时间花在哪里 | 网关、服务、数据库与外部接口的 span |

指标标签避免使用用户 ID 之类的高基数值，把这类定位信息放到受控日志。先告警用户看得见的结果，再建能定位原因的面板。练习：让本地模拟下游增加延时，用三种信号定位同一条慢请求。

继续查阅：[Spring Boot Actuator](https://docs.spring.io/spring-boot/reference/actuator/) · [Micrometer](https://docs.micrometer.io/micrometer/reference/) · [Prometheus](https://prometheus.io/docs/introduction/overview/) · [Grafana](https://grafana.com/docs/grafana/latest/) · [OpenTelemetry Java](https://opentelemetry.io/docs/languages/java/)
