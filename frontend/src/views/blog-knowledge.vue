<template>
<!-- 知识库目录按分类组织条目，检索或分类筛选改变可见条目。
     CatalogPages 负责检索和分类分组，筛选链接保留对应查询条件。 -->
<div class="wrap inner reference-page">
  <div class="reference-header panel">
    <div class="page-title"><h1>Java 全栈知识库</h1><p>{{ site?.author }} 的学习与速查字典 · {{ total_entries }} 个条目</p></div>
    <form class="search-form reference-search" :action="url('knowledge')" method="get" role="search">
      <label class="sr" for="reference-search">关键词</label><input type="search" id="reference-search" name="q" :value="str(query)" maxlength="100" placeholder="例如 Spring、事务、Vue、消息队列">
      <label class="sr" for="reference-topic">技术分类</label><select name="topic" id="reference-topic"><option value="">全部技术栈</option><template v-if="truth(topics)"><template v-for="item in (topics)"><option :value="str(item?.slug)" :selected="topic === item?.slug ? true : null">{{ item?.name }}</option></template></template><template v-if="truth(has_general)"><option value="general" :selected="topic === 'general' ? true : null">未分类</option></template></select>
      <button class="button primary">查找</button>
    </form>
    <template v-if="truth(query) || truth(topic)"><p class="list-status">找到 {{ entry_count }} 个条目 · <a class="entry-link" :href="url('knowledge')">清除筛选</a></p></template>
  </div>
  <div class="reference-layout">
    <template v-if="truth(groups)"><aside class="panel reference-topics"><details open><summary>按技术栈浏览</summary><nav aria-label="知识库分类"><template v-if="truth(groups)"><template v-for="[category, entries] in (groups)"><a :href="(&quot;#&quot; + str((category?.slug || 'general')))"><span>{{ (category?.name || '未分类') }}</span><small>{{ (entries?.length || 0) }}</small></a></template></template></nav></details></aside></template>
    <div class="reference-groups">
      <template v-if="truth(groups)"><template v-for="[category, entries] in (groups)"><section class="reference-group" :id="str((category?.slug || 'general'))"><h2>{{ (category?.name || '未分类') }}</h2>
        <div class="panel reference-entries"><template v-if="truth(entries)"><template v-for="entry in (entries)"><a class="reference-entry" :href="str(entry?.get_absolute_url)"><div><h3>{{ entry?.title }}</h3><p>{{ entry?.excerpt }}</p></div><span aria-hidden="true">↗</span></a></template></template></div>
      </section></template></template><template v-else><p class="empty panel" role="status">没有找到匹配的条目。可以试试技术原名或更短的关键词。</p></template>
    </div>
  </div>
</div>
</template>
