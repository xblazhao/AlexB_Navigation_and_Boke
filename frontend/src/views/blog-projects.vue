<template>
<!-- 公开项目可分别展示 GitHub 数据、仓库链接和演示地址，不公开的项目由服务端移除。
     CatalogPages 提供公开项目模型，仓库同步字段来自 Projects。 -->
<div class="wrap inner">
  <div class="page-title"><h1>项目</h1><p>我正在做的和已经发布的项目。</p></div>
  <div class="project-grid">
    <!-- 外层先处理项目数组为空的情况，再逐项生成卡片。仓库和演示入口按各自字段判断，不要求每个项目都具备两者。 -->
    <template v-if="truth(projects)"><template v-for="project in (projects)"><article class="panel project-card" :id="(&quot;project-&quot; + str(project?.pk))">
      <div class="project-head"><span class="repo-mark" aria-hidden="true">⌘</span><template v-if="truth(project?.github?.archived)"><span class="pill">已归档</span></template></div>
      <h2>{{ project?.name }}</h2><template v-if="truth(project?.display_description)"><p>{{ project?.display_description }}</p></template>
      <div class="entry-meta"><template v-if="truth(project?.display_technology)"><span>{{ project?.display_technology }}</span></template><template v-if="truth(project?.synced)"><span>★ {{ project?.github?.stars }}</span><span>{{ project?.github?.forks }} 个分叉</span></template></div>
      <div class="project-actions"><template v-if="truth(project?.repository_url)"><a class="button frosted" :href="str(project?.repository_url)" rel="noopener noreferrer">GitHub 仓库 ↗</a></template><template v-if="truth(project?.demo_url)"><a class="button primary" :href="str(project?.demo_url)" rel="noopener noreferrer">在线演示 ↗</a></template></div>
      <template v-if="truth(project?.synced)"><small class="repo-sync">GitHub 数据同步于 {{ date(project?.synced, 'Y.m.d H:i') }}</small></template>
    </article></template></template><template v-else><p class="empty panel">暂未发布项目。</p></template>
  </div>
</div>
</template>
