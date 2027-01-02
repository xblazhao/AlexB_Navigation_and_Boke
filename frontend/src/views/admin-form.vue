<template>
<!-- 通用后台编辑表单。字段只读、编辑按钮和历史操作由页面权限决定。
     通用模型使用 StudioModels，文章使用 EditorialPages。脚本依赖表单字段名和写作区标记。 -->
<nav class="object-tools" v-if="tools.length" aria-label="当前记录操作">
  <!-- 查看工具的 method：普通链接用于跳转，有修改动作的按钮则通过独立表单提交，避免顺带保存下面的编辑内容。 -->
  <template v-for="tool in tools" :key="tool.url">
    <form v-if="tool.method==='post'" :action="tool.url" method="post" class="object-tool-form">
      <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
      <button type="submit" :class="tool.css || ''">{{ tool.label }}</button>
    </form>
    <a v-else :href="tool.url" :class="tool.css || ''"
      :target="tool.target || null" :rel="tool.target ? 'noopener' : null">{{ tool.label }}</a>
  </template>
  <details v-if="exports?.length" data-menu>
    <summary>导出文章 <nav-icon name="ChevronDown" :size="15"/></summary>
    <div class="studio-popover"><a v-for="file in exports" :key="file.url" :href="file.url">{{ file.label }}</a></div>
  </details>
