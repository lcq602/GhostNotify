<script setup>
defineProps({
  runs: {
    type: Array,
    default: () => [],
  },
});

const emit = defineEmits(['open-link', 'copy-inline']);
</script>

<template>
  <template v-for="(run, idx) in runs" :key="idx">
    <strong v-if="run.kind === 'bold'">{{ run.text }}</strong>
    <code
      v-else-if="run.kind === 'code'"
      class="rich-inline-code"
      title="点击复制"
      @click="emit('copy-inline', run.text, idx)"
    >{{ run.text }}</code>
    <a
      v-else-if="run.kind === 'link'"
      class="rich-link"
      :href="run.url"
      @click.prevent="emit('open-link', run.url)"
    >{{ run.text }}</a>
    <span v-else>{{ run.text }}</span>
  </template>
</template>

<style scoped>
.rich-inline-code {
  font-family: var(--font-mono);
  font-size: 0.92em;
  padding: 1px 5px;
  border-radius: 5px;
  background: rgba(255, 255, 255, 0.08);
  border: 1px solid var(--border-hairline);
  color: var(--text-primary);
  cursor: pointer;
}

.rich-inline-code:hover {
  border-color: var(--accent);
}

.rich-link {
  color: var(--accent);
  text-decoration: underline;
  text-underline-offset: 2px;
  word-break: break-all;
}

.rich-link:hover {
  filter: brightness(1.15);
}
</style>
