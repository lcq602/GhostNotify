<script setup>
import { computed, onBeforeUnmount, onMounted } from 'vue';
import { destroySettingsStore, isQuiet } from './stores/settings';
import { isRssMessage } from './utils/messageData';
import MessageDrawer from './components/message/MessageDrawer.vue';
import { isTauriRuntime, safeInvoke } from './services/tauriBridge';
import { useSettings } from './composables/useSettings';
import { useSystemInfo } from './composables/useSystemInfo';
import { useMarketTickers } from './composables/useMarketTickers';
import { useMessages } from './composables/useMessages';
import { useDesktopWindow } from './composables/useDesktopWindow';

const { settings, initSettingsStore, updateSetting } = useSettings();
const { startMonitoring, stopMonitoring } = useSystemInfo();
const { startMarketMonitoring, stopMarketMonitoring } = useMarketTickers();
const {
  unreadCount,
  alertUnreadCount,
  criticalUnreadCount,
  initMessagesStore,
  destroyMessagesStore,
  onNewMessageArrived,
  markAllRead,
  clearReadMessages,
} = useMessages();

async function openStandaloneSettings() {
  if (isTauriRuntime()) {
    await safeInvoke('open_settings_window', {}, null).catch(() => {});
  } else {
    window.open('?view=settings', '_blank', 'width=880,height=640');
  }
}

const {
  isFocused,
  isDrawerOpen,
  isStealth,
  initDesktopWindow,
  destroyDesktopWindow,
  syncHitRegion,
  wakeFromStealth,
  toggleStealth,
  toggleDrawer,
  setHoveringPanel,
  startDragging,
  startResize,
} = useDesktopWindow({
  unreadCountRef: computed(() => isQuiet() ? 0 : alertUnreadCount.value),
  onOpenSettings: openStandaloneSettings,
  onMarkAllRead: markAllRead,
  onClearRead: clearReadMessages,
});

let stopIncomingHook = null;

const isPanelVisible = computed(() => (isDrawerOpen.value || settings.dock_edge === 'floating') && !isStealth.value);
const isSystemPanelVisible = computed(() => isPanelVisible.value && settings.top_panel_mode === 'system');

onMounted(async () => {
  await initSettingsStore();
  stopIncomingHook = onNewMessageArrived((msg, reminder) => {
    if (!reminder && isRssMessage(msg)) return;
    if (settings.auto_expand_drawer && !settings.click_through) wakeFromStealth(true);
  });
  await initMessagesStore();
  await initDesktopWindow();
  startMonitoring(isSystemPanelVisible);
  startMarketMonitoring(isPanelVisible);
});

onBeforeUnmount(() => {
  stopIncomingHook?.();
  stopMonitoring();
  stopMarketMonitoring();
  destroyMessagesStore();
  destroyDesktopWindow();
  destroySettingsStore();
});
</script>

<template>
  <main class="ghost-root">
    <MessageDrawer
      :dock-edge="settings.dock_edge"
      :is-open="isDrawerOpen"
      :is-stealth="isStealth"
      :is-focused="isFocused"
      :dim-on-blur="settings.dim_on_blur"
      :always-on-top="settings.always_on_top"
      :click-through="settings.click_through"
      :unread-count="unreadCount"
      :critical-count="criticalUnreadCount"
      :offset-ratio="settings.drawer_offset_ratio"
      @start-drag="startDragging"
      @start-resize="startResize"
      @toggle-pin="updateSetting('always_on_top', !settings.always_on_top)"
      @toggle-click-through="updateSetting('click_through', !settings.click_through)"
      @toggle-stealth="toggleStealth()"
      @toggle-drawer="(val) => toggleDrawer(val)"
      @toggle-settings="openStandaloneSettings"
      @hover-change="setHoveringPanel"
      @update-offset="(ratio) => updateSetting('drawer_offset_ratio', ratio)"
      @hit-rects="syncHitRegion"
    />
  </main>
</template>

<style scoped>
.ghost-root {
  width: 100%;
  height: 100%;
  background: transparent;
}
</style>
