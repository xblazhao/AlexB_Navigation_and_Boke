<template>
<!-- 选中文章后动态重算相邻节点，移动端同时提供完整文字列表。
     ReadingMap 提供节点和连线，reading.js 管理当前选中节点和搜索状态。 -->
<div class="wrap inner knowledge-map">
  <div class="page-title"><h1>知识图谱与专栏</h1><p>选一篇文章，查看它引用的内容和指向它的文章。</p></div>
  <div v-if="nodes.length" class="map-grid">
    <!-- 输入框更新 term，reading.js 中的 graph 根据数据算出匹配项和邻居。模板不需要在每次输入后手动重画图形。 -->
    <aside><input type="search" v-model="term" placeholder="查找文章" aria-label="查找文章">
      <div class="map-options"><button v-for="item in matches" :key="item.id" @click="center=item" :aria-pressed="center.id===item.id">{{ item.title }}</button>
      <p v-if="!matches.length">未找到匹配的文章。</p></div>
    </aside>
    <section>
      <h2><a :href="center.url">{{ center.title }} ↗</a></h2>
      <!-- SVG 在固定坐标系中画连线和节点。viewBox 描述内部坐标范围，不代表页面一定要占用这么多屏幕像素。 -->
      <svg v-if="spokes.length" viewBox="0 0 800 480" aria-label="文章关联图">
        <line v-for="item in spokes" x1="400" y1="240" :x2="item.x" :y2="item.y" :stroke-dasharray="item.relation==='同分类'?'6 6':null"/>
        <g v-for="item in spokes" :transform="'translate('+item.x+' '+item.y+')'" @click="center=item" tabindex="0" role="button" @keydown.enter="center=item">
          <rect x="-111" y="-33" width="222" height="66"/><text y="-5">{{ truncate(item.title,13) }}</text><text y="18">{{ item.relation }}</text>
        </g>
        <a :href="center.url"><rect x="284" y="211" width="232" height="58"/><text x="400" y="245">{{ truncate(center.title,14) }}</text></a>
      </svg>
      <p v-else>暂无关联。文章中使用 Markdown 链接指向其他文章后会自动建立关系。</p>
      <details v-if="adjacent.length" open><summary>全部关联 · {{ adjacent.length }}</summary>
        <a class="map-row" v-for="item in adjacent" :href="item.url">{{ item.relation }} · {{ item.title }} ↗</a>
      </details>
    </section>
  </div>
  <p v-else>暂无公开文章。</p>
  <section id="columns"><h2><a href="/series/">文章专栏</a></h2><p v-if="!columns.length">暂无已发布的专栏。</p>
    <section v-for="column in columns"><h3><a :href="column.url">{{ column.name }}</a></h3><ol><li v-for="p in column.chapters"><a :href="p.url">{{ p.title }}</a></li></ol></section>
  </section>
</div>
</template>
