<template>
<!-- 公开专栏入口和含账号阅读进度的专栏详情页。
     ReadingMap 提供章节顺序，当前账号的订阅状态来自 ReaderSync。 -->
<div class="wrap inner series-page">
  <!-- 有 series_current 时展示某个专栏的章节和续读位置，否则走后面的 v-else 显示专栏目录。 -->
  <template v-if="series_current">
    <p><a class="text-button" href="/series/">← 全部专栏</a></p>
    <header class="series-heading panel">
      <div>
        <h1>{{ series_current.name }}</h1>
        <p v-if="series_current.intro" class="series-intro">{{ series_current.intro }}</p>
        <p v-if="series_owner > 0">
          已读完 {{ series_current.finished }} / {{ series_current.chapters.length }} 章
          <progress :value="series_current.finished" :max="series_current.chapters.length" aria-label="已读完章节"></progress>
        </p>
        <div class="series-actions">
          <a v-if="series_current.resume" class="text-button" :href="series_current.resume">{{ series_current.resume.endsWith('#continue-reading') ? '继续阅读' : series_current.finished ? '阅读下一章' : '开始阅读' }}</a>
          <a v-else class="text-button" :href="series_current.chapters[0].url">从第一章重读</a>
          <form v-if="series_owner > 0" method="post" :action="'/account/series/'+series_current.slug+'/'">
            <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
            <input type="hidden" name="owner" :value="series_owner">
            <button class="text-button" type="submit" name="subscribe" :value="!series_current.subscribed">{{ series_current.subscribed ? '取消订阅' : '订阅专栏' }}</button>
          </form>
          <a v-else class="text-button" href="/?account=login">登录后订阅</a>
        </div>
      </div>
    </header>
    <section class="series-chapters" aria-labelledby="series-chapters-title">
      <h2 id="series-chapters-title">章节目录</h2>
      <ol>
        <li v-for="chapter in series_current.chapters" :key="chapter.id">
          <a :href="chapter.url">{{ chapter.title }}</a>
          <span v-if="series_owner > 0 && chapter.complete" class="series-chapter-state">已读完</span>
          <span v-else-if="series_owner > 0 && chapter.percent>0" class="series-chapter-state">已读 {{ chapter.percent }}%</span>
        </li>
      </ol>
    </section>
  </template>
  <template v-else>
    <header class="page-title"><h1>文章专栏</h1></header>
    <p v-if="!series_catalog.length">暂无已发布的专栏。</p>
    <ul v-else class="series-grid">
      <li v-for="column in series_catalog" :key="column.slug" class="panel">
        <a :href="column.url">
          <div>
            <h2>{{ column.name }}</h2>
            <p v-if="column.intro" class="series-intro">{{ column.intro }}</p>
            <p>{{ column.chapters.length }} 章 <span v-if="column.subscribed" class="series-chapter-state">· 已订阅</span></p>
          </div>
        </a>
      </li>
    </ul>
  </template>
</div>
</template>
