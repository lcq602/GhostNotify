import { httpMessageId, parseTimestamp, validImage, webLink } from '../utils/messageData';

export const MESSAGE_CATEGORIES = [
  { id: 'all', label: '全部' },
  { id: 'agent', label: 'Agent' },
  { id: 'news', label: '新闻' },
  { id: 'dev', label: '开发' },
  { id: 'system', label: '系统' },
  { id: 'custom', label: '自定义' },
];

export const PRIORITY_ORDER = {
  critical: 4,
  high: 3,
  normal: 2,
  low: 1,
};

export function normalizeMessage(raw = {}, knownCategories = null) {
  if (!raw || typeof raw !== 'object') raw = {};
  const rawCat = String(raw.category || raw.type || 'custom').trim().toLowerCase();
  const configured = Array.isArray(knownCategories) ? knownCategories : [];
  const configuredMatch = configured.find(
    (c) =>
      c &&
      (String(c.id || '').toLowerCase() === rawCat ||
        String(c.label || '').toLowerCase() === rawCat),
  );
  const categoryMap = {
    news: 'news',
    ai: 'news',
    info: 'news',
    agent: 'agent',
    dev: 'dev',
    deploy: 'dev',
    success: 'system',
    system: 'system',
    warning: 'system',
    error: 'system',
    fail: 'system',
    custom: 'custom',
  };
  const category = configuredMatch ? String(configuredMatch.id) : Object.hasOwn(categoryMap, rawCat) ? categoryMap[rawCat] : 'custom';

  let priority = String(raw.priority || '').toLowerCase();
  if (!['critical', 'high', 'normal', 'low'].includes(priority)) {
    priority = rawCat === 'error' || rawCat === 'fail' ? 'critical' : rawCat === 'warning' ? 'high' : 'normal';
  }

  const rawText = String(raw.content || raw.message || raw.text || '');

  const imageSet = [];
  const pushImg = (candidate) => {
    const s = String(candidate || '').trim();
    if (imageSet.length >= 4 || !s || !validImage(s)) return;
    if (!imageSet.includes(s)) imageSet.push(s);
  };

  if (Array.isArray(raw.images)) raw.images.forEach(pushImg);
  pushImg(raw.image);
  pushImg(raw.image_url);
  pushImg(raw.imageUrl);
  pushImg(raw.cover);
  pushImg(raw.thumbnail);
  if (Array.isArray(raw.metadata?.images)) raw.metadata.images.forEach(pushImg);
  pushImg(raw.metadata?.image);

  // Also parse Markdown image syntax ![alt](url) and inline <img src="...">
  for (const m of rawText.matchAll(/!\[[^\]]*\]\((https?:\/\/[^\s)]+|data:image\/[^\s)]+)\)/gi)) {
    pushImg(m[1]);
  }
  for (const m of rawText.matchAll(/<img[^>]+src=["']([^"']+)["']/gi)) {
    pushImg(m[1]);
  }

  return {
    id: String(raw.id === 0 ? 0 : raw.id || `msg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`),
    title: String(raw.title || raw.source || '未命名消息'),
    content: rawText,
    source: String(raw.source || 'GhostDisplay'),
    category,
    priority,
    timestamp: parseTimestamp(raw.timestamp ?? raw.createdAt ?? raw.created_at),
    read: Boolean(raw.read),
    snoozed_until: parseTimestamp(raw.snoozed_until, 0),
    pinned: Boolean(raw.pinned),
    durationSec: Math.min(86400, Math.max(0, Number(raw.durationSec) || 0)),
    images: imageSet,
    metadata: raw.metadata ?? (raw.channel ? { channel: raw.channel, seq: raw.seq } : null),
  };
}

export function createInitialSeedMessages() {
  const tips = [
    ['欢迎使用 GhostDisplay', '用右上角的 + 写一条本地提醒。点击消息查看详情，按 Esc 返回列表。'],
    ['接入你的消息源', '在设置中添加 RSS 订阅或配置消息中转服务。右键点击来源标签即可手动同步。'],
    ['快速找到重要消息', '按 Ctrl+F 搜索标题、来源和正文。置顶后，清理已读时会保留这条消息。'],
    ['收起看板，留出桌面空间', '点击顶部箭头收起看板。默认快捷键 Alt+G 可以再次展开。'],
  ];
  return tips.map(([title, content], index) => normalizeMessage({
    id: 'msg_seed_00' + (index + 1), title, content, source: '使用指南', category: 'system',
    timestamp: Date.now() - index * 60000, read: index > 1,
  }));
}

const SAMPLE_TEMPLATES = [
  {
    title: 'Agent 任务执行完成',
    content: '自动化测试脚本已完成全部 18 项端到端断言，耗时 4.6 秒。',
    source: 'Local Agent',
    category: 'agent',
    priority: 'high',
  },
  {
    title: '系统资源波动提醒',
    content: '后台编译任务触发短时 CPU 峰值，当前工作区响应正常。',
    source: 'System Monitor',
    category: 'system',
    priority: 'critical',
  },
  {
    title: '行业开源生态周报更新',
    content: 'Tauri v2 与轻量桌面原生框架迎来新一轮生态插件更新。',
    source: 'Tech Digest',
    category: 'news',
    priority: 'normal',
  },
  {
    title: '发布前构建检查通过',
    content: '前端资源与 Rust 核心组件构建校验完成，当前分支可正常打包。',
    source: 'Release Bot',
    category: 'dev',
    priority: 'high',
  },
];

