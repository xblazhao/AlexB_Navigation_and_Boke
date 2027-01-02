<template>
<!-- 个人资料、头像、邮箱验证、修改密码、登录设备及账号注销的管理界面。
     AccountCenter 处理各表单，设备状态由 AccountDevices 提供。 -->
<div class="wrap inner account-sheet">
  <header class="page-title account-heading">
    <h1>用户中心</h1>
    <p v-if="accountReady">管理个人资料、登录设备和账号安全。</p>
  </header>
  <p v-if="notice" class="account-message" role="status">{{ notice }}</p>
  <p v-if="error" class="account-message is-error" role="alert">{{ error }}</p>
  <template v-if="accountReady">
    <nav aria-label="用户中心栏目" class="account-sections">
      <a href="#profile">个人资料</a>
      <a href="#security">账号安全</a>
      <a href="#devices">登录设备</a>
      <a href="/account/subscriptions/">订阅与通知</a>
      <a v-if="closeAllowed" href="#close-account">注销账号</a>
    </nav>

    <section id="profile" class="account-section" aria-labelledby="profile-title">
      <div class="account-section-heading">
        <h2 id="profile-title">个人资料</h2>
        <p>登录名 <strong>{{ profile.username }}</strong></p>
      </div>
      <div class="account-section-body">
        <div class="account-avatar">
          <img v-if="profile.avatar" src="/account/center/avatar/" width="74" height="74" alt="当前头像">
          <div v-else class="account-avatar-placeholder" aria-hidden="true">{{ profile.username.slice(0, 1) }}</div>
          <div class="account-avatar-actions">
            <!-- 头像上传要携带文件内容，和修改昵称等普通字段分开提交。选择文件并不会同时保存下方的个人资料。 -->
            <form action="/account/center/avatar/" method="post" enctype="multipart/form-data" class="account-form">
              <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
              <label for="account-avatar">账号头像</label>
              <p id="avatar-help" class="account-help">支持 JPEG、PNG、GIF 或 WebP，最大 2 MB。</p>
              <input id="account-avatar" type="file" name="avatar" accept="image/jpeg,image/png,image/gif,image/webp" aria-describedby="avatar-help" required>
              <button type="submit" class="account-button is-secondary">上传头像</button>
            </form>
            <form v-if="profile.avatar" action="/account/center/avatar/remove/" method="post">
              <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
              <button type="submit" class="account-plain-button">移除头像</button>
            </form>
          </div>
        </div>
        <form action="/account/center/profile/" method="post" class="account-form">
          <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
          <label for="account-display-name">显示名称</label>
          <input id="account-display-name" name="displayName" :value="profile.displayName" maxlength="50" autocomplete="nickname">
          <label for="account-bio">个人简介</label>
          <textarea id="account-bio" name="bio" maxlength="500" rows="3" :value="profile.bio"></textarea>
          <label for="account-email">邮箱</label>
          <input id="account-email" type="email" name="email" :value="profile.email" maxlength="254" autocomplete="email" aria-describedby="email-help">
          <p id="email-help" class="account-help">
            {{ verified ? '当前邮箱已验证，可用于找回密码。' : (profile.email ? '当前邮箱尚未验证。' : '验证邮箱后可自助找回密码。') }}
          </p>
          <label for="account-email-password">当前密码（修改邮箱时填写）</label>
          <input id="account-email-password" type="password" name="password" autocomplete="current-password">
          <button type="submit" class="account-button">保存资料</button>
        </form>
        <!-- 三个条件都满足才显示验证入口：站点能发邮件、用户已填邮箱、该邮箱尚未验证。 -->
        <form v-if="mailEnabled && profile.email && !verified" action="/account/center/email/" method="post" class="account-verify-form">
          <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
          <button type="submit" class="account-button is-secondary">发送验证邮件</button>
        </form>
        <p v-if="!mailEnabled" class="account-help account-verify-form">站点尚未配置邮件发送。</p>
      </div>
    </section>

    <section id="security" class="account-section" aria-labelledby="security-title">
      <div class="account-section-heading">
        <h2 id="security-title">修改密码</h2>
        <p>修改密码会让其他设备退出登录。</p>
      </div>
      <form action="/account/center/password/" method="post" class="account-form account-section-body">
        <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
        <label for="account-old-password">当前密码</label>
        <input id="account-old-password" type="password" name="previous" autocomplete="current-password" required>
        <label for="account-new-password">新密码</label>
        <input id="account-new-password" type="password" name="password" minlength="8" maxlength="128" autocomplete="new-password" required>
        <label for="account-confirm-password">确认新密码</label>
        <input id="account-confirm-password" type="password" name="confirmation" minlength="8" maxlength="128" autocomplete="new-password" required>
        <button type="submit" class="account-button">修改密码</button>
      </form>
    </section>

    <section id="devices" class="account-section" aria-labelledby="devices-title">
      <div class="account-section-heading">
        <h2 id="devices-title">登录设备</h2>
        <p>你可以退出不再使用的设备。</p>
      </div>
      <div class="account-section-body">
        <ul v-if="devices && devices.length" class="account-devices">
          <li v-for="device in devices" :key="device.id">
            <div>
              <strong>{{ device.label }}</strong>
              <span v-if="device.current" class="account-current">当前设备</span>
              <p>登录于 <time :datetime="date(device.created, 'c')">{{ date(device.created, 'Y.m.d H:i') }}</time></p>
              <p>最近使用 <time :datetime="date(device.seen, 'c')">{{ date(device.seen, 'Y.m.d H:i') }}</time></p>
            </div>
            <!-- 每行都用独立的提交表单，这样操作某台设备时只会带上这一行的设备信息。 -->
            <form action="/account/center/devices/revoke/" method="post">
              <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
              <input type="hidden" name="device" :value="device.id">
              <button type="submit" class="account-plain-button">{{ device.current ? '退出本机' : '退出设备' }}</button>
            </form>
          </li>
        </ul>
        <p v-else class="account-help">暂无登录设备记录。</p>
      </div>
    </section>

    <!-- closeAllowed 决定是否显示注销区。v-if 只控制界面，服务器收到请求时仍需判断能否执行。 -->
    <section v-if="closeAllowed" id="close-account" class="account-section" aria-labelledby="close-account-title">
      <div class="account-section-heading">
        <h2 id="close-account-title">注销账号</h2>
        <p>注销后无法恢复，个人资料、导航和阅读进度会被清除。</p>
      </div>
      <form action="/account/center/close/" method="post" class="account-form account-section-body">
        <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
        <label for="account-close-name">输入登录名 {{ profile.username }} 确认</label>
        <input id="account-close-name" name="confirmation" autocomplete="off" required>
        <label for="account-close-password">当前密码</label>
        <input id="account-close-password" type="password" name="password" autocomplete="current-password" required>
        <button type="submit" class="account-button is-danger">永久注销账号</button>
      </form>
    </section>
  </template>
  <div v-else class="account-recovery-body">
    <p>登录后即可查看和管理你的账号。</p>
    <div class="account-links"><a href="/">返回首页登录</a><a href="/account/recovery/">找回密码</a></div>
  </div>
</div>
</template>
