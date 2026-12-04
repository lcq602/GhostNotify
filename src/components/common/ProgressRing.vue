<script setup>
import { computed } from 'vue';

const props = defineProps({
  value: {
    type: Number,
    default: 0,
  },
  size: {
    type: Number,
    default: 58,
  },
  strokeWidth: {
    type: Number,
    default: 4.5,
  },
  accentColor: {
    type: String,
    default: '',
  },
  subText: {
    type: String,
    default: '%',
  },
});

const clamped = computed(() => Math.min(100, Math.max(0, Number(props.value) || 0)));
const center = computed(() => props.size / 2);
const radius = computed(() => (props.size - props.strokeWidth * 2) / 2);
const circumference = computed(() => 2 * Math.PI * radius.value);
const dashOffset = computed(() => circumference.value * (1 - clamped.value / 100));

const ringColor = computed(() => {
  if (props.accentColor) return props.accentColor;
  if (clamped.value >= 88) return 'var(--status-danger)';
  if (clamped.value >= 70) return 'var(--status-warning)';
  return 'var(--accent)';
});
</script>

<template>
  <div class="ring-wrap" :style="{ width: `${size}px`, height: `${size}px` }">
    <svg :width="size" :height="size" :viewBox="`0 0 ${size} ${size}`" class="ring-svg">
      <circle
        class="ring-track"
        :cx="center"
        :cy="center"
        :r="radius"
        :stroke-width="strokeWidth"
      />
      <circle
        class="ring-progress"
        :cx="center"
        :cy="center"
        :r="radius"
        :stroke-width="strokeWidth"
        :stroke="ringColor"
        :stroke-dasharray="circumference"
        :stroke-dashoffset="dashOffset"
      />
    </svg>
    <div class="ring-center tabular-nums">
      <span class="ring-value-row">
        <span class="ring-num">{{ Math.round(clamped) }}</span>
        <span v-if="subText" class="ring-unit">{{ subText }}</span>
      </span>
    </div>
  </div>
</template>

<style scoped>
.ring-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.ring-svg {
  transform: rotate(-90deg);
  overflow: visible;
}

.ring-track {
  fill: none;
  stroke: rgba(255, 255, 255, 0.08);
}

[data-theme='frost'] .ring-track {
  stroke: rgba(20, 28, 45, 0.09);
}

.ring-progress {
  fill: none;
  stroke-linecap: round;
  transition:
    stroke-dashoffset 520ms var(--ease-spring),
    stroke 300ms ease;
  filter: drop-shadow(0 0 5px rgba(116, 169, 245, 0.22));
}

.ring-center {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  line-height: 1;
}

.ring-value-row {
  display: inline-flex;
  align-items: baseline;
  gap: 1px;
}

.ring-num {
  font-size: 13.5px;
  font-weight: 600;
  letter-spacing: -0.02em;
  color: var(--text-primary);
}

.ring-unit {
  font-size: 9px;
  font-weight: 500;
  color: var(--text-muted);
}
</style>
