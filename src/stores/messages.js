import { computed, reactive, watch } from 'vue';
import {
  createInitialSeedMessages,
  createSimulatedIncomingMessage,
  MessageTransportClient,
  normalizeMessage,
  PRIORITY_ORDER,
} from '../services/messageTransport';
import { safeEmit, safeInvoke, safeListen } from '../services/tauriBridge';
import { soundPlayer } from '../composables/useSound';
import { settingsState } from './settings';

const STORAGE_KEY = 'ghostdisplay.messages.v1';
const RSS_SEEN_STORAGE_KEY = 'ghostdisplay.rss_seen.v1';
const MAX_RSS_SEEN_KEYS = 2000;
const MAX_STORED_MESSAGES = 200;

export const messagesState = reactive({
  items: [],
  activeCategory: 'all',
  unreadOnly: false,
  searchQuery: '',
  selectedId: null,
  transportStatus: {
    wsState: 'idle',
    wsError: '',
    httpState: 'idle',
    httpError: '',
  },
  cloudflareStatus: {
    status: 'disconnected', // disconnected | connecting | connected | error
    error: '',
    lastSeq: 0,
    proxy: null,
  },
  rssStatus: {
    state: 'idle', // idle | syncing | done | error
    lastSyncAt: 0,
    lastAdded: 0,
    error: '',
    feedStatuses: {},
  },
});

const onIncomingHooks = new Set();
const autoReadTimers = new Map();
const seenRssKeys = new Set();
let initialized = false;
let saveTimer = null;
let saveSeenTimer = null;
let unlistenPush = null;
let unlistenCrossWin = [];
let transportClient = null;
let rssTimer = null;

function isRssMessage(raw) {
  return Boolean(
    raw &&
      (String(raw.id || '').startsWith('rss_') ||
        raw.metadata?.feed_url ||
        raw.metadata?.feed_id),
  );
}

function normalizeRssLink(rawLink) {
  const s = String(rawLink || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    u.hash = '';
    return u.toString();
  } catch {
    return s;
  }
}

function extractRssDedupKeys(msg) {
  if (!isRssMessage(msg)) return [];
  const keys = [];
  if (msg.id) keys.push(String(msg.id));
  const link = normalizeRssLink(msg.metadata?.link);
  if (link) keys.push(`link:${link}`);
  const feedKey = String(msg.metadata?.feed_url || msg.source || '').trim();
  const title = String(msg.title || '').trim();
  if (title) keys.push(`title:${feedKey}::${title}`);
  return keys;
}

