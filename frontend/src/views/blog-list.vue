<template>
<!-- 文章、笔记、分类和搜索共用列表，承载统一搜索筛选与分类、标签订阅入口。
     CatalogPages 选择条目结构，普通卡片与搜索结果分别交给不同子组件。 -->
<div class="wrap inner">
  <div class="page-title"><h1>{{ title }}</h1><template v-if="truth(intro)"><p>{{ intro }}</p></template></div>
  <template v-if="truth(show_search)">
  <!-- 搜索条件来自有 name 的控件。router/index.js 监听 .site-search，把这些值编码进网址，方便回退和分享。 -->
  <form class="site-search" :action="url('search')" role="search">
    <div class="search-form search-query-row">
      <label class="sr" for="search-query">搜索站内内容</label>
      <input id="search-query" name="q" maxlength="100" placeholder="搜索文章、书名、作者、页面或项目" :value="str(query)" type="search">
      <button class="button primary" type="submit">搜索</button>
    </div>
    <div class="search-filters">
      <label for="search-type">类型
        <select class="search-filter" id="search-type" name="type">
          <option v-for="[value, label] in kinds" :key="value" :value="value" :selected="kind === value">{{ label }}</option>
        </select>
      </label>
      <label for="search-category">分类
        <select class="search-filter" id="search-category" name="category">
          <option value="" :selected="!selected_category">全部分类</option>
          <option v-for="[slug, name] in categories" :key="slug" :value="slug" :selected="selected_category === slug">{{ name }}</option>
        </select>
      </label>
      <label for="search-tag">标签
        <select class="search-filter" id="search-tag" name="tag">
          <option value="" :selected="!selected_tag">全部标签</option>
          <option v-for="[slug, name] in available_tags" :key="slug" :value="slug" :selected="selected_tag === slug">{{ name }}</option>
        </select>
      </label>
      <label for="search-sort">排序
        <select class="search-filter" id="search-sort" name="sort">
          <option value="" :selected="!selected_sort">相关度</option>
          <option value="latest" :selected="selected_sort === 'latest'">最新</option>
          <option value="title" :selected="selected_sort === 'title'">标题</option>
        </select>
      </label>
    </div>
  </form>
  <nav v-if="truth(popular_topics)" class="browse-links search-topics" aria-label="热门搜索">
    <span>热门搜索</span><a v-for="topic in popular_topics" :key="topic" :href="'?q=' + encodeURIComponent(topic)">{{ topic }}</a>
  </nav>
  <p v-if="browsing" class="list-status">共找到 {{ page?.paginator?.count }} 条结果</p>
  </template><template v-else>
  <nav class="browse-links" aria-label="内容索引">
    <a :href="url('categories')">分类</a><a :href="url('tags')">标签</a><a :href="url('archive')">归档</a>
    <template v-if="truth(feed_query)">
      <a :href="'/feed.xml?' + feed_query + '&full=true'">RSS 全文</a>
      <a :href="'/feed.json?' + feed_query + '&full=true'">JSON Feed</a>
    </template>
  </nav>
  </template>
  <!-- 搜索结果用 search-result 展示命中片段，普通列表用 blog-entry 展示文章。调整卡片样式前先确定当前是哪条分支。 -->
  <div class="list-items">
    <template v-if="truth(show_search)">
      <template v-if="truth(search_results)"><template v-for="result in (search_results)" :key="result.post.get_absolute_url">
        <search-result :result="result"></search-result>
      </template></template><template v-else>
        <div v-if="browsing || truth(suggested)" class="empty panel search-empty">
          <p v-if="browsing">没有匹配的内容。试试更短的关键词，或<a :href="url('search') + (truth(query) ? '?q=' + encodeURIComponent(query) : '')">清除筛选</a>。</p>
          <nav v-if="truth(suggested)" aria-label="推荐内容">
            <h2>最近更新</h2>
            <ul><li v-for="item in suggested" :key="item.url"><a :href="item.url">{{ item.title }}</a></li></ul>
          </nav>
        </div>
      </template>
    </template><template v-else>
      <!-- page?.object_list 中的问号让 page 缺失时返回 undefined。遍历时每次把一篇 post 作为属性传入卡片。 -->
      <template v-if="truth(page?.object_list)"><template v-for="post in (page?.object_list)"><blog-entry :post="post"></blog-entry></template></template><template v-else><p class="empty panel">这里还没有公开的内容。</p></template>
    </template>
  </div>
  <!-- 分页仍然写成真实链接。普通点击可由路由接管，右键复制地址或在新标签打开时浏览器也能直接使用 href。 -->
  <template v-if="truth(page?.has_other_pages)"><nav class="pagination" aria-label="分页">
    <template v-if="truth(page?.has_previous)"><a class="button frosted" :href="(&quot;?&quot; + (truth(params) ? (str(params) + &quot;&amp;&quot;) : &quot;&quot;) + &quot;page=&quot; + str(page?.previous_page_number))">← 上一页</a></template><span>第 {{ page?.number }} / {{ page?.paginator?.num_pages }} 页</span>
    <template v-if="truth(page?.has_next)"><a class="button frosted" :href="(&quot;?&quot; + (truth(params) ? (str(params) + &quot;&amp;&quot;) : &quot;&quot;) + &quot;page=&quot; + str(page?.next_page_number))">下一页 →</a></template>
  </nav></template>
</div>
</template>
