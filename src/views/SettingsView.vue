<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { Check, PanelsTopLeft, SlidersHorizontal, Rss, Radio, ChartNoAxesCombined, Monitor, Bell, Code2 } from '@lucide/vue';
import Daybreak from '../components/common/Daybreak.vue';
import appLogo from '../assets/app-logo.png';
import { getAppWindow, isTauriRuntime, safeEmit, safeInvoke, safeListen } from '../services/tauriBridge';
import { flushSettings, destroySettingsStore, settingsSave, DEFAULT_SETTINGS } from '../stores/settings';
import { webLink } from '../utils/messageData';
import { useSettings } from '../composables/useSettings';
import { useMessages } from '../composables/useMessages';
import { useMarketTickers } from '../composables/useMarketTickers';

const { settings, initSettingsStore, updateSetting, resetSettings } = useSettings();
const {
  messagesState,
  addAndTestRssFeed,
  saveRssFeedDirect,
  sendCloudflareTest,
  fetchCloudflareHistory,
} = useMessages();

const { formatQuotePrice, formatSignedPct } = useMarketTickers();

const activeTab = ref('home');
const activeCodeTab = ref('cf_python');
const copySuccess = ref(false);
const availableDisplays = ref([]);
const scrollContainer = ref(null);
const saveMessage = ref('更改会自动应用');
let saveMessageTimer = null;

const tabs = [
  { id: 'home', label: '我的看板', icon: PanelsTopLeft },
  { id: 'layout', label: '停靠与外观', icon: Monitor },
  { id: 'behavior', label: '通知与快捷键', icon: Bell },
  { id: 'market', label: '行情卡片', icon: ChartNoAxesCombined },
  { id: 'cloudflare', label: 'MQTT 消息服务', icon: Radio },
  { id: 'rss', label: 'RSS 订阅源', icon: Rss },
  { id: 'api', label: '系统与外部接入', icon: SlidersHorizontal },
  { id: 'code', label: '开发者指南', icon: Code2 },
];
const modes = [
  { id: 'today', name: '山景时钟' },
  { id: 'system', name: '系统监控' },
  { id: 'ticker', name: '实时行情' },
  { id: 'inbox', name: '仅消息' },
];
const colors = {
  '#74a9f5': '湖蓝', '#baa1fa': '丁香紫', '#ff99b8': '樱花粉',
  '#ffa78a': '珊瑚橙', '#f7cf78': '暖金', '#68dcba': '薄荷绿',
};

const selectTab = (id) => {
  activeTab.value = id;
  scrollContainer.value?.scrollTo({ top: 0 });
};

// MQTT multi-source status synced from main window
const cfStatus = ref({ status: 'disconnected', error: '', lastSeq: 0, sources: {} });
const enabledMqttSources = computed(() =>
  (settings.mqtt_sources || []).filter((s) => s.enabled && s.worker_url),
);
const cfConnected = computed(() => {
  if (cfStatus.value?.status === 'connected') return true;
  return Object.values(cfStatus.value?.sources || {}).some((s) => s?.status === 'connected');
});
const cfTesting = ref(false);
const cfTestResult = ref(null);
const showCfTokens = ref(false);
const editingMqttId = ref(null);

const mqttForm = reactive({
  name: '',
  worker_url: '',
  channel: 'stocks',
  client_id: 'ghostdisplay-desktop',
  token: '',
  proxy_mode: 'system',
  proxy: 'http://127.0.0.1:7890',
});

const editMqttDraft = reactive({
  name: '',
  worker_url: '',
  channel: 'stocks',
  client_id: 'ghostdisplay-desktop',
  token: '',
  proxy_mode: 'system',
  proxy: 'http://127.0.0.1:7890',
});

const connectionLabel = (enabled, status) => {
  if (!enabled) return '未启用';
  return (
    {
      connected: '已连接',
      connecting: '连接中',
      disconnected: '已断开',
      error: '连接失败',
    }[status] || '状态未知'
  );
};

const getMqttSourceStatus = (sub) => {
  if (!sub?.enabled) {
    return { status: 'disconnected', error: '', proxy: '', lastSeq: 0 };
  }
  const sourcesMap = cfStatus.value?.sources || {};
  if (sourcesMap[sub.id]) {
    return sourcesMap[sub.id];
  }
  if (Object.keys(sourcesMap).length > 0) {
    return { status: 'disconnected', error: '', proxy: '', lastSeq: 0 };
  }
  return {
    status: cfStatus.value?.status || 'disconnected',
    error: cfStatus.value?.error || '',
    proxy: cfStatus.value?.proxy || '',
    lastSeq: cfStatus.value?.lastSeq || 0,
  };
};

const proxyModes = [
  { id: 'system', label: '跟随系统', desc: '自动读取环境变量与 Windows 系统代理，一般无需手动填写' },
  { id: 'custom', label: '自定义', desc: '始终通过下方填写的 HTTP 代理连接 MQTT 中转服务' },
  { id: 'none', label: '直连', desc: '不使用任何代理，适合可直连访问中转服务的网络' },
];

const activeProxyMode = computed(
  () => proxyModes.find((m) => m.id === mqttForm.proxy_mode) || proxyModes[0],
);

const syncMqttSources = (nextList) => {
  updateSetting('mqtt_sources', nextList);
  const primary = nextList.find((s) => s.enabled) || nextList[0];
  if (primary) {
    updateSetting('cloudflare', {
      enabled: Boolean(primary.enabled),
      worker_url: primary.worker_url || '',
      channel: primary.channel || 'stocks',
      client_id: primary.client_id || 'ghostdisplay-desktop',
      proxy_mode: primary.proxy_mode || 'system',
      proxy: primary.proxy || '',
      publish_token: primary.publish_token || '',
      subscribe_token: primary.subscribe_token || '',
    });
  } else {
    updateSetting('cloudflare', {
      ...DEFAULT_SETTINGS.cloudflare,
      enabled: false,
    });
  }
};

const fillMessageRelayUrl = () => {
  Object.assign(mqttForm, {
    name: mqttForm.name.trim() || '云端中转站',
    worker_url: 'https://your-relay.workers.dev',
    channel: 'stocks',
    client_id: 'ghostdisplay-desktop',
    token: 'your-bearer-token',
    proxy_mode: 'system',
  });
};

const fillLocalDevUrl = () => {
  mqttForm.name = mqttForm.name.trim() || '本地 MQTT';
  mqttForm.worker_url = 'http://127.0.0.1:8787';
};

