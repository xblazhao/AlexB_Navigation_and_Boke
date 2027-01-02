<template>
<!-- 桌面侧栏和窄屏抽屉共用一份授权菜单。登录页仅显示字标和公共工具。
     菜单数据由 Studio 生成，studio-navigation.js 负责分组和抽屉交互。 -->
<header id="header" class="studio-header">
  <!-- v-if 决定是否创建遮罩节点。侧栏展开、点遮罩关闭等行为在 interactions/studio-navigation.js 里绑定。 -->
  <div v-if="has_permission" class="studio-scrim" aria-hidden="true"></div>
  <aside v-if="has_permission" class="studio-sidebar" id="studio-sidebar" aria-label="后台菜单">
    <div class="studio-signature">
      <site-wordmark :studio="true"></site-wordmark>
      <button class="sidebar-close" type="button" aria-label="关闭后台菜单"><nav-icon name="X"/></button>
    </div>
    <nav id="navigation" aria-label="后台导航">
      <div class="studio-nav-group" v-for="section in sections" :key="section.title">
        <h2 v-if="section.title">{{ section.title }}</h2>
        <a v-for="item in section.items" :key="item.href" :href="item.href" :aria-current="item.current ? 'page' : null">
          <nav-icon :name="item.icon" :size="18"/>{{ item.label }}
        </a>
      </div>
    </nav>
  </aside>
  <!-- 顶栏和侧栏分开排版。面包屑中的 crumb_url 是上一级链接，当前页标题只用于标识位置。 -->
  <div class="studio-topbar">
    <button v-if="has_permission" type="button" class="sidebar-toggle" aria-controls="studio-sidebar" aria-label="切换后台菜单">
      <nav-icon name="PanelLeft" :size="21"/>
    </button>
    <site-wordmark v-if="!has_permission" :studio="true"></site-wordmark>
    <nav v-else-if="breadcrumbs" class="breadcrumbs" aria-label="面包屑">
      <a href="/admin/">工作台</a>
      <template v-if="crumb_model">
        <nav-icon name="ChevronRight" :size="14"/>
        <a v-if="request.path.startsWith('/admin/auth/')" href="/admin/auth/">用户与角色</a>
        <a v-else href="/admin/blog/">内容管理</a>
        <template v-if="crumb_url">
          <nav-icon name="ChevronRight" :size="14"/>
          <a :href="crumb_url">{{ crumb_model }}</a>
        </template>
      </template>
      <nav-icon v-if="title" name="ChevronRight" :size="14"/>
      <span v-if="title" aria-current="page">{{ crumb_item || title }}</span>
    </nav>
    <span v-else class="studio-location">工作台</span>
    <div class="studio-utilities">
      <notebook-sync-button v-if="has_permission"></notebook-sync-button>
      <a href="/" aria-label="查看前台" title="查看前台"><nav-icon name="House"/><span>查看前台</span></a>
      <button type="button" class="theme-tool" data-theme-button aria-label="切换主题"><nav-icon name="Sun"/><nav-icon name="Moon"/></button>
      <details v-if="has_permission" class="studio-account" data-menu>
        <summary :aria-label="'账号菜单 · ' + user.get_username" :title="user.get_username">
          <nav-icon name="UserRound"/><span>{{ user.get_username }}</span><nav-icon name="ChevronDown" :size="15"/>
        </summary>
        <div class="studio-popover">
          <a href="/account/center/">用户中心</a>
          <a v-if="user.has_usable_password" :href="url('admin:password_change')">修改密码</a>
          <form method="post" :action="url('admin:logout')">
            <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
            <button type="submit">退出登录</button>
          </form>
        </div>
      </details>
    </div>
  </div>
</header>
</template>
