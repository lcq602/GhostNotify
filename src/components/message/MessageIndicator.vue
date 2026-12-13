<script setup>
import { computed, onBeforeUnmount, ref } from 'vue';
import { isTauriRuntime, safeInvoke } from '../../services/tauriBridge';

const props = defineProps({
  dockEdge: {
    type: String,
    default: 'right',
  },
  unreadCount: {
    type: Number,
    default: 0,
  },
  criticalCount: {
    type: Number,
    default: 0,
  },
  offsetRatio: {
    type: Number,
    default: 0.5,
  },
});

const emit = defineEmits(['expand', 'update-offset']);
const pillEl = ref(null);
const dragging = ref(false);
const isHovered = ref(false);

let hoverExpandTimer = null;
let longPressTimer = null;
let suppressExpandUntil = Date.now() + 450;

const isHorizontal = computed(() => props.dockEdge === 'top' || props.dockEdge === 'bottom');

const pillStyle = computed(() => {
  const r = Math.min(1, Math.max(0, Number(props.offsetRatio) ?? 0.5));
  if (isHorizontal.value) {
    return { left: `calc(60px + (100% - 120px) * ${r})`, transform: 'translateX(-50%)' };
  }
  return { top: `calc(56px + (100% - 112px) * ${r})`, transform: 'translateY(-50%)' };
});

function clearTimers() {
  if (hoverExpandTimer) {
    clearTimeout(hoverExpandTimer);
    hoverExpandTimer = null;
  }
  if (longPressTimer) {
    clearTimeout(longPressTimer);
    longPressTimer = null;
  }
}

function handlePointerEnter() {
  isHovered.value = true;
  if (hoverExpandTimer) {
    clearTimeout(hoverExpandTimer);
    hoverExpandTimer = null;
  }
  if (dragging.value || Date.now() < suppressExpandUntil) {
    return;
  }
  hoverExpandTimer = window.setTimeout(() => {
    hoverExpandTimer = null;
    if (isHovered.value && !dragging.value && Date.now() >= suppressExpandUntil) {
      emit('expand');
    }
  }, 260);
}

function handlePointerLeave() {
  isHovered.value = false;
  if (hoverExpandTimer) {
    clearTimeout(hoverExpandTimer);
    hoverExpandTimer = null;
  }
  if (!dragging.value) {
    suppressExpandUntil = 0;
  }
}

async function handlePointerDown(e) {
  if (e.button !== 0) return;
  clearTimers();
  const target = e.currentTarget;
  try {
    target?.setPointerCapture?.(e.pointerId);
  } catch {
    // Ignore environments without pointer capture
  }

  const startX = e.clientX;
  const startY = e.clientY;
  const startRatio = Math.min(1, Math.max(0, Number(props.offsetRatio) ?? 0.5));
  let moved = false;
  let longPressed = false;
  let active = true;
  let rafPending = false;
  let startCursor = null;

  if (isTauriRuntime()) {
    safeInvoke('get_cursor_physical_pos', {}, null)
      .then((pos) => {
        if (active && Array.isArray(pos) && pos.length === 2) {
          startCursor = pos;
        }
      })
      .catch(() => {});
  }

  longPressTimer = window.setTimeout(() => {
    longPressTimer = null;
    longPressed = true;
    dragging.value = true;
  }, 180);

  const performDragStep = async (ev) => {
    if (!active) return;
    if (isTauriRuntime() && startCursor) {
      const nextRatio = await safeInvoke(
        'drag_docked_pill',
        {
          edge: props.dockEdge,
          startRatio,
          startCx: startCursor[0],
          startCy: startCursor[1],
        },
        null,
      ).catch(() => null);
      if (typeof nextRatio === 'number' && !Number.isNaN(nextRatio)) {
        emit('update-offset', nextRatio);
        return;
      }
    }
    const span = isHorizontal.value
      ? Math.max(1, window.innerWidth - 120)
      : Math.max(1, window.innerHeight - 112);
    const delta = isHorizontal.value ? ev.clientX - startX : ev.clientY - startY;
    const nextRatio = Math.min(1, Math.max(0, startRatio + delta / span));
    emit('update-offset', Math.round(nextRatio * 1000) / 1000);
  };

  const onMove = (ev) => {
    const dx = ev.clientX - startX;
    const dy = ev.clientY - startY;
    if (!moved && (Math.abs(dx) > 4 || Math.abs(dy) > 4)) {
      moved = true;
      if (longPressTimer) {
        clearTimeout(longPressTimer);
        longPressTimer = null;
      }
      dragging.value = true;
    }
    if ((moved || longPressed) && !rafPending) {
      rafPending = true;
      window.requestAnimationFrame(async () => {
        rafPending = false;
        await performDragStep(ev);
      });
    }
  };

  const cleanup = (ev) => {
    active = false;
    if (longPressTimer) {
      clearTimeout(longPressTimer);
      longPressTimer = null;
    }
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    try {
      if (ev?.pointerId != null && target?.hasPointerCapture?.(ev.pointerId)) {
        target.releasePointerCapture(ev.pointerId);
      }
    } catch {
      // Ignore
    }
  };

  const onUp = (ev) => {
    const wasDragAction = moved || longPressed || dragging.value;
    cleanup(ev);
    dragging.value = false;
    if (wasDragAction) {
      // Keep the pill at its dragged spot without popping open immediately
      suppressExpandUntil = Date.now() + 1400;
      if (isTauriRuntime()) {
        safeInvoke('save_window_geometry', {}, null).catch(() => {});
      }
    } else {
      emit('expand');
    }
  };

  const onCancel = (ev) => {
    cleanup(ev);
    dragging.value = false;
    suppressExpandUntil = Date.now() + 800;
  };

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancel);
}

