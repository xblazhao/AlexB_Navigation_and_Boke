<template>
<!-- 馆藏页面在书目索引与单本书关联文章之间切换，公开查询决定显示内容。
     CatalogPages 根据当前书目切换视图，书目数据与关联文章分别组织。 -->
<div class="wrap inner library">
  <header class="panel library-header">
    <template v-if="truth(book)"><a class="reference-back" :href="url('library')">← 图书馆</a></template>
    <div class="page-title">
      <h1>{{ title }}</h1>
      <template v-if="truth(book)">
        <div class="entry-meta library-book-meta"><template v-if="truth(book?.author)"><span>{{ book?.author }}</span></template><span class="pill">{{ book?.get_reading_status_display }}</span></div>
        <template v-if="truth(book?.recommendation)"><p>{{ book?.recommendation }}</p></template>
      </template><template v-else>
        <p>浏览馆藏文章，或从书目查找读书笔记。</p>
      </template>
    </div>
  </header>
  <template v-if="truth(books)"><section class="library-section" aria-labelledby="library-books">
    <div class="section-title"><h2 id="library-books">书目</h2></div>
    <div class="library-shelf">
      <template v-if="truth(books)"><template v-for="item in (books)">
        <article class="panel library-card">
          <div class="entry-meta"><span class="pill">{{ item?.get_reading_status_display }}</span><span>{{ item?.article_count }} 篇文章</span></div>
          <h3><a :href="str(item?.get_absolute_url)">{{ item?.title }}</a></h3>
          <template v-if="truth(item?.author)"><p>{{ item?.author }}</p></template>
          <template v-if="truth(item?.recommendation)"><p>{{ truncate(item?.recommendation, 110) }}</p></template>
        </article>
      </template></template>
    </div>
  </section></template>
  <section class="library-section" aria-labelledby="library-articles">
    <div class="section-title"><h2 id="library-articles"><template v-if="truth(book)">相关馆藏文章</template><template v-else>馆藏文章</template></h2></div>
    <template v-if="truth(page?.object_list)">
      <div class="list-items">
        <template v-if="truth(page?.object_list)"><template v-for="post in (page?.object_list)">
        <article class="entry panel">
          <div>
            <div class="entry-meta">
              <template v-if="!truth(book) &amp;&amp; truth(post?.library_book)"><a :href="str(post?.library_book?.get_absolute_url)">{{ post?.library_book?.title }}</a></template>
              <time :datetime="str(date(post?.publish_at, 'c'))">{{ date(post?.publish_at, 'Y.m.d') }}</time>
            </div>
            <h3><a :href="str(post?.get_absolute_url)">{{ post?.title }}</a></h3>
            <template v-if="truth(post?.excerpt)"><p>{{ post?.excerpt }}</p></template>
          </div>
          <a class="entry-arrow" :href="str(post?.get_absolute_url)" :aria-label="(&quot;阅读 &quot; + str(post?.title))">↗</a>
        </article>
        </template></template>
      </div>
      <template v-if="truth(page?.has_other_pages)"><nav class="pagination" aria-label="馆藏文章分页">
        <template v-if="truth(page?.has_previous)"><a :href="(&quot;?page=&quot; + str(page?.previous_page_number) + &quot;#library-articles&quot;)">← 上一页</a></template>
        <span>{{ page?.number }} / {{ page?.paginator?.num_pages }}</span>
        <template v-if="truth(page?.has_next)"><a :href="(&quot;?page=&quot; + str(page?.next_page_number) + &quot;#library-articles&quot;)">下一页 →</a></template>
      </nav></template>
    </template><template v-else>
      <p class="panel empty"><template v-if="truth(book)">这本书的文章发布后会显示在这里。</template><template v-else>馆藏文章发布后会显示在这里。</template></p>
    </template>
  </section>
</div>
</template>
