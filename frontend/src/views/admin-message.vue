<template>
<!-- 用通用样式反馈已完成操作，并提供对应的返回入口。
     根据控制器提供的目标地址生成后续入口，各操作共用同一消息布局。 -->
<!-- 双花括号把 message 当文字显示。只有同时提供了 message_url，下面才会出现可继续操作的链接。 -->
<p>{{ message }}</p>
<p v-if="message_url"><a class="studio-button primary" :href="message_url">{{ message_link }}</a></p>
</template>