onBeforeUnmount(() => {
  clearTimers();
});

defineExpose({ pillEl });
</script>

<template>
  <button
    ref="pillEl"
    type="button"
    class="edge-indicator"
    :class="[`edge-${dockEdge}`, { 'has-unread': unreadCount > 0, 'is-critical': criticalCount > 0, dragging }]"
    :style="pillStyle"
    title="移到此处或点击展开 · 长按选中拖动位置"
    @pointerenter="handlePointerEnter"
    @pointerleave="handlePointerLeave"
    @keydown.enter.prevent="emit('expand')"
    @keydown.space.prevent="emit('expand')"
    @pointerdown="handlePointerDown"
  >
    <span class="indicator-bar" />
    <span v-if="unreadCount > 0" class="indicator-count tabular-nums">{{ unreadCount }}</span>
  </button>
</template>

<style scoped>
.edge-indicator {
  position: fixed;
  z-index: 40;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  border: 1px solid rgba(255, 255, 255, 0.22);
  background: rgba(var(--glass-rgb), 0.88);
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  box-shadow:
    0 8px 24px rgba(0, 0, 0, 0.48),
    0 0 0 1px rgba(var(--glass-rgb), 0.35);
  cursor: pointer;
  pointer-events: auto;
  touch-action: none;
  user-select: none;
  padding: 0;
  transition:
    background-color 180ms ease,
    border-color 180ms ease,
    box-shadow 180ms ease,
    width 200ms var(--ease-spring),
    height 200ms var(--ease-spring);
}

.edge-indicator.dragging {
  cursor: grabbing;
  border-color: var(--accent);
  box-shadow:
    0 8px 26px rgba(0, 0, 0, 0.56),
    0 0 0 2px var(--accent-soft);
}

.edge-indicator.edge-right {
  right: 0;
  width: 14px;
  height: 96px;
  border-radius: 10px 0 0 10px;
  border-right: none;
  flex-direction: column;
}

.edge-indicator.edge-right:hover,
.edge-indicator.edge-right.dragging {
  width: 20px;
  border-color: var(--accent);
}

.edge-indicator.edge-left {
  left: 0;
  width: 14px;
  height: 96px;
  border-radius: 0 10px 10px 0;
  border-left: none;
  flex-direction: column;
}

.edge-indicator.edge-left:hover,
.edge-indicator.edge-left.dragging {
  width: 20px;
  border-color: var(--accent);
}

.edge-indicator.edge-top {
  top: 0;
  height: 14px;
  width: 104px;
  border-radius: 0 0 10px 10px;
  border-top: none;
  flex-direction: row;
}

.edge-indicator.edge-top:hover,
.edge-indicator.edge-top.dragging {
  height: 20px;
  border-color: var(--accent);
}

.edge-indicator.edge-bottom {
  bottom: 0;
  height: 14px;
  width: 104px;
  border-radius: 10px 10px 0 0;
  border-bottom: none;
  flex-direction: row;
}

.edge-indicator.edge-bottom:hover,
.edge-indicator.edge-bottom.dragging {
  height: 20px;
  border-color: var(--accent);
}

.edge-indicator.dragging .indicator-bar {
  background: var(--accent);
  box-shadow: 0 0 8px var(--accent);
}

.indicator-bar {
  width: 3px;
  height: 32px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.62);
  transition: background-color 220ms ease, box-shadow 220ms ease;
}

.edge-top .indicator-bar,
.edge-bottom .indicator-bar {
  width: 28px;
  height: 3px;
}

.edge-indicator.has-unread .indicator-bar {
  background: var(--accent);
  box-shadow: 0 0 8px var(--accent);
}

.edge-indicator.is-critical .indicator-bar {
  background: var(--status-danger);
  box-shadow: 0 0 10px var(--status-danger);
}

.indicator-count {
  font-size: 9.5px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1;
}
</style>