</nav>
<div id="content-main">
  <p v-if="reply_disabled_reason" class="help" role="status">{{ reply_disabled_reason }}</p>
  <!-- 冒号让 enctype 根据是否上传文件动态选择。@submit 监听提交，$event 是浏览器给出的事件，送给 sendBook 做上传检查。 -->
  <form method="post" :id="form_id" :enctype="upload ? 'multipart/form-data' : null" novalidate
        @submit="form_id==='librarybook_form' && sendBook($event)">
    <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
    <input v-if="list_return" type="hidden" name="list_return" :value="list_return">
    <input v-if="popup" type="hidden" name="_popup" value="1">
    <template v-if="authoring && editable">
      <input type="hidden" name="base_updated" :value="draft_base_updated">
      <input type="hidden" name="draft_revision" :value="draft_revision">
      <input type="hidden" name="draft_post" :value="draft_post || post_id || 0">
      <!-- 保存时若发现别人也改过这条记录，先展示差异。这里用的是服务端返回的比较结果，而不是本地编辑器的撤销记录。 -->
      <section v-if="edit_conflict" class="editorial-check" aria-labelledby="edit-conflict-title">
        <h2 id="edit-conflict-title">编辑冲突</h2>
        <p role="alert">{{ edit_conflict.message }}</p>
        <p><a :href="edit_conflict.latest_url" target="_blank" rel="noopener">在新窗口打开当前文章</a></p>
        <details v-if="edit_conflict.comparison.fields?.length || edit_conflict.comparison.lines?.length">
          <summary>比较当前文章（−）和本次提交（+）</summary>
          <table v-if="edit_conflict.comparison.fields.length" class="version-compare">
            <thead><tr><th>字段</th><th>当前文章</th><th>本次提交</th></tr></thead>
            <tbody><tr v-for="item in edit_conflict.comparison.fields" :key="item.label">
              <th scope="row">{{ item.label }}</th><td>{{ item.current }}</td><td>{{ item.snapshot }}</td>
            </tr></tbody>
          </table>
          <pre v-if="edit_conflict.comparison.lines.length" class="version-diff" aria-label="正文差异" tabindex="0"><template v-for="[status,line] in edit_conflict.comparison.lines"><span :class="{'diff-add':status==='+','diff-remove':status==='-'}">{{ line }}</span>{{ '\n' }}</template></pre>
        </details>
      </section>
    </template>
    <p v-if="Object.keys(errors).length" role="alert" class="errornote">请更正下面的错误。</p>
    <div>
      <!-- 从这里开始读表单主体：先循环字段组，再循环组内字段，最后看 field.type 选择复选框、只读内容或其他输入控件。 -->
      <fieldset v-for="(section,index) in fieldsets" class="module aligned" :aria-labelledby="section.title ? 'fieldset-0-'+index+'-heading' : null">
        <h2 v-if="section.title" class="fieldset-heading" :id="'fieldset-0-'+index+'-heading'">{{ section.title }}</h2>
        <div v-for="field in section.fields" :class="['form-row','field-'+field.name, errors[field.name] ? 'errors' : '']">
          <ul v-if="errors[field.name]" class="errorlist"><li>{{ errors[field.name] }}</li></ul>
          <div class="flex-container" :class="{'checkbox-row':field.type==='checkbox'}">
            <input v-if="field.type==='checkbox'" type="checkbox" :id="'id_'+field.name" :name="field.name" :checked="field.value" :disabled="!editable">
            <span v-if="field.type==='link-rows'" class="site-link-heading" :id="'id_'+field.name+'_heading'">{{ field.label }}</span>
            <label v-else :class="{required:field.required,'vCheckboxLabel':field.type==='checkbox'}"
                   :for="'id_'+field.name+(field.type==='split-date'?'_0':'')">{{ field.label }}</label>
            <!-- 网盘详情与列表共用复制入口。无有效令牌时只显示状态。 -->
            <div v-if="field.name==='share_link'" class="readonly"><drive-share :value="field.value"></drive-share></div>
            <div v-else-if="field.type==='readonly'" class="readonly" v-html="field.value"></div>
            <div v-else-if="field.type==='link-rows'" class="site-link-editor" role="group" :aria-labelledby="'id_'+field.name+'_heading'">
              <input v-if="editable" type="hidden" :name="field.name+'_rows'" value="1">
              <!-- v-model 使界面和当前行的数据同步；:name 则决定浏览器提交表单时使用的字段名。两者用途不同。 -->
              <div v-for="(row,index) in siteLinks[field.name]" :key="index" class="site-link-row">
                <input v-model="row.label" :id="'id_'+field.name+'_label_'+index" :name="field.name+'_label'"
                       :aria-label="field.label+'第 '+(index+1)+' 项名称'" :readonly="!editable" maxlength="30" placeholder="名称">
                <input v-model="row.url" :name="field.name+'_url'" :aria-label="field.label+'第 '+(index+1)+' 项地址'"
                       :readonly="!editable" maxlength="250" placeholder="/archive/ 或 https://…" spellcheck="false">
                <div v-if="editable" class="site-link-actions">
                  <button type="button" :disabled="index===0" @click="moveSiteLink(field.name,index,-1)" :aria-label="'上移第 '+(index+1)+' 项'">上移</button>
                  <button type="button" :disabled="index===siteLinks[field.name].length-1" @click="moveSiteLink(field.name,index,1)" :aria-label="'下移第 '+(index+1)+' 项'">下移</button>
                  <button type="button" @click="removeSiteLink(field.name,index)" :aria-label="'移除第 '+(index+1)+' 项'">移除</button>
                </div>
              </div>
              <p v-if="siteLinks[field.name].length===0" class="site-link-empty">暂无{{ field.label }}</p>
              <button v-if="editable" type="button" :id="'id_'+field.name+'_add'" :disabled="siteLinks[field.name].length>=15"
                      @click="addSiteLink(field.name)">添加{{ field.label }}</button>
            </div>
            <textarea v-else-if="field.type==='textarea'" :id="'id_'+field.name" :name="field.name" :rows="field.rows || 4"
                      cols="40" :spellcheck="field.name==='body' ? 'false' : null" :maxlength="field.max || null" v-model="field.value" :readonly="!editable"></textarea>
            <div v-else-if="field.type==='select'" class="related-widget-wrapper">
              <select :name="field.name" :id="'id_'+field.name" :multiple="field.multi" :class="field.name==='tags' && editable ? 'selectfilter' : null" :data-field-name="field.label" data-is-stacked="0" :disabled="!editable" :required="field.required"
                      @change="!field.multi && (field.value=$event.target.value)">
                <option v-for="option in field.options" :value="option[0]" :selected="field.multi ? field.value.includes(String(option[0])) : String(field.value ?? '')===String(option[0])">{{ option[1] }}</option>
              </select>
              <a v-if="editable && field.add" :href="field.add" data-popup="yes" class="related-widget-wrapper-link add-related" :id="'add_id_'+field.name" :title="'添加'+field.label">
                <img src="/static/admin/img/icon-addlink.svg" alt="添加"></a>
            </div>
            <p v-else-if="field.type==='split-date'" class="datetime">
              日期：<input type="text" aria-label="发布日期" :name="field.name+'_0'" class="vDateField" size="10" :id="'id_'+field.name+'_0'" :value="field.date" :readonly="!editable">
              <br>时间：<input type="text" aria-label="发布时刻" :name="field.name+'_1'" class="vTimeField" size="8" :id="'id_'+field.name+'_1'" :value="field.time" :readonly="!editable">
            </p>
            <div v-else-if="field.name==='file' && form_id==='librarybook_form'" class="book-upload">
              <template v-if="ebook">
                <input type="hidden" name="ebook_revision" :value="ebook.revision">
                <p>{{ ebook.filename }} · {{ (ebook.size / 1048576).toFixed(2) }} MB</p>
                <label v-if="editable"><input type="checkbox" name="remove_ebook" :disabled="!!bookSelected"> 移除文件和阅读进度，保留书目</label>
              </template>
              <input v-if="editable" type="file" id="id_file" name="file" :accept="field.accept" aria-describedby="help_file"
                     :aria-invalid="!!bookIssue" @change="selectBook">
              <p v-if="bookIssue" role="alert" class="errorlist">{{ bookIssue }}</p>
              <small v-else-if="bookSelected">已选 {{ bookSelected }}</small>
              <small v-if="ebook && editable">留空保留原件。更换文件后读者将从头开始阅读。</small>
              <span v-if="!editable && !ebook">仅书目，暂无文件。</span>
            </div>
            <input v-else-if="field.type!=='checkbox'" :type="field.type || 'text'" :id="'id_'+field.name" :name="field.name" :value="field.type==='file' ? null : field.value"
                   @input="field.type!=='file' && (field.value=$event.target.value)"
                   :class="field.css || 'vTextField'" :maxlength="field.max || null" :required="field.required"
                   :accept="field.accept || null" :readonly="!editable" :aria-describedby="field.help ? 'help_'+field.name : null">
          </div>
          <div v-if="field.name==='introduction' && editable" class="site-introduction-preview">
            <button type="button" :disabled="preview.busy" @click="previewIntroduction">预览 Markdown</button>
            <p v-if="preview.status" role="status">{{ preview.status }}</p>
            <div v-if="preview.html" class="site-introduction-body" v-html="preview.html"></div>
          </div>
          <div v-if="field.help" class="help" :id="'help_'+field.name"><div>{{ field.help }}</div></div>
          <div v-if="field.preview" class="help" v-html="field.preview"></div>
        </div>
      </fieldset>
      <template v-if="authoring">
        <span v-if="editable" hidden data-native="editor"></span>
        <!-- 编辑检查的提示区由 interactions/editorial.js 更新。定位检查按钮时，可以同时搜索这里的 id 和脚本里的选择器。 -->
        <section id="editorial-check" class="editorial-check" aria-labelledby="editorial-title"
         data-check-url="/admin/editor/check/" :data-post-id="post_id || ''" v-if="editable" hidden>
  <h2 id="editorial-title">发布前检查</h2>
  <p>检查摘要、图片替代文字和站内链接。</p>
  <div class="editorial-actions">
    <button type="button" data-check-now>检查当前内容</button>
    <button type="button" data-check-continue hidden>仍然保存</button>
  </div>
  <p data-check-status role="status" tabindex="-1"></p>
  <ul data-check-results hidden></ul>
