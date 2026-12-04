<script setup>
import { computed } from 'vue';

const props = defineProps({
  status: {
    type: String,
    default: 'healthy', // healthy | elevated | high | info | muted
  },
  label: {
    type: String,
    default: '',
  },
  pulse: {
    type: Boolean,
    default: false,
  },
});

const colorVar = computed(() => {
  switch (props.status) {
    case 'high':
    case 'danger':
      return 'var(--status-danger)';
    case 'elevated':
    case 'warning':
      return 'var(--status-warning)';
    case 'info':
      return 'var(--accent)';
    case 'muted':
      return 'var(--text-muted)';
    default:
      return 'var(--status-success)';
  }
});
</script>

<template>
  <span class="status-indicator">
    <span
      class="status-dot"
      :class="{ 'ghost-pulse': pulse }"
      :style="{
        backgroundColor: colorVar,
        boxShadow: `0 0 8px ${colorVar}`,
      }"
    />
    <span v-if="label" class="status-label">{{ label }}</span>
  </span>
</template>

<style scoped>
.status-indicator {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
  transition: background-color 260ms ease, box-shadow 260ms ease;
}

.status-label {
  font-size: 11px;
  font-weight: 500;
  color: var(--text-secondary);
  white-space: nowrap;
  letter-spacing: 0.01em;
}
</style>
