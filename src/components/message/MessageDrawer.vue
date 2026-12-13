<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import GlassPanel from '../common/GlassPanel.vue';
import { Pin, Settings, PanelRightClose, EyeOff, Scan, GripVertical } from '@lucide/vue';
import Daybreak from '../common/Daybreak.vue';
import FocusControl from '../common/FocusControl.vue';
import { settingsState } from '../../stores/settings';
import logo from '../../assets/app-logo.png';
import SystemOverview from '../system/SystemOverview.vue';
import MessagePanel from './MessagePanel.vue';
import MessageIndicator from './MessageIndicator.vue';

const props = defineProps({
  dockEdge: {
    type: String,
    default: 'right',
  },
  isOpen: {
    type: Boolean,
    default: true,
  },
  isStealth: {
    type: Boolean,
    default: false,
  },
  isFocused: {
    type: Boolean,
    default: true,
  },
  dimOnBlur: {
    type: Boolean,
    default: true,
  },
  alwaysOnTop: {
    type: Boolean,
    default: true,
  },
  clickThrough: {
    type: Boolean,
    default: false,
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

const emit = defineEmits([
  'start-drag',
  'start-resize',
  'toggle-pin',
  'toggle-click-through',
  'toggle-stealth',
  'toggle-drawer',
  'toggle-settings',
  'hover-change',
  'update-offset',
  'hit-rects',
]);

const shellRef = ref(null);
const indicatorCompRef = ref(null);
const passthroughExitRef = ref(null);
const passthroughBtnRef = ref(null);
let resizeObserver = null;

const isDimmed = computed(() => props.dimOnBlur && !props.isFocused);
const isCollapsed = computed(() => !props.isOpen && props.dockEdge !== 'floating');

const slideTransform = computed(() => {
  if (props.isStealth) {
    switch (props.dockEdge) {
      case 'left':
        return 'translateX(-108%) scale(0.97)';
      case 'top':
        return 'translateY(-108%) scale(0.97)';
      case 'bottom':
        return 'translateY(108%) scale(0.97)';
      case 'right':
      default:
        return 'translateX(108%) scale(0.97)';
    }
  }
  if (isCollapsed.value) {
    switch (props.dockEdge) {
      case 'left':
        return 'translateX(calc(-100% - 16px))';
      case 'top':
        return 'translateY(calc(-100% - 16px))';
      case 'bottom':
        return 'translateY(calc(100% + 16px))';
      case 'right':
      default:
        return 'translateX(calc(100% + 16px))';
    }
  }
  return 'translate3d(0, 0, 0)';
});

function collectEscapeRects() {
  const list = [];
  for (const el of [passthroughExitRef.value, passthroughBtnRef.value]) {
    if (el) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        list.push({ x: r.left, y: r.top, width: r.width, height: r.height });
      }
    }
  }
  return list;
}

function computeStealthPillRect() {
  if (props.dockEdge === 'floating') return [];
  const winW = window.innerWidth || 0;
  const winH = window.innerHeight || 0;
  if (winW <= 0 || winH <= 0) return [];
  const ratio = Math.min(1, Math.max(0, Number(props.offsetRatio) ?? 0.5));
  const isHorizontal = props.dockEdge === 'top' || props.dockEdge === 'bottom';
  if (isHorizontal) {
    const w = 104;
    const h = 14;
    const margin = 60;
    const span = Math.max(0, winW - margin * 2);
    const x = margin + span * ratio - w / 2;
    const y = props.dockEdge === 'top' ? 0 : winH - h;
    return [{ x, y, width: w, height: h }];
  }
  const w = 14;
  const h = 96;
  const margin = 56;
  const span = Math.max(0, winH - margin * 2);
  const x = props.dockEdge === 'left' ? 0 : winW - w;
  const y = margin + span * ratio - h / 2;
  return [{ x, y, width: w, height: h }];
}

function reportHitRects() {
  const escapeRects = collectEscapeRects();

  if (props.isStealth) {
    emit('hit-rects', { rects: computeStealthPillRect(), escapeRects });
    return;
  }

  if (isCollapsed.value) {
    const pillEl = indicatorCompRef.value?.pillEl;
    if (pillEl) {
      const r = pillEl.getBoundingClientRect();
      emit('hit-rects', {
        rects: [{ x: r.left, y: r.top, width: r.width, height: r.height }],
        escapeRects,
      });
      return;
    }
  }

  if (shellRef.value) {
    const r = shellRef.value.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      emit('hit-rects', {
        rects: [{ x: r.left, y: r.top, width: r.width, height: r.height }],
        escapeRects,
      });
      return;
    }
  }

  emit('hit-rects', { rects: [], escapeRects });
}

