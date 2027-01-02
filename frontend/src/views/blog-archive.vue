<template>
<!-- 按站点时区的月份导航到历史内容，没有已发布记录时显示空态。
     CatalogPages 生成月份入口及计数，时间分组使用站点配置的时区。 -->
<!-- 同一个 month 有两种用途：date 把年月排成给人看的文字，url 则把年份和月份填进跳转地址。 -->
<div class="wrap inner"><div class="page-title"><h1>{{ title }}</h1><p>按月份浏览已发布的文章和笔记。</p></div><div class="index-grid"><template v-if="truth(months)"><template v-for="month in (months)"><a class="panel index-card" :href="url('month', month?.year, month?.month)"><strong>{{ date(month, 'Y 年 n 月') }}</strong><span>↗</span></a></template></template><template v-else><p class="empty panel">暂无归档。</p></template></div></div>
</template>
