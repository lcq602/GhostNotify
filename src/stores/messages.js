import { computed, reactive, watch } from 'vue';
import {
  createInitialSeedMessages,
  createSimulatedIncomingMessage,
  MessageTransportClient,
  normalizeMessage,
  PRIORITY_ORDER,
} from '../services/messageTransport';
import { extractRssDedupKeys, isRssMessage, pruneStoredMessages, webLink } from '../utils/messageData';
import { isTauriRuntime, safeEmit, safeInvoke, safeListen } from '../services/tauriBridge';
import { soundPlayer } from '../composables/useSound';
import { settingsState, isQuiet } from './settings';

const STORAGE_KEY = 'ghostdisplay.messages.v1';
const RSS_SEEN_STORAGE_KEY = 'ghostdisplay.rss_seen.v1';
const MAX_RSS_SEEN_KEYS = 2000;
let rssSync = null;

export const messagesState = reactive({
  items: [],
  removed: [],
  dueId: null,
  saveError: '',
  page: 1,
  pinnedOnly: false,
  scheduledOnly: false,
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
  clearTimeout(saveTimer);
  if (!immediate) {
    saveTimer = setTimeout(() => persistMessages(true), 250);
    return;
  }
  saveTimer = null;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(messagesState.items));
    messagesState.saveError = '';
  } catch {
    if (!isTauriRuntime()) messagesState.saveError = '浏览器存储空间不足';
  }
  if (isTauriRuntime()) {
    safeInvoke('save_messages', { messages: messagesState.items }).catch(() => {
      messagesState.saveError = '消息文件保存失败';
    });
  }
}

function flushMessages() {
  if (saveTimer) persistMessages(true);
  if (saveSeenTimer) persistSeenRssKeys(true);
}

function replaceItems(items) {
  messagesState.items = pruneStoredMessages(items);
  if (items.length <= 200) return;
  const kept = new Set(messagesState.items.map(m => m.id));
  for (const id of autoReadTimers.keys()) {
    if (!kept.has(id)) clearAutoReadTimer(id);
  }
  if (!kept.has(messagesState.selectedId)) messagesState.selectedId = null;
}

export function onNewMessageArrived(callback) {
  onIncomingHooks.add(callback);
  return () => onIncomingHooks.delete(callback);
}

let reminderTimer;
let toastTimer;
export const scheduledCount = computed(() => messagesState.items.filter(m => m.snoozed_until).length);

export function scheduleReminder(id, minutes) {
  const msg = messagesState.items.find(m => m.id === id);
  if (!msg) return;
  clearAutoReadTimer(id);
  msg.durationSec = 0;
  msg.snoozed_until = minutes > 0 ? Date.now() + minutes * 60000 : 0;
  msg.read = Boolean(msg.snoozed_until);
  if (messagesState.selectedId === id) messagesState.selectedId = null;
  persistMessages(true);
}

// Keep one timer for the nearest reminder. Recheck after sleep or clock changes.
function checkReminders() {
  clearTimeout(reminderTimer);
  const now = Date.now();
  let next = Infinity;
  const due = [];
  for (const msg of messagesState.items) {
    if (!msg.snoozed_until) continue;
    if (msg.snoozed_until > now) {
      next = Math.min(next, msg.snoozed_until);
      continue;
    }
    msg.snoozed_until = 0;
    msg.timestamp = now;
    msg.read = false;
    due.push(msg);
  }
  if (due.length) {
    persistMessages(true);
    if (!isQuiet()) {
      messagesState.dueId = due[0].id;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => { messagesState.dueId = null; }, 12000);
      if (settingsState.sound_enabled) soundPlayer.play(due[0].priority);
      onIncomingHooks.forEach(cb => cb(due[0], true));
    }
  }
  if (next !== Infinity) reminderTimer = setTimeout(checkReminders, Math.min(60000, next - now));
}

