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
  const category = configuredMatch ? String(configuredMatch.id) : categoryMap[rawCat] || 'custom';

  let priority = String(raw.priority || '').toLowerCase();
  if (!['critical', 'high', 'normal', 'low'].includes(priority)) {
    priority = rawCat === 'error' || rawCat === 'fail' ? 'critical' : rawCat === 'warning' ? 'high' : 'normal';
  }

  const rawText = String(raw.content || raw.message || raw.text || '');

  const isValidImgUrl = (val) => {
    const s = String(val || '').trim();
    return s.startsWith('https://') || s.startsWith('http://') || s.startsWith('data:image/');
  };

  const imageSet = [];
  const pushImg = (candidate) => {
    const s = String(candidate || '').trim();
    if (imageSet.length >= 4 || !isValidImgUrl(s)) return;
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
    id: String(raw.id || `msg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`),
    title: String(raw.title || raw.source || '未命名消息'),
    content: rawText,
    source: String(raw.source || 'GhostDisplay'),
    category,
    priority,
    timestamp: Number(raw.timestamp || raw.createdAt || raw.created_at) || Date.now(),
    read: Boolean(raw.read),
    pinned: Boolean(raw.pinned),
    durationSec: raw.durationSec !== undefined ? Number(raw.durationSec) : 0,
    images: imageSet,
    metadata: raw.metadata ?? (raw.channel ? { channel: raw.channel, seq: raw.seq } : null),
  };
}

export function createInitialSeedMessages() {
  const now = Date.now();
  return [
    normalizeMessage({
      id: 'msg_seed_001',
      title: 'Codex Refactor Worker 已完成静态检查',
      content: '核心窗口控制模块与系统采集线程通过编译校验，未发现数据竞争或阻塞调用。',
      source: 'Agent Runtime',
      category: 'agent',
      priority: 'high',
      timestamp: now - 3 * 60 * 1000,
      read: false,
      pinned: false,
    }),
    normalizeMessage({
      id: 'msg_seed_002',
      title: 'AI 行业最新动态：端侧多模态推理提速',
      content: '新一代本地 NPU 量化推理管线发布，桌面轻量 Agent 响应延迟降至 120ms 以内。',
      source: 'AI News',
      category: 'news',
      priority: 'normal',
      timestamp: now - 16 * 60 * 1000,
      read: false,
      pinned: false,
    }),
    normalizeMessage({
      id: 'msg_seed_003',
      title: '订阅与本地消息流就绪',
      content: '可在设置中自定义新闻分类名称、新增分类或配置 RSS 与 MQTT 推送。',
      source: 'System Info',
      category: 'news',
      priority: 'normal',
      timestamp: now - 42 * 60 * 1000,
      read: true,
      pinned: false,
    }),
    normalizeMessage({
      id: 'msg_seed_004',
      title: '构建流水线待机中',
      content: 'Rust + Tauri v2 桌面端构建配置已就绪，可通过 Cargo 与 Vite 进行增量编译。',
      source: 'Dev CI',
      category: 'dev',
      priority: 'low',
      timestamp: now - 95 * 60 * 1000,
      read: true,
      pinned: false,
    }),
  ];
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
    this.httpTimer = null;
    this.seenHttpIds = new Set();
    this.status = {
      wsState: 'idle', // idle | connecting | connected | error
      wsError: '',
      httpState: 'idle', // idle | active | error
      httpError: '',
    };
  }

  emitStatus() {
    this.onStatusChange?.({ ...this.status });
  }

  connectWebSocket(url) {
    this.disconnectWebSocket();
    const target = String(url || '').trim();
    if (!target) {
      this.status.wsState = 'idle';
      this.status.wsError = '';
      this.emitStatus();
      return;
    }

    this.wsUrl = target;
    this.status.wsState = 'connecting';
    this.status.wsError = '';
    this.emitStatus();

    try {
      const ws = new WebSocket(target);
      this.ws = ws;

      ws.onopen = () => {
        this.status.wsState = 'connected';
        this.status.wsError = '';
        this.emitStatus();
      };

      ws.onmessage = (event) => {
        try {
          const payload = JSON.parse(event.data);
          const list = Array.isArray(payload) ? payload : [payload];
          list.forEach((item) => {
            if (item && (item.title || item.content)) {
              this.onMessage?.(normalizeMessage(item));
            }
          });
        } catch {
          // Plain text fallback
          if (typeof event.data === 'string' && event.data.trim()) {
            this.onMessage?.(
              normalizeMessage({
                title: 'WebSocket 消息',
                content: event.data.trim(),
                source: 'WebSocket',
                category: 'custom',
                priority: 'normal',
              }),
            );
          }
        }
      };

      ws.onerror = () => {
        this.status.wsState = 'error';
        this.status.wsError = 'WebSocket 连接异常';
        this.emitStatus();
      };

      ws.onclose = () => {
        if (this.ws === ws) {
          this.ws = null;
          if (this.status.wsState !== 'error') {
            this.status.wsState = 'idle';
          }
          this.emitStatus();
        }
      };
    } catch (err) {
      this.status.wsState = 'error';
      this.status.wsError = err?.message || '无效的 WebSocket 地址';
      this.emitStatus();
    }
  }

  disconnectWebSocket() {
    if (this.ws) {
      const current = this.ws;
      this.ws = null;
      try {
        current.close();
      } catch {
        // ignore
      }
    }
    this.status.wsState = 'idle';
    this.status.wsError = '';
    this.emitStatus();
  }

  configureHttpPolling(url, intervalSec = 15) {
    this.stopHttpPolling();
    const target = String(url || '').trim();
    if (!target) {
      this.status.httpState = 'idle';
      this.status.httpError = '';
      this.emitStatus();
      return;
    }

    const poll = async () => {
      try {
        const res = await fetch(target, { headers: { Accept: 'application/json' } });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const data = await res.json();
        const items = Array.isArray(data) ? data : Array.isArray(data?.messages) ? data.messages : [data];
        items.forEach((item) => {
          if (!item || (!item.title && !item.content)) return;
          const msg = normalizeMessage(item);
          if (!this.seenHttpIds.has(msg.id)) {
            this.seenHttpIds.add(msg.id);
            this.onMessage?.(msg);
          }
        });
        this.status.httpState = 'active';
        this.status.httpError = '';
      } catch (err) {
        this.status.httpState = 'error';
        this.status.httpError = err?.message || 'HTTP 拉取失败';
      }
      this.emitStatus();
    };

    this.status.httpState = 'active';
    this.emitStatus();
    poll();
    this.httpTimer = window.setInterval(poll, Math.max(5, Number(intervalSec) || 15) * 1000);
  }

  stopHttpPolling() {
    if (this.httpTimer) {
      window.clearInterval(this.httpTimer);
      this.httpTimer = null;
    }
    this.status.httpState = 'idle';
    this.status.httpError = '';
    this.emitStatus();
  }

  destroy() {
    this.disconnectWebSocket();
    this.stopHttpPolling();
  }
}