function persistSeenRssKeys(immediate = false) {
  const list = Array.from(seenRssKeys);
  const trimmed =
    list.length > MAX_RSS_SEEN_KEYS ? list.slice(list.length - MAX_RSS_SEEN_KEYS) : list;
  if (list.length > MAX_RSS_SEEN_KEYS) {
    seenRssKeys.clear();
    trimmed.forEach((k) => seenRssKeys.add(k));
  }
  try {
    localStorage.setItem(RSS_SEEN_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // ignore
  }
  if (saveSeenTimer) {
    clearTimeout(saveSeenTimer);
    saveSeenTimer = null;
  }
  if (immediate) {
    safeInvoke('save_seen_rss_keys', { keys: trimmed }, null).catch(() => {});
  } else {
    saveSeenTimer = setTimeout(() => {
      safeInvoke('save_seen_rss_keys', { keys: trimmed }, null).catch(() => {});
    }, 200);
  }
}

async function initSeenRssKeys() {
  let backendKeys = null;
  try {
    backendKeys = await safeInvoke('load_seen_rss_keys', {}, null);
  } catch {
    backendKeys = null;
  }
  if (Array.isArray(backendKeys)) {
    backendKeys.forEach((k) => {
      if (typeof k === 'string' && k) seenRssKeys.add(k);
    });
  }
  try {
    const localRaw = localStorage.getItem(RSS_SEEN_STORAGE_KEY);
    if (localRaw) {
      const parsed = JSON.parse(localRaw);
      if (Array.isArray(parsed)) {
        parsed.forEach((k) => {
          if (typeof k === 'string' && k) seenRssKeys.add(k);
        });
      }
    }
  } catch {
    // ignore
  }
  // Seed from any RSS messages already saved on disk before upgrade
  let seeded = false;
  for (const item of messagesState.items) {
    for (const k of extractRssDedupKeys(item)) {
      if (!seenRssKeys.has(k)) {
        seenRssKeys.add(k);
        seeded = true;
      }
    }
  }
  if (seeded) {
    persistSeenRssKeys(true);
  }
}

function clearAutoReadTimer(id) {
  const t = autoReadTimers.get(id);
  if (t) {
    window.clearTimeout(t);
    autoReadTimers.delete(id);
  }
}

function scheduleAutoReadTimer(msg) {
  clearAutoReadTimer(msg.id);
  const durSec = msg.durationSec > 0 ? msg.durationSec : Number(settingsState.auto_read_duration_sec) || 0;
  if (!msg.read && durSec > 0) {
    msg.durationSec = durSec;
    const handle = window.setTimeout(() => {
      autoReadTimers.delete(msg.id);
      markAsRead(msg.id, true);
    }, durSec * 1000);
    autoReadTimers.set(msg.id, handle);
  }
}

function persistMessages(immediate = false) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(messagesState.items));
  } catch {
    // ignore
  }
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (immediate) {
    safeInvoke('save_messages', { messages: messagesState.items }, null).catch(() => {});
  } else {
    saveTimer = setTimeout(() => {
      safeInvoke('save_messages', { messages: messagesState.items }, null).catch(() => {});
    }, 250);
  }
}

export function onNewMessageArrived(callback) {
  onIncomingHooks.add(callback);
  return () => onIncomingHooks.delete(callback);
}

function pruneStoredMessages(list) {
  if (!Array.isArray(list) || list.length <= MAX_STORED_MESSAGES) return list;
  // Keep unread & pinned messages first, then newest read entries up to MAX_STORED_MESSAGES
  const priorityKeep = [];
  const readRest = [];
  for (const item of list) {
    if (!item.read || item.pinned) {
      priorityKeep.push(item);
    } else {
      readRest.push(item);
    }
  }
  const remainingSlots = Math.max(0, MAX_STORED_MESSAGES - priorityKeep.length);
  const keptRead = readRest
    .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))
    .slice(0, remainingSlots);
  return [...priorityKeep.slice(0, MAX_STORED_MESSAGES), ...keptRead].sort(
    (a, b) => (b.timestamp || 0) - (a.timestamp || 0),
  );
}

export function addMessage(rawMsg) {
  const msg = normalizeMessage(rawMsg, settingsState.message_categories);
  const existingIdx = messagesState.items.findIndex((m) => m.id === msg.id);
  if (existingIdx >= 0) {
    messagesState.items[existingIdx] = msg;
  } else {
    messagesState.items = pruneStoredMessages([msg, ...messagesState.items]);
  }
  scheduleAutoReadTimer(msg);
  if (!msg.read && settingsState.sound_enabled) {
    soundPlayer.play(msg.priority);
  }
  persistMessages();
  onIncomingHooks.forEach((cb) => cb(msg));
  return msg;
}

export function triggerSimulatedMessage() {
  return addMessage(createSimulatedIncomingMessage());
}

export function markAsRead(id, read = true) {
  const target = messagesState.items.find((m) => m.id === id);
  if (target) {
    target.read = read;
    if (read) clearAutoReadTimer(id);
    persistMessages(true);
  }
}

export function markAllRead() {
  messagesState.items = messagesState.items.map((m) => {
    clearAutoReadTimer(m.id);
    return m.read ? m : { ...m, read: true };
  });
  persistMessages(true);
}

