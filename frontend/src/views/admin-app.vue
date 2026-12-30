<template>
<!-- 各模型沿用同一组查看和新建权限，页面只提供授权入口。
     模型条目来自 Studio 的后台入口清单，查看和新建地址可分别缺省。 -->
<div class="studio-module-grid" id="content-main" v-for="app in app_list">
  <div class="studio-module" v-for="model in app.models" :key="model.name">
    <a v-if="model.admin_url" :href="model.admin_url">{{ model.name }} <nav-icon name="ArrowRight" :size="17"/></a>
    <strong v-else>{{ model.name }}</strong>
    <a v-if="model.add_url" :href="model.add_url" class="studio-module-add" :aria-label="'新建'+model.name">新建</a>
  </div>
</div>
</template>