const handleAddMqttSource = () => {
  const workerUrl = mqttForm.worker_url.trim().replace(/\/+$/, '');
  const channel = mqttForm.channel.trim() || 'stocks';
  if (!workerUrl) {
    cfTestResult.value = { success: false, message: '请先填写 Broker / 服务地址' };
    return;
  }
  const token = mqttForm.token.trim();
  const sub = {
    id: `mqtt_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
    name: mqttForm.name.trim() || channel,
    enabled: true,
    worker_url: workerUrl,
    channel,
    client_id: mqttForm.client_id.trim() || 'ghostdisplay-desktop',
    proxy_mode: mqttForm.proxy_mode || 'system',
    proxy: mqttForm.proxy.trim() || 'http://127.0.0.1:7890',
    publish_token: token,
    subscribe_token: token,
  };
  syncMqttSources([...(settings.mqtt_sources || []), sub]);
  mqttForm.name = '';
  mqttForm.worker_url = '';
  mqttForm.token = '';
  cfTestResult.value = { success: true, message: `已添加 MQTT 订阅源「${sub.name}」` };
};

const toggleMqttSource = (id, enabled) => {
  const next = (settings.mqtt_sources || []).map((s) => (s.id === id ? { ...s, enabled } : s));
  syncMqttSources(next);
};

const removeMqttSource = (id) => {
  if (editingMqttId.value === id) editingMqttId.value = null;
  const next = (settings.mqtt_sources || []).filter((s) => s.id !== id);
  syncMqttSources(next);
};

const startEditMqtt = (sub) => {
  editingMqttId.value = sub.id;
  editMqttDraft.name = sub.name || '';
  editMqttDraft.worker_url = sub.worker_url || '';
  editMqttDraft.channel = sub.channel || 'stocks';
  editMqttDraft.client_id = sub.client_id || 'ghostdisplay-desktop';
  editMqttDraft.token = sub.subscribe_token || sub.publish_token || '';
  editMqttDraft.proxy_mode = sub.proxy_mode || 'system';
  editMqttDraft.proxy = sub.proxy || 'http://127.0.0.1:7890';
};

const cancelEditMqtt = () => {
  editingMqttId.value = null;
};

const saveEditMqtt = (id) => {
  const workerUrl = editMqttDraft.worker_url.trim().replace(/\/+$/, '');
  if (!workerUrl) return;
  const channel = editMqttDraft.channel.trim() || 'stocks';
  const token = editMqttDraft.token.trim();
  const next = (settings.mqtt_sources || []).map((s) =>
    s.id === id
      ? {
          ...s,
          name: editMqttDraft.name.trim() || channel,
          worker_url: workerUrl,
          channel,
          client_id: editMqttDraft.client_id.trim() || 'ghostdisplay-desktop',
          proxy_mode: editMqttDraft.proxy_mode || 'system',
          proxy: editMqttDraft.proxy.trim(),
          publish_token: token,
          subscribe_token: token,
        }
      : s,
  );
  syncMqttSources(next);
  editingMqttId.value = null;
};

const triggerCloudflareQuickTest = async (sub = null) => {
  const target = sub || (settings.mqtt_sources || [])[0] || settings.cloudflare;
  if (!target?.worker_url) {
    cfTestResult.value = { success: false, message: '请先添加或选择有效的 MQTT 订阅源' };
    return;
  }
  cfTesting.value = true;
  cfTestResult.value = null;
  try {
    const res = await sendCloudflareTest(
      {
        channel: target.channel || 'stocks',
        source: target.name || 'NewsBot',
        type: 'news',
        title: `MQTT 测试 (${target.name || target.channel})`,
        content: `来自订阅源「${target.name || target.channel}」的实时测试消息，验证通道收发正常。`,
        priority: 'high',
      },
      target,
    );
    if (res?.success) {
      const msg = res.data?.data?.message || res.data?.message || res.data || {};
      cfTestResult.value = {
        success: true,
        message: `「${target.name || target.channel}」推送成功！消息ID: ${String(msg.id || 'ok').slice(0, 18)}...`,
      };
    } else {
      cfTestResult.value = {
        success: false,
        message: `「${target.name || target.channel}」推送失败: ${res?.message || '无法连接 MQTT 中转服务'}`,
      };
    }
  } catch (err) {
    cfTestResult.value = { success: false, message: err?.message || String(err) };
  } finally {
    cfTesting.value = false;
    setTimeout(() => {
      cfTestResult.value = null;
    }, 5000);
  }
};

const triggerCloudflarePull = async (sub = null) => {
  const target = sub || (settings.mqtt_sources || [])[0] || settings.cloudflare;
  if (!target?.worker_url) {
    cfTestResult.value = { success: false, message: '请先添加或选择有效的 MQTT 订阅源' };
    return;
  }
  cfTesting.value = true;
  cfTestResult.value = null;
  try {
    const res = await fetchCloudflareHistory(15, target);
    cfTestResult.value = {
      success: Boolean(res?.success),
      message: res?.success
        ? `「${target.name || target.channel}」历史消息拉取完成`
        : res?.message || '拉取失败',
    };
  } catch (err) {
    cfTestResult.value = { success: false, message: err?.message || String(err) };
  } finally {
    cfTesting.value = false;
  }
};

// RSS Management
const rssForm = reactive({
  url: '',
  name: '',
  category: 'news',
  priority: 'normal',
});
const rssBusy = ref(false);
const rssFeedback = ref(null);
const rssFeedStatuses = ref({});
const editingFeedId = ref(null);
const editFeedDraft = reactive({
  name: '',
  url: '',
  category: 'news',
  priority: 'normal',
});
const rssPresets = [
  { name: 'Hacker News', url: 'https://hnrss.org/frontpage', category: 'dev' },
  { name: 'OpenAI News', url: 'https://openai.com/news/rss.xml', category: 'news' },
  { name: 'GitHub Blog', url: 'https://github.blog/feed/', category: 'dev' },
];

const handleAddRss = async () => {
  if (!rssForm.url.trim() || rssBusy.value) return;
  rssBusy.value = true;
  rssFeedback.value = null;
  try {
    const { feed, added } = await addAndTestRssFeed({
      url: rssForm.url,
      name: rssForm.name,
      category: rssForm.category,
      priority: rssForm.priority,
    });
    rssForm.url = '';
    rssForm.name = '';
    rssFeedback.value = { success: true, message: `已订阅「${feed.name}」，拉取 ${added} 条新内容` };
  } catch (err) {
    rssFeedback.value = { success: false, message: err?.message || '订阅拉取失败，请检查地址或网络' };
  } finally {
    rssBusy.value = false;
  }
};

const handleSaveRssDirect = () => {
  if (!rssForm.url.trim()) return;
  const feed = saveRssFeedDirect({
    url: rssForm.url,
    name: rssForm.name,
    category: rssForm.category,
    priority: rssForm.priority,
  });
  if (feed) {
    rssForm.url = '';
    rssForm.name = '';
    rssFeedback.value = { success: true, message: `已添加「${feed.name}」，下次同步时会拉取内容` };
  } else {
    rssFeedback.value = { success: false, message: '请输入有效的 HTTP 或 HTTPS 订阅地址' };
  }
};

const toggleRssFeed = (id, enabled) => {
  const next = (settings.rss_feeds || []).map((f) => (f.id === id ? { ...f, enabled } : f));
  updateSetting('rss_feeds', next);
};

const removeRssFeed = (id) => {
  const next = (settings.rss_feeds || []).filter((f) => f.id !== id);
  updateSetting('rss_feeds', next);
};

const applyRssPreset = (preset) => {
  rssForm.url = preset.url;
  rssForm.name = preset.name;
  rssForm.category = preset.category;
};

const triggerRssSync = async () => {
  rssBusy.value = true;
  rssFeedback.value = { success: true, message: '正在并行拉取全部启用的 RSS 订阅源...' };
  await safeEmit('ghost://rss-sync');
};

const testSingleFeed = async (feed) => {
  if (!feed?.url) return;
  rssFeedStatuses.value = {
    ...rssFeedStatuses.value,
    [feed.id]: { status: 'syncing', lastCount: 0, error: '' },
  };
  rssFeedback.value = { success: true, message: `正在测试订阅源「${feed.name || feed.url}」...` };
  await safeEmit('ghost://rss-sync-one', JSON.parse(JSON.stringify(feed)));
};

const startEditFeed = (feed) => {
  editingFeedId.value = feed.id;
  editFeedDraft.name = feed.name || '';
  editFeedDraft.url = feed.url || '';
  editFeedDraft.category = feed.category || 'news';
  editFeedDraft.priority = feed.priority || 'normal';
};

const cancelEditFeed = () => {
  editingFeedId.value = null;
};

const saveEditFeed = (id) => {
  const cleanUrl = editFeedDraft.url.trim();
  if (!webLink(cleanUrl)) {
    rssFeedback.value = { success: false, message: '请输入有效的 HTTP 或 HTTPS 订阅地址' };
    return;
  }
  const next = (settings.rss_feeds || []).map((f) =>
    f.id === id
      ? {
          ...f,
          name: editFeedDraft.name.trim() || cleanUrl,
          url: cleanUrl,
          category: editFeedDraft.category,
          priority: editFeedDraft.priority,
        }
      : f,
  );
  updateSetting('rss_feeds', next);
  editingFeedId.value = null;
};

// OKX Market Card Management
const okxForm = reactive({
  inst_id: '',
  label: '',
});
const okxBusy = ref(false);
const okxFeedback = ref(null);
const okxQuoteStatuses = ref({});
const okxPresets = [
  { inst_id: 'SNDK', label: 'SNDK' },
  { inst_id: 'NVDA', label: 'NVDA' },
  { inst_id: 'TSLA', label: 'TSLA' },
  { inst_id: 'AAPL', label: 'AAPL' },
  { inst_id: 'BTC', label: 'BTC' },
  { inst_id: 'ETH', label: 'ETH' },
  { inst_id: 'XAUT', label: '黄金 XAUT' },
];


const queryOkxQuotes = async (items) => {
  if (!isTauriRuntime()) {
    return {
      quotes: items.map((it) => ({
        inst_id: it.inst_id,
        label: it.label || it.inst_id,
        last: 0,
        change_24h_pct: 0,
        error: '浏览器预览模式请用桌面端测试',
      })),
    };
  }
  return await safeInvoke('fetch_okx_tickers', { symbols: items }, null);
};

const addOkxTickerDirect = (instIdRaw, labelRaw) => {
  const instId = String(instIdRaw || '').trim().toUpperCase();
  if (!instId) return false;
  const label = String(labelRaw || '').trim() || instId.split('-')[0];
  const current = [...(settings.okx_tickers || [])];
  const existingIdx = current.findIndex((t) => t.inst_id.toUpperCase() === instId);
  if (existingIdx >= 0) {
    current[existingIdx] = { ...current[existingIdx], label, enabled: true };
  } else {
    current.push({ inst_id: instId, label, enabled: true });
  }
  updateSetting('okx_tickers', current);
  return true;
};

const handleAddOkxTicker = async () => {
  const rawInput = okxForm.inst_id.trim().toUpperCase();
  if (!rawInput || okxBusy.value) return;
  const label = okxForm.label.trim() || rawInput.split('-')[0];
  okxBusy.value = true;
  okxFeedback.value = null;
  try {
    const snap = await queryOkxQuotes([{ inst_id: rawInput, label, enabled: true }]);
    const quote = snap?.quotes?.[0];
    if (quote && !quote.error && quote.last > 0) {
      const resolvedId = quote.inst_id || rawInput;
      addOkxTickerDirect(resolvedId, label);
      okxQuoteStatuses.value = { ...okxQuoteStatuses.value, [resolvedId]: quote };
      okxForm.inst_id = '';
      okxForm.label = '';
      okxFeedback.value = {
        success: true,
        message: `已添加「${label} (${resolvedId})」· 最新 ${formatQuotePrice(quote.last)} (${formatSignedPct(quote.change_24h_pct)})`,
      };
    } else {
      addOkxTickerDirect(rawInput, label);
      okxForm.inst_id = '';
      okxForm.label = '';
      okxFeedback.value = {
        success: false,
        message: `已保存「${rawInput}」，但拉取提示：${quote?.error || snap?.error || '暂未获取到行情'}`,
      };
    }
  } catch (err) {
    okxFeedback.value = { success: false, message: String(err?.message || err || '请求失败') };
  } finally {
    okxBusy.value = false;
  }
};

const applyOkxPreset = (preset) => {
  okxForm.inst_id = preset.inst_id;
  okxForm.label = preset.label;
};

const testAllOkxTickers = async () => {
  const list = (settings.okx_tickers || []).filter((t) => t.inst_id);
  if (list.length === 0 || okxBusy.value) return;
  okxBusy.value = true;
  okxFeedback.value = null;
  try {
    const snap = await queryOkxQuotes(list.map((t) => ({ ...t, enabled: true })));
    const nextMap = { ...okxQuoteStatuses.value };
    let okCount = 0;
    const quotes = snap?.quotes || [];
    quotes.forEach((q, idx) => {
      const reqId = list[idx]?.inst_id;
      if (reqId) nextMap[reqId] = q;
      if (q?.inst_id) nextMap[q.inst_id] = q;
      if (q && !q.error) okCount += 1;
    });
    okxQuoteStatuses.value = nextMap;
    okxFeedback.value = {
      success: okCount > 0,
      message: okCount > 0
        ? `OKX 接口连通正常：成功刷新 ${okCount}/${list.length} 个标的`
        : snap?.error || '拉取失败，请检查代理或标的代码',
    };
  } catch (err) {
    okxFeedback.value = { success: false, message: String(err?.message || err || '拉取失败') };
  } finally {
    okxBusy.value = false;
  }
};

const toggleOkxTicker = (instId, enabled) => {
  const next = (settings.okx_tickers || []).map((t) =>
    t.inst_id === instId ? { ...t, enabled } : t,
  );
  updateSetting('okx_tickers', next);
};

const updateOkxLabel = (instId, label) => {
  const clean = String(label || '').trim();
  const next = (settings.okx_tickers || []).map((t) =>
    t.inst_id === instId ? { ...t, label: clean || t.inst_id.split('-')[0] } : t,
  );
  updateSetting('okx_tickers', next);
};

const moveOkxTicker = (idx, dir) => {
  const list = [...(settings.okx_tickers || [])];
  const target = idx + dir;
  if (target < 0 || target >= list.length) return;
  [list[idx], list[target]] = [list[target], list[idx]];
  updateSetting('okx_tickers', list);
};

const removeOkxTicker = (instId) => {
  const next = (settings.okx_tickers || []).filter((t) => t.inst_id !== instId);
  updateSetting('okx_tickers', next);
};

// Dock & Appearance
const dockEdges = [
  { id: 'right', title: '屏幕右侧抽屉 (推荐)' },
  { id: 'left', title: '屏幕左侧抽屉' },
  { id: 'top', title: '屏幕顶部停靠' },
  { id: 'bottom', title: '屏幕底部停靠' },
  { id: 'floating', title: '自由悬浮窗口' },
];

const themes = [
  { id: 'obsidian', label: '黑曜玻璃' },
  { id: 'midnight', label: '深海夜蓝' },
  { id: 'slate', label: '石墨磨砂' },
  { id: 'frost', label: '浅色冷霜' },
];

const handleDockEdgeChange = async (edge) => {
  await updateSetting('dock_edge', edge);
  if (edge !== 'floating') {
    await safeInvoke(
      'dock_window',
      {
        edge,
        offsetRatio: settings.drawer_offset_ratio,
        targetMonitor: settings.target_monitor || 'auto',
      },
      null,
    ).catch(() => {});
  }
};

const handleTargetMonitorChange = async (monitorName) => {
  await updateSetting('target_monitor', monitorName);
  if (settings.dock_edge !== 'floating') {
    await safeInvoke(
      'dock_window',
      {
        edge: settings.dock_edge,
        offsetRatio: settings.drawer_offset_ratio,
        targetMonitor: monitorName,
      },
      null,
    ).catch(() => {});
  }
};

const toggleDashboardDrawer = async (open) => {
  await safeEmit('ghost://toggle-drawer', typeof open === 'boolean' ? open : undefined);
};

// Code snippets (Cloudflare HTTP API — MQTT removed per user request)
const codeTabs = [
  { id: 'cf_python', label: 'Python (HTTP POST)' },
  { id: 'cf_curl', label: 'cURL (HTTP POST)' },
  { id: 'cf_java', label: 'Java (HTTP POST)' },
  { id: 'ws_json', label: 'WebSocket 协议格式' },
];

const currentCodeSnippet = computed(() => {
  const primaryMqtt =
    (settings.mqtt_sources || []).find((s) => s.enabled && s.worker_url) ||
    (settings.mqtt_sources || [])[0] ||
    settings.cloudflare;
  const cfUrl = primaryMqtt?.worker_url || 'https://your-relay.workers.dev';
  const cfPubToken = 'YOUR_PUBLISH_TOKEN';
  const cfChannel = primaryMqtt?.channel || 'stocks';

  switch (activeCodeTab.value) {
    case 'cf_python':
      return `# Python 往 MQTT 中转服务发布消息
import urllib.request
import json
import time

BASE = "${cfUrl}"
PUBLISH_TOKEN = "${cfPubToken}"
CHANNEL = "${cfChannel}"

body = {
    "channel": CHANNEL,
    "source": "NewsBot",
    "type": "news",
    "title": "热点速递",
    "content": "这是一条实时新闻推送示例（支持附带图片链接）",
    "image": "https://example.com/cover.png",
    "priority": "high"
}

req = urllib.request.Request(
    f"{BASE}/api/messages",
    data=json.dumps(body).encode(),
    method="POST",
    headers={
        "User-Agent": "GhostDisplay/1.0",
        "Content-Type": "application/json",
        "Authorization": f"Bearer {PUBLISH_TOKEN}",
        "Idempotency-Key": f"msg-{int(time.time())}"
    }
)

with urllib.request.urlopen(req, timeout=10) as resp:
    print("发送成功:", json.loads(resp.read().decode()))`;

    case 'cf_curl':
      return `# cURL 外部程序直接向 MQTT 主题发布消息
curl -X POST "${cfUrl}/api/messages" \\
  -H "User-Agent: GhostDisplay/1.0" \\
  -H "Authorization: Bearer ${cfPubToken}" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: msg-001" \\
  -d '{
    "channel": "${cfChannel}",
    "source": "NewsBot",
    "type": "news",
    "title": "热点速递",
    "content": "这是一条实时新闻推送示例",
    "image": "https://example.com/cover.png",
    "priority": "high"
  }'`;

    case 'cf_java':
      return `// Java 11+ 原生 HttpClient 推送到 MQTT 中转服务
HttpClient client = HttpClient.newHttpClient();
String body = """
{
  "channel": "${cfChannel}",
  "source": "NewsBot",
  "type": "news",
  "title": "热点速递",
  "content": "这是一条实时新闻推送示例",
  "priority": "high"
}
""";

HttpRequest request = HttpRequest.newBuilder()
    .uri(URI.create("${cfUrl}/api/messages"))
    .header("User-Agent", "GhostDisplay/1.0")
    .header("Authorization", "Bearer ${cfPubToken}")
    .header("Content-Type", "application/json")
    .header("Idempotency-Key", "java-" + System.currentTimeMillis())
    .POST(HttpRequest.BodyPublishers.ofString(body))
    .build();

HttpResponse<String> response = client.send(request, HttpResponse.BodyHandlers.ofString());
System.out.println("Status: " + response.statusCode());`;

    case 'ws_json':
      return `// GhostDisplay 统一消息结构 (WebSocket / HTTP API 通用，支持图片)
{
  "id": "msg_001",
  "title": "AI 行业最新动态",
  "content": "端侧多模态推理管线已更新。",
  "source": "AI News",
  "category": "news",      // 可选字段（看板按订阅源/来源名称分组筛选）
  "priority": "high",      // critical | high | normal | low
  "image": "https://example.com/chart.png", // 可选，也支持 "images": ["..."] 或 Markdown 图片
  "timestamp": 1796100000000,
  "read": false
}`;
  }
  return '';
});

