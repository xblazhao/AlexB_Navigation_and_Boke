<template>
  <!-- 后端只提供目录、文件版本和账号进度，阅读器按需请求当前章节或 PDF 页面。 -->
  <!-- 冒号右侧取页面模型里的值，左侧是传给阅读器的属性名。进入 reader/EbookReader.vue 的 defineProps 可继续追踪。 -->
  <ebook-reader :book="book" :chapters="chapters" :owner="book_owner" :initial="book_progress" :csrf="csrf" />
</template>
