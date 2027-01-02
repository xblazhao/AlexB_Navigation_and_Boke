<template>
<!-- 首页各布局共用搜索、导航、个人工具和阅读模块。待办同步需登录并主动开启。
     初始模型来自 CatalogPages，portal.js 管理浏览器状态和交互。 -->
<!-- 首页入口：固定类 portal-stage 始终存在，:class 只在 inkScene 为真时追加 ink-stage，对应 yunqi-home.css 的水墨布局。 -->
<div class="portal-stage" :class="{'ink-stage':inkScene}">
  <img class="portal-wall" :key="scene.id" :srcset="scene.id==='yunqi'?inkSources:undefined" :src="scene.src" alt="" fetchpriority="high" data-scene-image>
  <div class="portal-center">
    <h1 v-if="layout==='B'" class="sr">{{ site.name }}</h1>
    <div v-if="inkScene && !focus && !showClock" class="ink-poem">
      <span>行到水穷处</span><span>坐看云起时</span><span class="ink-seal">王维</span>
    </div>
    <div v-else-if="layout==='B' && !focus" class="portal-time"><time>{{ time }}</time><div>{{ day }}<span v-if="showLunar"> · 农历{{ lunar }}</span></div></div>
    <div class="portal-brand" v-if="layout==='A' && !focus">
      <h1>{{ site.name }}</h1><p>{{ site.description }}</p>
    </div>
    <!-- 保留旧的搜索地址和禁用规则。站内直接使用原检索页。 -->
    <form v-if="web_search_engines.length" class="portal-search" action="/web-search/" target="_blank" rel="noopener noreferrer"
        role="search" aria-label="网页搜索" @submit="remember">
      <!-- v-model 把选中的引擎写回 engine；name 则负责提交时的参数名。输入框同理，页面变量叫 query，网址参数却叫 q。 -->
      <select id="web-search-engine" aria-label="搜索引擎" name="engine" v-model="engine">
        <option v-for="e in web_search_engines" :value="e.key">{{ e.label }}</option>
      </select>
      <nav-icon v-if="!inkScene" name="Search" :size="20"/>
      <input id="web-search-query" type="search" name="q" autocomplete="off" v-model="query" :maxlength="engine==='site'?100:web_search_max"
        :placeholder="engine==='site'?'搜索文章、笔记和馆藏':'搜索网页'" aria-label="搜索关键词" required pattern=".*\S.*"
        role="combobox" aria-autocomplete="list" :aria-expanded="hintsOpen&&hints.length>0" aria-controls="search-hints"
        :aria-activedescendant="hintsOpen&&activeHint>=0?'search-hint-'+activeHint:null"
        @focus="openHints" @input="openHints" @keydown="searchKey" @blur="leaveHints">
      <!-- 候选栏由百度联想和本机搜索历史组成，样式随搜索框，不使用浏览器原生的候选弹层。 -->
      <!-- 点击候选项时先发生 mousedown，再发生 click。阻止默认按下行为能让输入框保持焦点，避免列表提前收起。 -->
      <ul v-if="hintsOpen&&hints.length" id="search-hints" class="search-hints" role="listbox" aria-label="搜索候选" @mousedown.prevent>
        <li v-for="(item,i) in hints" :id="'search-hint-'+i" :key="item.text" role="option" :aria-selected="i===activeHint" :class="{'is-active':i===activeHint}"
            @mouseenter="activeHint=i" @click="chooseHint(i)"><nav-icon :name="item.history?'Clock3':'Search'" :size="15"/><span>{{ item.text }}</span><small v-if="item.history">历史</small></li>
      </ul>
      <button class="site-option" v-if="engine!=='site'" type="button" @click="siteSearch">站内搜索</button>
      <button class="submit" aria-label="搜索" type="submit"><nav-icon :name="inkScene?'Search':'ArrowRight'" :size="23"/></button>
    </form>
    <a v-else href="/search/" class="portal-more"><nav-icon name="Search"/>站内搜索</a>
    <!-- 超出首屏的站点可按组展开，Alt + 数字按当前分组顺序访问。 -->
    <div class="portal-dock">
      <div class="dock-heading" v-if="layout==='C'&&!focus"><strong>快捷导航</strong><button @click="openPanel('导航')" aria-label="管理导航"><nav-icon name="Settings2"/></button></div>
      <div class="dock-tabs" v-if="groups.length>1"><button v-for="g in groups" :aria-pressed="g===(group||groups[0])" @click="group=g">{{ g }}</button></div>
      <div class="portal-apps">
        <!-- visible 是当前要展示的站点，i 是显示顺序。拖放时记录网址作为身份，真正调整顺序的 reorder 在 shortcuts.js。 -->
        <div v-for="(item,i) in visible" class="quick-app" :key="item.url" @dragover.prevent @drop.prevent="reorder(dragged,item.url)">
          <a :href="item.url" :title="item.label+' · Alt+'+(i+1)+(status[item.url]?' · '+status[item.url]:'')" target="_blank" rel="noopener noreferrer"
            draggable="true" @dragstart="dragged=item.url" @dragend="dragged=''" @click="visit(item)">
            <i><nav-icon v-if="item.glyph" :name="item.glyph" :size="25"/>
              <img v-else-if="!failed[item.url]" :src="favicon(item)" alt="" referrerpolicy="no-referrer" @error="failed[item.url]=true">
              <b v-else>{{ item.label.slice(0,1) }}</b>
              <em v-if="status[item.url]" :data-status="status[item.url]" :aria-label="status[item.url]"></em>
            </i><span>{{ item.label }}</span>
          </a>
        </div>
        <button class="add-quick" title="自定义常用网站" @click="openPanel('导航')"><i><nav-icon :name="filtered.length>visible.length?'LayoutGrid':'PencilLine'" :size="23"/></i>
          <span>{{ filtered.length>visible.length?'全部':'自定义' }}</span>
        </button>
      </div>
      <button class="sync-warning" v-if="syncError" @click="openPanel('导航')">{{ syncError }}</button>
    </div>
  </div>
  <article class="portal-cover" v-if="layout==='C' && !focus">
    <template v-if="featured"><span>{{ featured.pinned?'置顶文章':'最新发布' }}</span>
      <h1><a :href="featured.get_absolute_url">{{ featured.title }}</a></h1>
      <p>{{ featured.excerpt }}</p><a :href="featured.get_absolute_url">开始阅读 <nav-icon name="ArrowRight"/></a></template>
    <h1 v-else>{{ site.name }}</h1>
  </article>
  <div v-if="!inkScene || focus || timer.end || notice || sceneError" class="stage-footer">
    <a v-if="!inkScene" class="credit" :href="scene.url||undefined" target="_blank" rel="noopener noreferrer"><nav-icon name="Trees" :size="17"/>
      <span data-scene-status>{{ scene.label }}</span><span class="photographer" v-if="scene.credit">·　摄影 {{ scene.credit }}</span><nav-icon v-if="scene.credit" name="ArrowUpRight" :size="13"/>
    </a>
    <div class="stage-control">
      <span role="status">{{ sceneError }}</span>
      <button v-if="timer.end || notice" @click="openPanel('番茄钟')"><nav-icon name="Timer" :size="16"/>{{ timer.end?clockText:'提醒' }}</button>
      <button data-scene-next :disabled="switching" @click="nextScene"><nav-icon name="RefreshCw" :size="15"/>换背景</button>
      <button :title="focus?'退出专注模式':'专注模式'" :aria-label="focus?'退出专注模式':'专注模式'" @click="toggleFocus"><nav-icon :name="focus?'Minimize':'Maximize'" :size="16"/></button>
    </div>
  </div>
