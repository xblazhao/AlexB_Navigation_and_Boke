<template>
<!-- 分类或标签页展示每项的内容数及可继续浏览的入口。
     CatalogPages 生成分类或标签的入口及数量，链接沿用各自的路径标识。 -->
<!-- 两种页面共用这段循环。kind 选定分类或标签的地址格式，slug 放进网址，name 才是读者看到的文字。 -->
<div class="wrap inner"><div class="page-title"><h1>{{ title }}</h1></div><div class="index-grid"><template v-if="truth(items)"><template v-for="item in (items)"><a class="panel index-card" :href="url(kind, item?.slug)"><strong>{{ item?.name }}</strong><span>{{ item?.entries }} 篇 ↗</span></a></template></template><template v-else><p class="empty panel">暂无{{ title }}。</p></template></div></div>
</template>
