<template>
<!-- 显示文章可比较的历史快照，恢复动作从具体版本打开。
     版本列表由 EditorialPages 组装，显示字段应与 PostEditing 的快照结构配套。 -->
<p><a :href="url('admin:blog_post_change', post?.pk)">← 返回编辑 {{ post?.title }}</a></p>
<ul class="object-list">
<!-- truth 是 vue-model.js 提供的辅助函数。普通 JavaScript 中空数组也算真，这里特意把空数组当成没有记录来显示提示。 -->
<template v-if="truth(versions)"><template v-for="version in (versions)">
  <li class="studio-version">
    <a :href="url('admin:blog_post_version_diff', post?.pk, version?.pk)">
      对比 {{ date(version?.created, 'Y-m-d H:i:s') }} · {{ version?.snapshot?.title }}
    </a>
  </li>
</template></template><template v-else><li>暂无保存记录。</li></template>
</ul>
</template>