const copyCode = async () => {
  try {
    await navigator.clipboard.writeText(currentCodeSnippet.value);
    copySuccess.value = true;
    setTimeout(() => {
      copySuccess.value = false;
    }, 2000);
  } catch {
    saveMessage.value = '复制失败，请手动选择代码';
  }
};

const saveStatus = computed(() => {
  if (settingsSave.state === 'error') return '操作失败 · ' + settingsSave.error;
  if (settingsSave.state === 'saving' || settingsSave.state === 'pending') return '正在保存…';
  if (saveMessage.value !== '更改会自动应用') return saveMessage.value;
  if (settingsSave.state === 'saved') return isTauriRuntime() ? '更改已保存' : '已保存到浏览器';
  return saveMessage.value;
});

const saveAndNotify = () => flushSettings();

const triggerDemoMessage = async () => {
  await safeEmit('ghost://trigger-demo');
  saveMessage.value = '已向桌面看板发送测试消息';
  clearTimeout(saveMessageTimer);
  saveMessageTimer = setTimeout(() => {
    saveMessage.value = '更改会自动应用';
  }, 2600);
};

const resetDefaults = async () => {
  if (!window.confirm('确定恢复默认设置？当前配置将被替换。')) return;
  if (settings.launch_on_startup && !await updateSetting('launch_on_startup', false)) return;
  resetSettings();
  await flushSettings();
};

const minimizeWindow = async () => {
  const win = getAppWindow();
  await win?.minimize().catch(() => {});
};

const closeWindow = async () => {
  const win = getAppWindow();
  if (win) await win.close();
  else if (await flushSettings()) window.close();
};

let unlistenClose = null;
let unlistenCf = null;
let unlistenRss = null;

onMounted(async () => {
  document.documentElement.style.background = '#0e1320';
  document.body.style.background = '#0e1320';
  const appEl = document.getElementById('app');
  if (appEl) appEl.style.background = '#0e1320';

  await initSettingsStore();
  unlistenClose = await getAppWindow()?.onCloseRequested(async (event) => {
    if (!await flushSettings() && !window.confirm('设置保存失败，仍要关闭并放弃本次更改吗？')) {
      event.preventDefault();
    }
  });
  const mons = await safeInvoke('get_monitors', {}, []).catch(() => []);
  if (Array.isArray(mons)) availableDisplays.value = mons;

  const initStatus = await safeInvoke('get_cloudflare_status', {}, null).catch(() => null);
  if (initStatus) cfStatus.value = initStatus;

  unlistenCf = await safeListen('ghost://cloudflare-status', ({ payload }) => {
    if (payload) cfStatus.value = payload;
  });
  unlistenRss = await safeListen('ghost://rss-status', ({ payload }) => {
    if (!payload) return;
    rssBusy.value = payload.state === 'syncing';
    if (payload.feedStatuses && typeof payload.feedStatuses === 'object') {
      rssFeedStatuses.value = payload.feedStatuses;
    }
    if (payload.state === 'error') {
      rssFeedback.value = { success: false, message: payload.error || '部分订阅源拉取失败' };
    } else if (payload.state === 'done') {
      rssFeedback.value = { success: true, message: `同步完成，新增 ${payload.lastAdded || 0} 条内容` };
    } else if (payload.state === 'idle') {
      rssFeedback.value = { success: true, message: '当前没有已启用的 RSS 订阅源' };
    }
  });
  await safeEmit('ghost://request-cf-status');
  await safeEmit('ghost://request-rss-status');
});

onBeforeUnmount(() => {
  clearTimeout(saveMessageTimer);
  unlistenClose?.();
  destroySettingsStore();
  unlistenCf?.();
  unlistenRss?.();
});
</script>

