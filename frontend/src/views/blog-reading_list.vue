<template>
<!-- 展示收藏、稍后读和最近阅读记录，访客在本机保存，登录后可同步。
     reading-list.js 填充文章条目，reader/shelf.js 按文件版本恢复电子书进度。 -->
<div class="wrap inner reading-list" data-reading-list :data-public-paths="public_post_paths">
  <header class="page-title">
    <h1>{{ title }}</h1>
    <p>{{ signed_in ? '收藏、稍后读和阅读进度随账号同步。离线操作在下次访问时重试。' : '收藏、稍后读和阅读进度保存在当前浏览器。' }}</p>
  </header>
  <noscript><p class="empty panel">启用 JavaScript 后即可使用收藏和继续阅读。</p></noscript>
  <p class="empty panel" data-reading-unavailable role="status" hidden>此浏览器暂时无法保存收藏或阅读进度。</p>
  <label class="reading-preference" data-reading-preference hidden><input type="checkbox" data-reading-auto-resume> 在此设备打开文章时自动续读</label>
  <!-- 最近读过的电子书由 reader/shelf.js 计算，和下面按文章记录生成的收藏、稍后读分开显示。 -->
  <section v-if="recentShelf.length" class="reading-books">
    <h2>最近读过的书</h2>
    <a v-for="item in recentShelf" :key="item.path" :href="item.path">
      <nav-icon name="BookOpen" :size="17"/><span>{{ item.title }}</span><small>{{ item.label }} →</small>
    </a>
  </section>
  <!-- 这里先提供隐藏的容器。interactions/reading-list.js 根据 data 属性找到它，读取记录后再填充各个分区。 -->
  <div class="reading-shelves" data-reading-shelves hidden>
    <section aria-labelledby="reading-saved" data-reading-shelf="saved">
      <h2 id="reading-saved">我的收藏</h2>
      <label class="reading-preference">收藏分组 <select data-reading-groups><option value="">全部分组</option></select></label>
      <p class="empty panel" data-reading-empty>还没有收藏。你可以在文章页收藏喜欢的内容。</p>
      <ul data-reading-items></ul>
    </section>
    <section aria-labelledby="reading-later" data-reading-shelf="later">
      <h2 id="reading-later">稍后读</h2>
      <p class="empty panel" data-reading-empty>还没有待阅读的文章。</p>
      <ul data-reading-items></ul>
    </section>
    <section aria-labelledby="reading-recent" data-reading-shelf="recent">
      <h2 id="reading-recent">最近阅读</h2>
      <p class="empty panel" data-reading-empty>还没有阅读记录。</p>
      <ul data-reading-items></ul>
    </section>
  </div>
  <span hidden data-native="data-reading-template"></span>
</div>
</template>
