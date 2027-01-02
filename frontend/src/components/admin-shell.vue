<template>
<!-- 统一后台页面结构。全屏写作、弹窗和登录共用纸色外壳，功能页保留各自的标题及表单。
     Pages 选定后台外壳后，vue-model.js 将当前页面注册为活动子组件。 -->
<a href="#content-start" class="skip-to-content-link">跳到主要内容</a>
<div id="container" :data-view="view" :class="{'studio-workspace':has_permission && !popup}">
  <studio-header v-if="!popup"></studio-header>
  <main id="content-start" tabindex="-1">
    <ul v-if="messages.length" class="messagelist" role="status">
      <li v-for="message in messages" :class="message.type">{{ message.text }}</li>
    </ul>
    <div id="content">
      <h1 v-if="display_title && title">{{ title }}</h1>
      <!-- router-view 是页面插槽：访问后台列表或编辑页时，这里分别渲染 admin-list 或 admin-form，外层框架保持相同。 -->
      <router-view></router-view>
    </div>
  </main>
</div>
</template>
