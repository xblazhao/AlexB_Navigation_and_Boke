<template>
<!-- 通过 parts 属性接收按命中拆分的文本，Vue 插值始终转义读者提交的关键词。
     CatalogPages 生成匹配片段，搜索卡片按相同的数据对复用该组件。 -->
<!-- 每个片段是一对值，v-for 把它拆成文字 text 和命中标记 matched。只有命中的部分才需要高亮。 -->
<template v-if="truth(parts)"><template v-for="[text, matched] in (parts)"><template v-if="truth(matched)"><mark>{{ text }}</mark></template><template v-else>{{ text }}</template></template></template>
</template>
