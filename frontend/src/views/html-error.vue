<template>
<!-- 公开错误页复用站点外壳并提供返回首页的导航。
     BlogErrors 委托 Pages 生成 404 页面模型，浏览器保留原请求地址。 -->
<!-- 由 router/index.js 优先采用错误视图，即使当前地址看起来仍是正常页面。这里展示提示并给出离开错误页的入口。 -->
<div class="wrap inner"><div class="page-title"><h1>{{ title }}</h1><p>{{ error }}</p></div><a class="button primary" href="/">返回首页</a></div>
</template>
