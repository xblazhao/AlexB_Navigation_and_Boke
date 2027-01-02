<template>
<!-- 按用途显示内容导入或馆藏上传，馆藏上传允许选择所属书目。
     来源解析和书目校验在 EditorialPages。新增来源类型时核对两种上传表单的参数。 -->
<!-- upload_form 决定给用户看哪种导入说明。下面共用文件上传表单，上传完成得到草稿，不会在这里直接发布。 -->
<template v-if="truth(upload_form)">
<p v-if="perms.blog.add_librarybook"><a class="studio-button" href="/admin/library/upload/">上传可直接阅读的电子书</a></p>
<p>上传 UTF-8 编码的 Markdown 或纯文本文件。系统会创建一篇馆藏草稿，确认内容后在编辑页发布。</p>
</template><template v-else>
<p>导入 Markdown、HTML、Word DOCX 或单篇 Notion ZIP，生成一篇新草稿。AlexB Markdown 会保留合法链接标识、书目、分类、标签、发布时间、文章类型和置顶设置。发布状态始终转换为草稿，避免导入时意外公开；链接标识冲突会提示并停止导入。</p>
<p>文本文件支持 UTF-8，最大 750 KB。DOCX 和 ZIP 最大 8 MB。不会导入图片文件；可在草稿中使用 Markdown 引用外部图片。</p>
</template>
<template v-if="truth(error)"><p class="errornote" role="alert">{{ error }}</p></template>
<form method="post" enctype="multipart/form-data">
  <input type="hidden" name="csrfmiddlewaretoken" :value="csrf">
  <template v-if="truth(upload_form)"><p><label for="id_book">关联书目（可选）:</label> <select name="book" id="id_book"><option value="">独立文章</option><option v-for="item in books" :value="item[0]" :selected="String(item[0]) === selected_book">{{ item[1] }}</option></select></p></template>
  <p><label for="md-file">文章文件</label> <input type="file" id="md-file" name="file"
      :accept="upload_form ? '.md,.markdown,.txt' : '.md,.markdown,.txt,.html,.htm,.docx,.zip'" required></p>
  <button class="button" type="submit">导入草稿</button>
</form>
</template>
