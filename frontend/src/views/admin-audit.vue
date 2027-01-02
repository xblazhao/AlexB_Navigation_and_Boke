<template>
<!-- 站长查看全站增删改记录和安全事件。
     分页与筛选条件由 Operations 组装，新增筛选项时同步处理跳页链接。 -->
<div class="studio-dashboard">
  <section class="studio-hero">
    <div class="studio-hero-copy"><h1>审计日志</h1><p>查看后台变更、登录和账号安全事件。</p></div>
    <a class="studio-button" href="/admin/operations/backup/">备份与恢复演练</a>
  </section>
  <section class="studio-panel">
    <!-- GET 会把筛选条件写到网址的问号后面，复制这个地址就能带上查询条件，不会提交修改操作。 -->
    <form method="get" action="/admin/operations/audit/" class="studio-toolbar">
      <label for="audit-subject">操作对象</label>
      <select id="audit-subject" name="subject">
        <option value="">全部</option>
        <option v-for="(label, key) in subjects" :key="key" :value="key" :selected="key===filter">{{ label }}</option>
      </select>
      <label for="audit-action">操作</label>
      <select id="audit-action" name="action">
        <option value="">全部</option>
        <option v-for="(label, key) in actions" :key="key" :value="key" :selected="key===action_filter">{{ label }}</option>
      </select>
      <button class="studio-button" type="submit">筛选</button>
    </form>
    <p v-if="!events.length">暂无审计记录。</p>
    <div v-else class="table-scroll">
      <table>
        <thead><tr><th scope="col">时间（{{ zone }}）</th><th scope="col">操作者</th><th scope="col">对象</th><th scope="col">操作</th><th scope="col">详情</th></tr></thead>
        <tbody>
          <!-- 一条 event 对应表格中的一行。要新增审计字段，需要让表头与循环中的单元格顺序一致。 -->
          <tr v-for="event in events">
            <td>{{ date(event.occurred_at, 'Y-m-d H:i:s') }}<span class="audit-zone">（{{ zone }}）</span></td>
            <td data-label="操作者">{{ event.actor || '访客' }}</td>
            <td data-label="对象">{{ event.subject }}</td>
            <td data-label="操作">{{ event.action }}</td>
            <td>{{ event.detail }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <nav class="studio-toolbar" aria-label="审计日志分页">
      <a v-if="previous" class="studio-button" :href="previous">上一页</a>
      <span>第 {{ page_number }} 页</span>
      <a v-if="next" class="studio-button" :href="next">下一页</a>
    </nav>
  </section>
</div>
</template>
