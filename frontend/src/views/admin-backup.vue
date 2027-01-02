<template>
<!-- 内容便携包下载和无写入的备份恢复演练。
     下载与演练分别提交到 Operations。演练结果展示 SiteBackup 校验出的包内容。 -->
<div class="studio-dashboard">
  <section class="studio-hero">
    <div class="studio-hero-copy"><h1>备份与恢复演练</h1><p>导出站点配置、文章 Markdown 和评论，或检查之前保存的备份。</p></div>
    <a class="studio-button" href="/admin/operations/audit/">审计日志</a>
  </section>
  <div class="studio-grid">
    <section class="studio-panel">
      <h2>导出站点内容</h2>
      <p>便携包包含文章、评论、分类、标签、站点配置与导航、友链、独立页面、项目，以及电子书和网盘文件清单。请妥善保管草稿和回收站内容。</p>
      <p>电子书原件、章节、插图和读者进度请用 PostgreSQL 完整备份保存。网盘文件另行备份。</p>
      <form method="post" action="/admin/operations/backup/export/">
        <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
        <button class="studio-button primary" type="submit">下载备份 ZIP</button>
      </form>
      <h3>导出公开静态站</h3>
      <p>将公开文章、独立页和项目目录打包。解压后打开 index.html 即可阅读。</p>
      <form method="post" action="/admin/operations/backup/static/">
        <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
        <button class="studio-button" type="submit">下载静态站 ZIP</button>
      </form>
    </section>
    <section class="studio-panel">
      <h2>校验与演练</h2>
      <p>校验文件清单、完整性、友链字段以及文章评论的关联。演练只读取上传包，建议定期在隔离环境启动完整备份。</p>
      <!-- 上传演练要传文件本身，所以使用 multipart/form-data。它和上面的导出按钮分属不同表单，各自提交到自己的 action。 -->
      <form method="post" action="/admin/operations/backup/verify/" enctype="multipart/form-data">
        <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
        <label for="restore-archive">便携包（ZIP，48 MB 以内）</label>
        <input id="restore-archive" type="file" name="archive" accept=".zip,application/zip" required>
        <button class="studio-button" type="submit">开始演练</button>
      </form>
      <p v-if="backup_error" role="alert">{{ backup_error }}</p>
      <div v-if="backup_result" role="status">
        <strong>备份校验通过</strong>
        <p>{{ backup_result.articles }} 篇文章，{{ backup_result.comments }} 条评论，{{ backup_result.drive }} 个网盘条目。</p>
        <p>导出时间 {{ backup_result.created }}</p>
      </div>
    </section>
  </div>
</div>
</template>