/**
 * Cloudflare Workers + Durable Objects Message Relay client (compatible with GhostNotify worker).
 */
export class CloudflareRelayClient {
  constructor({ onMessage, onStatusChange }) {
    this.onMessage = onMessage;
    this.onStatusChange = onStatusChange;
    this.ws = null;
    this.reconnectTimer = null;
    this.pingTimer = null;
    this.reconnectAttempts = 0;
    this.lastSeq = 0;
    this.config = null;
    this.status = {
      status: 'disconnected', // disconnected | connecting | connected | error
      error: '',
      lastSeq: 0,
    };
  }

  emitStatus() {
    this.onStatusChange?.({ ...this.status, lastSeq: this.lastSeq });
  }

  buildWsUrl(cfg) {
    const raw = String(cfg?.worker_url || '').trim();
    if (!raw) return null;

    let wsUrl = raw.replace(/^http:\/\//i, 'ws://').replace(/^https:\/\//i, 'wss://');
    if (!wsUrl.startsWith('ws://') && !wsUrl.startsWith('wss://')) {
      wsUrl = `wss://${wsUrl}`;
    }
    wsUrl = wsUrl.replace(/\/+$/, '');
    if (!wsUrl.includes('/ws')) {
      wsUrl += '/ws';
    }

    const channel = encodeURIComponent((cfg.channel || 'stocks').trim());
    const clientId = encodeURIComponent((cfg.client_id || 'ghostdisplay-desktop').trim());
    const token = (cfg.subscribe_token || cfg.publish_token || '').trim();
    const sep = wsUrl.includes('?') ? '&' : '?';
    let finalUrl = `${wsUrl}${sep}channel=${channel}&clientId=${clientId}`;
    if (token) {
      finalUrl += `&token=${encodeURIComponent(token)}`;
    }
    return finalUrl;
  }

  connect(cfg) {
    this.disconnect();
    this.config = cfg ? { ...cfg } : null;

    if (!this.config?.enabled) {
      this.status = { status: 'disconnected', error: '', lastSeq: this.lastSeq };
      this.emitStatus();
      return;
    }

    const wsUrl = this.buildWsUrl(this.config);
    if (!wsUrl) {
      this.status = { status: 'error', error: '未配置 MQTT 服务地址', lastSeq: this.lastSeq };
      this.emitStatus();
      return;
    }

    this.status = { status: 'connecting', error: '', lastSeq: this.lastSeq };
    this.emitStatus();

    try {
      const ws = new WebSocket(wsUrl);
      this.ws = ws;

      ws.onopen = () => {
        if (this.ws !== ws) return;
        this.reconnectAttempts = 0;
        this.status = { status: 'connected', error: '', lastSeq: this.lastSeq };
        this.emitStatus();

        try {
          ws.send(JSON.stringify({ event: 'message.sync', data: { lastSeq: this.lastSeq || 0 } }));
        } catch {
          // ignore
        }
        this.startHeartbeat();
      };

      ws.onmessage = (event) => {
        const rawStr = String(event.data || '').trim();
        if (!rawStr || rawStr === 'pong') return;
        try {
          const payload = JSON.parse(rawStr);
          this.handlePayload(payload);
        } catch {
          // ignore malformed frames
        }
      };

      ws.onerror = () => {
        if (this.ws !== ws) return;
        this.status = { status: 'error', error: 'MQTT WebSocket 连接异常', lastSeq: this.lastSeq };
        this.emitStatus();
      };

      ws.onclose = () => {
        if (this.ws === ws) {
          this.ws = null;
          this.stopHeartbeat();
          if (this.status.status !== 'error') {
            this.status = { status: 'disconnected', error: '', lastSeq: this.lastSeq };
            this.emitStatus();
          }
          if (this.config?.enabled) {
            this.scheduleReconnect();
          }
        }
      };
    } catch (err) {
      this.status = { status: 'error', error: err?.message || '连接失败', lastSeq: this.lastSeq };
      this.emitStatus();
      this.scheduleReconnect();
    }
  }

  handlePayload(payload) {
    if (!payload || typeof payload !== 'object') return;

    if (payload.event === 'message.created' && payload.data) {
      const item = payload.data;
      if (item.id && this.ws && this.ws.readyState === WebSocket.OPEN) {
        try {
          this.ws.send(JSON.stringify({ event: 'message.ack', data: { id: item.id } }));
        } catch {
          // ignore
        }
      }
      if (typeof item.seq === 'number') {
        this.lastSeq = Math.max(this.lastSeq, item.seq);
      }
      const msg = normalizeMessage({
        id: item.id,
        title: item.title || item.source || 'MQTT 消息',
        content: item.content || item.message || '',
        source: item.source || 'MQTT 服务',
        type: item.type,
        category: item.type,
        priority: item.priority,
        timestamp: item.createdAt || Date.now(),
        read: false,
        pinned: item.priority === 'high' || item.priority === 'critical',
        metadata: { channel: item.channel, seq: item.seq },
      });
      this.onMessage?.(msg);
      this.emitStatus();
      return;
    }

    if (payload.event === 'message.synced' && payload.data) {
      if (typeof payload.data.latestSeq === 'number') {
        this.lastSeq = Math.max(this.lastSeq, payload.data.latestSeq);
      }
      this.emitStatus();
      return;
    }

    if (payload.type === 'message' && payload.data) {
      this.onMessage?.(normalizeMessage(payload.data));
    }
  }

  startHeartbeat() {
    this.stopHeartbeat();
    this.pingTimer = window.setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        try {
          this.ws.send(JSON.stringify({ event: 'ping' }));
        } catch {
          // ignore
        }
      }
    }, 25000);
  }

  stopHeartbeat() {
    if (this.pingTimer) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  scheduleReconnect() {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const delay = Math.min(2500 * Math.pow(1.3, this.reconnectAttempts), 20000);
    this.reconnectAttempts += 1;
    this.reconnectTimer = window.setTimeout(() => {
      if (this.config?.enabled) {
        this.connect(this.config);
      }
    }, delay);
  }

  disconnect() {
    this.stopHeartbeat();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      const current = this.ws;
      this.ws = null;
      try {
        current.close();
      } catch {
        // ignore
      }
    }
    this.status = { status: 'disconnected', error: '', lastSeq: this.lastSeq };
    this.emitStatus();
  }

  destroy() {
    this.config = null;
    this.disconnect();
  }
}
