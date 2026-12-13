import { ref, watch } from 'vue';
import { getAppWindow, safeInvoke, safeListen } from '../services/tauriBridge';
import { settingsState, updateSetting } from '../stores/settings';

const isFocused = ref(true);
const isDrawerOpen = ref(true);
const isStealth = ref(false);
const isHoveringPanel = ref(false);
const monitors = ref([]);
const lastHitRects = ref([]);
const lastEscapeRects = ref([]);

let autoHideTimer = null;
let leaveCollapseTimer = null;
let saveGeoTimer = null;
let snapGeoTimer = null;
let suppressHoverUntil = 0;
let suppressAutoLeaveUntil = 0;
let suppressSnapUntil = 0;
const unlisteners = [];
let initialized = false;

export function useDesktopWindow(options = {}) {
  const { onOpenSettings, onMarkAllRead, onClearRead, unreadCountRef } = options;

  function determineMode() {
    if (settingsState.click_through) return 'passthrough';
    if (isStealth.value) return 'stealth';
    if (!isDrawerOpen.value && settingsState.dock_edge !== 'floating') return 'collapsed';
    return 'expanded';
  }

  async function syncHitRegion(payload) {
    if (Array.isArray(payload)) {
      lastHitRects.value = payload;
    } else if (payload && typeof payload === 'object') {
      if (Array.isArray(payload.rects)) lastHitRects.value = payload.rects;
      if (Array.isArray(payload.escapeRects)) lastEscapeRects.value = payload.escapeRects;
    }
    const mode = determineMode();
    await safeInvoke(
      'update_hit_region',
      {
        config: {
          mode,
          dock_edge: settingsState.dock_edge,
          alt_override: settingsState.alt_hover_override,
          rects: lastHitRects.value,
          escape_rects: lastEscapeRects.value,
        },
      },
      null,
    ).catch(() => {});
  }

  function scheduleAutoHideEvaluation() {
    if (autoHideTimer) {
      clearTimeout(autoHideTimer);
      autoHideTimer = null;
    }

    if (!settingsState.auto_hide) {
      isStealth.value = false;
      return;
    }

    const unread = unreadCountRef ? unreadCountRef.value : 0;
    if (unread > 0 || isHoveringPanel.value) {
      isStealth.value = false;
      return;
    }

    const delayMs = Math.max(3, Number(settingsState.auto_hide_delay_sec) || 12) * 1000;
    autoHideTimer = window.setTimeout(() => {
      const currentUnread = unreadCountRef ? unreadCountRef.value : 0;
      if (settingsState.auto_hide && currentUnread === 0 && !isHoveringPanel.value) {
        isStealth.value = true;
        if (settingsState.dock_edge !== 'floating') {
          isDrawerOpen.value = false;
        }
        syncHitRegion();
      }
    }, delayMs);
  }

  function wakeFromStealth(openDrawer = true, graceMs = 1400) {
    isStealth.value = false;
    if (openDrawer) {
      isDrawerOpen.value = true;
      suppressAutoLeaveUntil = Math.max(suppressAutoLeaveUntil, Date.now() + graceMs);
    }
    syncHitRegion();
    scheduleAutoHideEvaluation();
  }

  function toggleStealth(force) {
    const next = typeof force === 'boolean' ? force : !isStealth.value;
    isStealth.value = next;
    if (!next) {
      isDrawerOpen.value = true;
      suppressAutoLeaveUntil = Math.max(suppressAutoLeaveUntil, Date.now() + 1200);
    }
    syncHitRegion();
  }

  async function toggleDrawer(force) {
    const next = typeof force === 'boolean' ? force : !isDrawerOpen.value;
    if (leaveCollapseTimer) {
      clearTimeout(leaveCollapseTimer);
      leaveCollapseTimer = null;
    }

    if (!next && settingsState.dock_edge !== 'floating') {
      // Prevent immediate hover re-open while pointer is still near the collapse button or edge
      suppressHoverUntil = Date.now() + 750;
      suppressSnapUntil = Date.now() + 650;
      isDrawerOpen.value = false;
      syncHitRegion();
      scheduleAutoHideEvaluation();
      await safeInvoke(
        'dock_window',
        { edge: settingsState.dock_edge, offsetRatio: settingsState.drawer_offset_ratio },
        null,
      ).catch(() => {});
      return;
    }

    isDrawerOpen.value = next;
    if (next) {
      isStealth.value = false;
      suppressAutoLeaveUntil = Math.max(suppressAutoLeaveUntil, Date.now() + 1400);
    }
    syncHitRegion();
    scheduleAutoHideEvaluation();
  }

  function setHoveringPanel(hovering) {
    isHoveringPanel.value = hovering;
    if (leaveCollapseTimer) {
      clearTimeout(leaveCollapseTimer);
      leaveCollapseTimer = null;
    }

    if (hovering) {
      if (isStealth.value) {
        isStealth.value = false;
      }
    } else if (
      settingsState.auto_collapse_on_leave &&
      settingsState.dock_edge !== 'floating' &&
      isDrawerOpen.value
    ) {
      const waitMs = Math.max(650, suppressAutoLeaveUntil - Date.now() + 80);
      leaveCollapseTimer = window.setTimeout(() => {
        if (
          !isHoveringPanel.value &&
          settingsState.auto_collapse_on_leave &&
          Date.now() >= suppressAutoLeaveUntil
        ) {
          toggleDrawer(false);
        }
      }, waitMs);
    }

    scheduleAutoHideEvaluation();
  }

  async function startDragging() {
    if (leaveCollapseTimer) {
      clearTimeout(leaveCollapseTimer);
      leaveCollapseTimer = null;
    }
    suppressAutoLeaveUntil = Math.max(suppressAutoLeaveUntil, Date.now() + 1200);
    await safeInvoke('start_window_drag', {}, null).catch(() => {});
  }

  async function startResize(direction) {
    const appWin = getAppWindow();
    if (!appWin) return;
    await appWin.startResizeDragging(direction).catch(() => {});
  }

  async function dockToEdge(edge, ratio = settingsState.drawer_offset_ratio) {
    await updateSetting('dock_edge', edge);
    if (edge !== 'floating') {
      suppressSnapUntil = Date.now() + 650;
      await safeInvoke('dock_window', { edge, offsetRatio: ratio }, null).catch(() => {});
    }
    syncHitRegion();
  }

  async function loadMonitors() {
    const list = await safeInvoke('get_monitors', {}, []).catch(() => []);
    if (Array.isArray(list)) {
      monitors.value = list;
    }
  }

  async function runEdgeSnapCheck() {
    if (Date.now() < suppressSnapUntil) return;
    const res = await safeInvoke(
      'snap_main_window_after_drag',
      {
        currentEdge: settingsState.dock_edge,
        currentRatio: Number(settingsState.drawer_offset_ratio) || 0.5,
      },
      null,
    ).catch(() => null);

    if (!res) return;
    if (res.busy) {
      snapGeoTimer = window.setTimeout(runEdgeSnapCheck, 180);
      return;
    }

    suppressSnapUntil = Date.now() + 450;
    if (res.edge && res.edge !== settingsState.dock_edge) {
      await updateSetting('dock_edge', res.edge);
    }
    if (res.edge && res.edge !== 'floating' && typeof res.offset_ratio === 'number') {
      settingsState.drawer_offset_ratio = Math.round(res.offset_ratio * 1000) / 1000;
    }
    syncHitRegion();
  }

  async function initDesktopWindow() {
    if (initialized) return;
    initialized = true;

    await loadMonitors();

    if (settingsState.dock_edge !== 'floating') {
      suppressSnapUntil = Date.now() + 700;
      await safeInvoke(
        'dock_window',
        { edge: settingsState.dock_edge, offsetRatio: settingsState.drawer_offset_ratio },
        null,
      ).catch(() => {});
    }

    const appWin = getAppWindow();
    if (appWin) {
      const unfocus = await appWin.onFocusChanged(({ payload }) => {
        isFocused.value = Boolean(payload);
      });
      unlisteners.push(unfocus);

      const debouncedSaveGeo = () => {
        if (saveGeoTimer) clearTimeout(saveGeoTimer);
        saveGeoTimer = window.setTimeout(() => {
          safeInvoke('save_window_geometry', {}, null).catch(() => {});
        }, 350);
      };

      const onWindowMoved = () => {
        if (Date.now() < suppressSnapUntil) return;
        if (!isDrawerOpen.value && settingsState.dock_edge !== 'floating') return;
        if (snapGeoTimer) clearTimeout(snapGeoTimer);
        snapGeoTimer = window.setTimeout(runEdgeSnapCheck, 220);
      };

      const unmoved = await appWin.onMoved(onWindowMoved);
      const unresized = await appWin.onResized(debouncedSaveGeo);
      unlisteners.push(unmoved, unresized);
    }

    const uHover = await safeListen('ghost://edge-hover', () => {
      if (Date.now() < suppressHoverUntil) return;
      if (!settingsState.click_through) {
        wakeFromStealth(true, 1100);
      }
    });
    const uWake = await safeListen('ghost://wake-edge', () => {
      wakeFromStealth(true, 1400);
    });
    const uCursorLeft = await safeListen('ghost://cursor-left', () => {
      if (Date.now() < suppressAutoLeaveUntil) return;
      if (
        settingsState.auto_collapse_on_leave &&
        settingsState.dock_edge !== 'floating' &&
        isDrawerOpen.value
      ) {
        isHoveringPanel.value = false;
        toggleDrawer(false);
      }
    });
    const uToggleDrawer = await safeListen('ghost://toggle-drawer', ({ payload }) => {
      if (settingsState.dock_edge === 'floating') return;
      if (typeof payload === 'boolean') {
        toggleDrawer(payload);
      } else {
        toggleDrawer();
      }
    });
    const uHotkeyToggle = await safeListen('ghost://hotkey-toggle-drawer', () => {
      if (settingsState.click_through) {
        updateSetting('click_through', false);
        wakeFromStealth(true);
        return;
      }
      if (settingsState.dock_edge === 'floating') {
        toggleStealth();
      } else if (isStealth.value) {
        wakeFromStealth(true);
      } else {
        toggleDrawer();
      }
    });
    const uTray = await safeListen('ghost://tray-action', ({ payload }) => {
      switch (payload) {
        case 'show':
          if (settingsState.click_through) {
            updateSetting('click_through', false);
          }
          wakeFromStealth(true);
          break;
        case 'toggle_stealth':
          toggleStealth();
          break;
        case 'toggle_click_through':
          updateSetting('click_through', !settingsState.click_through);
          break;
        case 'toggle_always_on_top':
          updateSetting('always_on_top', !settingsState.always_on_top);
          break;
        case 'mark_all_read':
          onMarkAllRead?.();
          break;
        case 'clear_read':
          onClearRead?.();
          break;
        case 'open_settings':
          if (settingsState.click_through) {
            updateSetting('click_through', false);
          }
          wakeFromStealth(true);
          onOpenSettings?.();
          break;
        case 'reset_position':
          dockToEdge(settingsState.dock_edge === 'floating' ? 'right' : settingsState.dock_edge, 0.5);
          wakeFromStealth(true);
          break;
      }
    });
    unlisteners.push(uHover, uWake, uCursorLeft, uToggleDrawer, uHotkeyToggle, uTray);

    trackWatch(
      () => settingsState.dock_edge,
      (edge, prev) => {
        if (edge !== prev) {
          wakeFromStealth(true, 1800);
        }
      },
    );

    trackWatch(
      () => [settingsState.click_through, settingsState.dock_edge, settingsState.alt_hover_override],
      () => syncHitRegion(),
    );

    trackWatch(
      () => [settingsState.auto_hide, settingsState.auto_hide_delay_sec],
      () => scheduleAutoHideEvaluation(),
    );

    if (unreadCountRef) {
      trackWatch(unreadCountRef, (count) => {
        if (count > 0 && isStealth.value) {
          wakeFromStealth(settingsState.auto_expand_drawer);
        } else {
          scheduleAutoHideEvaluation();
        }
      });
    }

    syncHitRegion();
  }

  function trackWatch(...args) {
    unlisteners.push(watch(...args));
  }

  function destroyDesktopWindow() {
    if (autoHideTimer) clearTimeout(autoHideTimer);
    if (leaveCollapseTimer) clearTimeout(leaveCollapseTimer);
    if (saveGeoTimer) clearTimeout(saveGeoTimer);
    if (snapGeoTimer) clearTimeout(snapGeoTimer);
    while (unlisteners.length) {
      const fn = unlisteners.pop();
      try {
        fn?.();
      } catch {
        // ignore
      }
    }
    initialized = false;
  }

  return {
    isFocused,
    isDrawerOpen,
    isStealth,
    isHoveringPanel,
    monitors,
    initDesktopWindow,
    destroyDesktopWindow,
    syncHitRegion,
    wakeFromStealth,
    toggleStealth,
    toggleDrawer,
    setHoveringPanel,
    startDragging,
    startResize,
    dockToEdge,
    loadMonitors,
    scheduleAutoHideEvaluation,
  };
}
