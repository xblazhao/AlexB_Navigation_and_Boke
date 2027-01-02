<template>
<!-- 后台工作台按权限显示草稿、发布、审核和浏览趋势，并为站长展示外部数据源与运行状态。
     卡片数据和入口地址来自 Studio，访问趋势由 Analytics 汇总。 -->
<div class="studio-dashboard">
  <section class="studio-landscape" aria-labelledby="studio-title">
    <h1 id="studio-title">写作工作台</h1>
    <nav v-if="perms.blog.add_post" class="writing-actions" aria-label="写作快捷操作">
      <a class="studio-button primary" :href="url('admin:blog_post_add')"><nav-icon name="PencilLine"/>新建文章</a>
      <a class="studio-button" :href="url('admin:blog_post_add')+'?kind=note'"><nav-icon name="NotebookPen"/>新建笔记</a>
      <details data-menu>
        <summary class="studio-button">更多创作<nav-icon name="ChevronDown" :size="16"/></summary>
        <div class="studio-popover">
          <a :href="url('admin:editor_import')"><nav-icon name="FileUp"/>导入文章</a>
          <a v-if="perms.blog.add_librarybook" :href="url('admin:library_upload')"><nav-icon name="LibraryBig"/>上传电子书</a>
          <a href="/admin/editor/library-article/"><nav-icon name="BookOpen"/>导入馆藏文章</a>
        </div>
      </details>
    </nav>
    <a v-else-if="perms.blog.add_librarybook" class="studio-button primary" :href="url('admin:library_upload')">
      <nav-icon name="LibraryBig"/>上传电子书
    </a>
  </section>

  <template v-if="truth(post_counts) || moderation !== null"><section class="studio-metrics" aria-label="发布与审核状态">
    <template v-if="truth(post_counts)">
      <a :href="(url('admin:blog_post_changelist') + &quot;?publication=draft&quot;)"><span><nav-icon name="FileText"/>草稿</span><strong>{{ post_counts?.drafts }}</strong></a>
      <a :href="(url('admin:blog_post_changelist') + &quot;?publication=live&quot;)"><span><nav-icon name="Send"/>已发布</span><strong>{{ post_counts?.published }}</strong></a>
      <a :href="(url('admin:blog_post_changelist') + &quot;?publication=queued&quot;)"><span><nav-icon name="CalendarClock"/>定时发布</span><strong>{{ post_counts?.scheduled }}</strong></a>
      <a :href="(url('admin:blog_post_changelist') + &quot;?publication=trash&quot;)"><span><nav-icon name="Archive"/>回收站</span><strong>{{ post_counts?.trash }}</strong></a>
    </template>
    <template v-if="moderation !== null"><a :href="url('admin:blog_comment_changelist') + '?status__exact=pending'" :class="{'needs-review':moderation>0}"><span><nav-icon name="MessagesSquare"/>待审核评论</span><strong>{{ moderation }}</strong></a></template>
  </section></template>

  <div class="studio-grid dashboard-columns">
    <template v-if="truth(post_counts)">
    <!-- 标题和列表使用同一个判断：有草稿时优先显示草稿，否则展示最近更新。改文案时两处条件要对应。 -->
    <section class="studio-panel">
      <div class="studio-section-head">
        <h2>{{ recent_drafts.length ? '最近草稿' : '最近更新' }}</h2>
        <a :href="url('admin:blog_post_changelist') + (recent_drafts.length ? '?publication=draft' : '')">
          {{ recent_drafts.length ? '全部草稿' : '全部内容' }} <nav-icon name="ArrowRight" :size="16"/>
        </a>
      </div>
      <ul class="studio-rows">
        <li v-for="post in (recent_drafts.length ? recent_drafts : recent_articles)" :key="post.pk">
          <a class="studio-post-row" :href="url('admin:blog_post_change', post.pk)">
            <time :datetime="date(post.updated,'c')">{{ date(post.updated,'m.d') }}</time>
            <strong>{{ post.title }}</strong><small>{{ post.get_kind_display }}</small>
            <nav-icon name="ChevronRight" :size="16"/>
          </a>
        </li>
        <li v-if="!recent_drafts.length && !recent_articles.length" class="studio-empty">暂无文章或草稿。</li>
      </ul>
    </section>
    <section class="studio-panel studio-schedule">
      <div class="studio-section-head"><h2>发布安排</h2><a :href="(url('admin:blog_post_changelist') + &quot;?publication=queued&quot;)">全部定时内容 <nav-icon name="ArrowRight" :size="16"/></a></div>
      <ul class="studio-rows">
        <template v-if="truth(scheduled_posts)"><template v-for="post in (scheduled_posts)"><li><a :href="url('admin:blog_post_change', post?.pk)"><strong>{{ post?.title }}</strong><small><time :datetime="str(date(post?.publish_at, 'c'))">{{ date(post?.publish_at, 'Y-m-d H:i') }}</time> 发布</small></a></li></template></template><template v-else><li class="studio-empty">暂无定时发布的文章。</li></template>
      </ul>
    </section>
    </template>
    <template v-if="moderation !== null"><section class="studio-panel">
      <div class="studio-section-head"><h2>评论审核</h2><a :href="(url('admin:blog_comment_changelist') + &quot;?status__exact=pending&quot;)">审核队列 <nav-icon name="ArrowRight" :size="16"/></a></div>
      <ul class="studio-rows">
        <template v-if="truth(pending_comments)"><template v-for="comment in (pending_comments)"><li><a :href="url('admin:blog_comment_change', comment?.pk)"><strong>{{ comment?.name }} · {{ comment?.post }}</strong><small>{{ truncate(comment?.body, 90) }}</small></a></li></template></template><template v-else><li class="studio-empty">暂无待审核评论。</li></template>
      </ul>
    </section></template>

    <template v-if="truth(post_counts)"><section class="studio-panel studio-analytics">
      <div class="studio-section-head"><h2>近 14 天浏览趋势</h2><template v-if="!truth(analytics_state)"><span>累计 {{ views_total }} 次</span></template></div>
      <template v-if="truth(analytics_state)"><p>{{ analytics_state }}</p></template><template v-else>
        <!-- 图表给出每日整体趋势，下方列表再按标题展示热门内容。这里的 role 和 aria-label 给读屏工具提供图表说明。 -->
        <div class="studio-chart" role="img" aria-label="近 14 天每日文章浏览量"><template v-if="truth(trend)"><template v-for="[day, count, percent] in (trend)"><div :title="(str(date(day, 'Y-m-d')) + &quot; · &quot; + str(count) + &quot; 次&quot;)"><b>{{ count }}</b><span :style="(&quot;--height:&quot; + str(percent) + &quot;%&quot;)"></span><small>{{ date(day, 'm/d') }}</small></div></template></template></div>
        <details v-if="truth(popular)">
          <summary>浏览最多的文章</summary>
          <ol><li v-for="[title, count, href] in popular" :key="href">
            <a :href="href">{{ title }}</a> · {{ count }} 次
          </li></ol>
        </details>
      </template>
    </section></template>

    <template v-if="truth(operations)">
      <!-- 数据源和运行信息是独立面板。如果页面上整个区块都没出现，先看外层权限条件，再检查接口数据。 -->
      <section class="studio-panel" aria-labelledby="studio-sources-title">
        <div class="studio-section-head"><h2 id="studio-sources-title">外部数据源</h2></div>
        <dl class="studio-status">
          <div><dt>摸鱼热榜</dt><dd>{{ operations.trends }}</dd></div>
          <div><dt>追剧周历</dt><dd>{{ operations.watch.state }}
            <template v-if="operations.watch.time"> · {{ date(operations.watch.time, 'Y-m-d H:i') }}</template>
          </dd></div>
          <div><dt><a href="/admin/blog/project/">GitHub 项目</a></dt><dd>
            <template v-if="operations.github">最近同步成功 · {{ date(operations.github, 'Y-m-d H:i') }}</template>
            <template v-else>未检测</template>
          </dd></div>
        </dl>
      </section>
      <section class="studio-panel" aria-labelledby="studio-runtime-title">
        <div class="studio-section-head"><h2 id="studio-runtime-title">运行与备份</h2></div>
        <dl class="studio-status">
          <div><dt>Node.js</dt><dd>{{ operations.node }}</dd></div>
          <div><dt>业务数据库</dt><dd>{{ operations.database }}</dd></div>
          <div><dt>MongoDB</dt><dd>{{ operations.mongo }}</dd></div>
          <div><dt><a href="/admin/operations/backup/">最近导出</a></dt><dd>
            <template v-if="operations.backup">{{ date(operations.backup, 'Y-m-d H:i') }}</template>
            <template v-else>暂无导出记录</template>
          </dd></div>
        </dl>
      </section>
    </template>
  </div>

  <template v-if="truth(app_list)"><section class="studio-panel studio-modules" aria-labelledby="modules-title">
    <div class="studio-section-head"><h2 id="modules-title">{{ app_list[0]?.label || '快捷新增' }}</h2></div>
    <div class="studio-module-grid">
      <template v-if="truth(app_list)"><template v-for="app in (app_list)"><template v-if="truth(app?.models)"><template v-for="model in (app?.models)">
        <div class="studio-module">
          <template v-if="truth(model?.admin_url)"><a :href="str(model?.admin_url)">{{ model?.name }} <span aria-hidden="true">↗</span></a></template><template v-else><strong>{{ model?.name }}</strong></template>
          <template v-if="truth(model?.add_url)"><a class="studio-module-add" :href="str(model?.add_url)" :aria-label="(&quot;新建&quot; + str(model?.name))">新建</a></template>
        </div>
      </template></template></template></template>
    </div>
  </section></template>
</div>
</template>
