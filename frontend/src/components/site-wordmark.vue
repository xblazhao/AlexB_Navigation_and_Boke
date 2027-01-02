<template>
<!-- 两套页面外壳共用默认字标和自定义站名。
     Pages 提供两套外壳共享的站点模型，修改标识时同时检查前台导航与后台登录。 -->
<!-- :href 表示动态计算链接。studio 为真时字标指向管理首页，否则指向公开首页，两处无需各写一份组件。 -->
<a class="wordmark" :href="studio ? url('admin:index') : url('home')" :aria-label="studio ? site.name + ' 写作后台' : site.name">
  <span v-if="site.name==='AlexB导航'||site.name==='AlexB 导航'" class="ink-signature">AlexB</span>
  <span v-else class="site-name">{{ site.name }}</span>
  <span v-if="studio || site.name==='AlexB导航'||site.name==='AlexB 导航'" class="ink-seal">{{ studio ? '后台' : '导航' }}</span>
</a>
</template>
