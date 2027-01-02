<template>
<!-- 公开独立页面和关于页面使用通用正文排版。
     CatalogPages 生成通用页面模型，正文使用 Markdown 渲染结果。 -->
<!-- 标题用双花括号按纯文字显示，正文用 v-html 保留段落和链接。v-html 会解析标签，不能直接传入未经处理的用户输入。 -->
<div class="wrap inner"><div class="page-title"><h1>{{ title }}</h1><template v-if="truth(about)"><p>{{ site?.author }}</p></template></div><div class="panel prose page-prose"><span style="display:contents" v-html="html"></span></div></div>
</template>