watch(
  () => [props.isOpen, props.isStealth, props.dockEdge, props.offsetRatio, props.clickThrough],
  async () => {
    await nextTick();
    reportHitRects();
    setTimeout(reportHitRects, 280);
  },
  { immediate: true },
);

onMounted(() => {
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => reportHitRects());
    if (shellRef.value) resizeObserver.observe(shellRef.value);
  }
  window.addEventListener('resize', reportHitRects);
  reportHitRects();
});

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  window.removeEventListener('resize', reportHitRects);
});
</script>

<template>
  <div class="drawer-stage" :class="[`dock-${dockEdge}`]">
    <!-- Sleek Edge Indicator when collapsed -->
    <transition name="fade-slide">
      <MessageIndicator
        v-if="isCollapsed && !isStealth"
        ref="indicatorCompRef"
        :dock-edge="dockEdge"
        :unread-count="unreadCount"
        :critical-count="criticalCount"
        :offset-ratio="offsetRatio"
        @expand="emit('toggle-drawer', true)"
        @update-offset="(val) => emit('update-offset', val)"
      />
    </transition>

    <!-- Main Floating Spatial Surface -->
    <div
      ref="shellRef"
      class="drawer-shell"
      :class="{ 'is-stealth': isStealth, 'is-collapsed': isCollapsed }"
      :style="{ transform: slideTransform }"
      @mouseenter="emit('hover-change', true)"
      @mouseleave="emit('hover-change', false)"
    >
      <GlassPanel :dimmed="isDimmed" :dock-edge="dockEdge">
        <!-- Whisper-quiet micro header & native drag region -->
        <header class="micro-header" data-tauri-drag-region="deep">
          <div class="brand-group" data-tauri-drag-region="deep">
            <img :src="logo" class="brand-icon" alt="" draggable="false" />
            <span v-if="!clickThrough" class="brand-name">GhostDisplay</span>
            <GripVertical v-if="!clickThrough" :size="14" class="drag-grip" />
            <button
              v-if="clickThrough"
              ref="passthroughExitRef"
              type="button"
              class="mode-tag"
              title="当前处于鼠标穿透模式，点击此处关闭（或按住 Alt 临时操作）"
              @click="emit('toggle-click-through')"
            >
              穿透中 · 点此关闭
            </button>
          </div>

          <div class="window-controls">
            <FocusControl />
            <button
              type="button"
              class="icon-btn"
              :class="{ active: alwaysOnTop }"
              title="窗口置顶"
              @click="emit('toggle-pin')"
            >
              <Pin :size="16" :fill="alwaysOnTop ? 'currentColor' : 'none'" />
            </button>
            <button
              ref="passthroughBtnRef"
              type="button"
              class="icon-btn"
              :class="{ active: clickThrough }"
              title="鼠标穿透（开启后仍可点顶部提示或按住 Alt / 右键托盘恢复）"
              @click="emit('toggle-click-through')"
            >
              <Scan :size="16" />
            </button>
            <button
              type="button"
              class="icon-btn"
              title="隐身模式"
              @click="emit('toggle-stealth')"
            >
              <EyeOff :size="16" />
            </button>
            <button
              v-if="dockEdge !== 'floating'"
              type="button"
              class="icon-btn"
              title="收起至屏幕边缘"
              @click="emit('toggle-drawer', false)"
            >
              <PanelRightClose :size="16" />
            </button>
            <button
              type="button"
              class="icon-btn"
              title="设置中心"
              @click="emit('toggle-settings')"
            >
              <Settings :size="16" />
            </button>
          </div>
        </header>

        <!-- Body: System + Message Stream -->
        <div class="drawer-content">
          <Daybreak v-if="settingsState.top_panel_mode === 'today'" class="overview-section today" />
          <SystemOverview v-else-if="settingsState.top_panel_mode !== 'inbox'" class="overview-section" />
          <MessagePanel />
        </div>

        <!-- Subtle frameless window resize handles (West/East/South/Corners) -->
        <div
          class="resize-edge resize-e"
          @mousedown.left.prevent="emit('start-resize', 'East')"
        />
        <div
          class="resize-edge resize-w"
          @mousedown.left.prevent="emit('start-resize', 'West')"
        />
        <div
          class="resize-edge resize-s"
          @mousedown.left.prevent="emit('start-resize', 'South')"
        />
        <div
          class="resize-corner resize-se"
          @mousedown.left.prevent="emit('start-resize', 'SouthEast')"
        />
        <div
          class="resize-corner resize-sw"
          @mousedown.left.prevent="emit('start-resize', 'SouthWest')"
        />
      </GlassPanel>
    </div>
  </div>
