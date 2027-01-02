<template>
<!-- 正文页包含目录、前后篇、收藏续读及评论。预览模式隐藏公开交互入口。
     ReaderPages 组装正文模型。阅读设置、收藏和评论交互依赖模板内的 data 属性。 -->
<div class="wrap inner post-wrap">
  <p v-if="preview" class="preview-banner panel">{{ request.path.startsWith('/admin/') ? '私密预览 · 只有后台账号可以访问。' : '限时预览 · 当前显示的是作者分享时的版本。' }}</p>
  <header class="post-header">
    <template v-if="post?.kind === 'library'">
      <a class="library-back" :href="url('library')">← 图书馆</a>
      <template v-if="truth(post?.library_book)"><a class="library-back" :href="str(post?.library_book?.get_absolute_url)">{{ post?.library_book?.title }} ↗</a></template>
    </template>
    <div class="entry-meta">
      <span>{{ post.get_kind_display }}</span>
      <template v-if="post.category">
        <nav-icon name="ChevronRight" :size="14"/>
        <a :href="url('category',post.category.slug)">{{ post.category.name }}</a>
      </template>
    </div>
    <h1>{{ post.title }}</h1>
    <p v-if="post.excerpt">{{ post.excerpt }}</p>
    <div class="post-meta">
      <time v-if="post.publish_at" :datetime="date(post.publish_at,'c')" title="发布日期">{{ date(post.publish_at,'Y.m.d') }}</time>
      <span v-if="post.updated && date(post.updated,'Y.m.d')!==date(post.publish_at,'Y.m.d')">更新 <time :datetime="date(post.updated,'c')">{{ date(post.updated,'Y.m.d') }}</time></span>
      <span>{{ minutes }} 分钟阅读</span>
      <button type="button" class="text-button" :aria-expanded="readerOpen" @click="readerOpen=!readerOpen">
        <nav-icon name="Type" :size="16"/>阅读设置
      </button>
    </div>
    <template v-if="truth(post?.tags?.all)"><div class="tags"><template v-if="truth(post?.tags?.all)"><template v-for="tag in (post?.tags?.all)"><a :href="url('tag', tag?.slug)"># {{ tag?.name }}</a></template></template></div></template>
  </header>
  <!-- readerOpen 控制设置面板是否存在。调节字号会改动 readingStyle，reading.js 再把数值写成正文使用的 CSS 变量。 -->
  <section v-if="readerOpen" class="reader-settings panel">
    <label>字号 {{ readingStyle.font }} px<input type="range" min="14" max="30" v-model.number="readingStyle.font"></label>
    <label>行距 {{ readingStyle.line }}<input type="range" min="1.4" max="2.6" step="0.02" v-model.number="readingStyle.line"></label>
    <label>正文宽度 {{ readingStyle.width }} px<input type="range" min="480" max="1100" step="20" v-model.number="readingStyle.width"></label>
    <label>背景<select v-model="readingStyle.background"><option v-for="option in ['默认','纸张','护眼','夜读']">{{ option }}</option></select></label>
    <button class="text-button" @click="resetReader">恢复默认</button>
  </section>
  <template v-if="!truth(preview)">
    <details class="reader-series panel" v-for="column in columns"><summary>专栏 · {{ column.name }}</summary>
      <p><a :href="column.url">查看专栏</a></p>
      <ol><li v-for="chapter in column.chapters"><a :href="chapter.url" :aria-current="chapter.id===post.id?'page':null">{{ chapter.title }}</a></li></ol>
    </details>
  </template>
  <!-- 冒号绑定的 class 根据目录和阅读状态改变布局。检查正文宽度时，可以在浏览器元素面板查看实际生效的类名。 -->
  <div class="reading-grid" :class="{'no-toc':!truth(headings), 'wide-reading':readingStyle.width>760}">
    <template v-if="truth(headings)"><aside class="toc"><details open><summary>文章目录</summary><nav aria-label="文章目录"><template v-if="truth(headings)"><template v-for="[id, label, level] in (headings)"><a :class="(&quot;toc-&quot; + str(level))" :href="(&quot;#&quot; + str(id))">{{ label }}</a></template></template></nav></details></aside></template>
    <div class="reader-actions" v-if="!preview">
      <button class="text-button" type="button" data-reading-favorite hidden><nav-icon name="Bookmark"/><span>收藏文章</span></button>
      <button class="text-button" type="button" data-reading-later hidden aria-pressed="false"><nav-icon name="Clock3"/><span>稍后读</span></button>
      <button class="text-button" type="button" data-share-article :data-share-title="post.title"><nav-icon name="ArrowUpRight"/><span>分享文章</span></button>
      <button class="text-button" type="button" data-copy-link><nav-icon name="Link"/><span>复制链接</span></button>
      <notebook-sync-button v-if="has_permission" :post-id="post.id || post.pk" :compact="true"></notebook-sync-button>
      <a class="text-button" :href="post.get_absolute_url + 'share-card.png'" download="文章分享卡.png"><nav-icon name="CloudDownload"/><span>下载分享图</span></a>
      <button class="text-button" type="button" :data-save-offline="post.slug" hidden><nav-icon name="BookOpen"/>保存离线</button>
      <span data-save-offline-status role="status"></span>
      <button class="text-button" type="button" data-reading-resume hidden>回到上次位置</button>
      <span class="sr" data-reading-controls :data-reading-id="str(post.pk)" :data-reading-title="post.title"
        :data-reading-path="post.get_absolute_url" role="status"></span>
    </div>
    <!-- 正文是预先渲染的 HTML，不是 Vue 模板。代码块复制等交互需要在正文插入后由 interactions/site.js 绑定。 -->
    <article class="prose reading-body" v-html="html"></article>
  </div>
  <template v-if="!truth(preview)">
    <nav v-for="column in columns" :key="column.slug" class="post-nav series-neighbors" :aria-label="column.name+'的相邻章节'">
      <a v-if="column.previous" class="panel index-card" :href="column.previous.url"><span>← 上一章 · {{ column.name }}</span><strong>{{ column.previous.title }}</strong></a>
      <a v-if="column.next" class="panel index-card" :href="column.next.url"><span>下一章 · {{ column.name }} →</span><strong>{{ column.next.title }}</strong></a>
    </nav>
    <section class="reader-links">
      <a :href="'/map/?id='+post.id">查看知识图谱 ↗</a>
      <div v-if="outbound.length"><strong>本文引用</strong><a v-for="p in outbound" :href="p.url">{{ p.title }}</a></div>
      <div v-if="inbound.length"><strong>引用本文</strong><a v-for="p in inbound" :href="p.url">{{ p.title }}</a></div>
    </section>
    <nav class="post-nav" aria-label="相邻文章"><template v-if="truth(previous)"><a class="panel index-card" :href="str(previous?.get_absolute_url)"><span>← 上一篇</span><strong>{{ previous?.title }}</strong></a></template><template v-if="truth(next)"><a class="panel index-card" :href="str(next?.get_absolute_url)"><span>下一篇 →</span><strong>{{ next?.title }}</strong></a></template></nav>
    <template v-if="truth(related)"><section class="related"><h2>相关阅读</h2><template v-if="truth(related)"><template v-for="item in (related)"><a class="tag-link" :href="str(item?.get_absolute_url)">{{ item?.title }} ↗</a></template></template></section></template>
    <section id="comments" class="comment-section panel" aria-labelledby="comments-title">
      <h2 id="comments-title">评论</h2>
      <template v-if="truth(threads)">
        <div v-for="[comment, replies] in threads" class="comment" :id="'comment-' + str(comment.pk)">
          <p v-if="comment.withdrawn" class="comment-placeholder">这条评论已删除。</p>
          <template v-else>
            <div class="comment-meta"><strong>{{ comment.name }}</strong><time :datetime="date(comment.created, 'c')">{{ date(comment.created, 'Y.m.d') }}</time></div>
            <p>{{ comment.body }}</p>
            <div class="comment-actions" v-if="!public_comments_readonly">
              <button v-if="truth(post?.allow_comments)" type="button" class="text-button" :data-reply="str(comment.pk)" :data-name="comment.name">回复</button>
              <form v-if="comment.mine" method="post" :action="str(post?.get_absolute_url) + '#comments'">
                <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
                <button class="text-button" type="submit" name="withdraw" :value="comment.pk">删除我的评论</button>
              </form>
            </div>
          </template>
          <div v-for="reply in replies" class="comment reply" :id="'comment-' + str(reply.pk)">
            <p v-if="reply.withdrawn" class="comment-placeholder">这条回复已删除。</p>
            <template v-else>
              <div class="comment-meta"><strong>{{ reply.name }}</strong><time :datetime="date(reply.created, 'c')">{{ date(reply.created, 'Y.m.d') }}</time></div>
              <p>{{ reply.body }}</p>
              <form v-if="reply.mine && !public_comments_readonly" method="post" :action="str(post?.get_absolute_url) + '#comments'">
                <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
                <button class="text-button" type="submit" name="withdraw" :value="reply.pk">删除我的回复</button>
              </form>
            </template>
          </div>
        </div>
      </template>
      <p v-else>暂无评论。</p>
      <details v-if="own_hidden_comments && own_hidden_comments.length" class="comment-private">
        <summary>我未公开的评论</summary>
        <div v-for="comment in own_hidden_comments" :key="comment.id" class="comment">
          <p>{{ comment.body }}</p>
          <!-- #comments 是提交后浏览器要滚动到的位置，不属于服务器路径。回复哪条评论则由表单字段传递。 -->
          <form method="post" :action="str(post?.get_absolute_url) + '#comments'">
            <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
            <button class="text-button" type="submit" name="withdraw" :value="comment.id">删除我的评论</button>
          </form>
        </div>
      </details>
      <template v-if="request?.GET?.comment === 'received'"><p class="sent" role="status">评论已提交，审核通过后会显示。</p></template>
      <p v-if="request?.GET?.comment === 'withdrawn'" class="sent" role="status">评论已删除。</p>
      <p v-if="truth(post?.allow_comments) && public_comments_readonly" role="status">当前为公网转发入口，这里可以阅读已审核评论。请通过本机或局域网地址发表评论。</p>
      <template v-else-if="truth(post?.allow_comments)"><form method="post" :action="(str(post?.get_absolute_url) + &quot;#comments&quot;)" class="comment-form" id="comment-form">
        <input type="hidden" name="csrfmiddlewaretoken" :value="csrf"><span style="display:contents" v-html="form?.parent?.widget"></span><div class="sr" aria-hidden="true"><span style="display:contents" v-html="form?.website?.label_tag"></span><span style="display:contents" v-html="form?.website?.widget"></span></div>
        <span style="display:contents" v-html="form?.non_field_errors"></span><span style="display:contents" v-html="form?.parent?.errors"></span><p class="reply-target" hidden><span></span> <button class="text-button" type="button" data-cancel-reply>取消回复</button></p>
        <p v-if="comment_account_name" class="comment-account">使用 <strong>{{ comment_account_name }}</strong> 发表评论。</p>
        <div v-else class="comment-fields"><div><span style="display:contents" v-html="form?.name?.label_tag"></span><span style="display:contents" v-html="form?.name?.widget"></span><span style="display:contents" v-html="form?.name?.errors"></span></div><div><span style="display:contents" v-html="form?.email?.label_tag"></span><span style="display:contents" v-html="form?.email?.widget"></span><span style="display:contents" v-html="form?.email?.errors"></span></div></div>
        <div><span style="display:contents" v-html="form?.body?.label_tag"></span><span style="display:contents" v-html="form?.body?.widget"></span><span style="display:contents" v-html="form?.body?.errors"></span></div><button class="button primary" type="submit">提交评论</button>
      </form></template><template v-else><p>这篇{{ post?.get_kind_display }}已关闭新评论。</p></template>
    </section>
  </template>
</div>
</template>
