# 前端与浏览器

## html-css | HTML、CSS、响应式布局与可访问性
从语义标签、表单、Flexbox、Grid 到窄屏、键盘和颜色对比度。

```css
.layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(12rem, 20rem);
}
@media (max-width: 700px) {
  .layout { grid-template-columns: minmax(0, 1fr); }
}
```

页面用 `main`、`nav`、`article` 表达结构。表单用 `label` 关联字段，说明错误在哪个字段发生。链接负责导航，按钮负责动作。按 Tab 顺序走一遍页面，确认焦点可见，表单、菜单和弹窗可以用键盘完整操作。长表格和代码块可在容器内横向滚动。

继续查阅：[MDN 中文前端课程](https://developer.mozilla.org/zh-CN/docs/Learn_web_development) · [W3C WAI](https://www.w3.org/WAI/) · [Tailwind CSS 文档](https://tailwindcss.com/docs)

## javascript-typescript | JavaScript、TypeScript、Node.js 与包管理
查阅 Promise、async/await、模块、类型收窄、npm/pnpm 与锁文件。

```typescript
type Result = { ok: true; id: number } | { ok: false; message: string };
function describe(result: Result): string {
  return result.ok ? `已保存 #${result.id}` : result.message;
}
```

开启 TypeScript 严格模式，并校验来自 API 的运行时数据。网络异常和 HTTP 错误分别处理，`fetch` 收到 4xx 或 5xx 时需检查 `response.ok`。锁文件随代码提交，CI 使用锁定安装方式。Node.js 负责运行构建工具或服务端脚本，浏览器 API 的可用性需单独确认。

继续查阅：[TypeScript 手册](https://www.typescriptlang.org/docs/handbook/intro.html) · [MDN JavaScript 指南](https://developer.mozilla.org/zh-CN/docs/Web/JavaScript/Guide) · [Node.js 学习入口](https://nodejs.org/en/learn) · [npm CI 文档](https://docs.npmjs.com/cli/commands/npm-ci)

## vue-react-angular | Vue、React、Angular 与前端路由
比较 Vue、React、Angular 的组件、状态、表单和路由生态，查阅 Nuxt 与 Next.js。

| 生态 | 起步练习 | 按需加入 |
| --- | --- | --- |
| Vue | 用 `ref`、`computed` 和单文件组件实现搜索列表 | Vue Router、Pinia、Nuxt |
| React | 用组件、props 和 state 完成列表与编辑器 | React Router、TanStack Query、Next.js |
| Angular | 用组件、依赖注入和响应式表单完成同一页面 | Angular Router、RxJS |

先完成一个「列表 → 详情 → 编辑 → 返回列表」。搜索词与页码放在 URL，可分享并支持后退。把服务端数据、表单草稿和全局 UI 状态分开管理。静态 SPA、SSR 与静态生成的区别，在于页面何时渲染及部署时需要怎样的运行环境。

继续查阅：[Vue 中文指南](https://cn.vuejs.org/guide/introduction.html) · [React 学习指南](https://react.dev/learn) · [Angular 概览](https://angular.dev/overview) · [Nuxt 文档](https://nuxt.com/docs) · [Next.js Learn](https://nextjs.org/learn)

## browser-http | 浏览器与 HTTP：缓存、Cookie、跨域和联调
查阅 Fetch、CORS 预检、Cookie、缓存验证、SSE 和 WebSocket。

1. 在 Network 中查看 Request URL、Origin、状态、响应头和重定向链。跨域携带凭据时核对前端请求模式和后端允许的具体来源。
2. HTTP 缓存先定义哪些页面可共享、多久更新。静态资源可用内容哈希，正文可用 ETag 和条件请求。
3. 需要单向推送进度时可考虑 SSE；需要双向会话时评估 WebSocket，并验证重连、超时和代理支持。
4. 前端使用 Vite 开发代理时，在生产同样核对 API 基础地址与反向代理路由。

继续查阅：[MDN Fetch](https://developer.mozilla.org/zh-CN/docs/Web/API/Fetch_API) · [MDN CORS](https://developer.mozilla.org/zh-CN/docs/Web/HTTP/Guides/CORS) · [Vite 指南](https://vite.dev/guide/) · [MDN WebSocket](https://developer.mozilla.org/zh-CN/docs/Web/API/WebSocket)

## frontend-quality | 前端性能、数据请求与构建优化
查阅代码分包、Core Web Vitals、取消请求、图片和前端测试。

- 用浏览器性能面板分开加载耗时和交互时的主线程耗时，记录 LCP、INP 和 CLS。
- 列表请求处理加载中、空数据、失败和重试。使用 `AbortController` 取消已过时的筛选请求，避免后返回的旧请求覆盖新结果。
- 为图片设置尺寸和适当分辨率。用实际构建结果识别过大的公共依赖，再按路由拆分。
- 为主要用户路径写浏览器测试，为纯函数和组件写快测试。用移动设备尺寸和节流网络复查。

继续查阅：[Web Vitals](https://web.dev/articles/vitals) · [Vite 构建](https://vite.dev/guide/build.html) · [Vitest 指南](https://vitest.dev/guide/) · [Playwright 测试文档](https://playwright.dev/docs/intro)