</template>

<style scoped>
.drawer-content:has(.composing, .reading) .overview-section { display: none; }
.today { margin: 0 14px 3px; }
.brand-icon { width: 27px; height: 27px; object-fit: cover; pointer-events: none; }
@media (max-width: 395px) {
  .drag-grip { display:none; }
  .window-controls { gap: 0; }
  .brand-icon { width:23px; height:23px; }
}
.drawer-stage {
  position: relative;
  width: 100%;
  height: 100%;
  padding: 12px;
  overflow: hidden;
  pointer-events: none;
}

.drawer-stage.dock-right {
  padding-right: 0;
}

.drawer-stage.dock-left {
  padding-left: 0;
}

.drawer-stage.dock-top {
  padding-top: 0;
}

.drawer-stage.dock-bottom {
  padding-bottom: 0;
}

.drawer-shell {
  width: 100%;
  height: 100%;
  pointer-events: auto;
  visibility: visible;
  transition:
    transform 360ms var(--ease-spring),
    opacity 240ms var(--ease-smooth),
    visibility 0s linear 0s;
  will-change: transform, opacity;
}

.drawer-shell.is-collapsed {
  pointer-events: none;
  visibility: hidden;
  transition:
    transform 340ms var(--ease-spring),
    visibility 0s linear 340ms;
}

.drawer-shell.is-stealth {
  opacity: 0;
  pointer-events: none;
  visibility: hidden;
  transition:
    transform 340ms var(--ease-spring),
    opacity 220ms var(--ease-smooth),
    visibility 0s linear 260ms;
}

.micro-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 11px 13px;
  cursor: grab;
}

.micro-header:active {
  cursor: grabbing;
}

.brand-group {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.drag-grip {
  color: var(--text-muted);
  opacity: 0.65;
}

.brand-name {
  font-family: var(--font-display);
  font-size: 14px;
  font-weight: 600;
  line-height: 1;
  letter-spacing: 0.015em;
  color: var(--text-primary);
  opacity: 0.94;
}

.mode-tag {
  border: 1px solid rgba(226, 170, 91, 0.35);
  font-size: 10px;
  font-weight: 500;
  line-height: 1.2;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--status-warning-soft);
  color: var(--status-warning);
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 150ms ease, transform 150ms ease;
}

.mode-tag:hover {
  background: rgba(226, 170, 91, 0.28);
  transform: translateY(-0.5px);
}

.window-controls {
  display: flex;
  align-items: center;
  gap: 2px;
  opacity: 1;
  transition: opacity 180ms ease;
}

.micro-header:hover .window-controls {
  opacity: 1;
}

.icon-btn {
  width: 29px;
  height: 29px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 11.5px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background-color 150ms ease, color 150ms ease, transform 150ms ease;
}

.icon-btn:hover {
  background: rgba(255, 255, 255, 0.08);
  color: var(--text-primary);
}

.icon-btn.active {
  background: var(--accent-soft);
  color: var(--accent);
}

.drawer-content {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.resize-edge {
  position: absolute;
  z-index: 20;
}

.resize-e {
  top: 24px;
  right: 0;
  bottom: 12px;
  width: 5px;
  cursor: ew-resize;
}

.resize-w {
  top: 24px;
  left: 0;
  bottom: 12px;
  width: 5px;
  cursor: ew-resize;
}

.resize-s {
  left: 12px;
  right: 12px;
  bottom: 0;
  height: 5px;
  cursor: ns-resize;
}

.resize-corner {
  position: absolute;
  width: 12px;
  height: 12px;
  z-index: 25;
}

.resize-se {
  right: 0;
  bottom: 0;
  cursor: nwse-resize;
}

.resize-sw {
  left: 0;
  bottom: 0;
  cursor: nesw-resize;
}
</style>
