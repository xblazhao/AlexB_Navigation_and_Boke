<template>
<!-- 删除确认页保留服务器提交的对象列表及 CSRF 令牌，确认后才执行删除。
     确认表单由文章编辑或通用模型控制器提供，动作与对象标识应随确认请求原样提交。 -->
<div :class="{'post-delete-confirm':post_token}">
  <p>{{ message }}</p>
  <ul v-if="objects.length"><li v-for="object in objects">{{ object }}</li></ul>
  <!-- 未写 action 时，浏览器把确认结果交回当前地址。隐藏字段不显示在页面上，但会跟随表单一起提交。 -->
  <form method="post">
    <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
    <input type="hidden" name="post" value="yes">
    <input v-if="post_token" type="hidden" name="post_token" :value="post_token">
    <input v-if="action" type="hidden" name="action" :value="action">
    <input v-for="id in selected" type="hidden" name="_selected_action" :value="id">
    <div><input type="submit" :value="confirm_label"><a :href="cancel" class="button cancel-link">{{ post_token?'取消':'不，返回' }}</a></div>
  </form>
</div>
</template>
