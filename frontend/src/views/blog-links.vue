<template>
<!-- 友链页同时提供本站名片，并沿用首页卡片样式展示站长维护的外链。
     数据来自 CatalogPages 的友链模型，卡片样式与首页相关规则共享。 -->
<div class="wrap inner"><div class="page-title"><h1>{{ title }}</h1></div>
  <section class="panel index-card friend friend-self" aria-labelledby="friend-self-title">
    <div><p class="eyebrow">友链交换</p><h2 id="friend-self-title">本站信息</h2>
      <strong>{{ site_card?.name }}</strong><p v-if="site_card?.description">{{ site_card?.description }}</p>
      <a :href="str(site_card?.url)" rel="noopener">{{ site_card?.url }}</a>
    </div>
    <button class="button" type="button" :data-copy-text="site_card?.copy_text">复制名片</button>
  </section>
  <section class="panel friend-apply" aria-labelledby="friend-apply-title">
    <h2 id="friend-apply-title">申请交换友链</h2>
    <p>请通过页脚公布的社交联系方式联系站长，并附上站点名称、网址与简介。审核通过后会按站点排序展示。</p>
    <!-- site.social 是本站联系方式，links 才是交换友链的网站列表。两处都生成链接，数据来源却不同。 -->
    <nav v-if="truth(site?.social)" aria-label="联系站长"><a v-for="item in site?.social" :href="str(item?.url)" rel="noopener noreferrer">{{ item?.label }} ↗</a></nav>
  </section>
  <h2 class="friend-heading">交换友链</h2>
  <div class="index-grid"><template v-if="truth(links)"><template v-for="link in (links)"><a class="panel index-card friend" :href="str(link?.url)" rel="noopener noreferrer"><strong>{{ link?.name }} ↗</strong><span v-if="link?.description">{{ link?.description }}</span></a></template></template><template v-else><p class="empty panel">暂未添加友链。</p></template></div>
</div>
</template>
