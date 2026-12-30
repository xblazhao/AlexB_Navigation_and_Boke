<template>
<!-- 通过 parts 属性接收按命中拆分的文本，Vue 插值始终转义读者提交的关键词。
     CatalogPages 生成匹配片段，搜索卡片按相同的数据对复用该组件。 -->
<template v-if="truth(parts)"><template v-for="[text, matched] in (parts)"><template v-if="truth(matched)"><mark>{{ text }}</mark></template><template v-else>{{ text }}</template></template></template>
</template>
