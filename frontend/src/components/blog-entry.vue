<template>
<!-- 文章列表卡片。文章始终显示标题和发布日期，分类、摘要与标签按需显示。
     该组件在列表页注册，展示字段由 CatalogPages 与 BlogContent 组织。 -->
<!-- 每张卡片只接收一篇 post。想改卡片内容看这里，想调整一页展示哪些文章则看 blog-list.vue 和它收到的 page。 -->
<article class="entry panel">
  <div>
    <div class="entry-meta"><template v-if="truth(post?.pinned)"><span class="pill">置顶</span></template><span>{{ post?.get_kind_display }}</span><time :datetime="str(date(post?.publish_at, 'c'))">{{ date(post?.publish_at, 'Y.m.d') }}</time><template v-if="truth(post?.category)"><a :href="url('category', post?.category?.slug)">{{ post?.category?.name }}</a></template></div>
    <h3><a :href="str(post?.get_absolute_url)">{{ post?.title }}</a></h3>
    <template v-if="truth(post?.excerpt)"><p>{{ post?.excerpt }}</p></template>
    <template v-if="truth(post?.tags?.all)"><div class="tags"><template v-if="truth(post?.tags?.all)"><template v-for="tag in (post?.tags?.all)"><a :href="url('tag', tag?.slug)"># {{ tag?.name }}</a></template></template></div></template>
  </div>
  <a class="entry-arrow" :href="str(post?.get_absolute_url)" :aria-label="(&quot;阅读 &quot; + str(post?.title))">↗</a>
</article>
</template>