export function addMessage(rawMsg, delayMinutes = 0) {
  const msg = normalizeMessage(rawMsg, settingsState.message_categories);
  msg.snoozed_until = delayMinutes > 0 ? Date.now() + delayMinutes * 60000 : 0;
  if (msg.snoozed_until) msg.read = true;
  const existingIdx = messagesState.items.findIndex((m) => m.id === msg.id);
  if (existingIdx >= 0) {
    // A reconnect or history sync may replay an event. Keep local actions and timers.
    const existing = messagesState.items[existingIdx];
    Object.assign(existing, msg, {
      snoozed_until: existing.snoozed_until,
      read: existing.read, pinned: existing.pinned, durationSec: existing.durationSec,
      timestamp: rawMsg.timestamp == null && rawMsg.createdAt == null && rawMsg.created_at == null
        ? existing.timestamp : msg.timestamp,
    });
    persistMessages();
    return existing;
  }
  replaceItems([msg, ...messagesState.items]);
  if (!messagesState.items.some(m => m.id === msg.id)) return msg;
  scheduleAutoReadTimer(msg);
  if (msg.snoozed_until > 0) {
    persistMessages(true);
    return msg;
  }
  if (!isQuiet() && !msg.read && settingsState.sound_enabled) {
    soundPlayer.play(msg.priority);
  }
  persistMessages();
  if (!isQuiet() && !msg.read) onIncomingHooks.forEach((cb) => cb(msg));
  return msg;
}

export function triggerSimulatedMessage() {
  return addMessage(createSimulatedIncomingMessage());
}

export function markAsRead(id, read = true) {
  const target = messagesState.items.find((m) => m.id === id);
  if (target && !target.snoozed_until && target.read !== read) {
    target.read = read;
    target.durationSec = 0;
    if (read) clearAutoReadTimer(id);
    persistMessages(true);
  }
}

export function markAllRead() {
  if (!unreadCount.value) return;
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
  removeMessages(m => m.read && !m.snoozed_until && !m.pinned && getMessageSourceKey(m) === sourceKey);
}

export function togglePinMessage(id) {
  const target = messagesState.items.find((m) => m.id === id);
  if (target) {
    target.pinned = !target.pinned;
    persistMessages(true);
  }
}

let undoTimer = null;

function removeMessages(predicate) {
  const removed = messagesState.items.filter(predicate);
  if (!removed.length) return;
  const ids = new Set(removed.map(m => m.id));
  ids.forEach(clearAutoReadTimer);
  messagesState.items = messagesState.items.filter(m => !ids.has(m.id));
  if (ids.has(messagesState.selectedId)) messagesState.selectedId = null;
  messagesState.removed = removed;
  clearTimeout(undoTimer);
  undoTimer = setTimeout(() => { messagesState.removed = []; }, 7000);
  persistMessages(true);
}

export function undoRemove() {
  clearTimeout(undoTimer);
  const current = new Set(messagesState.items.map(m => m.id));
  const restored = messagesState.removed.filter(m => !current.has(m.id));
  messagesState.removed = [];
  if (!restored.length) return;
  replaceItems([...messagesState.items, ...restored]);
  persistMessages(true);
}

export function deleteMessage(id) {
  removeMessages(m => m.id === id);
}

