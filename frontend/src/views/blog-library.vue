<template>
<!-- 书目可独立存在。只有上传过文件的书目提供阅读入口。 -->
<div class="wrap inner library">
  <header class="panel library-header">
    <a v-if="book" class="library-back" href="/library/">← 图书馆</a>
    <div class="page-title">
      <h1>{{ title }}</h1>
      <template v-if="book">
        <div class="entry-meta library-book-meta">
          <span v-if="book.author">{{ book.author }}</span>
          <span>{{ book.get_reading_status_display }}</span>
          <span v-if="book.format">{{ book.format.toUpperCase() }} · {{ (book.size/1048576).toFixed(2) }} MB</span>
          <span v-if="book.pages">{{ book.pages }} {{ book.format==='pdf'?'页':'节' }}</span>
        </div>
        <p v-if="book.recommendation">{{ book.recommendation }}</p>
        <a v-if="book.format" class="button library-read" :href="book.get_absolute_url+'read/'">
          <nav-icon name="BookOpen" :size="18"/>{{ readingLabel(book) }}
        </a>
      </template>
      <p v-else>馆藏 {{ books.length }} 本 · {{ books.filter(item=>item.format).length }} 本可在线阅读</p>
    </div>
  </header>
  <section v-if="books.length" class="library-section" aria-labelledby="library-books">
    <div class="shelf-tools">
      <h2 id="library-books">书架</h2>
      <label class="shelf-search"><nav-icon name="Search" :size="17"/>
        <!-- 两个筛选控件通过 v-model 修改条件。reader/shelf.js 在浏览器中算出 shelf，下面的书卡随之更新，不用再次请求。 -->
        <input v-model="shelfQuery" type="search" aria-label="搜索书名或作者" placeholder="搜索书名或作者">
      </label>
      <select v-if="formats.length>1" v-model="shelfFormat" aria-label="电子书格式">
        <option value="">全部格式</option>
        <option v-for="key in formats" :key="key" :value="key">{{ key==='none'?'仅书目':key.toUpperCase() }}</option>
      </select>
    </div>
    <div class="library-shelf" v-if="shelf.length">
      <article v-for="item in shelf" :key="item.id" class="library-card">
        <div class="entry-meta">
          <span class="book-format">{{ item.format?.toUpperCase() || '仅书目' }}</span>
          <span>{{ item.get_reading_status_display }}</span>
        </div>
        <h3><a :href="item.get_absolute_url">{{ item.title }}</a></h3>
        <p v-if="item.author">{{ item.author }}</p>
        <p v-if="item.recommendation" class="book-excerpt">{{ truncate(item.recommendation, 85) }}</p>
        <div class="shelf-actions">
          <a v-if="item.format" :href="item.get_absolute_url+'read/'" :aria-label="readingLabel(item)+'《'+item.title+'》'">
            <nav-icon name="BookOpen" :size="17"/>{{ readingLabel(item) }}
          </a>
          <a :href="item.get_absolute_url">{{ item.article_count ? item.article_count+' 篇馆藏文章' : '书目详情' }} →</a>
        </div>
      </article>
    </div>
    <p v-else class="empty" role="status">没有找到匹配的书。<button class="text-button" @click="shelfQuery='';shelfFormat=''">清除筛选</button></p>
  </section>
  <!-- 这里开始显示馆藏文章，使用分页对象 page。它与上面的书架 shelf 不是同一份列表。 -->
  <section v-if="page.object_list.length || (!book && !books.length) || (book && !book.format)" class="library-section" aria-labelledby="library-articles">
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
      <p class="panel empty"><template v-if="truth(book)">这本书的文章发布后会显示在这里。</template><template v-else>还没有可阅读的书或馆藏文章。</template></p>
    </template>
  </section>
</div>
</template>
