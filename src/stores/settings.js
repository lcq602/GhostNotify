import { computed, reactive, watch } from 'vue';
import { isTauriRuntime, safeInvoke, safeListen } from '../services/tauriBridge';
import { soundPlayer } from '../composables/useSound';

const STORAGE_KEY = 'ghostdisplay.settings.v1';

export const DEFAULT_MESSAGE_CATEGORIES = [
  { id: 'agent', label: 'Agent', enabled: true },
  { id: 'news', label: '新闻', enabled: true },
  { id: 'dev', label: '开发', enabled: true },
  { id: 'system', label: '系统', enabled: true },
  { id: 'custom', label: '自定义', enabled: true },
];

export const DEFAULT_OKX_TICKERS = [
  { inst_id: 'BTC-USDT', label: 'BTC', enabled: true },
  { inst_id: 'ETH-USDT', label: 'ETH', enabled: true },
  { inst_id: 'SOL-USDT', label: 'SOL', enabled: true },
];

export const DEFAULT_SETTINGS = {
  settings_version: 6,
  theme: 'obsidian',
  glass_opacity: 0.9,
  glass_blur: 22,
  accent_color: '#74a9f5',
  font_family: 'Segoe UI Variable',
  font_size: 13,
  sound_enabled: true,
  auto_read_duration_sec: 0,
  auto_hide: false,
  auto_hide_delay_sec: 12,
  auto_expand_drawer: true,
  auto_collapse_on_leave: true,
  dock_edge: 'right',
  target_monitor: 'auto',
  drawer_offset_ratio: 0.5,
  tray_left_click_action: 'settings',
  hotkey_enabled: true,
  hotkey_toggle_drawer: 'Alt+G',
  hotkey_toggle_passthrough: 'Alt+Shift+P',
  always_on_top: true,
  click_through: false,
  alt_hover_override: true,
  dim_on_blur: true,
  skip_taskbar: true,
  max_visible_messages: 12,
  refresh_interval_ms: 2000,
  launch_on_startup: false,
  cloudflare: {
    enabled: false,
    worker_url: '',
    channel: 'stocks',
    client_id: 'ghostdisplay-desktop',
    proxy_mode: 'system',
    proxy: '',
    publish_token: '',
    subscribe_token: '',
  },
  ws_endpoint: '',
  ws_auto_connect: false,
  http_endpoint: '',
  http_poll_interval_sec: 15,
  rss_feeds: [],
  rss_poll_interval_min: 15,
  rss_max_items_per_feed: 5,
  message_categories: DEFAULT_MESSAGE_CATEGORIES.map((c) => ({ ...c })),
  mqtt_sources: [
    {
      id: 'mqtt_default',
      name: '默认 MQTT 源',
      enabled: false,
      worker_url: '',
      channel: 'stocks',
      client_id: 'ghostdisplay-desktop',
      proxy_mode: 'system',
      proxy: '',
      publish_token: '',
      subscribe_token: '',
    },
  ],
  top_panel_mode: 'today',
  focus_until: 0,
  compact_list: false,
  okx_tickers: DEFAULT_OKX_TICKERS.map((t) => ({ ...t })),
  okx_poll_interval_sec: 30,
  okx_change_basis: '24h',
  okx_color_scheme: 'green_up',
  okx_show_high_low: true,
  okx_show_volume: false,
  okx_show_open: false,
};

export const settingsState = reactive({
  ...DEFAULT_SETTINGS,
  cloudflare: { ...DEFAULT_SETTINGS.cloudflare },
  message_categories: DEFAULT_MESSAGE_CATEGORIES.map((c) => ({ ...c })),
  mqtt_sources: DEFAULT_SETTINGS.mqtt_sources.map((s) => ({ ...s })),
  okx_tickers: DEFAULT_OKX_TICKERS.map((t) => ({ ...t })),
});

export function isQuiet() {
  return settingsState.focus_until > Date.now();
}

export function startFocus(minutes) {
  settingsState.focus_until = minutes ? Date.now() + minutes * 60000 : 0;
}

export const configurableCategories = computed(() => {
  const list = Array.isArray(settingsState.message_categories) && settingsState.message_categories.length > 0
    ? settingsState.message_categories
    : DEFAULT_MESSAGE_CATEGORIES;
  return list
    .filter((c) => c && c.id && c.id !== 'all')
    .map((c) => ({
      id: String(c.id).trim(),
      label: String(c.label || c.id).trim() || String(c.id).trim(),
      enabled: c.enabled !== false,
    }));
});

export const filterCategories = computed(() => [
  { id: 'all', label: '全部' },
  ...configurableCategories.value.filter((c) => c.enabled),
]);

export function getCategoryLabel(categoryId) {
  const id = String(categoryId || 'custom').trim().toLowerCase();
  const found = configurableCategories.value.find((c) => c.id.toLowerCase() === id);
  if (found) return found.label;
  if (id === 'stock') return '市场';
  return categoryId || '消息';
}