export function clearReadMessages() {
  removeMessages(m => m.read && !m.snoozed_until && !m.pinned);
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
    if (sub?.id && (sub.worker_url || unreadMap.has(`mqtt:${sub.id}`))) {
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

export const matchingMessages = computed(() => {
  const q = String(messagesState.searchQuery || '').trim().toLowerCase();
  const list = messagesState.items.filter((item) => {
    if (
      messagesState.activeCategory !== 'all' &&
      getMessageSourceKey(item) !== messagesState.activeCategory
    ) {
      return false;
    }
    if (Boolean(item.snoozed_until) !== messagesState.scheduledOnly) return false;
    if (messagesState.pinnedOnly && !item.pinned) return false;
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
  return list.sort((a, b) => {
    if (messagesState.scheduledOnly) return a.snoozed_until - b.snoozed_until;
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const aUrgent = !a.read && a.priority === 'critical' ? 1 : 0;
    const bUrgent = !b.read && b.priority === 'critical' ? 1 : 0;
    if (aUrgent !== bUrgent) return bUrgent - aUrgent;
    if (b.timestamp !== a.timestamp) return b.timestamp - a.timestamp;
    return (PRIORITY_ORDER[b.priority] || 0) - (PRIORITY_ORDER[a.priority] || 0);
  });
});

export const filteredMessages = computed(() => {
  const limit = Math.max(1, Number(settingsState.max_visible_messages) || 12);
  return matchingMessages.value.slice(0, limit * messagesState.page);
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
    msg.snoozed_until = 0;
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
    persistSeenRssKeys();
  }

  if (newlyAdded.length > 0) {
    replaceItems([...newlyAdded, ...messagesState.items]);
    const kept = new Set(messagesState.items.map(m => m.id));
    newlyAdded.filter(m => kept.has(m.id)).forEach(scheduleAutoReadTimer);
    const isSilentBatch = isQuiet() || silent || newlyAdded.every((m) => isRssMessage(m));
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
    await ingestHistory(msgs);
  }
  return res;
}

function emitRssStatus() {
  safeEmit('ghost://rss-status', {
    ...messagesState.rssStatus,
    feedStatuses: { ...(messagesState.rssStatus.feedStatuses || {}) },
  }).catch(() => {});
}

// The settings window has no message cache. Only the main window owns history.
async function ingestHistory(items) {
  if (!items?.length) return 0;
  if (initialized) return mergeIncomingBatch(items, { silent: true });
  await safeEmit('ghost://import-history', items);
  return items.length;
}

export function syncRssFeeds() {
  if (!rssSync) rssSync = fetchRssFeeds().finally(() => { rssSync = null; });
  return rssSync;
}

async function fetchRssFeeds() {
  const feeds = (settingsState.rss_feeds || []).filter(f => f.enabled && f.url).map(f => ({ ...f }));
  const requested = new Map(feeds.map(f => [f.id, f.url]));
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
    const active = new Map(settingsState.rss_feeds.filter(f => f.enabled).map(f => [f.id, f.url]));
    const errors = [];
    const now = Date.now();
    const updatedStatuses = {};

    if (Array.isArray(results)) {
      for (const res of results) {
        if (!active.has(res.feed_id) || active.get(res.feed_id) !== requested.get(res.feed_id)) continue;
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
  if (!webLink(cleanUrl)) return null;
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
  if (!webLink(cleanUrl)) {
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

  if (!res) throw new Error('请在桌面端测试订阅，或选择直接保存');
  if (!feed.name) {
    feed.name = res?.feed_title || cleanUrl;
  }

  settingsState.rss_feeds = [...(settingsState.rss_feeds || []), feed];

  const added = await ingestHistory(res.messages);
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

function trackWatch(...args) {
  unlistenCrossWin.push(watch(...args));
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
    const unique = new Map();
    for (const item of loaded) {
      if (!item || typeof item !== 'object') continue;
      const msg = normalizeMessage(item, settingsState.message_categories);
      if (!unique.has(msg.id)) unique.set(msg.id, msg);
    }
    replaceItems([...unique.values()]);
  } else {
    messagesState.items = createInitialSeedMessages();
    persistMessages(true);
  }

  trackWatch(() => messagesState.items.map(m => m.snoozed_until), checkReminders, { immediate: true });
  window.addEventListener('pagehide', flushMessages);
  unlistenCrossWin.push(await safeListen('ghost://import-history', ({ payload }) => {
    if (Array.isArray(payload)) mergeIncomingBatch(payload, { silent: true });
  }));
  trackWatch(() => [messagesState.activeCategory, messagesState.unreadOnly, messagesState.pinnedOnly, messagesState.scheduledOnly, messagesState.searchQuery, settingsState.max_visible_messages],
    () => { messagesState.page = 1; });
  trackWatch(sourceFilterTabs, (tabs) => {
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

  trackWatch(
    () => [settingsState.ws_endpoint, settingsState.ws_auto_connect, settingsState.http_endpoint, settingsState.http_poll_interval_sec],
    () => connectTransportFromSettings(),
  );

  scheduleRssPolling();
  if ((settingsState.rss_feeds || []).some((f) => f.enabled && f.url)) {
    syncRssFeeds();
  }

  trackWatch(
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

  trackWatch(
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
  transportClient = null;
  window.removeEventListener('pagehide', flushMessages);
  clearTimeout(undoTimer);
  clearTimeout(reminderTimer);
  clearTimeout(toastTimer);
  messagesState.dueId = null;
  messagesState.removed = [];
  seenRssKeys.clear();
  onIncomingHooks.clear();
  initialized = false;
}
