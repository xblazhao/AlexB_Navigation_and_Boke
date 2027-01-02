<template>
<!-- 生成以及撤销当前文章的短期分享预览。
     分享表单和状态由 EditorialPages 组装，链接打开后的预览交互使用独立脚本。 -->
<div id="content-main">
  <section class="editorial-check" aria-labelledby="share-preview-article">
    <h2 id="share-preview-article">{{ article_title }}</h2>
    <p>链接展示生成时已保存的内容。持有链接的人可在有效期内浏览。</p>
    <!-- 创建预览与下方管理现有链接分成不同表单。同一页有多个提交按钮时，只有所属表单的字段会一起提交。 -->
    <form method="post">
      <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
      <label for="preview-duration">有效期</label>
      <select id="preview-duration" name="duration">
        <option value="900">15 分钟</option>
        <option value="3600" selected>1 小时</option>
        <option value="86400">24 小时</option>
      </select>
      <button type="submit">生成预览链接</button>
    </form>
    <p v-if="feedback" role="alert">{{ feedback }}</p>
    <div v-if="preview_url">
      <p><label for="preview-url">分享地址</label></p>
      <input id="preview-url" type="text" :value="preview_url" size="60" readonly @focus="$event.target.select()">
      <a :href="preview_url" target="_blank" rel="noopener noreferrer">打开预览</a>
    </div>
  </section>
  <section class="editorial-check" aria-labelledby="preview-links-title">
    <h2 id="preview-links-title">有效链接</h2>
    <p v-if="!preview_links.length">当前没有有效链接。</p>
    <ul v-else>
      <li v-for="entry in preview_links" :key="entry.id">
        <form method="post">
          <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
          <span>{{ date(entry.expires_at, 'Y-m-d H:i:s') }} 到期</span>
          <button type="submit" name="revoke" :value="entry.id">撤销</button>
        </form>
      </li>
    </ul>
  </section>
</div>
</template>
