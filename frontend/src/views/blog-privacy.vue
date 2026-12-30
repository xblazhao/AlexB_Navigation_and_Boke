<template>
<!-- 说明本网站实际使用的认证 Cookie、读者状态和按日计数。
     调整说明时核对 SessionGate 的会话、ReaderSync 的账号数据及 Analytics 的统计行为。 -->
<div class="wrap inner">
  <header class="page-title"><h1>隐私与浏览器存储</h1></header>
  <article class="prose page-prose">
    <h2>Cookie 与登录设备</h2>
    <p>本站使用 Cookie 保持登录并校验表单。登录后会记录设备浏览器名称和最近活动时间，你可以在用户中心查看或移除已登录设备。</p>
    <h2>导航、阅读与账号信息</h2>
    <p>访客的收藏、阅读进度、导航偏好和部分首页工具使用本机存储。登录后的个人导航、收藏与阅读进度会随账号同步。个人资料、邮箱和密码设置可在用户中心管理。</p>
    <h2>文章访问量</h2>
    <p v-if="analytics_enabled">本站按文章和日期累加文章访问量。浏览器发送「请勿追踪」或全局隐私控制信号时，这次文章访问不计入统计。</p>
    <p v-else>本站当前已关闭文章访问量统计。</p>
    <h2>评论与外部网站</h2>
    <p>通过审核的评论会公开显示。点击站点导航、友链或播放入口跳转到其他网站后，对方网站使用自己的隐私与存储规则。</p>
  </article>
</div>
</template>
