# 测试、质量与安全

## junit-mockito | JUnit、AssertJ、Mockito 与单元测试
从参数化用例、异常断言和测试替身验证业务规则。

```java
@org.junit.jupiter.api.Test
void emptyTitleIsRejected() {
    org.junit.jupiter.api.Assertions.assertThrows(
        IllegalArgumentException.class, () -> NoteDraft.create(" "));
}
```

在自己的项目中让 `NoteDraft.create` 负责约束。对空白、长度边界和正常标题使用参数化测试。依赖当前时间的代码接受 `Clock`，避免等待。测试服务业务时对通知等外部边界可用 Mockito；数据库语义、序列化和框架配置通过集成测试验证。

继续查阅：[JUnit 用户手册](https://docs.junit.org/current/user-guide/) · [Mockito](https://site.mockito.org/) · [AssertJ](https://assertj.github.io/doc/)

## integration-testing | Spring Boot 集成测试、Testcontainers 与契约
用 MockMvc、WebTestClient、真实数据库容器和 WireMock 验证边界。

| 检验对象 | 适用方式 |
| --- | --- |
| HTTP 输入校验、状态和 JSON | MockMvc / WebTestClient |
| 事务、SQL、迁移 | Testcontainers 启动对应版本的真实数据库 |
| 下游慢响应、失败和格式 | WireMock 提供受控响应 |
| 独立发布的服务契约 | Spring Cloud Contract 或共享契约验证 |

集成测试尽量走正式迁移。明确测试数据的生命周期和并行执行策略，每个测试只断言它建立的数据。若应用运行在独立线程或进程，数据库回滚不会自动回滚应用线程已经提交的写入。

继续查阅：[Spring Boot 测试](https://docs.spring.io/spring-boot/reference/testing/) · [Testcontainers for Java](https://java.testcontainers.org/) · [WireMock](https://wiremock.org/docs/) · [Spring Cloud Contract](https://docs.spring.io/spring-cloud-contract/reference/)

## e2e-performance | 端到端、性能与质量门槛
查阅 Playwright、Selenium、k6、JMeter、JaCoCo 与 P95/P99。

- 用端到端测试覆盖登录、创建笔记、搜索和编辑，使用可见标签定位，等待业务完成条件。
- 同时服务多个请求的系统，性能基线至少记录吞吐量、延迟分位数、失败率、资源和连接池使用率。
- 用 k6 或 JMeter 比较同一负载下的前后表现。先预热，在已有数据量下稳定采样。
- JaCoCo 覆盖率能定位未执行的部分。再检查关键边界、错误分支和回滚行为是否有断言。

继续查阅：[Playwright](https://playwright.dev/docs/intro) · [Selenium](https://www.selenium.dev/documentation/) · [Grafana k6](https://grafana.com/docs/k6/latest/) · [JMeter](https://jmeter.apache.org/usermanual/index.html) · [JaCoCo](https://www.jacoco.org/jacoco/trunk/doc/)

## web-defense | Web 应用安全基础与依赖维护
从访问控制、输入校验、输出编码、密钥保管和依赖盘点建立防护。

1. 对受保护操作做服务端鉴权，给每个资源验证所有者或角色。
2. 绑定 SQL 参数，输出按 HTML 文本、属性或 URL 上下文处理，必要时采用受维护的清洗库。
3. 上传内容进行服务端文件类型、大小和授权校验，使用独立存储路径和受控访问。
4. 使用依赖锁定和定期更新，保留依赖清单。运行环境与 CI 使用各自最小权限，密钥通过受控配置下发。

练习：给项目写一张「数据 → 接触者 → 授权检查 → 审计字段」表，对最敏感的三项写防护测试。

继续查阅：[OWASP 防御速查](https://cheatsheetseries.owasp.org/) · [OWASP ASVS](https://owasp.org/www-project-application-security-verification-standard/) · [GitHub Dependabot 文档](https://docs.github.com/en/code-security/dependabot)