<template>
  <div class="prefs">
    <!-- Left Sidebar (matches GhostNotify dual-pane layout) -->
    <aside class="prefs-sidebar">
      <div class="prefs-brand" data-tauri-drag-region="deep">
        <img class="prefs-logo" :src="appLogo" alt="" />
        <div>
          <strong>GhostDisplay</strong>
          <small>桌面通知中心</small>
        </div>
      </div>

      <div class="prefs-nav-label">工作区</div>
      <nav class="prefs-nav" aria-label="设置分类">
        <button
          v-for="tab in tabs"
          :key="tab.id"
          type="button"
          :class="{ selected: activeTab === tab.id }"
          @click="selectTab(tab.id)"
        >
          <span class="prefs-nav-icon">
            <component :is="tab.icon" :size="16" />
          </span>
          <span>{{ tab.label }}</span>
          <span
            v-if="tab.id === 'cloudflare'"
            class="prefs-indicator"
            :class="{ online: cfConnected }"
          />
        </button>
      </nav>

      <div class="prefs-side-footer">
        <span class="prefs-footer-title">连接状态</span>
        <span class="prefs-footer-status">
          <i :class="{ online: settings.top_panel_mode !== 'system' }"></i>
          顶部看板
          <b>{{ modes.find(m => m.id === settings.top_panel_mode)?.name }}</b>
        </span>
        <span class="prefs-footer-status">
          <i :class="{ online: cfConnected }"></i>
          MQTT 服务
          <b>{{ enabledMqttSources.length }} 个源 · {{ cfConnected ? '在线' : '待机' }}</b>
        </span>
        <span class="prefs-footer-status">
          <i :class="{ online: (settings.rss_feeds || []).some((f) => f.enabled) }"></i>
          RSS 订阅
          <b>{{ (settings.rss_feeds || []).filter((f) => f.enabled).length }} 个源</b>
        </span>
      </div>
    </aside>

    <!-- Right Main Content -->
    <main class="prefs-main">
      <header class="prefs-toolbar" data-tauri-drag-region="deep">
        <span>
          偏好设置
          <span class="prefs-crumb">/ {{ tabs.find((t) => t.id === activeTab)?.label }}</span>
        </span>
        <div class="prefs-window-actions">
          <button type="button" title="最小化" aria-label="最小化" @click="minimizeWindow">
            <span class="prefs-minimize-icon"></span>
          </button>
          <button type="button" title="关闭设置" aria-label="关闭设置" @click="closeWindow">
            <span class="prefs-close-icon"></span>
          </button>
        </div>
      </header>

      <section ref="scrollContainer" class="prefs-scroll" aria-label="设置内容">
        <div v-if="activeTab === 'home'" class="prefs-page">
          <div class="prefs-heading">
            <h1>我的看板</h1>
            <p>选择打开看板时看到的内容。更改会自动应用到桌面。</p>
          </div>
          <h2>顶部小组件</h2>
          <div class="mode-grid">
            <button v-for="mode in modes" :key="mode.id" type="button"
                    :aria-pressed="settings.top_panel_mode === mode.id"
                    @click="updateSetting('top_panel_mode', mode.id)">
              <span v-if="mode.id === 'today'" class="preview-clock"><Daybreak preview /></span>
              <span v-else-if="mode.id === 'system'" class="mini-gauges">
                <i v-for="v in [40, 75, 56]" :key="v" :style="{ '--value': v + '%' }"></i>
              </span>
              <span v-else-if="mode.id === 'ticker'" class="mini-chart">
                <svg viewBox="0 0 100 40" width="100%" height="100%" aria-hidden="true">
                  <path d="M0 32L12 22 21 26 32 14 42 18 53 11 64 25 73 18 83 21 100 5V40H0" fill="#5dd7b122"/>
                  <path d="M0 32L12 22 21 26 32 14 42 18 53 11 64 25 73 18 83 21 100 5" stroke="#68dbb9" stroke-width="2" fill="none"/>
                </svg>
              </span>
              <span v-else class="mini-list"><i></i><i></i><i></i></span>
              <b>{{ mode.name }} <Check v-if="settings.top_panel_mode === mode.id" :size="14" /></b>
            </button>
          </div>
          <h2>个性化</h2>
          <div class="prefs-group">
            <div class="prefs-row">
              <strong>看板主题</strong>
              <div class="theme-list">
                <button v-for="theme in themes" :key="theme.id" type="button" :data-swatch="theme.id"
                        :aria-pressed="settings.theme === theme.id" @click="updateSetting('theme', theme.id)">
                  <i></i>{{ theme.label }}
                </button>
              </div>
            </div>
            <div class="prefs-row">
              <strong>强调色</strong>
              <div class="swatches">
                <button v-for="(label, hex) in colors" :key="hex" type="button" :title="label"
                        :style="{ background: hex }" :aria-pressed="settings.accent_color === hex"
                        @click="updateSetting('accent_color', hex)">
                  <Check v-if="settings.accent_color === hex" :size="14" />
                </button>
              </div>
            </div>
            <div class="prefs-row">
              <div><strong>紧凑列表</strong><p>隐藏摘要和缩略图，点击消息可查看完整内容。</p></div>
              <label class="prefs-switch">
                <input type="checkbox" aria-label="紧凑列表" v-model="settings.compact_list" />
                <span></span>
              </label>
            </div>
          </div>
          <h2>快捷操作</h2>
          <div class="prefs-group">
            <div class="prefs-row"><strong>搜索消息</strong><kbd>Ctrl + F</kbd></div>
            <div class="prefs-row"><strong>新建本地提醒</strong><kbd>Ctrl + N</kbd></div>
            <div class="prefs-row"><strong>返回列表或关闭编辑器</strong><kbd>Esc</kbd></div>
            <div class="prefs-row" v-if="settings.hotkey_enabled"><strong>展开或收起看板</strong><kbd>{{ settings.hotkey_toggle_drawer }}</kbd></div>
          </div>
        </div>

        <div class="prefs-page" v-else-if="activeTab === 'market'">
          <div class="prefs-heading">
            <h1>行情卡片 (欧易 OKX)</h1>
            <p>配置桌面看板顶部区域显示内容，接入欧易 <code>/api/v5/market/ticker</code> 实时行情与涨跌幅。</p>
          </div>

          <h2>顶部展示与刷新策略</h2>
          <div class="prefs-group">
            <div class="prefs-row">
              <div>
                <strong>顶部卡片内容</strong>
                <p>切换为实时行情后，下方设置将在看板生效</p>
              </div>
              <select
                class="prefs-select"
                :value="settings.top_panel_mode"
                @change="updateSetting('top_panel_mode', $event.target.value)"
              >
                <option value="today">山景时钟</option>
                <option value="inbox">仅消息</option>
                <option value="ticker">欧易实时行情 (OKX)</option>
                <option value="system">系统硬件监控 (CPU/RAM/GPU)</option>
              </select>
            </div>

            <div class="prefs-row">
              <div>
                <strong>自动刷新频率</strong>
                <p>主看板展开可见时按此间隔自动向欧易拉取最新行情</p>
              </div>
              <select
                class="prefs-select"
                :value="settings.okx_poll_interval_sec"
                @change="updateSetting('okx_poll_interval_sec', Number($event.target.value))"
              >
                <option :value="15">每 15 秒</option>
                <option :value="30">每 30 秒 (默认)</option>
                <option :value="60">每 60 秒</option>
                <option :value="120">每 2 分钟</option>
              </select>
            </div>

            <div class="prefs-row">
              <div>
                <strong>涨跌幅计算基准</strong>
                <p>选择按 24 小时滚动价或北京时间今日零点开盘价对比</p>
              </div>
              <select
                class="prefs-select"
                :value="settings.okx_change_basis"
                @change="updateSetting('okx_change_basis', $event.target.value)"
              >
                <option value="24h">24h 滚动涨跌幅 (open24h)</option>
                <option value="utc8">今日零点涨跌幅 (UTC+8)</option>
              </select>
            </div>

            <div class="prefs-row">
              <strong>涨跌配色风格</strong>
              <select
                class="prefs-select"
                :value="settings.okx_color_scheme"
                @change="updateSetting('okx_color_scheme', $event.target.value)"
              >
                <option value="green_up">绿涨红跌 (欧易 / 国际)</option>
                <option value="red_up">红涨绿跌 (A 股习惯)</option>
              </select>
            </div>
          </div>

          <h2>附带显示信息</h2>
          <div class="prefs-group">
            <div class="prefs-row">
              <div>
                <strong>显示 24h 最高 / 最低价</strong>
                <p>在最新价下方一行显示区间高低点</p>
              </div>
              <label class="prefs-switch">
                <input
                  type="checkbox"
                  :checked="settings.okx_show_high_low"
                  @change="updateSetting('okx_show_high_low', $event.target.checked)"
                />
                <span></span>
              </label>
            </div>

            <div class="prefs-row">
              <div>
                <strong>显示 24h 成交额</strong>
                <p>显示计价币种 24 小时成交额（例如 USDT）</p>
              </div>
              <label class="prefs-switch">
                <input
                  type="checkbox"
                  :checked="settings.okx_show_volume"
                  @change="updateSetting('okx_show_volume', $event.target.checked)"
                />
                <span></span>
              </label>
            </div>

            <div class="prefs-row">
              <div>
                <strong>显示开盘参考价</strong>
                <p>显示 24h 开盘或今日零点参考价格</p>
              </div>
              <label class="prefs-switch">
                <input
                  type="checkbox"
                  :checked="settings.okx_show_open"
                  @change="updateSetting('okx_show_open', $event.target.checked)"
                />
                <span></span>
              </label>
            </div>
          </div>

          <h2>添加行情标的</h2>
          <div class="prefs-group">
            <div class="prefs-row">
              <div>
                <strong>股票 / 币种代码</strong>
                <p>直接输入代码即可（如 SNDK、NVDA、AAPL、BTC），自动匹配欧易合约/现货交易对</p>
              </div>
              <input
                class="prefs-input"
                v-model.trim="okxForm.inst_id"
                placeholder="例如：SNDK / NVDA / BTC"
              />
            </div>

            <div class="prefs-row">
              <strong>显示名称（可选）</strong>
              <input
                class="prefs-input"
                v-model="okxForm.label"
                placeholder="留空自动显示代码如 SNDK"
              />
            </div>
          </div>

          <div class="prefs-actions">
            <button v-for="p in okxPresets" :key="p.inst_id" type="button" @click="applyOkxPreset(p)">
              {{ p.label }}
            </button>
            <button type="button" :disabled="okxBusy" @click="testAllOkxTickers">
              测试全部行情
            </button>
            <button type="button" class="primary" :disabled="okxBusy" @click="handleAddOkxTicker">
              {{ okxBusy ? '请求中…' : '添加并测试' }}
            </button>
          </div>
          <p v-if="okxFeedback" class="prefs-feedback" :class="{ error: !okxFeedback.success }">
            {{ okxFeedback.message }}
          </p>

          <template v-if="(settings.okx_tickers || []).length > 0">
            <h2>已选行情标的 ({{ settings.okx_tickers.length }})</h2>
            <div class="prefs-group">
              <div
                v-for="(item, idx) in settings.okx_tickers"
                :key="item.inst_id"
                class="prefs-row prefs-feed-item"
              >
                <div class="prefs-feed-info">
                  <div class="prefs-feed-title-row">
                    <strong>{{ item.inst_id }}</strong>
                    <span
                      v-if="okxQuoteStatuses[item.inst_id] && !okxQuoteStatuses[item.inst_id].error"
                      class="prefs-feed-badge ok"
                    >
                      {{ formatQuotePrice(okxQuoteStatuses[item.inst_id].last) }} ·
                      {{ formatSignedPct(okxQuoteStatuses[item.inst_id].change_24h_pct) }}
                    </span>
                    <span
                      v-else-if="okxQuoteStatuses[item.inst_id]?.error"
                      class="prefs-feed-badge err"
                      :title="okxQuoteStatuses[item.inst_id].error"
                    >
                      {{ okxQuoteStatuses[item.inst_id].error }}
                    </span>
                  </div>
                  <p>勾选开启即在顶部看板展示 · 未勾选保留配置不展示</p>
                </div>

                <div class="prefs-inline-actions">
                  <input
                    class="prefs-input cat-name-input"
                    type="text"
                    maxlength="14"
                    :value="item.label"
                    placeholder="简称"
                    @change="updateOkxLabel(item.inst_id, $event.target.value)"
                  />
                  <button
                    type="button"
                    :disabled="idx === 0"
                    title="上移"
                    @click="moveOkxTicker(idx, -1)"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    :disabled="idx === settings.okx_tickers.length - 1"
                    title="下移"
                    @click="moveOkxTicker(idx, 1)"
                  >
                    ↓
                  </button>
                  <label class="prefs-switch" title="是否在顶部看板显示此标的">
                    <input
                      type="checkbox"
                      :checked="item.enabled"
                      @change="toggleOkxTicker(item.inst_id, $event.target.checked)"
                    />
                    <span></span>
                  </label>
                  <button type="button" class="prefs-del-btn" @click="removeOkxTicker(item.inst_id)">
                    删除
                  </button>
                </div>
              </div>
            </div>
          </template>
        </div>

        <!-- TAB 1: MQTT 消息服务 -->
        <div class="prefs-page" v-else-if="activeTab === 'cloudflare'">
          <div class="prefs-heading">
            <h1>MQTT 消息服务</h1>
            <p>支持添加多个命名 MQTT 订阅源（Pub/Sub 主题模式），每个订阅源将作为独立标签筛选并实时接收消息。</p>
          </div>

          <h2>添加 MQTT 订阅源</h2>
          <div class="prefs-group">
            <div class="prefs-row">
              <div>
                <strong>订阅源名称</strong>
                <p>将直接显示在桌面看板的筛选标签与消息来源中</p>
              </div>
              <input
                class="prefs-input"
                v-model="mqttForm.name"
                placeholder="例如：新闻助手 / 告警通知"
              />
            </div>

            <div class="prefs-row">
              <div><strong>Broker / 服务地址</strong></div>
              <input
                class="prefs-input wide"
                v-model.trim="mqttForm.worker_url"
                placeholder="https://..."
              />
            </div>

            <div class="prefs-row">
              <strong>订阅主题 (Topic)</strong>
              <input
                class="prefs-input"
                v-model.trim="mqttForm.channel"
                placeholder="stocks"
              />
            </div>

            <div class="prefs-row">
              <strong>客户端标识 (Client ID)</strong>
              <input
                class="prefs-input"
                v-model.trim="mqttForm.client_id"
                placeholder="ghostdisplay-desktop"
              />
            </div>

            <div class="prefs-row">
              <div>
                <strong>消息 Token</strong>
                <p>发布与订阅共用同一个 Bearer Token</p>
              </div>
              <input
                class="prefs-input"
                :type="showCfTokens ? 'text' : 'password'"
                v-model.trim="mqttForm.token"
                placeholder="输入 Bearer Token"
              />
            </div>

            <div class="prefs-row">
              <strong>显示 Token</strong>
              <label class="prefs-switch">
                <input type="checkbox" v-model="showCfTokens" />
                <span></span>
              </label>
            </div>

            <div class="prefs-row">
              <div>
                <strong>网络代理</strong>
                <p>{{ activeProxyMode.desc }}</p>
              </div>
              <select class="prefs-select" v-model="mqttForm.proxy_mode">
                <option v-for="mode in proxyModes" :key="mode.id" :value="mode.id">
                  {{ mode.label }}
                </option>
              </select>
            </div>

            <div v-if="mqttForm.proxy_mode === 'custom'" class="prefs-row">
              <strong>代理地址</strong>
              <input
                class="prefs-input"
                v-model.trim="mqttForm.proxy"
                placeholder="http://127.0.0.1:7890"
              />
            </div>
          </div>

          <div class="prefs-actions">
            <button type="button" @click="fillMessageRelayUrl">填入默认配置</button>
            <button type="button" @click="fillLocalDevUrl">本地联调</button>
            <button type="button" class="primary" @click="handleAddMqttSource">
              添加 MQTT 订阅源
            </button>
          </div>
          <p v-if="cfTestResult" class="prefs-feedback" :class="{ error: !cfTestResult.success }">
            {{ cfTestResult.message }}
          </p>

          <template v-if="(settings.mqtt_sources || []).length > 0">
            <h2>已订阅 MQTT 列表 ({{ settings.mqtt_sources.length }})</h2>
            <div class="prefs-group">
              <div v-for="sub in settings.mqtt_sources" :key="sub.id" class="prefs-row prefs-feed-item">
                <div v-if="editingMqttId === sub.id" class="prefs-feed-edit">
                  <input
                    v-model="editMqttDraft.name"
                    class="prefs-input"
                    type="text"
                    placeholder="订阅源名称（例如：工作告警）"
                  />
                  <input
                    v-model.trim="editMqttDraft.worker_url"
                    class="prefs-input"
                    type="text"
                    placeholder="Broker / 服务地址 (https://...)"
                  />
                  <div class="prefs-inline-actions">
                    <input
                      v-model.trim="editMqttDraft.channel"
                      class="prefs-input cat-name-input"
                      type="text"
                      placeholder="Topic"
                    />
                    <input
                      v-model.trim="editMqttDraft.client_id"
                      class="prefs-input cat-name-input"
                      type="text"
                      placeholder="Client ID"
                    />
                    <input
                      v-model.trim="editMqttDraft.token"
                      class="prefs-input cat-name-input"
                      :type="showCfTokens ? 'text' : 'password'"
                      placeholder="Token"
                    />
                  </div>
                  <div class="prefs-inline-actions">
                    <select v-model="editMqttDraft.proxy_mode" class="prefs-select">
                      <option v-for="mode in proxyModes" :key="mode.id" :value="mode.id">
                        {{ mode.label }}
                      </option>
                    </select>
                    <input
                      v-if="editMqttDraft.proxy_mode === 'custom'"
                      v-model.trim="editMqttDraft.proxy"
                      class="prefs-input"
                      type="text"
                      placeholder="http://127.0.0.1:7890"
                    />
                    <button type="button" @click="saveEditMqtt(sub.id)">保存</button>
                    <button type="button" @click="cancelEditMqtt">取消</button>
                  </div>
                </div>
                <template v-else>
                  <div class="prefs-feed-info">
                    <div class="prefs-feed-title-row">
                      <strong>{{ sub.name || sub.channel }}</strong>
                      <span
                        class="prefs-feed-badge"
                        :class="{
                          ok: sub.enabled && getMqttSourceStatus(sub).status === 'connected',
                          syncing: sub.enabled && getMqttSourceStatus(sub).status === 'connecting',
                          err: sub.enabled && getMqttSourceStatus(sub).status === 'error',
                        }"
                        :title="getMqttSourceStatus(sub).error || ''"
                      >
                        {{ connectionLabel(sub.enabled, getMqttSourceStatus(sub).status) }}
                        <template v-if="getMqttSourceStatus(sub).lastSeq">
                          #{{ getMqttSourceStatus(sub).lastSeq }}
                        </template>
                      </span>
                    </div>
                    <p>
                      Topic: {{ sub.channel }} · {{ sub.worker_url }}
                      <template v-if="getMqttSourceStatus(sub).error">
                        · {{ getMqttSourceStatus(sub).error }}
                      </template>
                    </p>
                  </div>
                  <div class="prefs-inline-actions">
                    <button
                      type="button"
                      :disabled="cfTesting || !sub.worker_url"
                      @click="triggerCloudflareQuickTest(sub)"
                    >
                      测试
                    </button>
                    <button
                      type="button"
                      :disabled="cfTesting || !sub.worker_url"
                      @click="triggerCloudflarePull(sub)"
                    >
                      拉取
                    </button>
                    <button type="button" @click="startEditMqtt(sub)">编辑</button>
                    <label class="prefs-switch">
                      <input
                        type="checkbox"
                        :checked="sub.enabled"
                        @change="toggleMqttSource(sub.id, $event.target.checked)"
                      />
                      <span></span>
                    </label>
                    <button type="button" class="prefs-del-btn" @click="removeMqttSource(sub.id)">
                      删除
                    </button>
                  </div>
                </template>
              </div>
            </div>
          </template>
        </div>

        <!-- TAB 2: RSS 订阅源 -->
        <div class="prefs-page" v-else-if="activeTab === 'rss'">
          <div class="prefs-heading">
            <h1>RSS / Atom 订阅</h1>
            <p>由 Rust 后端直接拉取并解析订阅源，无浏览器跨域限制并自动去重。</p>
          </div>

          <h2>拉取策略</h2>
          <div class="prefs-group">
            <div class="prefs-row">
              <strong>自动拉取周期</strong>
              <select
                class="prefs-select"
                :value="settings.rss_poll_interval_min"
                @change="updateSetting('rss_poll_interval_min', Number($event.target.value))"
              >
                <option :value="5">每 5 分钟</option>
                <option :value="10">每 10 分钟</option>
                <option :value="15">每 15 分钟</option>
                <option :value="30">每 30 分钟</option>
                <option :value="60">每 60 分钟</option>
              </select>
            </div>
            <div class="prefs-row">
              <strong>单源最多拉取条数</strong>
              <select
                class="prefs-select"
                :value="settings.rss_max_items_per_feed"
                @change="updateSetting('rss_max_items_per_feed', Number($event.target.value))"
              >
                <option :value="3">3 条</option>
                <option :value="5">5 条</option>
                <option :value="10">10 条</option>
              </select>
            </div>
          </div>

          <h2>添加订阅源</h2>
          <div class="prefs-group">
            <div class="prefs-row">
              <strong>订阅链接</strong>
              <input
                class="prefs-input wide"
                v-model="rssForm.url"
                placeholder="https://openai.com/news/rss.xml"
              />
            </div>
            <div class="prefs-row">
              <strong>显示名称（可选）</strong>
              <input
                class="prefs-input"
                v-model="rssForm.name"
                placeholder="留空自动识别 Feed 标题"
              />
            </div>
            <div class="prefs-row">
              <strong>默认优先级</strong>
              <select class="prefs-select" v-model="rssForm.priority">
                <option value="normal">普通</option>
                <option value="high">重要</option>
                <option value="low">低</option>
              </select>
            </div>
          </div>

          <div class="prefs-actions">
            <button v-for="p in rssPresets" :key="p.url" type="button" @click="applyRssPreset(p)">
              {{ p.name }}
            </button>
            <button type="button" :disabled="rssBusy" @click="triggerRssSync">立即同步全部</button>
            <button
              v-if="rssFeedback && !rssFeedback.success && rssForm.url.trim()"
              type="button"
              @click="handleSaveRssDirect"
            >
              仍保存此源
            </button>
            <button type="button" class="primary" :disabled="rssBusy" @click="handleAddRss">
              {{ rssBusy ? '校验中…' : '添加并拉取' }}
            </button>
          </div>
          <p v-if="rssFeedback" class="prefs-feedback" :class="{ error: !rssFeedback.success }">
            {{ rssFeedback.message }}
          </p>

          <template v-if="(settings.rss_feeds || []).length > 0">
            <h2>已订阅列表 ({{ settings.rss_feeds.length }})</h2>
            <div class="prefs-group">
              <div v-for="feed in settings.rss_feeds" :key="feed.id" class="prefs-row prefs-feed-item">
                <div v-if="editingFeedId === feed.id" class="prefs-feed-edit">
                  <input
                    v-model="editFeedDraft.name"
                    class="prefs-input"
                    type="text"
                    placeholder="订阅显示名称"
                  />
                  <input
                    v-model="editFeedDraft.url"
                    class="prefs-input"
                    type="text"
                    placeholder="https://.../rss.xml"
                  />
                  <div class="prefs-inline-actions">
                    <select class="prefs-select" v-model="editFeedDraft.priority">
                      <option value="normal">普通</option>
                      <option value="high">重要</option>
                      <option value="low">低</option>
                    </select>
                    <button type="button" @click="saveEditFeed(feed.id)">保存</button>
                    <button type="button" @click="cancelEditFeed">取消</button>
                  </div>
                </div>
                <template v-else>
                  <div class="prefs-feed-info">
                    <div class="prefs-feed-title-row">
                      <strong>{{ feed.name || feed.url }}</strong>
                      <span
                        v-if="rssFeedStatuses[feed.id]?.status === 'syncing'"
                        class="prefs-feed-badge syncing"
                      >
                        同步中…
                      </span>
                      <span
                        v-else-if="rssFeedStatuses[feed.id]?.status === 'ok'"
                        class="prefs-feed-badge ok"
                      >
                        正常{{ rssFeedStatuses[feed.id].lastCount > 0 ? ` (+${rssFeedStatuses[feed.id].lastCount})` : '' }}
                      </span>
                      <span
                        v-else-if="rssFeedStatuses[feed.id]?.status === 'error'"
                        class="prefs-feed-badge err"
                        :title="rssFeedStatuses[feed.id].error"
                      >
                        失败：{{ rssFeedStatuses[feed.id].error }}
                      </span>
                    </div>
                    <p>{{ feed.url }}</p>
                  </div>
                  <div class="prefs-inline-actions">
                    <button
                      type="button"
                      :disabled="rssFeedStatuses[feed.id]?.status === 'syncing'"
                      @click="testSingleFeed(feed)"
                    >
                      测试
                    </button>
                    <button type="button" @click="startEditFeed(feed)">编辑</button>
                    <label class="prefs-switch">
                      <input
                        type="checkbox"
                        :checked="feed.enabled"
                        @change="toggleRssFeed(feed.id, $event.target.checked)"
                      />
                      <span></span>
                    </label>
                    <button type="button" class="prefs-del-btn" @click="removeRssFeed(feed.id)">删除</button>
                  </div>
                </template>
              </div>
            </div>
          </template>
        </div>

        <!-- TAB 3: 屏幕停靠与外观 -->
        <div class="prefs-page" v-else-if="activeTab === 'layout'">
          <div class="prefs-heading">
            <h1>屏幕停靠与外观</h1>
            <p>调整桌面信息看板的停靠边缘、玻璃质感、字体及显示主题。</p>
          </div>

          <h2>屏幕停靠</h2>
          <div class="prefs-group">
            <div class="prefs-row">
              <div>
                <strong>停靠位置</strong>
                <p>拖动主看板贴近屏幕四边也可自动吸附，拉离边缘即转为悬浮</p>
              </div>
              <select
                class="prefs-select"
                :value="settings.dock_edge"
                @change="handleDockEdgeChange($event.target.value)"
              >
                <option v-for="pos in dockEdges" :key="pos.id" :value="pos.id">
                  {{ pos.title }}
                </option>
              </select>
            </div>
            <div class="prefs-row">
              <div>
                <strong>靠边后移开自动收起</strong>
                <p>光标离开看板后自动滑入屏幕边缘隐藏，鼠标贴边即滑出</p>
              </div>
              <label class="prefs-switch">
                <input
                  type="checkbox"
                  :checked="settings.auto_collapse_on_leave"
                  @change="updateSetting('auto_collapse_on_leave', $event.target.checked)"
                />
                <span></span>
              </label>
            </div>
            <div class="prefs-row" v-if="settings.dock_edge !== 'floating'">
              <div>
                <strong>抽屉即时控制</strong>
                <p>立即让桌面数据看板滑入停靠边隐藏，或重新展开</p>
              </div>
              <div class="prefs-inline-actions">
                <button type="button" @click="toggleDashboardDrawer(false)">立即收起</button>
                <button type="button" @click="toggleDashboardDrawer(true)">展开看板</button>
              </div>
            </div>
            <div class="prefs-row" v-if="availableDisplays.length > 0">
              <div>
                <strong>停靠目标显示器</strong>
                <p>已识别 {{ availableDisplays.length }} 台显示器，可指定固定停靠到某块屏幕</p>
              </div>
              <select
                class="prefs-select"
                :value="settings.target_monitor || 'auto'"
                @change="handleTargetMonitorChange($event.target.value)"
              >
                <option value="auto">自动随当前窗口</option>
                <option
                  v-for="(mon, idx) in availableDisplays"
                  :key="mon.name || idx"
                  :value="mon.name || 'auto'"
                >
                  {{ mon.is_primary ? '主屏 ' : `副屏 ${idx + 1} ` }}({{ mon.width }}×{{ mon.height }})
                </option>
              </select>
            </div>
          </div>

          <h2>外观与字体</h2>
          <div class="prefs-group">
            <div class="prefs-row">
              <strong>主题模式</strong>
              <select
                class="prefs-select"
                :value="settings.theme"
                @change="updateSetting('theme', $event.target.value)"
              >
                <option v-for="t in themes" :key="t.id" :value="t.id">{{ t.label }}</option>
              </select>
            </div>
            <div class="prefs-row">
              <strong>背景不透明度</strong>
              <div class="prefs-range">
                <input
                  type="range"
                  min="0.3"
                  max="0.95"
                  step="0.02"
                  :value="settings.glass_opacity"
                  @input="updateSetting('glass_opacity', Number($event.target.value))"
                />
                <span>{{ Math.round(settings.glass_opacity * 100) }}%</span>
              </div>
            </div>
            <div class="prefs-row">
              <strong>毛玻璃模糊强度</strong>
              <div class="prefs-range">
                <input
                  type="range"
                  min="4"
                  max="36"
                  step="2"
                  :value="settings.glass_blur"
                  @input="updateSetting('glass_blur', Number($event.target.value))"
                />
                <span>{{ settings.glass_blur }} px</span>
              </div>
            </div>
            <div class="prefs-row">
              <strong>强调色</strong>
              <input
                class="prefs-input short"
                type="color"
                :value="settings.accent_color"
                @input="updateSetting('accent_color', $event.target.value)"
              />
            </div>
            <div class="prefs-row">
              <strong>显示字体</strong>
              <select
                class="prefs-select"
                :value="settings.font_family"
                @change="updateSetting('font_family', $event.target.value)"
              >
                <option value="Segoe UI Variable">Segoe UI Variable</option>
                <option value="Microsoft YaHei UI">微软雅黑</option>
                <option value="Cascadia Mono">Cascadia Mono</option>
                <option value="system-ui">系统无衬线</option>
              </select>
            </div>
            <div class="prefs-row">
              <strong>消息字号</strong>
              <div class="prefs-range">
                <input
                  type="range"
                  min="12"
                  max="16"
                  step="1"
                  :value="settings.font_size"
                  @input="updateSetting('font_size', Number($event.target.value))"
                />
                <span>{{ settings.font_size }} px</span>
              </div>
            </div>
            <div class="prefs-row">
              <div>
                <strong>每页消息条数</strong>
                <p>滚动到列表底部可加载更多，最多保留 200 条消息</p>
              </div>
              <div class="prefs-range">
                <input
                  type="range"
                  min="5"
                  max="30"
                  step="1"
                  :value="settings.max_visible_messages"
                  @input="updateSetting('max_visible_messages', Number($event.target.value))"
                />
                <span>{{ settings.max_visible_messages }} 条</span>
              </div>
            </div>
          </div>
        </div>

        <!-- TAB 4: 显示与穿透规则 -->
        <div class="prefs-page" v-else-if="activeTab === 'behavior'">
          <div class="prefs-heading">
            <h1>显示与穿透规则</h1>
            <p>控制消息保留时长、桌面边缘抽屉自动收放、鼠标穿透与提示音。</p>
          </div>

          <h2>抽屉与鼠标穿透</h2>
          <div class="prefs-group">
            <div class="prefs-row">
              <div>
                <strong>窗口置顶</strong>
                <p>始终悬浮在其他应用程序窗口之上</p>
              </div>
              <label class="prefs-switch">
                <input
                  type="checkbox"
                  :checked="settings.always_on_top"
                  @change="updateSetting('always_on_top', $event.target.checked)"
                />
                <span></span>
              </label>
            </div>

            <div class="prefs-row">
              <div>
                <strong>鼠标穿透模式</strong>
                <p>面板本体点击穿透至桌面下层，顶部「点此关闭」标签始终可点</p>
              </div>
              <label class="prefs-switch">
                <input
                  type="checkbox"
                  :checked="settings.click_through"
                  @change="updateSetting('click_through', $event.target.checked)"
                />
                <span></span>
              </label>
            </div>

            <div class="prefs-row">
              <div>
                <strong>穿透时按住 Alt 临时交互</strong>
                <p>开启穿透后按住键盘 Alt 键可临时操作整个看板</p>
              </div>
              <label class="prefs-switch">
                <input
                  type="checkbox"
                  :checked="settings.alt_hover_override"
                  @change="updateSetting('alt_hover_override', $event.target.checked)"
                />
                <span></span>
              </label>
            </div>

            <div class="prefs-row">
              <div>
                <strong>鼠标移开自动收进屏幕边缘</strong>
                <p>移开面板后自动向右/停靠边缘滑入隐藏，鼠标贴边再滑出</p>
              </div>
              <label class="prefs-switch">
                <input
                  type="checkbox"
                  :checked="settings.auto_collapse_on_leave"
                  @change="updateSetting('auto_collapse_on_leave', $event.target.checked)"
                />
                <span></span>
              </label>
            </div>

            <div class="prefs-row">
              <div>
                <strong>新消息到达自动展开抽屉</strong>
                <p>抽屉收起或隐身时收到新消息自动滑出展示</p>
              </div>
              <label class="prefs-switch">
                <input
                  type="checkbox"
                  :checked="settings.auto_expand_drawer"
                  @change="updateSetting('auto_expand_drawer', $event.target.checked)"
                />
                <span></span>
              </label>
            </div>

            <div class="prefs-row">
              <div>
                <strong>无未读消息自动隐身</strong>
                <p>无待处理消息时完全透明隐藏并释放鼠标点击</p>
              </div>
              <label class="prefs-switch">
                <input
                  type="checkbox"
                  :checked="settings.auto_hide"
                  @change="updateSetting('auto_hide', $event.target.checked)"
                />
                <span></span>
              </label>
            </div>

            <div class="prefs-row">
              <div>
                <strong>失焦后柔化透明状态</strong>
                <p>窗口未聚焦时轻微降低存在感，悬停立即恢复</p>
              </div>
              <label class="prefs-switch">
                <input
                  type="checkbox"
                  :checked="settings.dim_on_blur"
                  @change="updateSetting('dim_on_blur', $event.target.checked)"
                />
                <span></span>
              </label>
            </div>
          </div>

          <h2>消息保留与提示音</h2>
          <div class="prefs-group">
            <div class="prefs-row">
              <div>
                <strong>自动标为已读</strong>
                <p>设为 0 秒时消息常驻，直到手动标为已读或删除</p>
              </div>
              <div class="prefs-range">
                <input
                  type="range"
                  min="0"
                  max="60"
                  step="5"
                  :value="settings.auto_read_duration_sec"
                  @input="updateSetting('auto_read_duration_sec', Number($event.target.value))"
                />
                <span>{{ settings.auto_read_duration_sec === 0 ? '常驻' : `${settings.auto_read_duration_sec} 秒` }}</span>
              </div>
            </div>

            <div class="prefs-row">
              <div>
                <strong>新消息提示音</strong>
                <p>使用 Web Audio 合成清脆双音提示，无需外部音频文件</p>
              </div>
              <label class="prefs-switch">
                <input
                  type="checkbox"
                  :checked="settings.sound_enabled"
                  @change="updateSetting('sound_enabled', $event.target.checked)"
                />
                <span></span>
              </label>
            </div>
          </div>

          <h2>全局快捷键与托盘</h2>
          <div class="prefs-group">
            <div class="prefs-row">
              <div>
                <strong>左键点击系统托盘图标</strong>
                <p>选择左键单击右下角托盘图标时的默认动作（右键始终弹出完整菜单）</p>
              </div>
              <select
                class="prefs-select"
                :value="settings.tray_left_click_action || 'settings'"
                @change="updateSetting('tray_left_click_action', $event.target.value)"
              >
                <option value="settings">打开 / 关闭偏好设置</option>
                <option value="drawer">展开 / 收起桌面看板</option>
              </select>
            </div>

            <div class="prefs-row">
              <div>
                <strong>启用全局快捷键</strong>
                <p>在任意软件界面按快捷键直接控制看板或解除鼠标穿透</p>
              </div>
              <label class="prefs-switch">
                <input
                  type="checkbox"
                  :checked="settings.hotkey_enabled"
                  @change="updateSetting('hotkey_enabled', $event.target.checked)"
                />
                <span></span>
              </label>
            </div>

            <div class="prefs-row" v-if="settings.hotkey_enabled">
              <div>
                <strong>呼出 / 收起看板热键</strong>
                <p>支持 Alt+G、Ctrl+Shift+Space、Ctrl+F9 等组合</p>
              </div>
              <input
                class="prefs-input short"
                type="text"
                :value="settings.hotkey_toggle_drawer"
                placeholder="Alt+G"
                @change="updateSetting('hotkey_toggle_drawer', $event.target.value.trim())"
              />
            </div>

            <div class="prefs-row" v-if="settings.hotkey_enabled">
              <div>
                <strong>切换鼠标穿透热键</strong>
                <p>支持 Alt+Shift+P 等组合，随时恢复交互控制</p>
              </div>
              <input
                class="prefs-input short"
                type="text"
                :value="settings.hotkey_toggle_passthrough"
                placeholder="Alt+Shift+P"
                @change="updateSetting('hotkey_toggle_passthrough', $event.target.value.trim())"
              />
            </div>
          </div>
        </div>

        <!-- TAB 5: 数据格式与指南 -->
        <div class="prefs-page" v-else-if="activeTab === 'code'">
          <div class="prefs-heading">
            <h1>数据格式与指南</h1>
            <p>选择语言并复制示例代码，通过 MQTT 消息中转接口向 GhostDisplay 实时推送消息。</p>
          </div>

          <h2>消息规范</h2>
          <div class="prefs-group">
            <div class="prefs-row">
              <div>
                <strong>JSON 消息结构</strong>
                <p>content 为必填；channel、source、title、type（news/agent/dev/system/custom 及自定义分类 ID）与 priority 为可选。</p>
              </div>
            </div>
            <div class="prefs-row">
              <div>
                <strong>幂等去重</strong>
                <p>重试推送时复用 Idempotency-Key，新消息使用新的 Key 避免重复入库。</p>
              </div>
            </div>
          </div>

          <h2>调用示例</h2>
          <p v-if="activeCodeTab !== 'ws_json'">复制后请将 YOUR_PUBLISH_TOKEN 替换为发布令牌。</p>
          <div class="prefs-code-tabs" aria-label="代码示例语言">
            <button
              v-for="item in codeTabs"
              :key="item.id"
              type="button"
              :class="{ selected: activeCodeTab === item.id }"
              @click="activeCodeTab = item.id"
            >
              {{ item.label }}
            </button>
          </div>
          <div class="prefs-code">
            <button type="button" @click="copyCode">{{ copySuccess ? '已复制' : '复制代码' }}</button>
            <pre>{{ currentCodeSnippet }}</pre>
          </div>
        </div>

        <!-- TAB 6: 系统与外部接入 -->
        <div class="prefs-page" v-else-if="activeTab === 'api'">
          <div class="prefs-heading">
            <h1>系统与外部接入</h1>
            <p>管理系统自启、监控采样间隔以及自定义 WebSocket / HTTP 轮询通道。</p>
          </div>

          <h2>系统行为</h2>
          <div class="prefs-group">
            <div class="prefs-row">
              <div>
                <strong>Windows 开机自启</strong>
                <p>登录 Windows 时自动启动 GhostDisplay</p>
              </div>
              <label class="prefs-switch">
                <input
                  type="checkbox"
                  :checked="settings.launch_on_startup"
                  @change="updateSetting('launch_on_startup', $event.target.checked)"
                />
                <span></span>
              </label>
            </div>
            <div class="prefs-row">
              <div>
                <strong>隐藏任务栏图标</strong>
                <p>隐藏底部任务栏占位，保留系统托盘快捷控制</p>
              </div>
              <label class="prefs-switch">
                <input
                  type="checkbox"
                  :checked="settings.skip_taskbar"
                  @change="updateSetting('skip_taskbar', $event.target.checked)"
                />
                <span></span>
              </label>
            </div>
            <div class="prefs-row">
              <strong>系统监控刷新间隔</strong>
              <select
                class="prefs-select"
                :value="settings.refresh_interval_ms"
                @change="updateSetting('refresh_interval_ms', Number($event.target.value))"
              >
                <option :value="1000">1.0 秒</option>
                <option :value="2000">2.0 秒</option>
                <option :value="3000">3.0 秒</option>
                <option :value="5000">5.0 秒</option>
              </select>
            </div>
          </div>

          <h2>自定义外部通道（可选）</h2>
          <div class="prefs-group">
            <div class="prefs-row">
              <strong>自定义 WebSocket 地址</strong>
              <input
                class="prefs-input wide"
                v-model.trim="settings.ws_endpoint"
                placeholder="ws://127.0.0.1:8765/events"
              />
            </div>
            <div class="prefs-row">
              <strong>启动时自动连接 WebSocket</strong>
              <label class="prefs-switch">
                <input
                  type="checkbox"
                  :checked="settings.ws_auto_connect"
                  @change="updateSetting('ws_auto_connect', $event.target.checked)"
                />
                <span></span>
              </label>
            </div>
            <div class="prefs-row">
              <strong>HTTP API 轮询地址</strong>
              <input
                class="prefs-input wide"
                v-model.trim="settings.http_endpoint"
                placeholder="http://127.0.0.1:8080/api/messages"
              />
            </div>
          </div>
        </div>
      </section>

      <footer class="prefs-bottom">
        <button type="button" @click="resetDefaults">恢复默认</button>
        <div>
          <span class="prefs-save-status" :class="{ failed: settingsSave.state === 'error' }" role="status" :title="saveStatus">{{ saveStatus }}</span>
          <button type="button" @click="triggerDemoMessage">发送模拟消息</button>
          <button type="button" class="primary" @click="saveAndNotify">应用设置</button>
        </div>
      </footer>
    </main>
  </div>
