<template>
<!-- 展示本周追剧排期和开放短片，支持站内播放、来源站跳转与本机片单。
     初始数据来自 WatchCatalog，页面交互由 kanju.js 处理。 -->
<div class="screen-room">
  <header class="cinema-mast">
    <div class="watch-head">
      <h1>看剧<span class="watch-seal" aria-hidden="true"><nav-icon name="Clapperboard" :size="16"/></span></h1>
    </div>
    <!-- .prevent 让搜索留在当前页。筛选结果取自 kanju.js 的计算属性，页面只遍历最后得到的 items。 -->
    <form class="watch-search" role="search" @submit.prevent="search">
      <nav-icon name="Search" :size="20"/>
      <input type="search" maxlength="80" v-model="query" @input="search" aria-label="搜索片名、类型或年份"
        :placeholder="view==='发现'?'搜索片名、类型或年份':'搜索'+view+'中的片名'">
      <button type="submit">搜片</button>
    </form>
    <nav class="watch-tabs" aria-label="看剧分区">
      <button v-for="tab in views" :key="tab" :aria-pressed="view===tab" @click="selectView(tab)">{{ tab }}</button>
    </nav>
  </header>
  <div class="watch-content">
    <section v-if="view==='发现'&&!searching" class="watch-calendar" aria-labelledby="calendar-label">
      <div class="watch-section-head">
        <h2 id="calendar-label"><nav-icon name="CalendarDays" :size="23"/>本周追剧</h2>
        <span class="watch-range">{{ weekRange }}</span>
        <a href="https://kanju1.com/updates" target="_blank" rel="noopener noreferrer">完整日历 <nav-icon name="ArrowUpRight" :size="16"/></a>
      </div>
      <p v-if="calendarStale" class="source-message">来源更新延迟，当前显示上次获取的日历。</p>
      <div class="week-list" v-if="week.length" aria-label="选择日期">
        <button v-for="(entry,index) in week" :key="entry.date" @click="selectDay(index)" :aria-pressed="index===dayIndex"
            :aria-current="today===entry.date?'date':null"
            :aria-label="monthDay(entry.date)+'，'+total(entry)+' 部'">
          <span>{{ today===entry.date?'今天':weekdays[entry.weekday-1] }}</span>
          <strong>{{ Number(entry.date.slice(-2)) }}<i>日</i></strong>
          <small>{{ total(entry) }} 部</small>
        </button>
      </div>
      <div class="week-list week-skeleton" v-else-if="calendarLoading" role="status" aria-label="正在读取追剧日历"><i v-for="n in 7" :key="n"></i></div>
      <div v-if="day" class="day-groups">
        <div v-for="group in day.groups" :key="group.kind" class="day-group">
          <button class="group-title" :aria-expanded="expanded===group.kind" :disabled="group.total===0" @click="selectGroup(group)">
            <strong>{{ kinds[group.kind] }}</strong><small>{{ group.total }} 部</small>
            <nav-icon :name="expanded===group.kind?'ChevronUp':'ChevronDown'" :size="16"/>
          </button>
          <div class="watch-minis">
            <a v-for="show in group.shows.slice(0,2)" :key="show.url" :href="show.url" target="_blank" rel="noopener noreferrer"
                @click="openItem(show)" :title="show.title+' · '+show.status">
              <div class="mini-cover"><img v-if="show.cover&&!photos[show.cover]" :src="show.cover" alt="" referrerpolicy="no-referrer"
                @error="photos[show.cover]=true"><nav-icon v-else name="Clapperboard" :size="20"/></div>
              <div><b>{{ show.title }}</b><small>{{ show.status || '查看详情' }}</small></div>
            </a>
            <small v-if="!group.shows.length">当日暂无收录</small>
          </div>
        </div>
      </div>
      <div v-if="activeGroup" class="day-detail">
        <div class="watch-section-head"><h3>{{ monthDay(day.date) }} · {{ kinds[activeGroup.kind] }}</h3>
          <button @click="expanded=''" aria-label="收起当日片目"><nav-icon name="X"/></button>
        </div>
        <p class="source-message" v-if="fetching[activeKey]">正在读取更多片目…</p>
        <p class="source-message" v-else-if="failed[activeKey]">暂时只能显示预览，可在完整日历中查看其余作品。</p>
        <div class="episode-grid">
          <a v-for="show in activeGroup.shows" :key="show.url" :href="show.url" target="_blank" rel="noopener noreferrer" @click="openItem(show)">
            <span>{{ show.title }}</span><small>{{ show.status }}</small>
          </a>
        </div>
        <a class="more-calendar" v-if="activeGroup.total>activeGroup.shows.length" href="https://kanju1.com/updates"
            target="_blank" rel="noopener noreferrer">到原站查看完整日历 ↗</a>
      </div>
    </section>
    <section aria-labelledby="movie-shelf">
      <div class="watch-section-head shelf-title">
        <h2 id="movie-shelf">{{ sectionTitle }}</h2>
        <small v-if="searching || view!=='发现'">{{ filtered.length }} 部</small>
        <a v-if="view==='短剧'" class="short-extra" href="https://kanju1.com/short-drama" target="_blank" rel="noopener noreferrer">看剧AI 短剧 ↗</a>
        <button v-if="view==='历史'&&visits.length" class="clear-watch" @click="clearHistory"><nav-icon name="Trash2" :size="16"/>清空记录</button>
        <div v-if="limit>1" class="shelf-pager">
          <button aria-label="上一组" @click="page--" :disabled="page===1"><nav-icon name="ChevronLeft" :size="18"/></button>
          <small>{{ page }} / {{ limit }}</small>
          <button aria-label="下一组" @click="page++" :disabled="page===limit"><nav-icon name="ChevronRight" :size="18"/></button>
        </div>
      </div>
      <div class="watch-filters" v-if="view!=='短剧'&&(view!=='发现'||!calendarError)">
        <button @click="chooseKind('')" :aria-pressed="filter===''">全部</button>
        <template v-for="(name,kind) in kinds" :key="kind">
          <button v-if="kind!=='short'||view!=='发现'||searching" :aria-pressed="filter===kind" @click="chooseKind(kind)">{{ name }}</button>
        </template>
      </div>
      <p class="source-message" v-if="view==='历史' || view==='片单'">
        {{ view==='历史'?'记录本机最近打开的作品，实际播放进度由原站保存。':'片单保存在此浏览器，点击书签可移除作品。' }}
      </p>
      <p class="watch-alert" role="status" v-if="calendarError&&view==='发现'">
        看剧AI 日历暂不可用，已切换至 GitHub 开放短片。
        <button @click="loadWeek">重新加载日历</button> <a href="https://kanju1.com/" target="_blank" rel="noopener noreferrer">前往看剧AI ↗</a>
      </p>
      <p class="watch-alert" role="status" v-if="shortsError&&(view==='短剧'||(view==='发现'&&searching))">
        GitHub 短片目录暂不可用。<button @click="loadShorts">重新加载</button>
      </p>
      <div class="film-shelf" v-if="items.length">
        <!-- show 是本轮的影片，:key 用网址标识它。列表重新排序时，同一部影片不必依赖旧的数组下标。 -->
        <article v-for="show in items" class="film" :key="show.url">
          <a :href="show.url" :title="show.title+(show.playback?' · 播放':' · 打开原站观看')" target="_blank" rel="noopener noreferrer" @click="openItem(show,$event)">
            <div class="film-image">
              <img :src="show.cover" v-if="show.cover&&!photos[show.cover]" loading="lazy" referrerpolicy="no-referrer" alt="" @error="photos[show.cover]=true">
              <span v-else class="poster-alt">{{ show.title }}</span>
              <span class="play-hint"><nav-icon name="Play" :size="21"/>观看</span>
              <span class="episode-tag" v-if="show.status">{{ show.status }}</span>
            </div>
            <h3>{{ show.title }}</h3>
            <small>{{ kinds[show.kind] }}{{ show.year?' · '+show.year:'' }}{{ view==='历史'&&show.opened?' · '+timeText(show.opened):'' }}</small>
          </a>
          <button type="button" class="save-film" :aria-pressed="watchUrls.has(show.url)" @click="bookmark(show)"
            :aria-label="(watchUrls.has(show.url)?'移出片单 · ':'加入片单 · ')+show.title"
            :title="watchUrls.has(show.url)?'移出片单':'加入片单'">
            <nav-icon :name="watchUrls.has(show.url)?'BookmarkCheck':'BookmarkPlus'" :size="19"/>
          </button>
        </article>
      </div>
      <div class="film-shelf loading-posters" v-else-if="loading" role="status" aria-label="正在加载片目">
        <i v-for="i in 6" :key="i"></i>
      </div>
      <div class="blank-shelf" v-else-if="!(view==='发现'&&calendarError)&&!(view==='短剧'&&shortsError)">
        <p>{{ searching || filter?'没有匹配的作品。':view==='历史'?'还没有打开过影片。':view==='片单'?'点击海报右上方的书签，把想看的作品放在这里。':'暂无片目。' }}</p>
        <button @click="selectView('发现')">浏览本周热播</button>
      </div>
      <a class="search-elsewhere" v-if="searching && view==='发现'" href="https://kanju1.com/"
        target="_blank" rel="noopener noreferrer">到看剧AI继续找片 ↗</a>
    </section>
    <p class="watch-source">本周追剧与热播片目来自 <a href="https://kanju1.com/" target="_blank" rel="noopener noreferrer">看剧AI</a> 公开日历，按北京时间展示。备用短片来自 <a href="https://github.com/andreasbotsikas/DemoVideos" target="_blank" rel="noopener noreferrer">GitHub 的 DemoVideos</a> 和 <a href="https://github.com/stupwark995/public-hls-m3u8-test-streams" target="_blank" rel="noopener noreferrer">公开 HLS 清单</a>。</p>
  </div>
  <div v-if="notice" role="status" class="watch-notice">{{ notice }}</div>
  <!-- ref 让脚本能调用原生对话框的 showModal。具体播放逻辑从 kanju.js 对 videoNode 的监听进入 watch-player.js。 -->
  <dialog class="watch-player" ref="player" aria-labelledby="watch-player-title" @close="clearPlayer">
    <div v-if="playing">
      <header>
        <h2 id="watch-player-title">{{ playing.title }}</h2>
        <button type="button" @click="player.close()" aria-label="关闭播放器"><nav-icon name="X" :size="24"/></button>
      </header>
      <video ref="videoNode" :key="playing.url" :poster="playing.cover" controls playsinline autoplay preload="metadata"></video>
      <p role="alert" v-if="playerError">视频暂时无法加载，可尝试打开 MP4 备用地址。</p>
      <footer>
        <small>{{ playing.credits }}</small>
        <a :href="playing.url" target="_blank" rel="noopener noreferrer">打开 MP4 ↗</a>
        <a :href="playing.source" target="_blank" rel="noopener noreferrer">HLS 来源 ↗</a>
        <a href="https://creativecommons.org/licenses/by/3.0/" target="_blank" rel="noopener noreferrer">CC BY 3.0 ↗</a>
      </footer>
    </div>
  </dialog>
</div>
</template>
