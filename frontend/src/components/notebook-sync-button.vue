<template>
<!-- 工作人员顶部同步按钮：点击展开本地状态面板，仅通过服务端接口通知本地客户端。
     交互状态由 vue-model.js 注入 notebookSync()，SSR 初始 HTML 不依赖 window。 -->
<!-- ref 让 notebook-sync.js 能找到整个按钮区域，判断用户点击的是面板内部还是外面。compact 只控制紧凑外观。 -->
<div ref="nbRoot" class="nb-sync" :class="{ 'is-compact': compact }">
  <button type="button" class="nb-sync-trigger"
      aria-label="同步笔记本，打开本地笔记本状态面板" :aria-expanded="nbOpen ? 'true' : 'false'"
      :aria-controls="nbPanelId" title="同步本地笔记本" @click="togglePopover">
    <span class="nb-sync-dot" :class="nbDotClass" aria-hidden="true"></span>
    <span class="nb-sync-label">同步笔记本</span>
  </button>
  <!-- nbOpen 为真时才创建面板。面板关闭时节点会消失，同步进度仍由组件里的状态保存。 -->
  <div v-if="nbOpen" :id="nbPanelId" class="nb-sync-popover" role="dialog" aria-label="本地笔记本同步状态">
    <div class="nb-sync-popover-head">
      <strong>{{ nbOnlineTitle }}</strong>
      <button type="button" class="nb-sync-close" aria-label="关闭同步面板" @click="nbOpen = false">×</button>
    </div>
    <p class="nb-sync-live-line">
      <span class="nb-sync-dot" :class="nbDotClass" aria-hidden="true"></span>{{ nbConnectionLabel }}
    </p>
    <dl class="nb-sync-meta">
      <dt>最后同步时间</dt><dd>{{ nbLastSyncAt ? formatDateTime(nbLastSyncAt) : '暂无记录' }}</dd>
      <dt>各设备待同步合计</dt><dd>{{ nbPendingCount }}</dd>
      <dt>各设备冲突合计</dt><dd>{{ nbConflictCount }}</dd>
      <template v-if="nbSignal">
        <dt>最近手动请求</dt><dd>{{ nbSignal.seq ? '#' + nbSignal.seq : '暂无' }}</dd>
      </template>
    </dl>
    <p v-if="nbLastMessage" class="nb-sync-message">最近消息：{{ nbLastMessage }}</p>
    <p v-if="nbError" class="nb-sync-feedback is-error" role="status">{{ nbError }}</p>
    <p v-if="nbNotice" class="nb-sync-feedback" :class="nbNoticeKind ? 'is-' + nbNoticeKind : ''" role="status">{{ nbNotice }}</p>
    <div class="nb-sync-actions">
      <button type="button" class="nb-sync-action" :disabled="nbSyncing" @click="requestSync(postId)">
        {{ nbSyncing ? '正在发送同步指令…' : '立即同步' }}
      </button>
      <button type="button" class="nb-sync-secondary" @click="refreshStatus">刷新状态</button>
    </div>
    <p class="nb-sync-manage"><a href="/admin/blog/notebook-sync/">配对与设备管理</a></p>
  </div>
</div>
</template>
