<template>
<!-- 后台工作人员查看父评论并发布一条公开回复。
     回复表单及父评论摘要由 StudioModels 提供，评论归属和状态规则在 CommentThreads。 -->
<div id="content-main">
  <div class="module">
    <h2>{{ comment_parent.title }}</h2>
    <div class="form-row">
      <strong>{{ comment_parent.name }}</strong>
      <p>{{ comment_parent.body }}</p>
    </div>
  </div>
  <!-- 上方显示的是回复对象，只有这个 form 里的具名控件会随 POST 发出。父评论的正文不需要再输入一遍。 -->
  <form method="post" class="module aligned">
    <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
    <div class="form-row" :class="reply_error ? 'errors' : ''">
      <p v-if="reply_error" class="errornote" role="alert">{{ reply_error }}</p>
      <label for="studio-comment-reply">回复内容</label>
      <textarea id="studio-comment-reply" name="body" rows="5" cols="45" maxlength="1500" :value="reply_body" required></textarea>
    </div>
    <div class="submit-row">
      <button type="submit" class="default">发布回复</button>
      <a :href="'/admin/blog/comment/' + comment_parent.id + '/change/'">返回评论</a>
    </div>
  </form>
</div>
</template>