export function markSourceRead(sourceKey) {
  if (!sourceKey || sourceKey === 'all') {
    markAllRead();
    return;
  }
  let changed = false;
  messagesState.items = messagesState.items.map((m) => {
    if (!m.read && getMessageSourceKey(m) === sourceKey) {
      clearAutoReadTimer(m.id);
      changed = true;
      return { ...m, read: true };
    }
    return m;
  });
  if (changed) {
    persistMessages(true);
  }
}

export function clearSourceRead(sourceKey) {
  if (!sourceKey || sourceKey === 'all') {
    clearReadMessages();
    return;
  }
  const before = messagesState.items.length;
  messagesState.items = messagesState.items.filter((m) => {
    const match = getMessageSourceKey(m) === sourceKey;
    if (match && m.read) {
      clearAutoReadTimer(m.id);
      return false;
    }
    return true;
  });
  if (messagesState.items.length !== before) {
    if (messagesState.selectedId && !messagesState.items.some((m) => m.id === messagesState.selectedId)) {
      messagesState.selectedId = null;
    }
    persistMessages(true);
  }
}

export function togglePinMessage(id) {
  const target = messagesState.items.find((m) => m.id === id);
  if (target) {
    target.pinned = !target.pinned;
    persistMessages(true);
  }
}

export function deleteMessage(id) {
  clearAutoReadTimer(id);
  messagesState.items = messagesState.items.filter((m) => m.id !== id);
  if (messagesState.selectedId === id) {
    messagesState.selectedId = null;
  }
  persistMessages(true);
}

export function clearReadMessages() {
  messagesState.items.forEach((m) => {
    if (m.read) clearAutoReadTimer(m.id);
  });
  messagesState.items = messagesState.items.filter((m) => !m.read);
  if (messagesState.selectedId && !messagesState.items.some((m) => m.id === messagesState.selectedId)) {
    messagesState.selectedId = null;
  }
  persistMessages(true);
}

export const unreadCount = computed(
  () => messagesState.items.filter((m) => !m.read).length,
);

export const alertUnreadCount = computed(
  () => messagesState.items.filter((m) => !m.read && !isRssMessage(m)).length,
);

export const criticalUnreadCount = computed(
  () => messagesState.items.filter((m) => !m.read && (m.priority === 'critical' || m.priority === 'high')).length,
);

export function getMessageSourceKey(msg) {
  if (!msg) return 'other';
  const feeds = settingsState.rss_feeds || [];
  const mqttList = settingsState.mqtt_sources || [];

  const feedId = msg.metadata?.feed_id;
  if (feedId && feeds.some((f) => f.id === feedId)) {
    return `rss:${feedId}`;
  }
  const feedUrl = msg.metadata?.feed_url;
  if (feedUrl) {
    const byUrl = feeds.find((f) => f.url === feedUrl);
    if (byUrl) return `rss:${byUrl.id}`;
  }
  const mqttId = msg.metadata?.mqtt_id;
  if (mqttId && mqttList.some((s) => s.id === mqttId)) {
    return `mqtt:${mqttId}`;
  }
  const channel = msg.metadata?.channel;
  if (channel) {
    const byCh = mqttList.find((s) => s.channel === channel);
    if (byCh) return `mqtt:${byCh.id}`;
  }
  return 'other';
}

export function getMessageSourceLabel(msg) {
  if (!msg) return '消息';
  const feeds = settingsState.rss_feeds || [];
  const mqttList = settingsState.mqtt_sources || [];
  const feedId = msg.metadata?.feed_id;
  if (feedId) {
    const f = feeds.find((x) => x.id === feedId);
    if (f) return f.name || f.url;
  }
  const mqttId = msg.metadata?.mqtt_id;
  if (mqttId) {
    const s = mqttList.find((x) => x.id === mqttId);
    if (s) return s.name || s.channel || 'MQTT 源';
  }
  return msg.metadata?.mqtt_name || msg.source || '本地消息';
}

