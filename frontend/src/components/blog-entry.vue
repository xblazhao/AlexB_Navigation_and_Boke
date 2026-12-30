<template>
<!-- 文章列表卡片。封面、摘要和标签使用数据库可公开字段，缺失时省略对应区域。
     该组件在列表页注册，展示字段由 CatalogPages 与 BlogContent 组织。 -->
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
