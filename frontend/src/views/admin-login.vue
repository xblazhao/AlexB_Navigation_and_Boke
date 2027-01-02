<template>
<!-- 登录由服务端检查口令和可选的动态验证码，错误时只回填用户名。
     登录目标与错误状态由 Studio 提供，提交字段需与后台登录入口一致。 -->
<section class="studio-login-card" aria-labelledby="login-title">
  <h1 id="login-title">登录写作后台</h1>
  <p v-if="error" role="alert" class="errornote">{{ error }}</p>
  <!-- :action 读取本次请求提供的登录地址。浏览器原生提交这张表单，和首页弹窗调用 account.js 是两条不同的登录路径。 -->
  <form :action="app_path" method="post" id="login-form">
    <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
    <label for="id_username">用户名</label>
    <input id="id_username" name="username" type="text" :value="username" autocomplete="username" required>
    <label for="id_password">密码</label>
    <input id="id_password" name="password" type="password" autocomplete="current-password" required>
    <template v-if="staff_totp_available">
      <label for="staff-code">验证码（已启用时填写）</label>
      <input id="staff-code" name="code" type="text" inputmode="numeric" maxlength="6" autocomplete="one-time-code">
    </template>
    <input type="hidden" name="next" :value="next">
    <button class="studio-button primary" type="submit">登录</button>
    <a href="/account/recovery/">找回密码</a>
  </form>
</section>
</template>
