<template>
<!-- 公开错误页复用站点外壳并提供返回首页的导航。
     WebConfiguration 同文件中的错误控制器选择错误入口，Pages 负责外壳与响应状态。 -->
<div class="wrap inner"><div class="page-title"><h1>{{ title }}</h1><p>{{ error }}</p></div><a class="button primary" href="/">返回首页</a></div>
</template>