let initialized = false;
let saveTimer = null;

function hexToRgba(hex, alpha) {
  const clean = String(hex || '').replace('#', '');
  if (clean.length !== 6) return `rgba(116, 169, 245, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  if ([r, g, b].some(Number.isNaN)) return `rgba(116, 169, 245, ${alpha})`;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function applyThemeToDom() {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.setAttribute('data-theme', settingsState.theme || 'obsidian');
  root.style.setProperty('--glass-opacity', String(settingsState.glass_opacity));
  root.style.setProperty('--glass-blur', `${settingsState.glass_blur}px`);

  const accent = settingsState.theme === 'frost' && settingsState.accent_color === DEFAULT_SETTINGS.accent_color
    ? '#255fba' : settingsState.accent_color || DEFAULT_SETTINGS.accent_color;
  root.style.setProperty('--accent', settingsState.theme === 'frost'
    ? `color-mix(in srgb, ${accent} 70%, #101829)` : accent);
  const rgb = [1, 3, 5].map(i => parseInt(accent.slice(i, i + 2), 16));
  const light = rgb[0] * .299 + rgb[1] * .587 + rgb[2] * .114;
  root.style.setProperty('--on-accent', settingsState.theme === 'frost' || light < 145 ? '#fff' : '#0b1426');
  root.style.setProperty('--accent-soft', hexToRgba(accent, 0.14));

  const fontChoice = settingsState.font_family || DEFAULT_SETTINGS.font_family;
  root.style.setProperty(
    '--font-sans',
    `'${fontChoice}', 'Segoe UI', 'Microsoft YaHei UI', 'PingFang SC', system-ui, sans-serif`,
  );
  root.style.setProperty('--msg-font-size', `${settingsState.font_size || 13}px`);

  soundPlayer.enabled = Boolean(settingsState.sound_enabled);
}

function mergeLoadedSettings(rawObj) {
  if (!rawObj || typeof rawObj !== 'object') return;
  const rawCf = rawObj.cloudflare || {};
  const nextCf = {
    ...DEFAULT_SETTINGS.cloudflare,
    ...rawCf,
  };
  const rawCats = Array.isArray(rawObj.message_categories) && rawObj.message_categories.length > 0
    ? rawObj.message_categories.map((c) => ({ ...c }))
    : DEFAULT_MESSAGE_CATEGORIES.map((c) => ({ ...c }));

  const rawMqttSources = Array.isArray(rawObj.mqtt_sources)
    ? rawObj.mqtt_sources.map((s) => ({ ...DEFAULT_SETTINGS.cloudflare, ...s }))
    : [];

  const rawOkxTickers = Array.isArray(rawObj.okx_tickers)
    ? rawObj.okx_tickers
        .filter((t) => t && t.inst_id)
        .map((t) => ({
          inst_id: String(t.inst_id).trim().toUpperCase(),
          label: String(t.label || '').trim(),
          enabled: t.enabled !== false,
        }))
    : DEFAULT_OKX_TICKERS.map((t) => ({ ...t }));

  Object.assign(settingsState, DEFAULT_SETTINGS, rawObj, {
    cloudflare: nextCf,
    message_categories: rawCats,
    mqtt_sources: rawMqttSources,
    okx_tickers: rawOkxTickers,
  });
  if (Number(rawObj.settings_version || 0) < 3) {
    settingsState.auto_collapse_on_leave = true;
  }
  if (Number(rawObj.settings_version || 0) < 4) {
    settingsState.message_categories = settingsState.message_categories
      .filter((c) => c.id !== 'stock')
      .map((c) => (c.id === 'news' && c.label === 'AI 新闻' ? { ...c, label: '新闻' } : c));
    if (settingsState.message_categories.length === 0) {
      settingsState.message_categories = DEFAULT_MESSAGE_CATEGORIES.map((c) => ({ ...c }));
    }
  }
  if (Number(rawObj.settings_version || 0) < 5) {
    if (settingsState.mqtt_sources.length === 0 && String(nextCf.worker_url || '').trim()) {
      settingsState.mqtt_sources = [
        {
          id: 'mqtt_default',
          name: String(nextCf.channel || '').trim()
            ? `MQTT · ${String(nextCf.channel).trim()}`
            : '默认 MQTT 源',
          ...nextCf,
        },
      ];
    }
    settingsState.settings_version = 5;
  }
  if (Number(rawObj.settings_version || 0) < 6) {
    if (!settingsState.top_panel_mode) {
      settingsState.top_panel_mode = 'ticker';
    }
    if (!Array.isArray(settingsState.okx_tickers) || settingsState.okx_tickers.length === 0) {
      settingsState.okx_tickers = DEFAULT_OKX_TICKERS.map((t) => ({ ...t }));
    }
    if (!settingsState.okx_poll_interval_sec) {
      settingsState.okx_poll_interval_sec = 30;
    }
    settingsState.settings_version = 6;
  }
}

export const settingsSave = reactive({ state: 'idle', error: '' });
const pending = new Set();
let saving = null;
let applying = false;
const stops = [];

function applyRemote(patch) {
  applying = true;
  try {
    for (const [key, value] of Object.entries(patch)) {
      if (Object.hasOwn(DEFAULT_SETTINGS, key) && !pending.has(key)) settingsState[key] = value;
    }
    applyThemeToDom();
  } finally {
    applying = false;
  }
}

function scheduleSave(key) {
  if (applying) return;
  pending.add(key);
  settingsSave.state = 'pending';
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void flushSettings(), 180);
}

