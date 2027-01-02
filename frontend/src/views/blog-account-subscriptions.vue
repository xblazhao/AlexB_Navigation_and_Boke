<template>
<!-- 当前账号的通知与新文章订阅；退订确认在同一布局下独立显示。
     ReaderSubscriptions 同时提供通知和表单状态，退订确认沿用同一模板。 -->
<div class="wrap inner account-sheet">
  <header class="page-title account-heading">
    <h1>{{ title }}</h1>
  </header>
  <template v-if="unsubscribeMode">
    <div class="account-recovery-body">
      <p v-if="done" role="status">该订阅已退订或链接已失效。</p>
      <form v-else method="post" action="/account/subscriptions/unsubscribe/" class="account-form">
        <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
        <input type="hidden" name="key" :value="optOutKey">
        <button class="account-button" type="submit">确认退订</button>
      </form>
      <div class="account-links"><a href="/">返回首页</a></div>
    </div>
  </template>
  <template v-else-if="ready">
    <nav class="account-sections" aria-label="账号页面"><a href="/account/center/">返回用户中心</a></nav>
    <p v-if="error" class="account-message is-error" role="alert">{{ error }}</p>
    <p v-if="saved" class="account-message" role="status">订阅设置已更新。</p>
    <!-- 通知设置和退订确认走不同表单。下面两个列表还要分别检查收件箱和对应通知类型是否启用。 -->
    <section class="account-section" aria-labelledby="sub-settings">
      <div class="account-section-heading"><h2 id="sub-settings">接收设置</h2></div>
      <form method="post" class="account-form account-section-body subscription-settings" action="/account/subscriptions/">
        <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
        <template v-if="inboxEnabled">
          <label><input type="checkbox" name="replies" :checked="repliesEnabled"> 站内接收我的评论回复</label>
          <label><input type="checkbox" name="articles" :checked="articlesEnabled"> 站内接收新文章</label>
        </template>
        <label><input type="checkbox" name="newsletter" :checked="newsletterEnabled" :disabled="!emailVerified"> 通过已验证邮箱订阅新文章</label>
        <p v-if="!emailVerified" class="account-help">订阅邮件前请先在用户中心验证邮箱。</p>
        <p v-else-if="!mailReady" class="account-help">站点尚未启用新文章邮件投递。</p>
        <button class="account-button" type="submit">保存设置</button>
      </form>
    </section>
    <section v-if="inboxEnabled && repliesEnabled" class="account-section" aria-labelledby="sub-replies">
      <div class="account-section-heading"><h2 id="sub-replies">评论回复</h2></div>
      <div class="account-section-body">
        <ul v-if="replyItems.length" class="account-devices">
          <li v-for="item in replyItems" :key="item.id"><a :href="item.path">{{ item.name }} 回复了你在《{{ item.title }}》的评论</a><time :datetime="date(item.created,'c')">{{ date(item.created,'Y.m.d') }}</time></li>
        </ul>
        <p v-else class="account-help">暂无已公开的评论回复。</p>
      </div>
    </section>
    <section v-if="inboxEnabled && articlesEnabled" class="account-section" aria-labelledby="sub-articles">
      <div class="account-section-heading"><h2 id="sub-articles">新文章</h2></div>
      <div class="account-section-body">
        <ul v-if="articleItems.length" class="account-devices">
          <li v-for="item in articleItems" :key="item.id"><a :href="item.path">{{ item.title }}</a><time :datetime="date(item.publish_at,'c')">{{ date(item.publish_at,'Y.m.d') }}</time></li>
        </ul>
        <p v-else class="account-help">开启提醒后发布的文章会显示在这里。</p>
      </div>
    </section>
  </template>
  <div v-else class="account-recovery-body"><p>登录后可设置订阅并查看站内通知。</p><div class="account-links"><a href="/">返回首页登录</a></div></div>
</div>
</template>
