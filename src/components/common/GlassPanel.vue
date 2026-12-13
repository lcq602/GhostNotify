<script setup>
defineProps({
  dimmed: {
    type: Boolean,
    default: false,
  },
  dockEdge: {
    type: String,
    default: 'floating',
  },
});
</script>

<template>
  <section
    class="glass-panel"
    :class="[
      `dock-${dockEdge}`,
      { 'is-dimmed': dimmed },
    ]"
  >
    <span class="ambient-edge-glow" aria-hidden="true" />
    <slot />
  </section>
</template>

<style scoped>
.glass-panel {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  border-radius: var(--radius-shell);
  background:
    radial-gradient(ellipse 95% 48% at 0 0, var(--accent-soft), transparent),
    rgba(var(--glass-rgb), var(--glass-opacity));
  backdrop-filter: blur(var(--glass-blur)) saturate(145%);
  -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(145%);
  border: 1px solid var(--border-subtle);
  box-shadow:
    0 18px 42px -12px rgba(0, 0, 0, 0.56),
    0 4px 14px -4px rgba(0, 0, 0, 0.34),
    var(--inner-glow);
  transition:
    opacity 320ms var(--ease-smooth),
    transform 320ms var(--ease-spring),
    border-color 220ms ease,
    background-color 260ms ease;
  overflow: hidden;
}

.ambient-edge-glow {
  position: absolute;
  top: 0;
  left: 14px;
  right: 14px;
  height: 1.5px;
  background: linear-gradient(90deg, transparent, var(--accent), transparent);
  opacity: 0.52;
  pointer-events: none;
  z-index: 30;
}

.glass-panel.is-dimmed {
  opacity: 0.78;
}

.glass-panel.is-dimmed:hover {
  opacity: 0.98;
}

.glass-panel.dock-right {
  border-top-right-radius: 0;
  border-bottom-right-radius: 0;
  border-right: none;
}

.glass-panel.dock-left {
  border-top-left-radius: 0;
  border-bottom-left-radius: 0;
  border-left: none;
}

.glass-panel.dock-top {
  border-top-left-radius: 0;
  border-top-right-radius: 0;
  border-top: none;
}

.glass-panel.dock-bottom {
  border-bottom-left-radius: 0;
  border-bottom-right-radius: 0;
  border-bottom: none;
}
</style>
