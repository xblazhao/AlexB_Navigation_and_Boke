<template>
<!-- 公开文章、独立页和项目复用的搜索卡片，突出命中的标题、路径和正文片段。
     CatalogPages 统一准备三类结果，命中内容交给搜索片段子组件显示。 -->
<!-- result 是父页面传入的一条搜索结果。标题或摘要里具体哪几个字要高亮，交给 search-fragments 子组件处理。 -->
<article class="entry panel search-result">
  <div>
    <div class="entry-meta">
      <span>{{ result?.post?.get_kind_display }}</span>
      <time v-if="result?.post?.publish_at" :datetime="str(date(result?.post?.publish_at, 'c'))">{{ date(result?.post?.publish_at, 'Y.m.d') }}</time>
      <template v-if="truth(result?.category)"><a :href="url('category', result?.post?.category?.slug)"><search-fragments :parts="result?.category"></search-fragments></a></template>
    </div>
    <h2><a :href="str(result?.post?.get_absolute_url)"><search-fragments :parts="result?.title"></search-fragments></a></h2>
    <small v-if="truth(result?.slug)" class="search-slug"><search-fragments :parts="result.slug"></search-fragments></small>
    <template v-if="truth(result?.snippet)"><p><search-fragments :parts="result?.snippet"></search-fragments></p></template>
    <template v-if="truth(result?.tags)"><div class="tags"><template v-if="truth(result?.tags)"><template v-for="[tag, parts] in (result?.tags)"><a :href="url('tag', tag?.slug)"><span># <search-fragments :parts="parts"></search-fragments></span></a></template></template></div></template>
  </div>
  <a class="entry-arrow" :href="str(result?.post?.get_absolute_url)" :aria-label="(&quot;打开 &quot; + str(result?.post?.title))">↗</a>
</article>
</template>
