<template>
<!-- 按时间列出对象在后台发生的操作，首次录入或无记录时显示说明。
     历史字段由 StudioModels 提供，文章版本快照使用独立的版本页面。 -->
<div id="content-main">
  <p><a :href="record_url">← 返回 {{ record_name }}</a></p>
  <div class="module">
  <table id="change-history" v-if="history.length">
    <thead><tr><th>日期/时间</th><th>用户</th><th>动作</th></tr></thead>
    <tbody><tr v-for="row in history"><th>{{ date(row.action_time,'Y-m-d H:i:s') }}</th>
      <td>{{ row.username }}</td><td>{{ row.change_message }}</td></tr></tbody>
  </table>
  <p v-else>暂无操作记录。</p>
</div></div>
</template>
