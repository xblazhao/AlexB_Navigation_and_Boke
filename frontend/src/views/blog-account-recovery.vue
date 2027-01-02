<template>
<!-- 访客找回密码、链接验证和重置密码共用的账户页面。
     AccountRecovery 根据请求阶段准备表单和提示，变更字段名时检查对应提交入口。 -->
<!-- 按 mode 先找到当前步骤，再看该步骤下的 action。申请邮件、验证链接和修改密码共用页面布局，但提交目标不同。 -->
<div class="wrap inner account-sheet account-recovery">
  <header class="page-title account-heading">
    <h1>{{ mode === 'verify' ? '验证邮箱' : (mode === 'reset' ? '设置新密码' : title) }}</h1>
  </header>
  <p v-if="notice" class="account-message" role="status">{{ notice }}</p>
  <p v-if="error" class="account-message is-error" role="alert">{{ error }}</p>
  <div class="account-recovery-body">
    <template v-if="mode === 'request'">
      <form v-if="mailEnabled" action="/account/recovery/" method="post" class="account-form">
        <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
        <label for="recovery-email">已验证的邮箱</label>
        <input id="recovery-email" type="email" name="email" maxlength="254" autocomplete="email" required>
        <button type="submit" class="account-button">发送重置邮件</button>
      </form>
      <p v-else class="account-help">站点尚未配置邮件发送，请联系站点管理员。</p>
    </template>
    <form v-else-if="mode === 'verify'" action="/account/recovery/verify/" method="post" class="account-form">
      <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
      <input type="hidden" name="token" :value="recoveryToken">
      <p>验证后，你可以通过邮箱找回账号密码。</p>
      <button type="submit" class="account-button">确认验证邮箱</button>
    </form>
    <form v-else-if="mode === 'reset'" action="/account/recovery/reset/" method="post" class="account-form">
      <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
      <input type="hidden" name="token" :value="recoveryToken">
      <label for="recovery-password">新密码</label>
      <input id="recovery-password" name="password" type="password" minlength="8" maxlength="128" autocomplete="new-password" required>
      <label for="recovery-confirmation">确认新密码</label>
      <input id="recovery-confirmation" name="confirmation" type="password" minlength="8" maxlength="128" autocomplete="new-password" required>
      <button type="submit" class="account-button">重置密码</button>
    </form>
    <div class="account-links"><a href="/">返回首页</a><a href="/account/center/">用户中心</a></div>
  </div>
</div>
</template>
