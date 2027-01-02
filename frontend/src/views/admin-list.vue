<template>
<!-- 后台模型列表根据当前过滤、排序和权限显示可用的列与批量动作。
     StudioLists 提供可用动作，studio-list.js 管理勾选。单行动作绑定独立表单，避免连带提交批量选择。 -->
<nav class="object-tools" aria-label="管理操作" v-if="add_url || home_tools_url || public_url_settings || model_key==='librarybook'">
  <a v-if="public_url_settings" :href="public_url_settings">网站公网地址</a>
  <a v-if="home_tools_url" :href="home_tools_url">首页工具</a>
  <a v-if="model_key==='librarybook'" href="/library/" target="_blank" rel="noopener">查看图书馆 ↗</a>
  <a v-if="add_url" :href="add_url" class="studio-button primary"><nav-icon name="Plus" :size="17"/>{{ add_label }}</a>
</nav>
<div class="module" id="changelist" :class="filters.length ? 'filtered' : ''">
  <details v-if="filters.length" id="changelist-filter" open>
    <summary><nav-icon name="SlidersHorizontal" :size="17"/>筛选条件<nav-icon name="ChevronDown" :size="16"/></summary>
    <nav aria-label="筛选选项">
      <div class="filter-controls">
        <a :href="facets">{{ facets_label }}</a>
        <a v-if="clear_filters" :href="clear_filters">重置筛选</a>
      </div>
      <details v-for="filter in filters" :key="filter.key" :data-filter-title="filter.title" open>
        <summary>{{ filter.title }}</summary>
        <ul><li v-for="item in filter.items" :class="{selected:item.selected}">
          <a :href="item.url" :aria-current="item.selected?'true':null">{{ item.label }}<span v-if="filter.counts">{{ filter.counts[item.value] || 0 }}</span></a>
        </li></ul>
      </details>
    </nav>
  </details>
  <div class="changelist-form-container">
    <div id="toolbar" v-if="searchable">
      <!-- 搜索用 GET 改变显示的记录范围；下面两种 POST 表单才会请求修改记录。 -->
      <form id="changelist-search" method="get" role="search">
        <label for="searchbar"><nav-icon name="Search"/><span class="sr">搜索{{ singular }}</span></label>
        <input type="search" name="q" :value="query" id="searchbar" :placeholder="'搜索'+singular">
        <button type="submit" class="studio-button primary">搜索</button>
        <input v-for="parameter in filter_parameters" type="hidden" :name="parameter.name" :value="parameter.value">
      </form>
    </div>
    <nav class="toplinks" v-if="hierarchy.length" aria-label="按更新日期筛选"><span>更新日期</span>
      <template v-for="item in hierarchy"><a v-if="item.url" :href="item.url" :class="{'date-back':item.back}">{{ item.label }}</a>
        <span v-else>{{ item.label }}</span></template>
    </nav>
    <!-- 单行操作使用 quick-change，批量操作使用 changelist-form。排查某个按钮提交了什么，先看它属于哪个表单。 -->
    <form id="quick-change" method="post" @submit="quickSubmit">
      <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
      <input type="hidden" name="list_return" :value="list_return">
    </form>
    <form id="changelist-form" method="post">
      <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
      <input type="hidden" name="list_return" :value="list_return">
      <div class="actions" v-if="actions.length && rows.length">
        <label><select aria-label="批量操作" name="action" v-model="action" required>
          <option value="">批量操作</option>
          <option v-for="[key,label] in availableActions" :key="key" :value="key">{{ label }}</option>
        </select></label>
        <input type="hidden" name="select_across" :value="across?'1':'0'">
        <button type="submit" class="button" :disabled="!action || !selected.size" name="index" value="0">执行</button>
        <span class="action-counter" aria-live="polite">已选 {{ across ? total : selected.size }} / {{ total }} 项</span>
        <button v-if="all && !across && total>rows.length" class="select-range" type="button" @click="across=true">选择全部 {{ total }} 项</button>
        <button v-if="selected.size" class="select-range" type="button" @click="togglePage(false)">清空选择</button>
      </div>
      <div class="results" v-if="rows.length">
        <table id="result_list" :aria-label="singular"><thead><tr>
          <th v-if="actions.length" scope="col" class="action-checkbox-column">
            <input type="checkbox" id="action-toggle" aria-label="选择本页全部记录" :checked="all"
                   :indeterminate="selected.size>0 && !all" @change="togglePage($event.target.checked)">
          </th>
          <th v-for="heading in columns" scope="col" :aria-sort="heading.sorted ? heading.order : null" :class="['column-'+heading.key,heading.url?'sortable':'',heading.sorted?'sorted '+heading.order:'']">
            <a v-if="heading.url" :href="heading.url">{{ heading.label }}<nav-icon v-if="heading.sorted" :name="heading.order==='ascending'?'ArrowUp':'ArrowDown'" :size="14"/></a>
            <span v-else>{{ heading.label }}</span>
            <a v-if="heading.sorted && request.GET.o" class="sortremove" :href="heading.reset" aria-label="恢复默认排序"><nav-icon name="X" :size="14"/></a>
          </th>
        </tr></thead><tbody>
          <tr v-for="(row,index) in rows" :key="row.id">
            <td v-if="actions.length" class="action-checkbox">
              <input type="checkbox" class="action-select" name="_selected_action" :value="row.id"
                     :checked="selected.has(row.id)" @click="toggleRow($event,index)" :aria-label="'选择 '+row.name">
            </td>
            <!-- row 是一条记录，cell 是其中一列。列的具体显示方式由这段分支决定，勾选范围则在 interactions/studio-list.js 里计算。 -->
            <template v-for="(cell, i) in row.cells">
              <th v-if="i === 0" :class="'field-'+columns[i].key">
                <a :href="row.url" v-html="cell"></a>
              </th>
              <td v-else-if="row.quick[columns[i].key]" :data-label="columns[i].label" :class="'field-'+columns[i].key">
                <button class="quick-state" type="submit" form="quick-change" name="quick"
                        :value="row.quick[columns[i].key].value" :title="row.quick[columns[i].key].label"
                        :aria-label="row.name+'，'+row.quick[columns[i].key].label" v-html="cell"></button>
              </td>
              <!-- 分享地址含临时令牌，复制时只写入剪贴板，不触发实际下载。 -->
              <td :data-label="columns[i].label" v-else-if="columns[i].key === 'share_link'" class="field-share_link"><drive-share :value="cell"></drive-share></td>
              <td v-else :data-label="columns[i].label" :class="['field-'+columns[i].key, ['created','share_until','updated','publish_at'].includes(columns[i].key) ? 'nowrap' : '']" v-html="cell"></td>
            </template>
          </tr>
        </tbody></table>
      </div>
      <p v-else class="studio-empty">{{ query || clear_filters ? '没有符合条件的记录。' : '暂无记录。' }} <a v-if="query || clear_filters" :href="request.path">查看全部</a></p>
      <p class="paginator"><a v-if="previous_page" :href="previous_page">上一页</a>
        <span v-if="previous_page || next_page" class="this-page">{{ page_number }}</span>
        <a v-if="next_page" :href="next_page">下一页</a> {{ total }} {{ singular }}</p>
    </form>
  </div>
</div>
</template>