export const sourceFilterTabs = computed(() => {
  const unreadMap = new Map();
  let totalUnread = 0;
  for (const item of messagesState.items) {
    if (!item.read) {
      totalUnread += 1;
      const key = getMessageSourceKey(item);
      unreadMap.set(key, (unreadMap.get(key) || 0) + 1);
    }
  }

  const tabs = [{ id: 'all', label: '全部', kind: 'all', unreadCount: totalUnread }];
  for (const sub of settingsState.mqtt_sources || []) {
    if (sub && sub.id) {
      const id = `mqtt:${sub.id}`;
      tabs.push({
        id,
        label: String(sub.name || sub.channel || 'MQTT 源').trim(),
        kind: 'mqtt',
        enabled: sub.enabled !== false,
        unreadCount: unreadMap.get(id) || 0,
        sourceConfig: sub,
      });
    }
  }
  for (const feed of settingsState.rss_feeds || []) {
    if (feed && feed.id) {
      const id = `rss:${feed.id}`;
      tabs.push({
        id,
        label: String(feed.name || feed.url || 'RSS 源').trim(),
        kind: 'rss',
        enabled: feed.enabled !== false,
        unreadCount: unreadMap.get(id) || 0,
        feedConfig: feed,
      });
    }
  }
  const otherUnread = unreadMap.get('other') || 0;
  const hasOther = messagesState.items.some((item) => getMessageSourceKey(item) === 'other');
  if (hasOther) {
    tabs.push({ id: 'other', label: '本地 / 其他', kind: 'other', enabled: true, unreadCount: otherUnread });
  }
  return tabs;
});