let sampleCursor = 0;

export function createSimulatedIncomingMessage() {
  const tpl = SAMPLE_TEMPLATES[sampleCursor % SAMPLE_TEMPLATES.length];
  sampleCursor += 1;
  return normalizeMessage({
    ...tpl,
    id: `msg_sim_${Date.now()}`,
    timestamp: Date.now(),
    read: false,
    pinned: tpl.priority === 'critical',
  });
}

/**
 * Real WebSocket & HTTP API transport client (inactive unless user configures endpoints).
 */
export class MessageTransportClient {
  constructor({ onMessage, onStatusChange }) {
    this.onMessage = onMessage;
    this.onStatusChange = onStatusChange;
    this.ws = null;
    this.wsUrl = '';
    this.wsRetries = 0;
    this.httpUrl = '';
    this.seenHttpIds = new Set();
    this.status = { wsState: 'idle', wsError: '', httpState: 'idle', httpError: '' };
  }

  update(patch) {
    Object.assign(this.status, patch);
    this.onStatusChange?.({ ...this.status });
  }

  connectWebSocket(url) {
    const target = String(url || '').trim();
    if (target === this.wsUrl && this.ws) return;
    this.disconnectWebSocket();
    if (!target) return;
    this.wsUrl = target;
    this.openSocket();
  }

  openSocket() {
    this.update({ wsState: 'connecting', wsError: '' });
    let ws;
    try {
      const url = new URL(this.wsUrl);
      if (!['ws:', 'wss:'].includes(url.protocol)) throw new Error();
      ws = new WebSocket(url.href);
    } catch {
      this.update({ wsState: 'error', wsError: '请输入有效的 ws:// 或 wss:// 地址' });
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.wsRetries = 0;
      this.update({ wsState: 'connected', wsError: '' });
    };
    ws.onmessage = ({ data }) => {
      if (this.ws !== ws || typeof data !== 'string' || !data.trim()) return;
      let payload;
      try {
        payload = JSON.parse(data);
      } catch {
        payload = data;
      }
      if (typeof payload === 'string') {
        payload = { title: 'WebSocket 消息', content: payload.trim(), source: 'WebSocket' };
      }
      for (const item of messageList(payload)) this.onMessage?.(item);
    };
    ws.onerror = () => {
      if (this.ws === ws) this.update({ wsState: 'error', wsError: 'WebSocket 连接异常' });
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      const seconds = Math.min(30, 2 ** this.wsRetries++);
      this.wsTimer = setTimeout(() => this.openSocket(), seconds * 1000);
      this.update({ wsState: 'error', wsError: `连接已断开，${seconds} 秒后重试` });
    };
  }

  disconnectWebSocket() {
    clearTimeout(this.wsTimer);
    const previous = this.ws;
    this.ws = null;
    this.wsUrl = '';
    this.wsRetries = 0;
    previous?.close();
    this.update({ wsState: 'idle', wsError: '' });
  }

  configureHttpPolling(url, intervalSec = 15) {
    const target = webLink(url);
    const ms = Math.min(86400, Math.max(5, Number(intervalSec) || 15)) * 1000;
    if (this.httpUrl === target && this.intervalMs === ms && target) return;
    if (this.httpUrl !== target) this.seenHttpIds.clear();
    this.stopHttpPolling();
    if (!target) {
      if (url) this.update({ httpState: 'error', httpError: '请输入有效的 HTTP 或 HTTPS 地址' });
      return;
    }
    this.httpUrl = target;
    this.intervalMs = ms;
    this.poll();
  }

  async poll() {
    const controller = new AbortController();
    this.request = controller;
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch(this.httpUrl, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
        cache: 'no-store',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (this.request !== controller || controller.signal.aborted) return;
      for (const item of messageList(data)) {
        const id = httpMessageId(item);
        if (this.seenHttpIds.has(id)) continue;
        this.seenHttpIds.add(id);
        if (this.seenHttpIds.size > 2000) this.seenHttpIds.delete(this.seenHttpIds.values().next().value);
        this.onMessage?.({ ...item, id });
      }
      this.update({ httpState: 'active', httpError: '' });
    } catch (err) {
      if (this.request !== controller) return;
      this.update({
        httpState: 'error',
        httpError: controller.signal.aborted ? 'HTTP 拉取超时' : err.message || 'HTTP 拉取失败',
      });
    } finally {
      clearTimeout(timeout);
      if (this.request === controller) {
        this.request = null;
        this.httpTimer = setTimeout(() => this.poll(), this.intervalMs);
      }
    }
  }

  stopHttpPolling() {
    clearTimeout(this.httpTimer);
    this.request?.abort();
    this.request = null;
    this.httpUrl = '';
    this.update({ httpState: 'idle', httpError: '' });
  }

  destroy() {
    this.disconnectWebSocket();
    this.stopHttpPolling();
  }
}

function messageList(data) {
  const items = Array.isArray(data) ? data : Array.isArray(data?.messages) ? data.messages : [data];
  return items.filter((item) => item && (item.title || item.content || item.message || item.text || item.image || item.images?.length));
}