</div>
<!-- 快捷写作只对有新增文章权限的登录账号显示。 -->
<nav class="owner-tools" v-if="personal&&!focus">
  <a v-if="perms.blog.add_post" href="/admin/blog/post/add/">写文章</a><a v-if="perms.blog.add_post" href="/admin/blog/post/add/?kind=note">记笔记</a>
  <a v-if="perms.blog.view_site||perms.blog.change_site" href="/admin/blog/site/home-tools/">管理首页</a>
  <a href="/?mode=guest">访客视图</a>
</nav>
<div class="portal-content" v-if="!focus">
  <!-- template 用来分组，不额外生成一层元素。modules 的顺序决定下方模块的排列，key 帮 Vue 识别移动前后的同一项。 -->
  <template v-for="key in modules" :key="key">
    <!-- 项目与友链共占一个布局位置。切换布局或调整项目模块顺序时，友链仍在项目下方。 -->
    <div v-if="key==='projects'" class="portal-projects-group">
      <section class="module-projects" aria-labelledby="home-projects-title">
        <div class="portal-heading">
          <h2 id="home-projects-title">{{ moduleNames.projects }}</h2>
          <a href="/projects/">查看项目 ↗</a>
        </div>
        <a class="portal-row" v-for="p in projects" :key="p.pk" :href="'/projects/#project-'+p.pk"><nav-icon name="Github"/>{{ p.name }} <small>{{ p.display_technology }}</small></a>
        <p v-if="!projects.length">暂无公开项目。</p>
      </section>
      <section class="module-friends" aria-labelledby="home-friends-title">
        <div class="portal-heading">
          <h2 id="home-friends-title">友链</h2>
          <a href="/links/">查看友链 ↗</a>
        </div>
        <a class="portal-row" v-for="link in friend_links" :href="link.url" target="_blank" rel="noopener noreferrer">
          <nav-icon name="Link"/><span>{{ link.name }}</span><small v-if="link.description">{{ link.description }}</small>
        </a>
        <p v-if="!friend_links.length">暂未添加友链。</p>
      </section>
    </div>
  <section v-else :class="'module-'+key">
    <div class="portal-heading">
      <h2 :id="key==='systems'?'home-systems-title':undefined">{{ key==='news'?'置顶文章':moduleNames[key] }}</h2>
      <a v-if="key==='news'" href="/articles/">浏览归档 <nav-icon name="ArrowRight" :size="17"/></a>
      <a v-else-if="key==='notes'" href="/notes/">全部笔记 ↗</a>
      <a v-else-if="key==='resume'||key==='recent'" href="/reading-list/">我的阅读 <nav-icon name="ArrowRight" :size="17"/></a>
      <a v-else-if="key==='review'" href="/random/">随机阅读 ↗</a>
      <button v-else-if="key==='systems'" @click="refreshHealth">刷新状态</button>
    </div>
    <template v-if="key==='news'">
      <div class="news-filter" v-if="layout==='C'"><button v-for="item in pinnedFilters" :key="item.kind" :aria-pressed="filter===item.kind" @click="filter=item.kind">{{ item.label }}</button></div>
      <a class="portal-row" v-for="p in posts" :key="p.pk" :href="p.get_absolute_url">
        <time :datetime="date(p.pinned_at,'c')">{{ date(p.pinned_at,'m.d') }}</time>
        <strong>{{ p.title }}</strong><nav-icon name="Pin" :size="15"/>
        <small>{{ p.category?.name || p.get_kind_display }}</small><nav-icon name="ChevronRight" :size="16"/>
      </a>
      <p v-if="!posts.length">暂无置顶内容。</p>
    </template>
    <template v-else-if="key==='resume'">
      <a v-if="resume || featured" class="resume-card" :href="resume?resume.path+(resume.position && !resume.book?'#continue-reading':''):featured.get_absolute_url">
        <div>
          <small><nav-icon name="BookOpen" :size="16"/>{{ resume?'最近阅读':'推荐阅读' }}</small>
          <h3>{{ resume?.title || featured?.title }}</h3>
          <span v-if="resume?.position?.percent!=null" class="resume-progress">
            <progress :value="resume.position.percent" max="100" aria-label="阅读进度"></progress>{{ resume.position.percent }}%
          </span>
          <span v-else class="resume-progress">{{ resume?'重新打开':'开始阅读' }} <nav-icon name="ArrowRight" :size="16"/></span>
        </div>
      </a>
      <a v-else class="resume-card" href="/library/"><span>去图书馆选一本书 ↗</span></a>
      <div v-if="modules.includes('explore')" class="resume-links">
        <a href="/map/"><nav-icon name="Waypoints"/>知识图谱</a>
        <a href="/series/"><nav-icon name="LibraryBig"/>文章专栏</a>
        <a href="/random/"><nav-icon name="Shuffle"/>随机阅读</a>
      </div>
    </template>
    <a v-else-if="key==='review'" class="review-card" :href="review.get_absolute_url"><h3>{{ review.title }}</h3><p>{{ review.excerpt }}</p></a>
    <template v-else-if="key==='notes'"><a class="portal-row" v-for="p in notes" :href="p.get_absolute_url"><time>{{ date(p.publish_at,'m.d') }}</time>{{ p.title }}</a><p v-if="!notes.length">暂无公开笔记。</p></template>
    <div class="portal-tags" v-else-if="key==='systems'">
      <a v-for="item in system_links" :href="item.url" target="_blank" rel="noopener noreferrer" @click="visit(item)">{{ item.label }} {{ status[item.url] }} ↗</a>
    </div>
    <div v-else-if="key==='recent'" class="portal-tags"><a v-for="link in recentLinks" :href="link.url" @click="visit(link)" target="_blank" rel="noopener noreferrer">{{ link.label }} ↗</a><a v-for="p in read.slice(0,4)" :href="p.path">{{ p.title }}</a></div>
    <div v-else-if="key==='explore'" class="portal-tags">
      <template v-if="!modules.includes('resume')"><a href="/map/">知识图谱</a><a href="/series/">文章专栏</a><a href="/random/">随机阅读</a></template><a href="/categories/">分类</a><a href="/tags/">标签</a><a href="/feed.xml">订阅 RSS ↗</a>
    </div>
  </section>
  </template>