</section>
      </template>
      <div class="submit-row" v-if="editable || delete_url">
        <div v-if="form_id==='librarybook_form' && bookBusy" role="status" class="book-busy">
          <progress aria-label="上传和处理电子书"></progress>正在上传并处理电子书，请稍候…
        </div>
        <template v-if="editable">
          <input type="submit" :value="form_id==='librarybook_form' && bookSelected ? '保存并公开阅读' : '保存'" class="default" name="_save">
          <input v-if="can_add && !popup" type="submit" value="保存并增加另一个" name="_addanother">
          <input v-if="can_continue && !popup" type="submit" value="保存并继续编辑" name="_continue">
        </template>
        <a v-if="delete_url" :href="delete_url" class="deletelink">{{ authoring?'永久删除':'删除' }}</a>
      </div>
    </div>
  </form>
  <!-- 引用选择独立于文章提交表单，取消或回车搜索均不提交正文。 -->
  <dialog v-if="authoring && editable" class="reference-picker" aria-labelledby="reference-picker-title">
    <header>
      <h2 id="reference-picker-title">插入文章链接</h2>
      <button type="button" aria-label="关闭" data-close-picker><nav-icon name="X"/></button>
    </header>
    <input type="search" placeholder="搜索已发布的文章标题" aria-label="搜索已发布的文章标题" maxlength="140" autofocus>
    <p role="status"></p>
    <ul></ul>
  </dialog>
</div>
</template>
