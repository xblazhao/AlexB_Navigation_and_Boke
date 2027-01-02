<template>
<!-- 公开摸鱼页。每个平台独立加载，可按分类或标题搜索，置顶只影响当前浏览器。
     TrendBoards 给出平台入口，moyu.js 为每个平台管理加载、重试和筛选状态。 -->
<div class="moyu-wrap">
  <div class="moyu-head">
    <div class="moyu-title">
      <h1>摸鱼热榜</h1>
      <span>{{ platforms.length }} 个平台 · 每 5 分钟刷新</span>
    </div>
    <div class="moyu-actions">
      <label class="moyu-search">
        <nav-icon name="Search" :size="18"/>
        <!-- 输入值改变后，moyu.js 里的 visibleBoards 重新计算要展示的榜单。这里的搜索和重新获取榜单数据是不同操作。 -->
        <input type="search" placeholder="搜索平台或热点" aria-label="搜索平台或热点" v-model="keywords" maxlength="100">
      </label>
      <button class="moyu-refresh" type="button" @click="refreshBoards(true)" :disabled="busy">
        <nav-icon name="RefreshCw" :size="16"/>{{ busy?'获取中':'刷新' }}
      </button>
    </div>
  </div>
  <nav class="moyu-tabs" aria-label="热榜分类">
    <button type="button" v-for="name in categories" :key="name" :aria-pressed="category===name" @click="category=name">{{ name }}</button>
  </nav>
  <p class="moyu-note" v-if="hint" role="status">{{ hint }}</p>
  <p class="moyu-empty" v-if="!visibleBoards.length" role="status">
    {{ busy?'正在获取各平台榜单…':'当前分类没有匹配的热点。' }}
    <button v-if="!busy" @click="keywords='';category='全部'">查看全部</button>
  </p>
  <!-- 每个榜单有自己的内容和加载状态。一个平台请求失败时，在对应卡片里提示重试，其他卡片仍可阅读。 -->
  <div class="moyu-grid">
    <section class="trend-board" v-for="board in visibleBoards" :key="board.id" :data-board="board.id" :aria-busy="board.loading">
      <header>
        <a :href="board.url" rel="noopener noreferrer" target="_blank" :title="'前往'+board.name">
          <span class="board-mark" aria-hidden="true">{{ marks[board.id]||board.name.slice(0,1) }}</span>
          <h2>{{ board.title }}</h2>
        </a>
        <small :class="{'is-stale':board.stale}">{{ board.loading?'获取中':board.stale?'缓存 · '+updatedLabel(board.updatedAt):board.error?'暂不可用':updatedLabel(board.updatedAt) }}</small>
        <button type="button" :aria-pressed="board.isPinned" :aria-label="(board.isPinned?'取消置顶':'置顶')+board.name"
          :title="board.isPinned?'取消置顶':'置顶到本机榜单首位'" @click="pinBoard(board.id)">
          <nav-icon :name="board.isPinned?'PinOff':'Pin'" :size="17"/>
        </button>
      </header>
      <ol v-if="board.topics.length" class="topic-list" :class="{'topics-expanded':board.showAll}">
        <li v-for="item in board.topics" :key="item.rank" :value="item.rank">
          <a :href="item.url" :title="item.title" target="_blank" rel="noopener noreferrer">
            <span class="topic-rank" :class="{'rank-top':item.rank<=3}">{{ item.rank }}</span>
            <span class="topic-title">{{ item.title }}</span>
            <span class="topic-heat" v-if="item.heat" :title="item.heat">{{ heatLabel(item.heat) }}</span>
          </a>
        </li>
      </ol>
      <div v-else-if="board.loading" class="moyu-loading" aria-label="正在加载榜单">
        <i v-for="index in 8" :key="index"></i>
      </div>
      <div v-else class="board-unavailable">
        <p>暂时取不到{{ board.name }}的榜单</p>
        <button type="button" :disabled="retryDelay(board.retryAt)>0" @click="retryBoard(board.id)">{{ retryDelay(board.retryAt)>0?retryDelay(board.retryAt)+' 秒后重试':'重试' }}</button>
        <a :href="board.url" rel="noopener noreferrer" target="_blank">去原站查看 ↗</a>
      </div>
      <footer v-if="board.items.length">
        <button v-if="board.canExpand" :aria-expanded="board.showAll" @click="expandBoard(board.id)">
          {{ board.showAll?'收起榜单':'展开全部 '+board.items.length+' 条' }}<nav-icon :name="board.showAll?'ChevronUp':'ChevronDown'" :size="15"/>
        </button>
        <a v-else :href="board.url" target="_blank" rel="noopener noreferrer">去{{ board.name }}查看更多 ↗</a>
      </footer>
    </section>
  </div>
  <p class="moyu-sources">数据来自各平台公开榜单与 <a href="https://uapis.cn/" target="_blank" rel="noopener noreferrer">UAPI</a>。热度按各平台口径显示。更新时间优先采用来源时间，未提供时显示本站获取时间。</p>
</div>
</template>