export const filteredMessages = computed(() => {
  const q = String(messagesState.searchQuery || '').trim().toLowerCase();
  const list = messagesState.items.filter((item) => {
    if (
      messagesState.activeCategory !== 'all' &&
      getMessageSourceKey(item) !== messagesState.activeCategory
    ) {
      return false;
    }
    if (messagesState.unreadOnly && item.read) {
      return false;
    }
    if (q) {
      const hay = `${item.title || ''}\n${item.content || ''}\n${item.source || ''}\n${getMessageSourceLabel(item)}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  // Sort: Pinned first -> Critical unread priority boost -> Newest first
  const sorted = [...list].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const aUrgent = !a.read && a.priority === 'critical' ? 1 : 0;
    const bUrgent = !b.read && b.priority === 'critical' ? 1 : 0;
    if (aUrgent !== bUrgent) return bUrgent - aUrgent;
    if (b.timestamp !== a.timestamp) return b.timestamp - a.timestamp;
    return (PRIORITY_ORDER[b.priority] || 0) - (PRIORITY_ORDER[a.priority] || 0);
  });

  const limit = Math.max(1, Number(settingsState.max_visible_messages) || 12);
  return sorted.slice(0, limit);
});

export const selectedMessage = computed(
  () => messagesState.items.find((m) => m.id === messagesState.selectedId) || null,
);

export function connectTransportFromSettings() {
  if (!transportClient) return;
  if (settingsState.ws_endpoint && settingsState.ws_auto_connect) {
    transportClient.connectWebSocket(settingsState.ws_endpoint);
  } else {
    transportClient.disconnectWebSocket();
  }

  if (settingsState.http_endpoint) {
    transportClient.configureHttpPolling(
      settingsState.http_endpoint,
      settingsState.http_poll_interval_sec,
    );
  } else {
    transportClient.stopHttpPolling();
  }
}

export function manualConnectWebSocket(url) {
  transportClient?.connectWebSocket(url);
}

export function manualDisconnectWebSocket() {
  transportClient?.disconnectWebSocket();
}

function mergeIncomingBatch(rawMessages, options = {}) {
  const { silent = false } = options;
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) return 0;
  const existingIds = new Set(messagesState.items.map((m) => m.id));
  const newlyAdded = [];
  let rssKeysUpdated = false;

  for (const raw of rawMessages) {
    const msg = normalizeMessage(raw, settingsState.message_categories);
    const rssKeys = extractRssDedupKeys(msg);
    if (existingIds.has(msg.id) || rssKeys.some((k) => seenRssKeys.has(k))) {
      continue;
    }
    existingIds.add(msg.id);
    if (rssKeys.length > 0) {
      rssKeys.forEach((k) => seenRssKeys.add(k));
      rssKeysUpdated = true;
    }
    newlyAdded.push(msg);
  }

  if (rssKeysUpdated) {
    persistSeenRssKeys(true);
  }

  if (newlyAdded.length > 0) {
    messagesState.items = pruneStoredMessages([...newlyAdded, ...messagesState.items]);
    newlyAdded.forEach((m) => scheduleAutoReadTimer(m));
    const isSilentBatch = silent || newlyAdded.every((m) => isRssMessage(m));
    if (!isSilentBatch && settingsState.sound_enabled) {
      soundPlayer.play(newlyAdded[0].priority);
    }
    persistMessages();
    if (!isSilentBatch) {
      onIncomingHooks.forEach((cb) => cb(newlyAdded[0]));
    }
  }
  return newlyAdded.length;
}

export function reconnectCloudflare() {
  safeInvoke('reconnect_cloudflare', {}, null).catch(() => {});
}

function resolveMqttConfig(sourceConfig = null) {
  return sourceConfig || settingsState.mqtt_sources?.[0] || settingsState.cloudflare;
}

export async function sendCloudflareTest(customPayload = null, sourceConfig = null) {
  const cfg = resolveMqttConfig(sourceConfig);
  return safeInvoke(
    'cloudflare_send_test',
    { config: cfg, payload: customPayload },
    { success: false, message: '当前不在 Tauri 桌面环境中' },
  );
}

export async function checkCloudflareHealth(sourceConfig = null) {
  const cfg = resolveMqttConfig(sourceConfig);
  return safeInvoke(
    'cloudflare_check_health',
    { config: cfg },
    { success: false, message: '当前不在 Tauri 桌面环境中' },
  );
}

export async function fetchCloudflareHistory(limit = 15, sourceConfig = null) {
  const cfg = resolveMqttConfig(sourceConfig);
  const res = await safeInvoke(
    'cloudflare_fetch_messages',
    { config: cfg, limit },
    { success: false, message: '当前不在 Tauri 桌面环境中' },
  );
  const rawList = res?.data?.data?.messages || res?.data?.messages;
  if (res?.success && Array.isArray(rawList)) {
    const msgs = rawList.map((item) =>
      normalizeMessage(
        {
          id: item.id,
          title: item.title || item.source || 'MQTT 消息',
          content: item.content || '',
          source: item.source || cfg?.name || 'MQTT 服务',
          type: item.type,
          category: item.type,
          priority: item.priority,
          timestamp: item.createdAt || item.created_at || Date.now(),
          read: false,
          image: item.image || item.image_url || item.imageUrl,
          images: item.images,
          metadata: {
            ...(item.metadata || {}),
            channel: item.channel || cfg?.channel,
            seq: item.seq,
            mqtt_id: cfg?.id,
            mqtt_name: cfg?.name,
          },
        },
        settingsState.message_categories,
      ),
    );
    mergeIncomingBatch(msgs);
  }
  return res;
}

function emitRssStatus() {
  safeEmit('ghost://rss-status', {
    ...messagesState.rssStatus,
    feedStatuses: { ...(messagesState.rssStatus.feedStatuses || {}) },
  }).catch(() => {});
}

export async function syncRssFeeds() {
  const feeds = (settingsState.rss_feeds || []).filter((f) => f.enabled && f.url);
  if (feeds.length === 0) {
    messagesState.rssStatus.state = 'idle';
    messagesState.rssStatus.error = '';
    emitRssStatus();
    return 0;
  }

  messagesState.rssStatus.state = 'syncing';
  messagesState.rssStatus.error = '';
  const nextStatuses = { ...(messagesState.rssStatus.feedStatuses || {}) };
  for (const f of feeds) {
    nextStatuses[f.id] = { ...(nextStatuses[f.id] || {}), status: 'syncing', error: '' };
  }
  messagesState.rssStatus.feedStatuses = nextStatuses;
  emitRssStatus();

  try {
    const results = await safeInvoke(
      'fetch_all_rss_feeds',
      {
        feeds,
        maxItems: Number(settingsState.rss_max_items_per_feed) || 5,
      },
      [],
    );

    let totalAdded = 0;
    const errors = [];
    const now = Date.now();
    const updatedStatuses = { ...(messagesState.rssStatus.feedStatuses || {}) };

    if (Array.isArray(results)) {
      for (const res of results) {
        const addedCount =
          Array.isArray(res?.messages) && res.messages.length > 0
            ? mergeIncomingBatch(res.messages, { silent: true })
            : 0;
        totalAdded += addedCount;
        if (res?.feed_id) {
          if (res.error) {
            errors.push(res.error);
            updatedStatuses[res.feed_id] = {
              status: 'error',
              lastCount: 0,
              error: res.error,
              lastSyncAt: now,
            };
          } else {
            updatedStatuses[res.feed_id] = {
              status: 'ok',
              lastCount: addedCount,
              error: '',
              lastSyncAt: now,
            };
          }
        } else if (res?.error) {
          errors.push(res.error);
        }
      }
    }

    messagesState.rssStatus.feedStatuses = updatedStatuses;
    messagesState.rssStatus.lastSyncAt = now;
    messagesState.rssStatus.lastAdded = totalAdded;
    if (errors.length > 0) {
      messagesState.rssStatus.state = 'error';
      messagesState.rssStatus.error = errors[0];
    } else {
      messagesState.rssStatus.state = 'done';
      messagesState.rssStatus.error = '';
    }
    emitRssStatus();
    return totalAdded;
  } catch (err) {
    messagesState.rssStatus.state = 'error';
    messagesState.rssStatus.error = String(err || 'RSS 同步失败');
    emitRssStatus();
    return 0;
  }
}

export async function testSingleRssFeed(feed) {
  if (!feed?.url) return { ok: false, added: 0, error: '无效订阅地址' };
  const id = feed.id;
  const now = Date.now();
  messagesState.rssStatus.state = 'syncing';
  messagesState.rssStatus.feedStatuses = {
    ...(messagesState.rssStatus.feedStatuses || {}),
    [id]: { status: 'syncing', lastCount: 0, error: '', lastSyncAt: now },
  };
  emitRssStatus();

  try {
    const res = await safeInvoke(
      'fetch_rss_feed',
      { feed, maxItems: Number(settingsState.rss_max_items_per_feed) || 5 },
      null,
    );
    if (res?.error) {
      messagesState.rssStatus.state = 'error';
      messagesState.rssStatus.error = res.error;
      messagesState.rssStatus.feedStatuses = {
        ...messagesState.rssStatus.feedStatuses,
        [id]: { status: 'error', lastCount: 0, error: res.error, lastSyncAt: Date.now() },
      };
      emitRssStatus();
      return { ok: false, added: 0, error: res.error };
    }
    const added = Array.isArray(res?.messages)
      ? mergeIncomingBatch(res.messages, { silent: true })
      : 0;
    messagesState.rssStatus.state = 'done';
    messagesState.rssStatus.lastSyncAt = Date.now();
    messagesState.rssStatus.lastAdded = added;
    messagesState.rssStatus.error = '';
    messagesState.rssStatus.feedStatuses = {
      ...messagesState.rssStatus.feedStatuses,
      [id]: { status: 'ok', lastCount: added, error: '', lastSyncAt: Date.now() },
    };
    emitRssStatus();
    return { ok: true, added, error: '' };
  } catch (err) {
    const msg = String(err || '测试失败');
    messagesState.rssStatus.state = 'error';
    messagesState.rssStatus.error = msg;
    messagesState.rssStatus.feedStatuses = {
      ...messagesState.rssStatus.feedStatuses,
      [id]: { status: 'error', lastCount: 0, error: msg, lastSyncAt: Date.now() },
    };
    emitRssStatus();
    return { ok: false, added: 0, error: msg };
  }
}

export function updateRssFeed(id, patch = {}) {
  settingsState.rss_feeds = (settingsState.rss_feeds || []).map((f) =>
    f.id === id ? { ...f, ...patch } : f,
  );
}

export function saveRssFeedDirect({ url, name = '', category = 'news', priority = 'normal' }) {
  const cleanUrl = String(url || '').trim();
  if (!cleanUrl) return null;
  const feed = {
    id: `rss_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: String(name || '').trim() || cleanUrl,
    url: cleanUrl,
    category,
    priority,
    enabled: true,
  };
  settingsState.rss_feeds = [...(settingsState.rss_feeds || []), feed];
  return feed;
}

export async function addAndTestRssFeed({ url, name = '', category = 'news', priority = 'normal' }) {
  const cleanUrl = String(url || '').trim();
  if (!cleanUrl) {
    throw new Error('请输入有效的 RSS / Atom 订阅链接');
  }

  const feed = {
    id: `rss_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: String(name || '').trim(),
    url: cleanUrl,
    category,
    priority,
    enabled: true,
  };

  messagesState.rssStatus.state = 'syncing';
  messagesState.rssStatus.error = '';

  const res = await safeInvoke(
    'fetch_rss_feed',
    {
      feed,
      maxItems: Number(settingsState.rss_max_items_per_feed) || 5,
    },
    null,
  );

  if (res?.error) {
    messagesState.rssStatus.state = 'error';
    messagesState.rssStatus.error = res.error;
    throw new Error(res.error);
  }

  if (!feed.name) {
    feed.name = res?.feed_title || cleanUrl;
  }

  settingsState.rss_feeds = [...(settingsState.rss_feeds || []), feed];

  const added = Array.isArray(res?.messages)
    ? mergeIncomingBatch(res.messages, { silent: true })
    : 0;
  messagesState.rssStatus.state = 'done';
  messagesState.rssStatus.lastSyncAt = Date.now();
  messagesState.rssStatus.lastAdded = added;
  messagesState.rssStatus.feedStatuses = {
    ...(messagesState.rssStatus.feedStatuses || {}),
    [feed.id]: { status: 'ok', lastCount: added, error: '', lastSyncAt: Date.now() },
  };
  emitRssStatus();
  return { feed, added };
}

function scheduleRssPolling() {
  if (rssTimer) {
    window.clearInterval(rssTimer);
    rssTimer = null;
  }
  const hasEnabled = (settingsState.rss_feeds || []).some((f) => f.enabled && f.url);
  if (!hasEnabled) return;

  const intervalMin = Math.max(2, Number(settingsState.rss_poll_interval_min) || 15);
  rssTimer = window.setInterval(() => {
    syncRssFeeds();
  }, intervalMin * 60 * 1000);
}

export async function initMessagesStore() {
  if (initialized) return;
  initialized = true;

  let loaded = null;
  try {
    loaded = await safeInvoke('load_messages', {}, null);
  } catch {
    loaded = null;
  }

  if (!Array.isArray(loaded)) {
    try {
      const localRaw = localStorage.getItem(STORAGE_KEY);
      if (localRaw) {
        const parsed = JSON.parse(localRaw);
        if (Array.isArray(parsed)) {
          loaded = parsed;
        }
      }
    } catch {
      // ignore
    }
  }

  if (Array.isArray(loaded)) {
    messagesState.items = loaded.map((item) => normalizeMessage(item, settingsState.message_categories));
  } else {
    messagesState.items = createInitialSeedMessages();
    persistMessages(true);
  }

  watch(sourceFilterTabs, (tabs) => {
    if (!tabs.some((c) => c.id === messagesState.activeCategory)) {
      messagesState.activeCategory = 'all';
    }
  });

  await initSeenRssKeys();

  transportClient = new MessageTransportClient({
    onMessage: (msg) => addMessage(msg),
    onStatusChange: (status) => {
      messagesState.transportStatus = status;
    },
  });

  connectTransportFromSettings();

  const initialCfStatus = await safeInvoke('get_cloudflare_status', {}, null).catch(() => null);
  if (initialCfStatus) {
    messagesState.cloudflareStatus = initialCfStatus;
  }

  const uCfStatus = await safeListen('ghost://cloudflare-status', ({ payload }) => {
    if (payload) {
      messagesState.cloudflareStatus = payload;
    }
  });
  const uCfMsg = await safeListen('ghost://cloudflare-message', ({ payload: item }) => {
    if (!item || typeof item !== 'object') return;
    addMessage({
      id: item.id,
      title: item.title || item.source || 'MQTT 消息',
      content: item.content || item.message || '',
      source: item.source || item._mqtt_name || 'MQTT 服务',
      type: item.type,
      category: item.type,
      priority: item.priority,
      timestamp: item.createdAt || item.created_at || Date.now(),
      read: false,
      pinned: Boolean(item.pinned),
      image: item.image || item.image_url || item.imageUrl,
      images: item.images,
      metadata: {
        ...(item.metadata || {}),
        channel: item.channel,
        seq: item.seq,
        mqtt_id: item._mqtt_id,
        mqtt_name: item._mqtt_name,
      },
    });
  });
  unlistenCrossWin.push(uCfStatus, uCfMsg);

  watch(
    () => [settingsState.ws_endpoint, settingsState.ws_auto_connect, settingsState.http_endpoint, settingsState.http_poll_interval_sec],
    () => connectTransportFromSettings(),
  );

  scheduleRssPolling();
  if ((settingsState.rss_feeds || []).some((f) => f.enabled && f.url)) {
    syncRssFeeds();
  }

  watch(
    () => [settingsState.rss_feeds, settingsState.rss_poll_interval_min],
    () => scheduleRssPolling(),
    { deep: true },
  );

  unlistenPush = await safeListen('ghost://push-message', (event) => {
    if (event?.payload) {
      addMessage(event.payload);
    }
  });

  const uCfReconnect = await safeListen('ghost://cloudflare-reconnect', () => {
    reconnectCloudflare();
  });
  const uDemo = await safeListen('ghost://trigger-demo', () => {
    triggerSimulatedMessage();
  });
  const uRssSync = await safeListen('ghost://rss-sync', () => {
    syncRssFeeds();
  });
  const uRssSyncOne = await safeListen('ghost://rss-sync-one', ({ payload }) => {
    if (payload && payload.url) {
      testSingleRssFeed(payload);
    }
  });
  const uCfQuery = await safeListen('ghost://request-cf-status', () => {
    safeEmit('ghost://cloudflare-status', { ...messagesState.cloudflareStatus }).catch(() => {});
  });
  const uRssQuery = await safeListen('ghost://request-rss-status', () => {
    emitRssStatus();
  });
  unlistenCrossWin.push(uCfReconnect, uDemo, uRssSync, uRssSyncOne, uCfQuery, uRssQuery);

  watch(
    [unreadCount, () => messagesState.cloudflareStatus?.status],
    ([u, cf]) => {
      safeInvoke('update_tray_tooltip', { unreadCount: u || 0, cfStatus: cf || 'disconnected' }, null).catch(() => {});
    },
    { immediate: true },
  );
}

export function destroyMessagesStore() {
  if (unlistenPush) {
    unlistenPush();
    unlistenPush = null;
  }
  while (unlistenCrossWin.length) {
    try {
      unlistenCrossWin.pop()?.();
    } catch {
      // ignore
    }
  }
  if (rssTimer) {
    window.clearInterval(rssTimer);
    rssTimer = null;
  }
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
    persistMessages(true);
  }
  if (saveSeenTimer) {
    clearTimeout(saveSeenTimer);
    saveSeenTimer = null;
    persistSeenRssKeys(true);
  }
  autoReadTimers.forEach((handle) => window.clearTimeout(handle));
  autoReadTimers.clear();
  transportClient?.destroy();
}
