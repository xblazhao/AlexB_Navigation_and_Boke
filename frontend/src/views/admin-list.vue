<template>
<!-- 后台模型列表根据当前过滤、排序和权限显示可用的列与批量动作。
     StudioLists 组装表头和筛选项，list-filters.js 依赖模板中的筛选分组标记。 -->
<nav class="object-tools" aria-label="管理操作" v-if="add_url || home_tools_url || public_url_settings">
  <a v-if="public_url_settings" :href="public_url_settings">网站公网地址</a>
  <a v-if="home_tools_url" :href="home_tools_url">首页工具</a>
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
    <form id="changelist-form" method="post">
      <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
      <input type="hidden" name="list_return" :value="list_return">
      <div class="actions" v-if="actions.length && rows.length">
        <label><select aria-label="批量操作" name="action" required><option value="" selected>批量操作</option>
          <option v-for="action in actions" :value="action[0]">{{ action[1] }}</option></select></label>
        <input type="hidden" name="select_across" value="0" class="select-across">{{ ' ' }}<button type="submit" class="button" title="运行选中的动作" name="index" value="0">执行</button>{{ ' ' }}
        <span class="action-counter" :data-actions-icnt="rows.length">选中了 {{ rows.length }} 个中的 0 个</span>
        <template v-if="total > rows.length">
          <span class="all hidden">选中了全部 {{ total }} 个</span>
          <span class="question hidden"><a href="#" :title="'点击此处选择全部 '+total+' 个对象'">选择全部 {{ total }} 个 {{ singular }}</a></span>
          <span class="clear hidden"><a href="#">清除选中项</a></span>
        </template>
      </div>
      <div class="results" v-if="rows.length">
        <table id="result_list" :aria-label="singular"><thead><tr>
          <th v-if="actions.length" scope="col" class="action-checkbox-column"><div class="text"><span><input type="checkbox" id="action-toggle" aria-label="选择此页面上的所有对象执行操作"></span></div><div class="clear"></div></th>
          <th v-for="heading in columns" scope="col" :aria-sort="heading.sorted ? heading.order : null" :class="['column-'+heading.key,heading.url?'sortable':'',heading.sorted?'sorted '+heading.order:'']">
            <a v-if="heading.url" :href="heading.url">{{ heading.label }}<nav-icon v-if="heading.sorted" :name="heading.order==='ascending'?'ArrowUp':'ArrowDown'" :size="14"/></a>
            <span v-else>{{ heading.label }}</span>
            <a v-if="heading.sorted && request.GET.o" class="sortremove" :href="heading.reset" aria-label="恢复默认排序"><nav-icon name="X" :size="14"/></a>
          </th>
        </tr></thead><tbody>
          <tr v-for="row in rows" :key="row.id">
            <td v-if="actions.length" class="action-checkbox"><input type="checkbox" class="action-select" name="_selected_action" :value="row.id"  :aria-label="'选择此对象执行操作 - '+row.name"></td>
            <template v-for="(cell, i) in row.cells">
              <th v-if="i === 0" :class="'field-'+columns[i].key">
                <a :href="row.url" v-html="cell"></a>
                <a v-if="row.delete_url" class="post-delete-link" :href="row.delete_url"
                   :aria-label="'永久删除《'+row.name+'》'">永久删除</a>
              </th>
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
