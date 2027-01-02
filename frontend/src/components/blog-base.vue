<template>
<!-- 公共页面外壳。导航选中状态根据文章类型和请求路径计算，主题按钮维持本机偏好。
     外壳由 Pages 选定，活动组件由 vue-model.js 注册。菜单交互使用 header.js。 -->
<a class="skip" href="#main">跳到正文</a>
  <header class="site-header"><div class="wrap header-inner">
    <site-wordmark></site-wordmark>
    <nav aria-label="主导航" id="navigation">
      <a v-for="item in site.navigation" :href="item.url"
          :aria-current="request.path===item.url || (item.url==='/library/' && request.resolver_match.url_name==='library_book') || postSection===item.url ? 'page' : null">{{ item.label }}</a>
    </nav>
    <div class="header-tools">
      <a v-if="view!=='blog-home'" class="tool search-tool" :href="url('search')" aria-label="站内搜索"><nav-icon name="Search"/><span class="wide-label">搜索</span></a>
      <notebook-sync-button v-if="has_permission && view!=='blog-ebook'"></notebook-sync-button>
      <button type="button" class="tool theme-tool" data-theme-button aria-label="切换主题" title="切换主题"><nav-icon name="Sun"/><nav-icon name="Moon"/></button>
      <button v-if="view==='blog-home'" class="tool" data-home-tools aria-label="首页工具和设置" title="首页工具和设置" @click="showTools"><nav-icon name="SlidersHorizontal"/></button>
      <button v-if="view==='blog-home' && (!has_permission||personal)" type="button" class="account-entry" data-home-account
          :title="navigationAccount?'我的账号 · '+navigationAccount.name:'登录或注册'" @click="showAccount">
        <nav-icon name="UserRound" :size="18"/><span>{{ navigationAccount?.name || '登录' }}</span>
      </button>
      <a v-else-if="view==='blog-home'" class="account-entry" href="/">个人视图</a>
      <a v-else-if="signed_in && view!=='blog-account-center'" class="tool account-entry" href="/account/center/" aria-label="账号设置" title="账号设置"><nav-icon name="UserRound" :size="18"/></a>
      <a v-else-if="!signed_in && !view.startsWith('blog-account-')" class="account-entry guest-login" href="/?account=login"><nav-icon name="UserRound" :size="18"/><span>登录</span></a>
      <button type="button" class="tool menu-toggle" aria-controls="navigation" aria-expanded="false" aria-label="打开导航"><nav-icon name="Menu"/></button>
    </div>
  </div></header>
  <p v-if="public_notice" class="wrap site-notice" aria-label="站点公告">{{ public_notice }}</p>
  <!-- 路由决定显示哪个页面。把地址和查询条件放进 key，翻页后 Vue 会重建列表组件，重新读取页面数据。 -->
  <main id="main" tabindex="-1"><router-view :key="$route.path + JSON.stringify($route.query)"></router-view></main>
  <footer class="site-footer wrap">
    <div><a class="footer-brand" :href="url('home')">{{ site?.name }}</a><p>{{ site?.footer }}</p></div>
    <nav aria-label="页脚"><a :href="url('reading_list')">我的阅读</a><a href="/offline/">离线书架</a><a :href="url('archive')">归档</a><a :href="url('links')">友链</a><a :href="url('feed')">RSS ↗</a><template v-if="truth(site?.social)"><template v-for="item in (site?.social)"><a :href="str(item?.url)">{{ item?.label }} ↗</a></template></template><a :href="url('admin:index')">后台 ↗</a></nav>
  </footer>
  <div class="footer-tools wrap">
    <a href="/privacy/">隐私说明</a>
    <button hidden type="button" class="command-opener text-button" data-command-open aria-keyshortcuts="Control+K Meta+K">快速跳转</button>
  </div>
  <!-- data-command-panel 是 interactions/site.js 查找弹窗的标记。这里定义结构，快捷键和搜索结果由脚本处理。 -->
  <dialog class="command-panel panel" data-command-panel aria-labelledby="command-title">
    <form action="/search/" role="search">
      <header><h2 id="command-title">快速跳转</h2><button type="button" class="text-button" data-command-close>关闭</button></header>
      <label class="sr" for="command-query">搜索栏目、功能或文章</label>
      <input id="command-query" name="q" type="search" maxlength="100" placeholder="搜索栏目、功能或文章" autocomplete="off" autofocus>
      <ul data-command-results aria-label="快捷入口"></ul>
      <p class="command-keys">Ctrl / ⌘ + K 打开 · ↑ ↓ 选择 · Esc 关闭</p>
      <button class="button" type="submit" data-command-submit>查看全部搜索结果</button>
    </form>
  </dialog>
</template>
