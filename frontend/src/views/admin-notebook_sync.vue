<template>
<!-- 本地笔记本配对与同步管理。数据来自 /notebook-sync/web/status，令牌明文只在创建后展示一次。
     交互状态由 vue-model.js 注入 notebookSyncAdmin()。 -->
<div id="content-main" class="nb-sync-admin">
  <section class="studio-panel nb-sync-section" aria-labelledby="nb-intro-title">
    <h2 id="nb-intro-title">本地优先的笔记本同步</h2>
    <p>可以通知当前账号的全部笔记本，也可以选择一台设备。设备回执、待同步数和冲突状态会在下方更新。</p>
    <p>当前服务地址：<code>{{ nbServerUrlText }}</code></p>
    <div v-if="nbRelease" class="nb-sync-toolbar">
      <a class="studio-button" :href="'/static/alexnote/windows-x64/'+nbRelease.filename" download>
        下载 AlexNote {{ nbRelease.version }} · Windows x64
      </a>
      <span>{{ (nbRelease.size/1048576).toFixed(1) }} MB · {{ nbRelease.publishedAt.slice(0,10) }}</span>
    </div>
    <details v-if="nbRelease">
      <summary>更新说明与校验信息</summary>
      <p style="white-space:pre-line">{{ nbRelease.notes }}</p>
      <p>SHA-256 <code style="overflow-wrap:anywhere">{{ nbRelease.sha256 }}</code></p>
      <p>旧版首次升级请先退出并备份 data。支持更新的版本可在「设置」中检查更新。</p>
    </details>
    <p v-if="nbInsecureHttp" class="nb-sync-http-warning" role="note">当前使用 HTTP 连接，公网传输未加密，建议后续为博客配置 HTTPS。</p>
  </section>

  <section class="studio-panel nb-sync-section" aria-labelledby="nb-summary-title">
    <h2 id="nb-summary-title">运行状态</h2>
    <div class="nb-sync-cards">
      <div class="nb-sync-card">
        <span class="nb-sync-card-label">本地在线设备</span>
        <strong>{{ nbOnlineCount }} 台</strong>
        <span class="nb-sync-card-sub"><i class="nb-sync-dot" :class="nbDotClass" aria-hidden="true"></i>{{ nbConnectionLabel }}</span>
      </div>
      <div class="nb-sync-card">
        <span class="nb-sync-card-label">最近一次手动同步</span>
        <strong>{{ nbSignal?.seq ? '#' + nbSignal.seq : '暂无' }}</strong>
        <span class="nb-sync-card-sub">{{ nbSignal?.changedAt ? formatDateTime(nbSignal.changedAt) : '尚未发送手动同步请求' }}</span>
      </div>
      <div class="nb-sync-card">
        <span class="nb-sync-card-label">最近一次设备同步</span>
        <strong>{{ nbLastSyncAt ? formatDateTime(nbLastSyncAt) : '暂无' }}</strong>
        <span class="nb-sync-card-sub">{{ nbPendingCount }} 项待同步 · {{ nbConflictCount }} 项冲突</span>
      </div>
    </div>
    <div class="nb-sync-toolbar">
      <button type="button" class="studio-button primary" :disabled="nbSyncing" @click="requestSync(null)">{{ nbSyncing ? '正在发送…' : '立即通知全部本地笔记本同步' }}</button>
      <button type="button" class="studio-button" @click="refreshStatus">刷新状态</button>
      <span v-if="nbNotice" class="nb-sync-feedback" :class="nbNoticeKind ? 'is-' + nbNoticeKind : ''" role="status">{{ nbNotice }}</span>
      <span v-if="nbError" class="nb-sync-feedback is-error" role="alert">{{ nbError }}</span>
    </div>

    <h3>设备列表（自动刷新）</h3>
    <div class="nb-sync-table-wrap">
      <!-- 一台设备对应一行。在线状态、最近同步结果和请求状态含义不同，显示文字由 notebook-sync.js 的几个 device 函数生成。 -->
      <table class="nb-sync-table">
        <thead>
          <tr><th>设备</th><th>连接</th><th>同步状态</th><th>待同步</th><th>冲突</th><th>最后同步</th><th>最近心跳</th><th>请求回执</th><th>操作</th></tr>
        </thead>
        <tbody>
          <tr v-for="device in nbDevices" :key="device.deviceId">
            <td>{{ device.label || '未命名设备' }}<br><code class="nb-sync-code">{{ device.deviceId }}</code></td>
            <td><span class="nb-sync-badge" :class="device.online ? 'is-online' : 'is-offline'">{{ deviceConnectionLabel(device) }}</span></td>
            <td>{{ deviceStateLabel(device) }}<p v-if="device.message" class="nb-sync-message">{{ device.message }}</p></td>
            <td>{{ device.pendingCount || 0 }}</td>
            <td>{{ device.conflictCount || 0 }}</td>
            <td>{{ device.lastSyncAt ? formatDateTime(device.lastSyncAt) : '暂无' }}</td>
            <td>{{ formatDateTime(device.lastSeenAt) }}</td>
            <td>{{ deviceRequestLabel(device) }}</td>
            <td>
              <button v-if="device.requestedSignalSeq !== undefined && !['revoked', 'expired'].includes(device.credential)"
                  type="button" class="studio-button" :disabled="nbSyncing" @click="requestSync(null, device.deviceId)">
                {{ nbSyncing && nbTargetDevice === device.deviceId ? '等待回执…' : '同步此设备' }}
              </button>
              <span v-else>—</span>
            </td>
          </tr>
          <tr v-if="!nbDevices.length"><td colspan="9">{{ nbLoaded ? '暂无设备连接记录。配对后打开 AlexNote 即可显示设备状态。' : '正在读取设备状态…' }}</td></tr>
        </tbody>
      </table>
    </div>
  </section>

  <section class="studio-panel nb-sync-section" aria-labelledby="nb-pair-title">
    <h2 id="nb-pair-title">配对新的本地笔记本</h2>
    <p>创建一枚同步令牌并下载配对文件，在本地笔记本中导入即可完成绑定。令牌等同于同步密码，请勿分享给他人。</p>
    <!-- @submit.prevent 先阻止浏览器刷新页面，再调用 createToken。这样请求结束后可以原地展示配对信息。 -->
    <form class="nb-sync-pair-form" @submit.prevent="createToken">
      <label>设备 / 令牌名称
        <input type="text" v-model="tokenName" maxlength="80" placeholder="我的本地笔记本">
      </label>
      <label>有效期天数（留空为永不过期）
        <input type="number" v-model="tokenDays" min="1" max="3650" step="1" placeholder="留空 = 永不过期">
      </label>
      <div class="nb-sync-toolbar">
        <button type="submit" class="studio-button primary" :disabled="tokenCreating">{{ tokenCreating ? '正在创建…' : '创建配对令牌' }}</button>
      </div>
    </form>
    <p v-if="tokenError" class="errornote" role="alert">{{ tokenError }}</p>

    <div v-if="tokenResult" class="nb-sync-token-result" role="region" aria-label="新建配对令牌结果">
      <p class="nb-sync-token-warning"><strong>令牌明文只显示这一次，请立即下载配对文件或复制保存。</strong>关闭或隐藏此提示后将无法再次查看。</p>
      <label class="nb-sync-token-field">令牌原文
        <textarea ref="tokenInput" :value="tokenResult.token" readonly rows="2" @focus="$event.target.select()"></textarea>
      </label>
      <div class="nb-sync-toolbar">
        <button type="button" class="studio-button primary" @click="downloadPairing">下载配对文件</button>
        <button type="button" class="studio-button" @click="copyToken">{{ tokenCopied ? '已复制' : '复制令牌' }}</button>
        <button type="button" class="studio-button" @click="clearTokenPlaintext">我已保存，隐藏明文</button>
      </div>
      <p v-if="copyHint" class="nb-sync-feedback" role="status">{{ copyHint }}</p>
      <p class="nb-sync-pairing-file">配对文件名固定为 <code>upnote-pairing.json</code>，可直接在本地笔记本「同步设置」中导入。</p>
    </div>

    <h3>使用步骤</h3>
    <ol class="nb-sync-steps">
      <li>打开博客下载的本地笔记本文件夹，或解压便携 ZIP 到本机目录。</li>
      <li>双击解压目录里的 <code>AlexNote.exe</code>。</li>
      <li>进入笔记本「同步设置」导入刚下载的 <code>upnote-pairing.json</code>；也可以直接在笔记本里输入博客工作人员账号密码自动配对。</li>
      <li>保持本地笔记本运行：离线编辑会自动暂存，联网后会自动补传；点击博客顶部「同步笔记本」按钮也会触发实时同步。</li>
    </ol>
  </section>

  <!-- 这里是已签发的配对记录，和上面刚创建时显示的配对内容分开管理。撤销后要等服务端确认再刷新列表。 -->
  <section class="studio-panel nb-sync-section" aria-labelledby="nb-tokens-title">
    <h2 id="nb-tokens-title">已有令牌</h2>
    <p>列表只显示令牌指纹提示与使用状态，不保存也不展示令牌摘要或明文。撤销后对应设备需重新配对。</p>
    <p v-if="adminNotice" class="nb-sync-feedback is-ok" role="status">{{ adminNotice }}</p>
    <div class="nb-sync-table-wrap">
      <table class="nb-sync-table">
        <thead>
          <tr><th>名称</th><th>设备标识</th><th>创建时间</th><th>最近使用</th><th>有效期至</th><th>状态</th><th>操作</th></tr>
        </thead>
        <tbody>
          <tr v-for="row in nbTokens" :key="row.id">
            <td>{{ row.name }}</td>
            <td><code class="nb-sync-code">{{ row.deviceId || '—' }}</code><span v-if="row.hint" class="nb-sync-hint">（{{ row.hint }}）</span></td>
            <td>{{ formatDateTime(row.createdAt) }}</td>
            <td>{{ row.lastUsedAt ? formatDateTime(row.lastUsedAt) : '尚未使用' }}</td>
            <td>{{ row.expiresAt ? formatDateTime(row.expiresAt) : '永不过期' }}</td>
            <td><span class="nb-sync-badge" :class="tokenStatus(row) === '有效' ? 'is-online' : 'is-offline'">{{ tokenStatus(row) }}</span></td>
            <td>
              <button v-if="!row.revokedAt" type="button" class="nb-sync-revoke" :disabled="revokingId === row.id" @click="revokeToken(row)">{{ revokingId === row.id ? '撤销中…' : '撤销' }}</button>
              <span v-else>—</span>
            </td>
          </tr>
          <tr v-if="!nbTokens.length"><td colspan="7">尚未创建同步令牌。</td></tr>
        </tbody>
      </table>
    </div>
  </section>
</div>
</template>