</template>

<style scoped>
.prefs {
  --prefs-accent: color-mix(in srgb, var(--accent) 76%, #fff);
  color-scheme: dark;
  display: flex;
  width: 100vw;
  height: 100vh;
  overflow: hidden;
  color: #ededf0;
  background: #0e1320;
  font: 13px/1.45 'Segoe UI', 'Microsoft YaHei UI', sans-serif;
  user-select: none;
}

.prefs-sidebar {
  width: 207px;
  flex: none;
  display: flex;
  flex-direction: column;
  background: radial-gradient(ellipse 100% 40% at 30% 0%, #24304a, transparent), #141a28;
  border-right: 1px solid #ffffff10;
  box-shadow: inset -1px 0 #0004;
  padding: 0 12px 15px;
}

.prefs-brand {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 23px 6px 26px; cursor: grab;
}

.prefs-brand strong {
  display: block;
  font-size: 13px;
  font-weight: 600;
  color: #fff;
}

.prefs-brand small {
  display: block;
  color: #9baac4;
  font-size: 11px;
  margin-top: 2px;
}

.prefs-logo {
  width: 34px;
  height: 34px;
  border-radius: 10px;
  object-fit: contain;
  background: none;
  box-shadow: none;
  flex: none;
}

.prefs-nav-label {
  padding: 0 9px 8px;
  color: #9baac4;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.06em;
}

.prefs-nav {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.prefs-nav button {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 40px;
  padding: 4px 8px;
  text-align: left;
  border: 0;
  border-radius: 7px;
  color: #c7c7ca;
  background: transparent;
  font-size: 12.5px;
  cursor: pointer;
  transition: background 0.14s ease, color 0.14s ease;
}

.prefs-nav button:hover {
  background: #ffffff0d;
}

.prefs-nav button.selected {
  background: var(--accent-soft);
  color: var(--prefs-accent);
  box-shadow: inset 0 1px #ffffff0c;
}

.prefs-nav-icon {
  width: 22px;
  height: 22px;
  display: grid;
  place-items: center;
  border-radius: 5px;
  background: transparent;
  color: #a6b4cc;
  flex: none;
}

.prefs-nav button.selected .prefs-nav-icon {
  background: transparent;
  color: var(--prefs-accent);
}

.prefs-indicator {
  margin-left: auto;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #777;
}

.prefs-indicator.online {
  background: #68cf88;
}

.prefs-side-footer {
  margin-top: auto;
  padding: 14px 8px 0;
  border-top: 1px solid #ffffff10;
  color: #9baac4;
  display: flex;
  flex-direction: column;
  gap: 9px;
  font-size: 10px;
}

.prefs-footer-title {
  color: #929297;
  font-size: 10px;
  font-weight: 600;
}

.prefs-footer-status {
  display: flex;
  align-items: center;
  gap: 7px;
  color: #b0b0b4;
  font-size: 11px;
}

.prefs-footer-status i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #77777c;
  flex: none;
}

.prefs-footer-status i.online {
  background: #71d894;
}

.prefs-footer-status b {
  margin-left: auto;
  font-weight: 400;
  color: #9baac4;
}

.prefs-main {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  background: #0e1320;
}

.prefs-toolbar {
  height: 48px;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 20px;
  color: #ededed;
  background: #0e1320;
  border-bottom: 1px solid #ffffff0a;
  font-weight: 600;
  cursor: grab;
}

.prefs-toolbar:active {
  cursor: grabbing;
}

.prefs-crumb {
  color: #9baac4;
  font-weight: 400;
}

.prefs-window-actions {
  display: flex;
  gap: 4px;
}

.prefs-window-actions button {
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: #999;
  display: grid;
  place-items: center;
  cursor: pointer;
}

.prefs-window-actions button:hover {
  background: #ffffff12;
  color: #fff;
}

.prefs-window-actions button:last-child:hover {
  background: #c74646;
  color: #fff;
}

.prefs-minimize-icon {
  width: 11px;
  height: 1px;
  background: currentColor;
}

.prefs-close-icon {
  width: 11px;
  height: 11px;
  position: relative;
}

.prefs-close-icon::before,
.prefs-close-icon::after {
  content: '';
  position: absolute;
  top: 5px;
  left: 0;
  width: 11px;
  height: 1px;
  background: currentColor;
  transform: rotate(45deg);
}

.prefs-close-icon::after {
  transform: rotate(-45deg);
}

.prefs-scroll {
  overflow: auto;
  flex: 1;
  min-height: 0;
  padding: 25px 28px 20px;
}

.prefs-scroll::-webkit-scrollbar {
  width: 8px;
}

.prefs-scroll::-webkit-scrollbar-thumb {
  border: 2px solid #0e1320;
  background: #505054;
  border-radius: 999px;
}

.prefs-page {
  max-width: 760px;
  margin: 0 auto;
}

.prefs-heading {
  margin-bottom: 24px;
}

.prefs-heading h1 {
  font-size: 20px;
  font-weight: 600;
  letter-spacing: -0.025em;
  color: #f7f7f7;
  margin: 0;
}

.prefs-heading p {
  font-size: 12px;
  color: #9baac4;
  line-height: 1.6;
  margin: 5px 0 0;
}

.prefs-page h2 {
  font-size: 12px;
  font-weight: 600;
  color: #dedee0;
  margin: 22px 0 10px;
}

.prefs-group {
  background: #181f2f;
  border: 1px solid #ffffff0b;
  border-radius: 11px;
  padding: 0 14px;
  box-shadow: 0 1px 0 #ffffff05 inset;
}

.prefs-row {
  min-height: 50px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 18px;
  padding: 11px 0;
}

.prefs-row + .prefs-row {
  border-top: 1px solid #ffffff10;
}

.prefs-row > div:first-child {
  min-width: 0;
}

.prefs-row strong {
  font-weight: 500;
  color: #ebebed;
  font-size: 12.5px;
}

.prefs-row p {
  font-size: 12px;
  color: #9baac4;
  line-height: 1.45;
  margin: 3px 0 0;
  max-width: 350px;
  overflow-wrap: anywhere;
}

.prefs-input,
.prefs-select {
  flex: none;
  width: 210px;
  max-width: 48%;
  height: 30px;
  border: 1px solid #ffffff20;
  border-radius: 6px;
  background: #232c40;
  color: #f0f0f2;
  padding: 0 9px;
  font-size: 12px;
  outline: none;
  user-select: text;
  transition: border-color 0.15s, box-shadow 0.15s, background 0.15s;
}

.prefs-input.wide {
  width: 270px;
}

.prefs-input.short {
  width: 72px;
  padding: 2px 4px;
  cursor: pointer;
}

.prefs-select {
  cursor: pointer;
  padding-right: 24px;
}

.prefs-input:hover,
.prefs-select:hover {
  background: #2d2d30;
  border-color: #5b5b60;
}

.prefs-input:focus,
.prefs-select:focus {
  border-color: #4da3ff;
  box-shadow: 0 0 0 2px #4da3ff30;
}

.prefs-input::placeholder {
  color: #777;
}

.prefs-select option {
  background: #232c40;
}

.prefs-switch {
  position: relative;
  display: inline-flex;
  flex: none;
  cursor: pointer;
}

.prefs-switch input {
  position: absolute;
  opacity: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  cursor: pointer;
}

.prefs-switch span {
  width: 36px;
  height: 21px;
  background: #505054;
  border-radius: 20px;
  transition: background 0.15s;
}

.prefs-switch span:after {
  content: '';
  position: absolute;
  left: 3px;
  top: 3px;
  width: 15px;
  height: 15px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 3px #0006;
  transition: transform 0.15s;
}

.prefs-switch input:checked + span {
  background: var(--prefs-accent);
}

.prefs-switch input:checked + span:after {
  transform: translateX(15px);
}

.prefs-range {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: none;
}

.prefs-range input {
  width: 120px;
  accent-color: var(--prefs-accent);
  cursor: pointer;
}

.prefs-range span {
  min-width: 48px;
  text-align: right;
  color: #bdbdc2;
  font-size: 11px;
}

.prefs-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: #a6a6aa;
  white-space: nowrap;
}

.prefs-status::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.prefs-status.online {
  color: #79d99b;
}

.prefs-status.error {
  color: #ff9999;
}

.prefs-inline-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.prefs-feed-info {
  flex: 1;
  min-width: 0;
}

.prefs-feed-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.prefs-feed-badge {
  font-size: 10.5px;
  padding: 1px 7px;
  border-radius: 999px;
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.prefs-feed-badge.ok {
  background: #4cd2801f;
  color: #7ee3a2;
}

.prefs-feed-badge.err {
  background: #f17b7b1f;
  color: #ff9494;
}

.prefs-feed-badge.syncing {
  background: #4da3ff24;
  color: #82bfff;
}

.prefs-feed-edit {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.prefs-feed-edit .prefs-input {
  width: 100%;
}

.prefs-input.cat-name-input {
  width: 108px;
}

.prefs-input.cat-id-input {
  width: 92px;
}

.prefs-del-btn {
  border: 1px solid #414144;
  background: #232c40;
  color: #ff9494;
  border-radius: 6px;
  padding: 4px 9px;
  font-size: 11px;
  cursor: pointer;
}

.prefs-del-btn:hover {
  background: #48282b;
}

.prefs-actions,
.prefs-bottom,
.prefs-bottom > div {
  display: flex;
  align-items: center;
  gap: 8px;
}

.prefs-actions {
  justify-content: flex-end;
  flex-wrap: wrap;
  margin-top: 15px;
}

.prefs-actions button,
.prefs-bottom button,
.prefs-code button,
.prefs-inline-actions button {
  min-height: 30px;
  border: 1px solid #414144;
  background: #232c40;
  color: #e7e7e9;
  border-radius: 6px;
  padding: 6px 11px;
  font-size: 11px;
  cursor: pointer;
  transition: background 0.15s, border-color 0.15s;
}

.prefs-actions button:hover,
.prefs-bottom button:hover,
.prefs-code button:hover,
.prefs-inline-actions button:hover {
  background: #3a3a3d;
}

.prefs-actions button.primary,
.prefs-bottom button.primary {
  background: var(--prefs-accent);
  border-color: var(--prefs-accent);
  color: #091223;
  font-weight: 600;
}

.prefs-actions button.primary:hover,
.prefs-bottom button.primary:hover {
  background: #4a9bf0;
  border-color: #4a9bf0;
}

.prefs button:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.prefs-feedback {
  color: #79d99b;
  font-size: 11.5px;
  margin-top: 10px;
  padding: 10px 12px;
  border-radius: 7px;
  background: #62c88312;
  border: 1px solid #62c88325;
  overflow-wrap: anywhere;
}

.prefs-feedback.error {
  color: #ff8f8f;
  background: #f17b7b12;
  border-color: #f17b7b30;
}

.prefs-code-tabs {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}

.prefs-code-tabs button {
  padding: 5px 9px;
  border: 0;
  border-radius: 6px;
  color: #aaa;
  background: transparent;
  font-size: 11px;
  cursor: pointer;
}

.prefs-code-tabs button.selected {
  background: #37373a;
  color: #fff;
}

.prefs-code {
  position: relative;
  overflow: auto;
  background: #181f2f;
  border: 1px solid #ffffff0b;
  border-radius: 10px;
  padding: 16px;
  color: #d6d6d8;
  font: 11.5px/1.6 Consolas, monospace;
  user-select: text;
}

.prefs-code button {
  position: sticky;
  float: right;
  top: 0;
}

.prefs-code pre {
  margin: 0;
  white-space: pre;
}

.prefs-bottom {
  width: 100%;
  margin: 0;
  padding: 12px 28px;
  flex: none;
  background: #121927;
  border-top: 1px solid #ffffff14;
  justify-content: space-between;
}

.prefs-save-status.failed { color: var(--status-danger); }
.prefs-save-status {
  max-width: 280px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: #9baac4;
  font-size: 11px;
  white-space: nowrap;
}
.mode-grid { display:grid; grid-template-columns:repeat(4, minmax(0,1fr)); gap:10px; }
.mode-grid button {
  min-width:0; overflow:hidden; border-radius:13px; padding:6px;
  background:#1b2130; color:#becbe2; border:1px solid #ffffff16; cursor:pointer;
}
.mode-grid button:hover, .theme-list button:hover { border-color:#ffffff50; }
.mode-grid button[aria-pressed=true], .theme-list button[aria-pressed=true] {
  border-color:var(--prefs-accent); background:var(--accent-soft); color:var(--prefs-accent);
}
.mode-grid button > span {
  position:relative; height:61px; background:#101623; border-radius:9px; display:flex;
  align-items:center; justify-content:center; gap:6px; overflow:hidden; padding:7px;
}
.mode-grid b {
  display:flex; justify-content:center; gap:4px; align-items:center;
  padding:9px 0 3px; font-size:12px; font-weight:600;
}
.preview-clock :deep(.daybreak) { width:200%; height:122px; position:absolute; transform:scale(.5); pointer-events:none; }
.preview-clock :deep(.panorama) { width:122%; left:-22%; }
.preview-clock :deep(.clock-copy) { padding-left:12px; }
.preview-clock :deep(.clock-copy span) { display:none; }
.mini-gauges i { width:24%; aspect-ratio:1; border-radius:50%; background:conic-gradient(#87b8ff var(--value),#ffffff18 0); mask:radial-gradient(closest-side,transparent 68%,#000 70%); }
.mini-gauges i + i { background:conic-gradient(#b7a3fc var(--value),#ffffff18 0); }
.mini-gauges i:last-child { background:conic-gradient(#75debd var(--value),#ffffff18 0); }
.mini-list { flex-direction:column; }
.mini-list i { width:85%; height:10px; background:linear-gradient(90deg,#829dd2 8%,transparent 8% 12%,#364259 12%); border-radius:3px; }
.theme-list,.swatches { display:flex; gap:8px; align-items:center; flex-wrap:wrap; justify-content:flex-end; }
.theme-list button, .swatches button {
  display:inline-flex; gap:6px; align-items:center; justify-content:center; background:#232a3b;
  border-radius:8px; border:1px solid #ffffff14; font-size:11px; padding:7px 9px; cursor:pointer;
}
.theme-list i { width:13px; height:13px; background:#0b0e19; border:1px solid #ffffff33; border-radius:50%; }
[data-swatch=midnight] i { background:#263d74; }
[data-swatch=slate] i { background:#626c7d; }
[data-swatch=frost] i { background:#edf2fa; }
.swatches button { padding:0; width:22px; height:22px; color:#0f1726; border-radius:50%; }
.swatches button[aria-pressed=true] { outline:1px solid #fff8; outline-offset:2px; }
kbd { font: 12px var(--font-mono); color:#c6d1e7; background:#252e42; padding:4px 8px; border-radius:6px; }
.prefs-switch:has(input:focus-visible) { outline:2px solid var(--prefs-accent); outline-offset:2px; border-radius:99px; }
.prefs-row:has(.theme-list) > strong { flex:none; }
.prefs-sidebar { overflow:auto; scrollbar-width:thin; }
.prefs-bottom > div { min-width:0; }
.prefs-bottom button { flex:none; white-space:nowrap; }
.prefs-bottom .prefs-save-status { min-width:0; }
.prefs-feed-edit .prefs-input { max-width:100%; }
@media (max-width:800px) {
  .prefs-sidebar { width:186px; }
  .prefs-scroll { padding:20px; }
  .prefs-bottom { padding-inline:16px; }
  .theme-list { gap:5px; }
  .theme-list button { padding:5px; }
}
@media (max-height:600px) {
  .prefs-nav button { min-height:32px; }
  .prefs-brand { padding-block:13px; }
  .prefs-side-footer { gap:5px; }
}
</style>