// Queue writes. Changes made during an IPC round trip go into the next patch.
async function savePending() {
  while (pending.size) {
    clearTimeout(saveTimer);
    const keys = [...pending];
    pending.clear();
    settingsSave.state = 'saving';
    settingsSave.error = '';
    try {
      const patch = Object.fromEntries(keys.map(key => [key, settingsState[key]]));
      if (isTauriRuntime()) {
        await safeInvoke('save_settings', { patch: JSON.parse(JSON.stringify(patch)) });
      } else {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(settingsState));
      }
      settingsSave.state = 'saved';
    } catch (err) {
      keys.forEach(key => pending.add(key));
      settingsSave.state = 'error';
      settingsSave.error = String(err?.message || err || '保存失败');
      return false;
    }
  }
  return true;
}

export function flushSettings() {
  if (!saving) saving = savePending().finally(() => { saving = null; });
  return saving;
}

function receivePreviewSettings(event) {
  if (event.key !== STORAGE_KEY || !event.newValue) return;
  try {
    applyRemote(JSON.parse(event.newValue));
  } catch {
    // Ignore malformed browser preview data.
  }
}

export async function initSettingsStore() {
  if (initialized) return;
  initialized = true;
  if (isTauriRuntime()) {
    try {
      mergeLoadedSettings(await safeInvoke('load_settings'));
      // Legacy versions duplicated the entire settings file (including tokens) in WebView storage.
      try { localStorage.removeItem(STORAGE_KEY); } catch { /* Storage may be disabled. */ }
    } catch (err) {
      settingsSave.state = 'error';
      settingsSave.error = String(err?.message || err);
    }
    stops.push(await safeListen('ghost://settings-updated', ({ payload }) => {
      if (payload) applyRemote(payload);
    }, true));
  } else {
    try {
      mergeLoadedSettings(JSON.parse(localStorage.getItem(STORAGE_KEY)));
    } catch { /* Use defaults if the preview cache is unavailable. */ }
    settingsState.click_through = false;
    window.addEventListener('storage', receivePreviewSettings);
  }
  applyThemeToDom();
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    stops.push(watch(() => settingsState[key], () => scheduleSave(key), { deep: true, flush: 'sync' }));
  }
  stops.push(watch(() => [
    settingsState.theme, settingsState.glass_opacity, settingsState.glass_blur, settingsState.accent_color,
    settingsState.font_family, settingsState.font_size, settingsState.sound_enabled,
  ], applyThemeToDom));
  window.addEventListener('pagehide', flushSettings);
}

export function destroySettingsStore() {
  clearTimeout(saveTimer);
  if (pending.size) void flushSettings();
  window.removeEventListener('storage', receivePreviewSettings);
  window.removeEventListener('pagehide', flushSettings);
  while (stops.length) stops.pop()();
  initialized = false;
}

export async function updateSetting(key, value) {
  if (key === 'launch_on_startup') {
    try {
      settingsState.launch_on_startup = Boolean(await safeInvoke('set_launch_on_startup', { enabled: Boolean(value) }, Boolean(value)));
      return true;
    } catch (err) {
      settingsSave.state = 'error';
      settingsSave.error = String(err?.message || err);
      return false;
    }
  }
  settingsState[key] = value;

  if (key === 'always_on_top') {
    await safeInvoke('set_always_on_top', { onTop: Boolean(value) }, null).catch(() => {});
  } else if (key === 'skip_taskbar') {
    await safeInvoke('set_skip_taskbar', { skip: Boolean(value) }, null).catch(() => {});
  }
}

export function resetSettings() {
  Object.assign(settingsState, {
    ...DEFAULT_SETTINGS,
    rss_feeds: [],
    cloudflare: { ...DEFAULT_SETTINGS.cloudflare },
    message_categories: DEFAULT_MESSAGE_CATEGORIES.map((c) => ({ ...c })),
    mqtt_sources: DEFAULT_SETTINGS.mqtt_sources.map((s) => ({ ...s })),
    okx_tickers: DEFAULT_OKX_TICKERS.map((t) => ({ ...t })),
  });
  applyThemeToDom();
}
