<template>
  <!-- 后端只提供目录、文件版本和账号进度，阅读器按需请求当前章节或 PDF 页面。 -->
  <ebook-reader :book="book" :chapters="chapters" :owner="book_owner" :initial="book_progress" :csrf="csrf" />
</template>
