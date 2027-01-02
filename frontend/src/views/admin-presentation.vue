<template>
<!-- 编辑站点公告和默认搜索元数据。
     Operations 负责表单处理，SitePresentation 的默认值由公共外壳读取。 -->
<div class="studio-dashboard">
  <section class="studio-hero"><div class="studio-hero-copy"><h1>公告与搜索展示</h1><p>管理公开页面的公告和默认搜索元数据。</p></div><nav aria-label="站点配置"><a href="/admin/blog/site/">站点资料</a> <a href="/admin/blog/site/home-tools/">首页与导航</a> <a href="/admin/blog/site/public-url/">网站公网地址</a></nav></section>
  <section class="studio-panel presentation-panel">
    <p v-if="error" class="errornote" role="alert">{{ error }}</p>
    <!-- 这里编辑的是站点设置。表单的 name 告诉后端每项值的用途，公开页浏览器标签上的标题则由 server/document.js 生成。 -->
    <form action="/admin/operations/presentation/" method="post">
      <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
      <p><label for="site-title-template">标题模板</label> <input id="site-title-template" name="title_template" maxlength="100" :value="presentation.title_template" placeholder="{title} · {site}"> <small>仅用于栏目、文章和独立页面，首页始终显示站点名称。</small></p>
      <p><label for="site-search-description">默认描述</label> <textarea id="site-search-description" name="description" rows="3" maxlength="240" :value="presentation.description"></textarea></p>
      <p><label for="site-notice">站点公告</label> <textarea id="site-notice" name="notice" rows="3" maxlength="280" :value="presentation.notice"></textarea></p>
      <p><label><input type="checkbox" name="maintenance" :checked="presentation.maintenance"> 启用维护模式</label> 维护期间仅工作人员可浏览公开栏目，后台和账号服务照常使用。</p>
      <button class="studio-button primary" type="submit">保存</button>
    </form>
  </section>
</div>
</template>
