<template>
<!-- 显示当前稿和历史版本差异，仅在有变化时提供恢复表单。
     差异字段与恢复表单由 EditorialPages 提供，选中的版本标识随请求提交。 -->
<p><a :href="url('admin:blog_post_versions', post?.pk)">← 返回版本历史</a></p>
<h2>{{ post?.title }} · {{ date(version?.created, 'Y-m-d H:i:s') }} 的版本</h2>
<!-- 普通字段适合在表格里逐项对照，正文则按行比较。两个 v-if 互相独立，所以同一版本可以同时显示两类变化。 -->
<template v-if="truth(comparison?.fields)">
<table class="version-compare">
  <thead><tr><th scope="col">字段</th><th scope="col">当前内容</th><th scope="col">恢复后的内容</th></tr></thead>
  <tbody>
    <template v-if="truth(comparison?.fields)"><template v-for="field in (comparison?.fields)">
    <tr><th scope="row">{{ field?.label }}</th><td>{{ field?.current }}</td><td>{{ field?.snapshot }}</td></tr>
    </template></template>
  </tbody>
</table>
</template>
<template v-if="truth(comparison?.lines)">
  <h3>正文差异</h3>
  <p><code>-</code> 将移除的行，<code>+</code> 将恢复的行。</p>
  <pre class="version-diff" aria-label="正文差异" tabindex="0"><template v-if="truth(comparison?.lines)"><template v-for="[status, line] in (comparison?.lines)"><span :class="{'diff-add':status==='+','diff-remove':status==='-'}">{{ line }}</span>
</template></template></pre>
  <template v-if="truth(comparison?.truncated)"><p>显示前 500 行差异。恢复会应用该版本的全部内容。</p></template>
</template>
<template v-if="truth(comparison?.fields) || truth(comparison?.lines)">
<!-- 点击恢复时提交到这篇文章自己的版本地址。打开对比页本身只查看差异，不会覆盖当前正文。 -->
<form method="post" :action="url('admin:blog_post_versions', post?.pk)">
  <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
  <input type="hidden" name="base_updated" :value="str(base_updated)">
  <button class="button" type="submit" name="version" :value="str(version?.pk)">恢复该版本内容</button>
</form>
</template><template v-else>
<p>这一版与当前可恢复内容一致。</p>
</template>
</template>
