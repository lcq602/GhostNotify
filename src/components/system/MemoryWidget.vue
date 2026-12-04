<script setup>
import ProgressRing from '../common/ProgressRing.vue';
import { useAnimatedNumber } from '../../composables/useAnimatedNumber';

const props = defineProps({
  usage: {
    type: Number,
    default: 0,
  },
  usedGb: {
    type: String,
    default: '0.0',
  },
  totalGb: {
    type: String,
    default: '0.0',
  },
});

const smoothUsage = useAnimatedNumber(() => props.usage);
</script>

<template>
  <div class="metric-cell" :title="`内存 ${usedGb} / ${totalGb} GB`">
    <ProgressRing :value="smoothUsage" :size="54" :stroke-width="4.2" accent-color="var(--status-success)" />
    <div class="metric-meta">
      <span class="metric-title">RAM</span>
      <span class="metric-sub tabular-nums">{{ usedGb }} / {{ totalGb }}G</span>
    </div>
  </div>
</template>

<style scoped>
.metric-cell {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 6px 4px;
  border-radius: 12px;
  transition: transform 220ms var(--ease-spring), background-color 200ms ease;
}

.metric-cell:hover {
  transform: translateY(-1px);
  background: rgba(var(--glass-elevated-rgb), 0.28);
}

.metric-meta {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1px;
  text-align: center;
}

.metric-title {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--text-primary);
}

.metric-sub {
  font-size: 10px;
  color: var(--text-muted);
  white-space: nowrap;
}
</style>