</div>
<!-- 原生对话框管理键盘焦点，关闭工具后计时、笔记和待办状态仍在首页保留。 -->
<dialog class="portal-dialog" :class="{'account-dialog':['登录','注册','我的账号'].includes(panel),'nav-dialog':panel==='导航'}"
    ref="dialog" @close="panel='';edit();resetAccountForm()" aria-labelledby="portal-dialog-title">
  <div class="dialog-title"><button v-if="!['工具','登录','注册','我的账号'].includes(panel)" aria-label="返回工具" @click="openPanel('工具');feedback=''"><nav-icon name="ArrowLeft"/></button>
    <h2 id="portal-dialog-title">{{ panel==='导航'?'自定义常用网站':panel }}</h2><button aria-label="关闭" @click="dialog.close()"><nav-icon name="X"/></button></div>
  <p role="alert" v-if="storageWarning">{{ storageWarning }}</p>
  <p role="status" v-if="feedback" class="notice">{{ feedback }}</p>
  <div v-if="['导航','备份与恢复'].includes(panel) && syncError" class="account-error" role="alert">
    {{ syncError }}
    <button v-if="conflict" @click="loadNavigation(true)">加载最新版本</button>
    <button @click="reloadPage">刷新首页</button>
  </div>
  <p v-if="authError" role="alert" class="account-error">{{ authError }}</p>
  <template v-if="panel==='登录'||panel==='注册'">
    <p>登录后，常用网站会在你的设备间同步。</p>
    <!-- .prevent 阻止默认提交，改由 account.js 处理。切换登录和注册时 panel 改变，新的 key 会让 Vue 重建表单。 -->
    <form class="account-form" :key="panel" method="post" @submit.prevent="submitAccount(panel==='登录'?'login':'register',$event)">
      <label>用户名<input name="username" v-model.trim="username" required :maxlength="panel==='登录'?150:32" autocomplete="username" :placeholder="panel==='登录'?'请输入用户名':'2～32 位，支持中文、字母和数字'"></label>
      <div class="account-field">
        <label for="account-password">密码</label>
        <div class="password-field">
          <input id="account-password" name="password" :type="revealed?'text':'password'" required
            :autocomplete="panel==='登录'?'current-password':'new-password'" :maxlength="panel==='注册'?128:undefined"
            :placeholder="panel==='注册'?'8～128 位，不能是纯数字':'请输入密码'">
          <button type="button" :aria-label="revealed?'隐藏密码':'显示密码'" @click="revealed=!revealed">
            <nav-icon :name="revealed?'EyeOff':'Eye'"/>
          </button>
        </div>
      </div>
      <label v-if="panel==='注册'">确认密码<input name="confirmation" :type="revealed?'text':'password'" required maxlength="128" autocomplete="new-password" placeholder="请再次输入密码"></label>
      <label v-if="panel==='注册' && registration_mode==='invite'">邀请码<input name="invite" required maxlength="160" autocomplete="off"></label>
      <label v-if="panel==='登录' && staff_totp_available">验证码（已启用时填写）<input name="code" inputmode="numeric" maxlength="6" autocomplete="one-time-code"></label>
      <button class="action" type="submit" :disabled="authPending">{{ authPending?'请稍候…':panel==='登录'?'登录':'注册并登录' }}</button>
    </form>
    <div class="account-switch">
      <button v-if="registration_mode!=='closed' || panel==='注册'" :disabled="authPending" @click="openPanel(panel==='登录'?'注册':'登录')">{{ panel==='登录'?'注册账号':'已有账号，去登录' }}</button>
      <a v-if="panel==='登录'" href="/account/recovery/">找回密码</a>
      <button @click="dialog.close()">继续以访客浏览</button>
    </div>
  </template>
  <template v-else-if="panel==='我的账号' && navigationAccount">
    <div class="account-info"><nav-icon name="UserRound" :size="25"/><strong>{{ navigationAccount.name }}</strong></div>
    <p>常用网站、分组和顺序会自动保存到这个账号。</p>
    <div class="account-form">
      <button class="action" @click="openPanel('导航')">管理常用网站</button>
      <a v-if="has_permission" href="/admin/">进入写作后台 ↗</a>
      <a href="/account/center/">账号设置 ↗</a>
      <button :disabled="authPending || syncing" @click="submitAccount('logout')"><nav-icon name="LogOut" :size="16"/> 退出登录</button>
    </div>
  </template>
  <div v-else-if="panel==='工具'" class="tool-list">
    <button @click="focusFromTools">{{ focus?'退出专注模式':'专注模式' }}</button>
    <button @click="nextScene" :disabled="switching">换背景</button>
    <button v-for="name in ['导航','外观','便签','待办','番茄钟','开发工具','站内搜索','搜索历史','备份与恢复']" @click="openPanel(name)">{{ name }}</button>
    <a href="/map/">知识图谱</a><a href="/series/">文章专栏</a><a href="/random/">随机阅读</a>
    <a v-if="has_permission" :href="personal?'/?mode=guest':'/'">{{ personal?'访客视图':'个人视图' }}</a>
    <button v-if="!has_permission" @click="openPanel(navigationAccount?'我的账号':'登录')">{{ navigationAccount?'我的账号':'登录 / 注册' }}</button>
    <a href="/admin/">写作后台 ↗</a>
    <a v-if="personal && perms.blog.change_site" href="/admin/blog/site/home-tools/">管理首页</a>
    <p>按 / 聚焦搜索，Alt + 数字打开常用站点。按 Esc 退出专注模式。</p>
  </div>
  <template v-else-if="panel==='导航'">
    <div class="nav-storage">
      <template v-if="navigationAccount"><nav-icon name="Cloud" :size="17"/>{{ syncing?'正在同步…':'保存到账号 · '+navigationAccount.name }}
        <button v-if="hasGuestLinks" @click="importGuestLinks" :disabled="syncing||conflict">导入访客导航</button></template>
      <template v-else>访客设置仅保存在此浏览器。<button v-if="!has_permission" @click="openPanel('登录')">登录后跨设备同步</button></template>
    </div>
    <!-- 保存导航时先看 shortcuts.js 里的 saveLink，再跟进 commit，区分浏览器本地偏好和登录账号的保存路径。 -->
    <form class="panel-form" @submit.prevent="saveLink">
      <label>名称<input v-model="editing.label" maxlength="40" placeholder="站点名称" required></label>
      <label>分组<input v-model="editing.group" maxlength="24" list="group-list"><datalist id="group-list"><option v-for="g in groups">{{ g }}</option></datalist></label>
      <label class="stretch">链接地址<input type="url" v-model="editing.url" maxlength="2048" placeholder="https://" required></label>
      <button class="action" type="submit" :disabled="syncing||conflict">{{ previous?'保存更改':'添加站点' }}</button>
      <button v-if="previous" type="button" @click="edit()">取消编辑</button>
    </form>
    <p>填写新分组名称即可建组。拖动条目或用上下按钮调整组内顺序。</p>
    <div v-for="(link,i) in allLinks" :key="link.url" draggable="true" class="manage-row"
        @dragstart="dragged=link.url" @dragend="dragged=''" @dragover.prevent @drop.prevent="reorder(dragged,link.url)">
      <nav-icon name="GripVertical" :size="16"/><a :href="link.url" target="_blank" rel="noopener noreferrer" @click="visit(link)">{{ link.label }} · {{ link.group }}</a>
      <button @click="reorder(link.url,allLinks[i-1]?.url)" :disabled="syncing||conflict||allLinks[i-1]?.group!==link.group">上移</button>
      <button @click="reorder(link.url,allLinks[i+1]?.url)" :disabled="syncing||conflict||allLinks[i+1]?.group!==link.group">下移</button>
      <button @click="edit(link);dialog.scrollTop=0;dialog.querySelector('input[placeholder=站点名称]')?.focus()">编辑</button><button @click="hide(link)" :disabled="syncing||conflict">移除</button>
    </div>
    <div class="dialog-actions"><button @click="resetLinks" :disabled="syncing||conflict">恢复默认</button><button @click="openPanel('备份与恢复')">导入与导出</button></div>
  </template>
  <template v-else-if="panel==='外观'">
    <div class="dialog-actions"><button v-for="(name,id) in {A:'雪山导航',B:'云起山水',C:'个人工作台'}" :disabled="switching" @click="switchLayout(id)" :aria-pressed="layout===id">{{ id }} · {{ name }}</button></div>
    <div class="wall-picker"><button v-for="(pic,i) in scenes" :disabled="switching" :aria-label="pic.label" :aria-pressed="scene.id===pic.id" @click="background(i)"><img :srcset="pic.id==='yunqi'?inkSources:undefined" :src="pic.src" :alt="pic.label" loading="lazy"></button></div>
    <div class="panel-form">
      <label>背景轮换<select v-model="rotation"><option value="manual">手动</option><option value="daily">每日更换</option><option value="visit">每次打开</option></select></label>
      <label>主题<select v-model="mood"><option value="system">跟随系统</option><option value="light">浅色</option><option value="dark">深色</option><option value="timed">定时深色</option></select></label>
      <template v-if="mood==='timed'">
        <label>夜间开始时刻<input type="number" min="0" max="23" v-model.number="start"></label><label>夜间结束时刻<input type="number" min="0" max="23" v-model.number="end"></label>
      </template>
      <label v-if="inkScene"><input type="checkbox" v-model="showClock"> 用时钟替换诗句</label>
      <label v-if="!inkScene || showClock"><input type="checkbox" v-model="showLunar"> B 版显示农历</label>
      <button class="action" @click="changeTheme">保存主题</button><button @click="resetAppearance">跟随站点默认设置</button>
    </div>
  </template>
  <template v-else-if="panel==='便签'">
    <div class="dialog-actions">
      <button type="button" @click="notePreview=false" :aria-pressed="!notePreview">编辑</button>
      <button type="button" @click="notePreview=true" :aria-pressed="notePreview">Markdown 预览</button>
      <button type="button" @click="exportNote" :disabled="!note.trim()">导出 .md</button>
    </div>
    <textarea v-if="!notePreview" v-model="note" rows="12" maxlength="30000" placeholder="记点什么…" aria-label="便签正文"></textarea>
    <article v-else-if="note.trim()" class="tool-note-preview" aria-label="便签预览">
      <component v-for="(line,i) in noteLines" :key="i"
        :is="line.kind==='quote'?'blockquote':line.kind==='bullet'?'p':line.kind" :class="{'note-bullet':line.kind==='bullet'}">
        <!-- 预览按行、再按文字片段遍历。粗体和代码等类型来自 portal-tools.js 的 previewNote，便签原文仍保留在输入框里。 -->
        <template v-for="(part,j) in line.spans" :key="j">
          <strong v-if="part.style==='strong'">{{ part.text }}</strong>
          <em v-else-if="part.style==='em'">{{ part.text }}</em>
          <code v-else-if="part.style==='code'">{{ part.text }}</code>
          <span v-else>{{ part.text }}</span>
        </template>
      </component>
    </article>
    <p v-else>暂无便签。</p>
    <p>仅保存在此浏览器。预览支持标题、列表、引用、强调与行内代码。</p>
  </template>
  <template v-else-if="panel==='待办'">
    <!-- 添加待办先由 portal-tools.js 修改本地数组。是否继续同步到账号取决于用户开关，不由这个提交按钮直接决定。 -->
    <form class="panel-form" @submit.prevent="addTask">
      <label>任务<input required maxlength="200" v-model="task"></label>
      <label>截止日期<input type="date" v-model="due"></label>
      <label>新任务优先级<select v-model="priority"><option v-for="(label,id) in priorities" :value="id">{{ label }}</option></select></label>
      <button class="action">添加任务</button>
    </form>
    <div class="manage-row tool-task-row" v-for="(t,i) in tasks" :key="t.id">
      <label :class="{done:t.done}"><input type="checkbox" v-model="t.done">{{ t.text }}</label>
      <small v-if="t.due" :class="{overdue:!t.done && t.due<today}">{{ t.due }}</small>
      <small v-if="focusedTasks[t.id]">近 35 天专注 {{ Math.floor(focusedTasks[t.id]/60) }} 分钟</small>
      <select v-model="t.priority" :aria-label="t.text + '的优先级'"><option v-for="(label,id) in priorities" :value="id">{{ label }}</option></select>
      <button type="button" @click="tasks.splice(i,1)" :aria-label="'删除任务 ' + t.text">删除</button>
    </div>
    <p v-if="!tasks.length">暂时没有待办。</p>
    <div v-if="navigationAccount" class="manage-row">
      <button type="button" :aria-pressed="taskCloud" @click="toggleTaskCloud">{{ taskCloud?'关闭待办同步':'与笔记本同步' }}</button>
      <small role="status">{{ taskSyncing?'正在同步…':taskMessage || (taskCloud?'同步当前账号的待办':'仅保存在此浏览器') }}</small>
      <button v-if="taskCloud" type="button" :disabled="taskSyncing" @click="syncPersonalTasks">立即同步</button>
    </div>
    <small v-else>仅保存在此浏览器。登录后可开启账号待办同步。</small>
  </template>
  <template v-else-if="panel==='番茄钟'">
    <div class="timer-text">{{ timer.resting?'休息':'专注' }} {{ clockText }}</div>
    <p v-if="currentTask" class="tool-current-task">当前任务 {{ currentTask }}</p>
    <p v-if="notice" role="status">{{ notice }}</p>
    <dl class="tool-focus-stats">
      <div><dt>今日专注</dt><dd>{{ Math.floor(focusStats.todaySeconds/60) }} 分钟 · {{ focusStats.todayCount }} 轮</dd></div>
      <div><dt>本周专注</dt><dd>{{ Math.floor(focusStats.weekSeconds/60) }} 分钟 · {{ focusStats.weekCount }} 轮</dd></div>
    </dl>
    <div class="panel-form">
      <label>专注分钟<input type="number" min="1" max="120" v-model.number="timer.work" @change="resetTimer(false)" :disabled="Boolean(timer.round)"></label>
      <label>休息分钟<input type="number" min="1" max="60" v-model.number="timer.rest" @change="resetTimer(false)" :disabled="Boolean(timer.round)"></label>
      <label class="tool-task-choice">关联待办<select v-model="focusTask" :disabled="Boolean(timer.round)">
        <option value="">不关联任务</option>
        <option v-for="t in tasks.filter(item=>!item.done)" :key="t.id" :value="t.id">{{ t.text }}</option>
      </select></label>
    </div>
    <div class="dialog-actions">
      <button class="action" @click="toggleTimer">{{ timer.end?'暂停':timer.round?'继续':'开始' }}</button>
      <button @click="resetTimer(false)">重置</button>
      <button @click="resetTimer(!timer.resting)">{{ timer.resting?'切换专注':'切换休息' }}</button>
    </div>
    <div class="dialog-actions">
      <label><input type="checkbox" v-model="sound"> 声音提醒</label>
      <button type="button" @click="remind" :aria-pressed="desktop">{{ desktop?'关闭桌面提醒':'开启桌面提醒' }}</button>
    </div>
    <p v-if="reminders" role="status">{{ reminders }}</p>
    <p>完成整轮才计入专注。保持首页打开可接收提醒，专注结束后自动进入休息。</p>
  </template>
  <template v-else-if="panel==='开发工具'">
    <textarea rows="5" v-model="source" placeholder="输入 JSON、时间戳、日期或待转换的文本"></textarea>
    <div class="dialog-actions"><button v-for="op in ['JSON 格式化','JSON 压缩','时间戳转换','URL 编码','URL 解码','Base64 编码','Base64 解码']" @click="convert(op)">{{ op }}</button></div>
    <textarea rows="5" readonly :value="result" placeholder="转换结果"></textarea>
    <label>颜色转换 <input type="color" v-model="color"> {{ color }} · rgb({{ rgb }})</label>
  </template>
  <form v-else-if="panel==='站内搜索'" action="/search/" class="panel-form"><input type="search" name="q" v-model="query" maxlength="100" placeholder="搜索站内文章" required><button class="action">搜索</button></form>
  <template v-else-if="panel==='搜索历史'">
    <button v-if="history.length" @click="clearHistory">清空记录</button><p v-else>暂无搜索记录。</p>
    <div v-for="q in history" class="manage-row"><button @click="query=q;dialog.close()">{{ q }}</button></div>
  </template>
  <template v-else-if="panel==='备份与恢复'">
    <p>浏览器书签和个人配置可在这里导出。完整文章、评论和站点配置备份可在后台「运维 → 备份与恢复」下载。</p>
    <div class="panel-form"><button @click="bookmarks">导出浏览器书签</button><label>导入 Chrome / Edge 书签<input type="file" accept=".html,.htm" @change="importBookmarks"></label>
      <button @click="exportPrefs">导出个人配置</button><label>恢复个人配置<input type="file" accept=".json" @change="restorePrefs"></label></div>
  </template>
</dialog>
</template>
