<script setup>
defineProps({
  name: {
    type: String,
    required: true,
  },
  size: {
    type: Number,
    default: 13,
  },
  filled: {
    type: Boolean,
    default: false,
  },
});
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
    stroke-linecap="round"
    stroke-linejoin="round"
    class="ghost-icon"
    aria-hidden="true"
  >
    <!-- Pin -->
    <template v-if="name === 'pin'">
      <path d="M5.5 2.5h5l-.8 3.6 2.1 2.1v1.1H8.6v4.2L8 14.5l-.6-1V9.3H4.2V8.2l2.1-2.1-.8-3.6Z" :fill="filled ? 'currentColor' : 'none'" />
    </template>
    <!-- Passthrough / Click-through target -->
    <template v-else-if="name === 'passthrough'">
      <circle cx="8" cy="8" r="5.5" stroke-dasharray="2.4 2" />
      <circle cx="8" cy="8" r="1.8" :fill="filled ? 'currentColor' : 'none'" />
    </template>
    <!-- Stealth / Ghost eye-off -->
    <template v-else-if="name === 'stealth'">
      <path d="M2 8s2.2-3.5 6-3.5S14 8 14 8s-2.2 3.5-6 3.5S2 8 2 8Z" />
      <circle cx="8" cy="8" r="1.6" />
      <path d="M3 13 13 3" />
    </template>
    <!-- Collapse / Dock to edge -->
    <template v-else-if="name === 'collapse'">
      <path d="M3.5 8h9" />
      <path d="M9.5 5 12.5 8l-3 3" />
    </template>
    <!-- Settings gear -->
    <template v-else-if="name === 'settings'">
      <circle cx="8" cy="8" r="2.2" />
      <path d="M8 2.2v1.3M8 12.5v1.3M2.2 8h1.3M12.5 8h1.3M3.9 3.9l.9.9M11.2 11.2l.9.9M12.1 3.9l-.9.9M4.8 11.2l-.9.9" />
    </template>
    <!-- Star -->
    <template v-else-if="name === 'star'">
      <path d="M8 2.2 9.7 5.7l3.8.5-2.75 2.7.65 3.8L8 10.9 4.6 12.7l.65-3.8L2.5 6.2l3.8-.5L8 2.2Z" :fill="filled ? 'currentColor' : 'none'" />
    </template>
    <!-- Check -->
    <template v-else-if="name === 'check'">
      <path d="M3.5 8.3 6.5 11.2 12.5 5" />
    </template>
    <!-- Circle unread -->
    <template v-else-if="name === 'circle'">
      <circle cx="8" cy="8" r="4.2" />
    </template>
    <!-- Close / Delete -->
    <template v-else-if="name === 'close'">
      <path d="M4.2 4.2 11.8 11.8M11.8 4.2 4.2 11.8" />
    </template>
    <!-- Back -->
    <template v-else-if="name === 'back'">
      <path d="M10.5 3.5 6 8l4.5 4.5" />
    </template>
    <!-- Plus -->
    <template v-else-if="name === 'plus'">
      <path d="M8 3.5v9M3.5 8h9" />
    </template>
    <!-- Grip dots -->
    <template v-else-if="name === 'grip'">
      <circle cx="5.5" cy="5.5" r="0.8" fill="currentColor" stroke="none" />
      <circle cx="5.5" cy="10.5" r="0.8" fill="currentColor" stroke="none" />
      <circle cx="10.5" cy="5.5" r="0.8" fill="currentColor" stroke="none" />
      <circle cx="10.5" cy="10.5" r="0.8" fill="currentColor" stroke="none" />
    </template>
    <!-- Zap (Cloudflare) -->
    <template v-else-if="name === 'zap'">
      <path d="M9 1.8 3.6 8.8H8L7 14.2l5.4-7H8L9 1.8Z" />
    </template>
    <!-- RSS -->
    <template v-else-if="name === 'rss'">
      <path d="M3.2 12.8a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z" fill="currentColor" stroke="none" />
      <path d="M3.2 7.8a5 5 0 0 1 5 5" />
      <path d="M3.2 3.8a9 9 0 0 1 9 9" />
    </template>
    <!-- Monitor -->
    <template v-else-if="name === 'monitor'">
      <rect x="2" y="2.6" width="12" height="8.4" rx="1.4" />
      <path d="M5.5 13.5h5M8 11v2.5" />
    </template>
    <!-- Bell -->
    <template v-else-if="name === 'bell'">
      <path d="M12 10.8V7a4 4 0 1 0-8 0v3.8L2.6 12.4h10.8L12 10.8Z" />
      <path d="M6.6 12.4a1.4 1.4 0 0 0 2.8 0" />
    </template>
    <!-- Send / Code -->
    <template v-else-if="name === 'send'">
      <path d="M13.5 2.5 7 9M13.5 2.5 9.4 13.5 7 9 2.5 6.6 13.5 2.5Z" />
    </template>
    <!-- Terminal -->
    <template v-else-if="name === 'terminal'">
      <path d="M3 4.5 6.5 8 3 11.5M8 11.5h5" />
    </template>
    <!-- Search -->
    <template v-else-if="name === 'search'">
      <circle cx="7" cy="7" r="4.2" />
      <path d="M10.2 10.2 13.5 13.5" />
    </template>
    <!-- Chart / Market -->
    <template v-else-if="name === 'chart'">
      <path d="M2.2 12.2 6 8.2l2.8 2.4L13.8 4.4" />
      <path d="M10.8 4.4h3v3" />
    </template>
  </svg>
</template>

<style scoped>
.ghost-icon {
  display: block;
  flex-shrink: 0;
}
</style>
