# Java 语言与运行时

## java-basics | JDK、Java 语法与面向对象
理解 JDK 与 JVM，练习 record、接口、封装、不可变对象和调试。

### 最小程序

```java
record Note(String title, boolean done) {}

class Main {
    public static void main(String[] args) {
        var note = new Note("复习 Java", false);
        System.out.println(note.title());
    }
}
```

存为 `Main.java`，运行 `java Main.java`。再用 `javac Main.java` 和 `java Main` 感受编译、加载与运行的区别。`record` 适合表达透明的数据载体，组件里引用的对象仍可能可变。接口用于定义行为契约，业务规则尽量放在能够维护相应约束的对象中。

练习：给笔记加一个状态枚举，拒绝空标题，让 `main` 读取参数并返回明确的错误信息。

继续查阅：[Dev.java 语言教程](https://dev.java/learn/) · [Java 21 API](https://docs.oracle.com/en/java/javase/21/docs/api/) · [OpenJDK JEP 索引](https://openjdk.org/jeps/0)

## collections-generics | 集合、泛型与相等性
区分 List、Set、Map，查阅通配符、哈希键和不可变集合。

| 需求 | 起点 | 留意 |
| --- | --- | --- |
| 保留顺序且可重复 | `ArrayList` | 中间批量删除可能移动元素 |
| 按键查值 | `HashMap` | 键参与相等性的字段应保持稳定 |
| 去重并保留插入顺序 | `LinkedHashSet` | 元素的 `equals` 与 `hashCode` 应一致 |
| 排序和范围查询 | `TreeMap` | 比较器决定键的排序与等价关系 |

`List<? extends Number>` 可安全读取为 `Number`，`List<? super Integer>` 可以接收 `Integer`。`List` 泛型参数具有不变性，`List<Integer>` 不能赋给 `List<Number>`。`List.copyOf` 适合建立不可修改的结构快照，集合内部的对象仍需要自行维护可变性。

练习：按标签对笔记去重，并保留首次出现的顺序。分别用不稳定的可变键和不可变键验证查找表现。

继续查阅：[Dev.java 集合与流](https://dev.java/learn/api/collections-and-streams/) · [Java 21 java.util API](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/package-summary.html)

## streams-optional | Lambda、Stream 与 Optional
查阅 map、flatMap、collect、分组统计与惰性求值。

```java
var grouped = notes.stream()
    .filter(note -> !note.done())
    .collect(java.util.stream.Collectors.groupingBy(Note::title,
        java.util.stream.Collectors.counting()));
```

中间操作构建管道，终止操作才消费元素。`map` 做一对一转换，`flatMap` 展平多元素结果。同一条流只能消费一次。先写普通循环和顺序流，实际测量数据规模和任务成本后再考虑并行。`Optional` 可用于表达查询结果可能缺失，使用 `orElseGet` 延迟计算昂贵默认值。

练习：从笔记标签列表算出每个标签的数量，再用测试固定排序和空输入的行为。

继续查阅：[Java Stream API](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/stream/package-summary.html) · [Dev.java 学习入口](https://dev.java/learn/)

## io-exceptions | 异常、文件、时间与 HTTP 客户端
查阅 try-with-resources、NIO Path、java.time、时区、BigDecimal 和 HttpClient。

- 用 `Files.newBufferedReader(path, UTF_8)` 按行处理文本，用 try-with-resources 关闭资源。大文件按行流式处理，读完整文件前确认体积上限。
- 跨系统记录时间点使用 `Instant`。输入本地预约时间时同时保存业务时区。系统之间传递 ISO 8601 时间，展示时再转换。
- 金额使用 `BigDecimal` 及明确舍入策略，优先从字符串或精确整数构造。数据库选与金额约束匹配的精度。
- Java `HttpClient` 设置连接超时和请求级超时，并检查响应状态。记录上下文时保留异常原始原因。

练习：导入一批 UTF-8 笔记，逐行校验数据并输出错误行号。再用固定 `Clock` 测试跨日情形。

继续查阅：[Java NIO Files](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/nio/file/Files.html) · [Java Time API](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/time/package-summary.html) · [Java HTTP Client](https://docs.oracle.com/en/java/javase/21/docs/api/java.net.http/module-summary.html)

## concurrency | 线程、并发、虚拟线程与背压
弄清可见性、原子性、线程池、CompletableFuture、虚拟线程和并发限制。

1. 用并发任务对计数器做实验，通过 `AtomicInteger` 或正确加锁验证计数结果。
2. 对 I/O 型任务试用虚拟线程和常规执行器。在两种实现中都限制数据库和外部接口的并发数，并传播超时。
3. 使用 `CompletableFuture` 时明确执行器、超时和错误处理。压力测试分别观察吞吐量、尾延迟和线程数。

`volatile` 提供可见性约束，`count++` 由读、加和写组成。开启大量虚拟线程不会增加数据库连接数。CPU 计算仍受可用核数限制，使用有界执行队列可以把过载反馈给调用方。

继续查阅：[Dev.java 虚拟线程教程](https://dev.java/learn/api/virtual-threads/) · [虚拟线程 JEP 444](https://openjdk.org/jeps/444) · [Java 并发 API](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/concurrent/package-summary.html)

## jvm-diagnostics | JVM、GC、JFR 与性能诊断
查阅类加载、堆、线程栈、垃圾回收和 Flight Recorder 的排障顺序。

```shell
jcmd -l
jcmd <pid> VM.flags
jcmd <pid> Thread.print
jcmd <pid> JFR.start name=slow settings=profile duration=30s filename=slow.jfr
```

将 CPU 饱和、分配率、GC 暂停和线程等待与同一负载时段对齐。线程 dump 适合观察栈和锁等待；JFR 可以检查一段时间内的分配和采样。堆转储可能带有运行数据，考虑文件空间和访问权限。

练习：用小压测对比优化前后的对象分配次数和 P95。微基准测试用 JMH，应用延迟测试使用真实数据库和请求链路。

继续查阅：[Dev.java 工具与诊断入口](https://dev.java/learn/) · [Oracle GC 调优指南](https://docs.oracle.com/en/java/javase/21/gctuning/) · [OpenJDK JMH](https://openjdk.org/projects/code-tools/jmh/)

## algorithms | 数据结构与算法：复杂度、堆、树和图
按查找、排序、最短路径和 Top-K 练习，建立 Java 复杂度直觉。

| 题型 | 出发点 | Java 实现入口 |
| --- | --- | --- |
| 找出现次数最多的 K 个标签 | 先计数，再维护固定大小的堆 | `HashMap`、`PriorityQueue` |
| 按时间范围取数据 | 有序结构配合边界查找 | `NavigableMap` 或排序数组和二分 |
| 寻找依赖环 | DFS 状态或拓扑排序 | 邻接表与 `ArrayDeque` |
| 无权图最短路径 | BFS 按距离逐层扩展 | 队列与访问标记 |

为三种输入规模记录运行时间，用空输入、重复值和边界测试检验正确性。写完算法后再与 JDK 现成结构对照，检查比较器、整数溢出和额外空间。实践里遇到慢查询时，把数据分布和 I/O 成本也纳入测量。

继续查阅：[Hello 算法中文版](https://www.hello-algo.com/) · [JavaGuide 中文社区资料](https://javaguide.cn/) · [Java PriorityQueue API](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/PriorityQueue.html)

## annotations-modules | 注解、反射、动态代理、SPI 与 Java 模块
查阅保留策略、反射边界、ServiceLoader 和模块声明。

1. 定义一个带 `RUNTIME` 保留策略的注解，给方法标记导出格式，在测试中读取注解。
2. 将同一功能改成接口实现，用 `ServiceLoader` 加载实现，给每个实现写相同的契约测试。
3. 在 `module-info.java` 声明依赖与导出的包。需要深度反射时，区分 `exports` 和对特定框架开放的 `opens`。

编译期注解处理可产生类型安全的源代码，运行期反射适合需要动态发现的边界。用代理封装日志或计时，验证内部调用、异常和返回值传递。

继续查阅：[Dev.java 语言与模块入口](https://dev.java/learn/) · [Java 反射 API](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/lang/reflect/package-summary.html) · [ServiceLoader API](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/ServiceLoader.html)
