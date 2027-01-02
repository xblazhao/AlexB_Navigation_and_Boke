<template>
<!-- 首页布局、模块和专栏与原导航设置一起提交，查看账号不显示保存操作。
     HomeToolsPages 提供初始数据，home-tools-admin.js 维护可变行和隐藏字段。 -->
<div id="content-main">
<nav class="object-tools" aria-label="站点配置"><a v-for="item in settings_links" :href="item.url">{{ item.label }}</a></nav>
<form method="post" id="home-tools-form" :data-max-links="max_links">
  <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
  <input type="hidden" name="profile" :value="profileText">
  <p v-for="error in errors" class="errornote" role="alert">{{ error }}</p>
  <p v-if="feedback" class="portal-message" role="status">{{ feedback }}</p>
  <!-- disabled 作用在整组控件上。没有编辑权限时仍可查看原值，不能在这里修改；提交权限仍由后端确认。 -->
  <fieldset class="module aligned" :disabled="!editable">
    <h2>首页外观与搜索</h2>
    <div class="portal-fields">
      <label>默认布局<select v-model="profile.layout"><option value="B">B · 云起山水</option><option value="A">A · 雪山导航</option><option value="C">C · 个人工作台</option></select></label>
      <label>背景轮换<select v-model="profile.rotation"><option value="manual">手动</option><option value="daily">每日</option><option value="visit">每次打开</option></select></label>
      <label>首页搜索<select id="id_search_mode" name="search_mode" v-model="searchMode"><option v-for="m in search_modes" :value="m.key">{{ m.label }}</option></select></label>
      <label>默认引擎<select id="id_default_engine" name="default_engine" v-model="defaultEngine"><option v-for="e in search_engines" :value="e.key">{{ e.label }}</option></select></label>
    </div>
    <p>用户在当前浏览器选择的布局和背景优先。</p>
  </fieldset>
  <fieldset class="module aligned" :disabled="!editable">
    <h2>快捷导航与其他系统</h2>
    <p>每行可拖动排序，分组名称可自定。工作人员专用链接仅在工作人员的个人视图显示。健康地址选填，请填写自己系统允许跨域读取的状态接口。</p>
    <div data-link-rows>
      <!-- row 是当前导航项，i 是从 0 开始的位置。编辑链接用 row，调整顺序时才需要位置。 -->
      <div class="portal-fields link-row" v-for="(row,i) in links" :key="i" data-link-row
           :draggable="editable" @dragstart="dragged=i" @dragover.prevent @drop.prevent="move(links,dragged,i)" @dragend="dragged=-1">
        <label>名称<input name="link_label" v-model="row.label" :maxlength="max_label"></label>
        <label>链接地址<input type="url" name="link_url" v-model="row.url" :maxlength="max_url" placeholder="https://"></label>
        <label>分组<input name="link_group" maxlength="24" v-model="row.group"></label>
        <label>可见范围<select v-model="row.members"><option :value="false">公开</option><option :value="true">工作人员专用</option></select></label>
        <input type="hidden" name="link_members" :value="row.members?'1':'0'">
        <label>健康地址<input type="url" name="link_health" v-model="row.health" placeholder="https://"></label>
        <div class="portal-ops" v-if="editable"><button type="button" @click="move(links,i,i-1)">上移</button><button type="button" @click="move(links,i,i+1)">下移</button><button type="button" data-remove-link @click="links.splice(i,1)">删除</button></div>
      </div>
    </div>
    <button type="button" v-if="editable" data-add-link :disabled="links.length>=max_links" @click="links.push(blankLink())">添加按钮</button>
    <p>最多 {{ max_links }} 个站点。留空时首页只显示用户自己添加的网站。</p>
  </fieldset>
  <fieldset class="module aligned" :disabled="!editable">
    <h2>首页模块</h2>
    <!-- 页面按 profile.modules 的顺序生成操作行。隐藏模块仍可从 hiddenModules 找到并重新加回。 -->
    <div class="portal-ops" v-for="(key,i) in profile.modules" :key="key"><strong>{{ moduleNames[key] }}</strong>
      <button type="button" @click="move(profile.modules,i,i-1)">上移</button><button type="button" @click="move(profile.modules,i,i+1)">下移</button>
      <button type="button" @click="profile.modules.splice(i,1)">隐藏</button>
    </div>
    <button type="button" v-for="key in hiddenModules" @click="profile.modules.push(key)">显示{{ moduleNames[key] }}</button>
  </fieldset>
  <fieldset class="module aligned" :disabled="!editable">
    <h2>文章专栏</h2>
    <div class="portal-column" v-for="(s,index) in profile.series">
      <div class="series-settings">
        <label>专栏名称<input v-model="s.name" maxlength="60" required></label>
        <label>地址标识<input v-model="s.slug" maxlength="64" pattern="[a-z0-9]+(-[a-z0-9]+)*" placeholder="留空由系统生成"></label>
        <label class="series-introduction">专栏简介<textarea v-model="s.intro" maxlength="1000" rows="3"></textarea></label>
      </div>
      <!-- $event 包含刚选中的文章，s 指向正在编辑的专栏。对应函数 chapter 在 interactions/home-tools-admin.js 中。 -->
      <select @change="chapter($event,s)"><option value="">选择公开文章添加章节</option><option v-for="post in post_options" :value="post.id">{{ post.title }}</option></select>
      <button type="button" @click="profile.series.splice(index,1)">移除专栏</button>
      <div class="portal-ops" v-for="(id,i) in s.posts"><strong>{{ i+1 }}. {{ postTitle(id) }}</strong>
        <button type="button" @click="move(s.posts,i,i-1)">上移</button><button type="button" @click="move(s.posts,i,i+1)">下移</button><button type="button" @click="s.posts.splice(i,1)">移除</button>
      </div>
    </div>
    <button type="button" v-if="editable" @click="profile.series.push({name:'',posts:[],slug:'',intro:''})">添加专栏</button>
  </fieldset>
  <div class="portal-ops" v-if="editable">
    <button type="button" @click="exportAdmin">导出首页与导航配置</button>
    <label>载入站点配置<input type="file" accept=".json" @change="importAdmin"></label>
  </div>
  <div class="submit-row" v-if="editable"><input type="submit" class="default" value="保存"></div>
</form>
</div>
</template>
