<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { AlarmClock, ChevronDown, ListFilter, Plus, RefreshCw, Search, CheckCheck, Trash2, FlaskConical } from '@lucide/vue';
import { scheduledCount, scheduleReminder } from '../../stores/messages';
import { openUrl } from '@tauri-apps/plugin-opener';
import { useMessages } from '../../composables/useMessages';
import { useSettings } from '../../composables/useSettings';
import { isTauriRuntime } from '../../services/tauriBridge';
import { validImage, webLink } from '../../utils/messageData';
import { parseMessageContent } from '../../utils/messageFormat';
import IconSvg from '../common/IconSvg.vue';
import MessageItem from './MessageItem.vue';
import RichInlineRuns from './RichInlineRuns.vue';

const { settings } = useSettings();
const {
  messagesState,
  categories,
  filteredMessages,
  matchingMessages,
  undoRemove,
  selectedMessage,
  unreadCount,
  addMessage,
  triggerSimulatedMessage,
  markAsRead,
  markAllRead,
  markSourceRead,
  togglePinMessage,
  deleteMessage,
  clearReadMessages,
  clearSourceRead,
  syncRssFeeds,
  testSingleRssFeed,
  fetchCloudflareHistory,
} = useMessages();

const inboxTabs = [
  { id: 'all', label: '全部', title: '全部消息' },
  { id: 'unread', label: '未读', title: '只看未读' },
  { id: 'stars', label: '置顶', title: '只看置顶' },
  { id: 'later', label: '稍后', title: '稍后提醒' },
];
const activeTab = computed(() => messagesState.scheduledOnly ? 'later'
  : messagesState.pinnedOnly ? 'stars' : messagesState.unreadOnly ? 'unread' : 'all');
const dueMessage = computed(() => messagesState.dueId && messagesState.items.find(m => m.id === messagesState.dueId && !m.read));
const currentSource = computed(() => categories.value.find(t => t.id === messagesState.activeCategory) || categories.value[0]);
const delays = [
  { minutes: 5, label: '5 分钟后' }, { minutes: 15, label: '15 分钟后' },
  { minutes: 60, label: '1 小时后' }, { minutes: 180, label: '3 小时后' },
  { minutes: 1440, label: '明天此时' },
];

function selectTab(id) {
  messagesState.unreadOnly = id === 'unread';
  messagesState.pinnedOnly = id === 'stars';
  messagesState.scheduledOnly = id === 'later';
}

function changeReminder(id, minutes) {
  scheduleReminder(id, Number(minutes));
  selectTab(minutes ? 'later' : 'all');
}

const hasEnabledRss = computed(() =>
  (settings.rss_feeds || []).some((f) => f.enabled && f.url),
);

async function openExternalLink(candidate) {
  const url = webLink(candidate);
  if (!url) return;
  if (isTauriRuntime()) {
    await openUrl(url).catch(() => {});
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

const showComposer = ref(false);
const showSearch = ref(false);
const lightboxImage = ref(null);
const copiedKey = ref('');
let copyResetTimer = null;
const collapsedState = reactive({});

const pillMenu = reactive({
  open: false,
  x: 0,
  y: 0,
  tab: null,
});

function closePillMenu() {
  pillMenu.open = false;
  pillMenu.tab = null;
}

function openPillMenu(e, tab) {
  const maxX = Math.max(12, window.innerWidth - 156);
  const maxY = Math.max(12, window.innerHeight - 130);
  pillMenu.tab = tab;
  pillMenu.x = Math.min(maxX, Math.max(10, e.clientX));
  pillMenu.y = Math.min(maxY, Math.max(10, e.clientY));
  pillMenu.open = true;
}

function handlePillMarkRead() {
  if (pillMenu.tab) {
    markSourceRead(pillMenu.tab.id);
  }
  closePillMenu();
}

function handlePillClearRead() {
  if (pillMenu.tab) {
    clearSourceRead(pillMenu.tab.id);
  }
  closePillMenu();
}

async function handlePillSyncNow() {
  const tab = pillMenu.tab;
  closePillMenu();
  if (!tab) return;
  if (tab.kind === 'rss' && tab.feedConfig) {
    await testSingleRssFeed(tab.feedConfig).catch(() => {});
  } else if (tab.kind === 'mqtt' && tab.sourceConfig) {
    await fetchCloudflareHistory(15, tab.sourceConfig).catch(() => {});
  } else if (tab.kind === 'all') {
    await syncRssFeeds().catch(() => {});
  }
}

const detailBlocks = computed(() =>
  selectedMessage.value?.content ? parseMessageContent(selectedMessage.value.content) : [],
);

watch(
  () => selectedMessage.value?.id,
  () => {
    Object.keys(collapsedState).forEach((k) => delete collapsedState[k]);
    copiedKey.value = '';
  },
);

function isBlockCollapsed(block) {
  if (block.id in collapsedState) {
    return collapsedState[block.id];
  }
  return Boolean(block.defaultCollapsed);
}

function toggleBlockCollapse(block) {
  collapsedState[block.id] = !isBlockCollapsed(block);
}

async function copyText(text, key) {
  const value = String(text || '');
  if (!value) return;
  try {
    await navigator.clipboard.writeText(value);
    copiedKey.value = key;
    if (copyResetTimer) window.clearTimeout(copyResetTimer);
    copyResetTimer = window.setTimeout(() => {
      copiedKey.value = '';
    }, 1800);
  } catch {
    // Clipboard unavailable
  }
}

function onGlobalPointerDown() {
  if (pillMenu.open) closePillMenu();
}

const searchInput = ref(null);
const titleInput = ref(null);
const now = ref(Date.now());
let clockTimer;
const hasFilters = computed(() =>
  messagesState.scheduledOnly || messagesState.pinnedOnly || messagesState.unreadOnly || messagesState.activeCategory !== 'all' || Boolean(messagesState.searchQuery),
);

function resetFilters() {
  messagesState.activeCategory = 'all';
  selectTab('all');
  messagesState.searchQuery = '';
}

function toggleSearch(open = !showSearch.value) {
  showSearch.value = open;
  if (open) {
    messagesState.selectedId = null;
    showComposer.value = false;
    nextTick(() => searchInput.value?.focus());
  } else messagesState.searchQuery = '';
}

function toggleComposer() {
  showComposer.value = !showComposer.value;
  if (showComposer.value) {
    messagesState.selectedId = null;
    toggleSearch(false);
    nextTick(() => titleInput.value?.focus());
  }
}

function onGlobalKeyDown(e) {
  if (e.isComposing || e.defaultPrevented) return;
  if (e.key === 'Escape') {
    if (lightboxImage.value) lightboxImage.value = null;
    else if (pillMenu.open) closePillMenu();
    else if (showComposer.value) showComposer.value = false;
    else if (selectedMessage.value) messagesState.selectedId = null;
    else if (showSearch.value) toggleSearch(false);
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
    e.preventDefault();
    if (!showComposer.value) toggleComposer();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    toggleSearch(true);
  }
}

onMounted(() => {
  clockTimer = setInterval(() => { now.value = Date.now(); }, 30000);
  window.addEventListener('pointerdown', onGlobalPointerDown);
  window.addEventListener('keydown', onGlobalKeyDown);
});

onBeforeUnmount(() => {
  clearInterval(clockTimer);
  window.removeEventListener('pointerdown', onGlobalPointerDown);
  window.removeEventListener('keydown', onGlobalKeyDown);
  if (copyResetTimer) window.clearTimeout(copyResetTimer);
});

const draft = reactive({
  title: '',
  content: '',
  imageUrl: '',
  source: '个人提醒',
  delay: 0,
  category: 'custom',
  priority: 'normal',
});

const priorityLabels = {
  critical: '严重',
  high: '重要',
  normal: '普通',
  low: '低',
};

const transportBadge = computed(() => {
  const cfStatus = messagesState.cloudflareStatus?.status;
  if (messagesState.saveError) return { text: '保存失败', cls: 'warn' };
  if (cfStatus === 'connected') return { text: 'MQTT 在线', cls: 'online' };
  if (cfStatus === 'connecting') return { text: 'MQTT 连接中', cls: 'local' };
  if (cfStatus === 'error') return { text: 'MQTT 异常', cls: 'warn' };

  const { wsState, httpState } = messagesState.transportStatus;
  if (wsState === 'connected') return { text: 'WS 在线', cls: 'online' };
  if (httpState === 'active') return { text: 'HTTP 轮询', cls: 'online' };
  if (wsState === 'error' || httpState === 'error') return { text: '通道异常', cls: 'warn' };
  return { text: '本地', cls: 'local' };
});

function handleSelect(msg) {
  showComposer.value = false;
  if (msg.id === messagesState.dueId) {
    messagesState.dueId = null;
    resetFilters();
  }
  messagesState.selectedId = msg.id;
  if (!msg.read) {
    markAsRead(msg.id, true);
  }
}

function handleCreateCustom() {
  if (!draft.title.trim() && !draft.content.trim() && !draft.imageUrl.trim()) return;
  const imgUrl = draft.imageUrl.trim();
  if (imgUrl && !validImage(imgUrl)) return;
  resetFilters();
  addMessage({
    title: draft.title.trim() || '图文桌面提醒',
    content: draft.content.trim(),
    image: imgUrl || undefined,
    source: draft.source.trim() || '自定义',
    category: draft.category,
    priority: draft.priority,
    pinned: draft.priority === 'critical',
  }, draft.delay);
  if (draft.delay) selectTab('later');
  draft.delay = 0;
  draft.priority = 'normal';
  draft.title = '';
  draft.content = '';
  draft.imageUrl = '';
  showComposer.value = false;
}

function formatFullTime(ts) {
  try {
    return new Date(ts).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '';
  }
}
</script>

<template>
  <div class="message-panel" :class="{ composing: showComposer, reading: selectedMessage }">
    <div v-if="!selectedMessage && !showComposer" class="panel-header">
      <div class="header-left">
        <span class="section-label">收件箱</span>
        <span v-if="unreadCount" class="unread-badge tabular-nums">{{ unreadCount }} 未读</span>
      </div>
      <div class="header-actions">
        <button v-if="hasEnabledRss" type="button" class="mini-btn icon-only"
          :title="messagesState.rssStatus.error || '同步 RSS 订阅'" :disabled="messagesState.rssStatus.state === 'syncing'"
          @click="syncRssFeeds"><RefreshCw :size="15" /></button>
        <button type="button" class="mini-btn icon-only" :class="{ active: showSearch }"
          title="搜索消息 (Ctrl+F)" aria-label="搜索消息" @click="toggleSearch()"><Search :size="16" /></button>
        <button type="button" class="mini-btn create-btn" title="新建本地消息" @click="toggleComposer">
          <Plus :size="15" />新建
        </button>
      </div>
    </div>

    <!-- Lightweight keyword search -->
    <transition name="fade-slide">
      <div v-if="!selectedMessage && (showSearch || messagesState.searchQuery)" class="search-row">
        <IconSvg name="search" :size="11" class="search-icon" />
        <input
          ref="searchInput"
          aria-label="搜索消息"
          v-model="messagesState.searchQuery"
          class="search-input"
          type="text"
          placeholder="搜索标题、来源或内容..."
          maxlength="60"
        />
        <button
          v-if="messagesState.searchQuery"
          type="button"
          class="search-clear"
          title="清空搜索"
          @click="messagesState.searchQuery = ''"
        >
          <IconSvg name="close" :size="10" />
        </button>
      </div>
    </transition>

    <div v-if="!selectedMessage && !showComposer" class="inbox-tabs">
      <button v-for="tab in inboxTabs" :key="tab.id" :title="tab.title" type="button"
              :aria-pressed="activeTab === tab.id" @click="selectTab(tab.id)">
        {{ tab.label }}<span v-if="tab.id === 'later' && scheduledCount">{{ scheduledCount }}</span>
      </button>
      <label class="source-choice" title="按来源筛选，右键打开来源菜单"
             @contextmenu.prevent="openPillMenu($event, currentSource)">
        <ListFilter :size="14" />
        <span>{{ currentSource.id === 'all' ? '来源' : currentSource.label }}</span>
        <ChevronDown :size="12" />
        <select v-model="messagesState.activeCategory" aria-label="消息来源">
          <option v-for="cat in categories" :key="cat.id" :value="cat.id">
            {{ cat.id === 'all' ? '全部来源' : cat.label }}{{ cat.unreadCount ? ' (' + cat.unreadCount + ')' : '' }}
          </option>
        </select>
      </label>
    </div>

    <!-- Right-click context menu for source pills -->
    <div
      v-if="pillMenu.open && pillMenu.tab"
      class="pill-context-menu"
      :style="{ left: `${pillMenu.x}px`, top: `${pillMenu.y}px` }"
      @pointerdown.stop
    >
      <div class="pill-menu-title">{{ pillMenu.tab.label }}</div>
      <button
        type="button"
        class="pill-menu-item"
        :disabled="!pillMenu.tab.unreadCount"
        @click="handlePillMarkRead"
      >
        标此源为已读
      </button>
      <button type="button" class="pill-menu-item" @click="handlePillClearRead">
        清理此源已读
      </button>
      <button
        v-if="pillMenu.tab.kind === 'rss' || pillMenu.tab.kind === 'mqtt' || (pillMenu.tab.kind === 'all' && hasEnabledRss)"
        type="button"
        class="pill-menu-item accent"
        @click="handlePillSyncNow"
      >
        {{ pillMenu.tab.kind === 'mqtt' ? '拉取近期历史' : '立即同步此源' }}
      </button>
    </div>

    <!-- Quick inline message composer -->
    <transition name="fade-slide">
      <form v-if="showComposer" class="composer-box" @submit.prevent="handleCreateCustom">
        <strong class="composer-label">新建提醒</strong>
        <input
          ref="titleInput"
          v-model="draft.title"
          class="composer-input"
          type="text"
          placeholder="消息标题..."
          maxlength="80"
        />
        <textarea
          v-model="draft.content"
          class="composer-textarea"
          rows="2"
          placeholder="输入内容（可选，支持 Markdown）"
          maxlength="4000"
        />
        <input
          v-model="draft.imageUrl"
          class="composer-input"
          type="text"
          placeholder="图片链接 URL（可选，支持 http/https 或 base64）"
          maxlength="2000000"
        />
        <span v-if="draft.imageUrl.trim() && !validImage(draft.imageUrl.trim())" class="field-error" role="alert">请使用有效的图片网址或 Base64 图片</span>
        <label class="reminder-row">
          <AlarmClock :size="16" />提醒时间
          <select v-model="draft.delay" class="reminder-select" aria-label="提醒时间">
            <option :value="0">立即</option>
            <option v-for="d in delays" :key="d.minutes" :value="d.minutes">{{ d.label }}</option>
          </select>
        </label>
        <div class="composer-row">
          <select v-model="draft.priority" class="composer-select" aria-label="优先级">
            <option value="low">低优先级</option>
            <option value="normal">普通</option>
            <option value="high">重要</option>
            <option value="critical">严重</option>
          </select>
          <button type="button" class="footer-link" @click="toggleComposer">取消</button>
          <button type="submit" class="composer-submit" :disabled="!(draft.title.trim() || draft.content.trim() || draft.imageUrl.trim()) || (!!draft.imageUrl.trim() && !validImage(draft.imageUrl.trim()))">{{ draft.delay ? '定时提醒' : '发布' }}</button>
        </div>
      </form>
    </transition>

    <button v-if="dueMessage && !showComposer" class="due-banner" @click="handleSelect(dueMessage)">
      <AlarmClock :size="15" /><span role="status">到时间了 · {{ dueMessage.title }}</span>查看
    </button>

    <!-- Message list or detail view -->
    <div class="list-viewport ghost-scroll">
      <transition name="fade-slide" mode="out-in">
        <div v-if="selectedMessage" key="detail" class="detail-view">
          <div class="detail-nav">
            <button type="button" class="back-btn" @click="messagesState.selectedId = null">
              <IconSvg name="back" :size="12" />
              <span>返回列表</span>
            </button>
            <span class="detail-priority" :class="`p-${selectedMessage.priority}`">
              {{ priorityLabels[selectedMessage.priority] || '普通' }}
            </span>
          </div>

          <h3 class="detail-title">{{ selectedMessage.title }}</h3>
          <div class="detail-meta">
            <span>{{ selectedMessage.source }}</span>
            <span>·</span>
            <span class="tabular-nums">{{ formatFullTime(selectedMessage.timestamp) }}</span>
          </div>

          <div v-if="detailBlocks.length || !selectedMessage.images?.length" class="detail-content">
            <template v-if="detailBlocks.length">
              <template v-for="block in detailBlocks" :key="block.id">
                <div
                  v-if="block.type === 'heading'"
                  class="rich-heading"
                  :class="`h-${block.level}`"
                >
                  <RichInlineRuns
                    :runs="block.runs"
                    @open-link="openExternalLink"
                    @copy-inline="(txt, rIdx) => copyText(txt, `${block.id}_${rIdx}`)"
                  />
                </div>

                <blockquote v-else-if="block.type === 'quote'" class="rich-quote">
                  <RichInlineRuns
                    :runs="block.runs"
                    @open-link="openExternalLink"
                    @copy-inline="(txt, rIdx) => copyText(txt, `${block.id}_${rIdx}`)"
                  />
                </blockquote>

                <component
                  :is="block.ordered ? 'ol' : 'ul'"
                  v-else-if="block.type === 'list'"
                  class="rich-list"
                >
                  <li v-for="(itemRuns, itemIdx) in block.items" :key="itemIdx">
                    <RichInlineRuns
                      :runs="itemRuns"
                      @open-link="openExternalLink"
                      @copy-inline="(txt, rIdx) => copyText(txt, `${block.id}_${itemIdx}_${rIdx}`)"
                    />
                  </li>
                </component>

                <div v-else-if="block.type === 'code'" class="rich-code-card">
                  <div class="rich-code-head">
                    <span class="rich-code-lang">
                      {{ block.isJson ? block.summary : block.lang.toUpperCase() }}
                    </span>
                    <div class="rich-code-actions">
                      <button
                        v-if="block.isJson || block.lineCount > 8"
                        type="button"
                        class="rich-code-btn"
                        @click="toggleBlockCollapse(block)"
                      >
                        {{ isBlockCollapsed(block) ? `展开 (${block.lineCount}行)` : '折叠' }}
                      </button>
                      <button
                        type="button"
                        class="rich-code-btn"
                        @click="copyText(block.text, block.id)"
                      >
                        {{ copiedKey === block.id ? '已复制' : '复制' }}
                      </button>
                    </div>
                  </div>
                  <pre v-if="!isBlockCollapsed(block)" class="rich-code-body ghost-scroll"><code>{{ block.text }}</code></pre>
                  <button
                    v-else
                    type="button"
                    class="rich-json-collapsed"
                    @click="toggleBlockCollapse(block)"
                  >
                    点击展开查看完整内容 ({{ block.lineCount }} 行)
                  </button>
                </div>

                <p v-else class="rich-paragraph">
                  <RichInlineRuns
                    :runs="block.runs"
                    @open-link="openExternalLink"
                    @copy-inline="(txt, rIdx) => copyText(txt, `${block.id}_${rIdx}`)"
                  />
                </p>
              </template>
            </template>
            <span v-else class="rich-empty">（无附加正文内容）</span>
          </div>

          <div v-if="selectedMessage.images?.length" class="detail-gallery">
            <button
              v-for="imgUrl in selectedMessage.images"
              :key="imgUrl"
              type="button"
              class="detail-image-btn"
              title="点击放大查看图片"
              @click="lightboxImage = imgUrl"
            >
              <img :src="imgUrl" alt="" referrerpolicy="no-referrer" />
            </button>
          </div>

          <div class="reminder-row">
            <AlarmClock :size="16" />
            <template v-if="selectedMessage.snoozed_until">
              {{ formatFullTime(selectedMessage.snoozed_until) }} 提醒
              <button class="mini-btn" @click="changeReminder(selectedMessage.id, 0)">移回收件箱</button>
            </template>
            <template v-else>
              稍后再提醒我
              <select class="reminder-select" aria-label="稍后再提醒我" @change="changeReminder(selectedMessage.id, $event.target.value)">
                <option value="" disabled selected>选择时间</option>
                <option v-for="d in delays" :key="d.minutes" :value="d.minutes">{{ d.label }}</option>
              </select>
            </template>
          </div>

          <div class="detail-actions">
            <button
              v-if="webLink(selectedMessage.metadata?.link)"
              type="button"
              class="detail-btn primary"
              @click="openExternalLink(selectedMessage.metadata.link)"
            >
              打开原文
            </button>
            <button
              v-if="selectedMessage.content"
              type="button"
              class="detail-btn"
              @click="copyText(selectedMessage.content, 'full_msg')"
            >
              {{ copiedKey === 'full_msg' ? '已复制' : '复制正文' }}
            </button>
            <button
              type="button"
              class="detail-btn"
              @click="togglePinMessage(selectedMessage.id)"
            >
              {{ selectedMessage.pinned ? '取消置顶' : '置顶消息' }}
            </button>
            <button
              type="button"
              class="detail-btn"
              v-if="!selectedMessage.snoozed_until"
              @click="markAsRead(selectedMessage.id, !selectedMessage.read)"
            >
              {{ selectedMessage.read ? '标为未读' : '标为已读' }}
            </button>
            <button
              type="button"
              class="detail-btn danger"
              @click="deleteMessage(selectedMessage.id)"
            >
              删除
            </button>
          </div>
        </div>

        <div v-else key="list" class="list-stack">
          <transition-group name="msg-list" tag="div" class="msg-group">
            <MessageItem
              v-for="item in filteredMessages"
              :key="item.id"
              :message="item"
              :now="now"
              @select="handleSelect"
              @toggle-read="markAsRead"
              @toggle-pin="togglePinMessage"
              @remind="changeReminder"
              @delete="deleteMessage"
            />
          </transition-group>

          <button v-if="filteredMessages.length < matchingMessages.length" type="button" class="footer-link load-more" @click="messagesState.page++">
            加载更多 · 还有 {{ matchingMessages.length - filteredMessages.length }} 条
          </button>
          <div v-if="filteredMessages.length === 0" class="empty-state">
            <p class="empty-title">{{ hasFilters ? messagesState.scheduledOnly ? '没有待提醒的消息' : '没有匹配的消息' : '暂无消息' }}</p>
            <button v-if="hasFilters" type="button" class="mini-btn" @click="resetFilters">清除筛选</button>
            <button v-else type="button" class="mini-btn" @click="toggleComposer">新建提醒</button>
          </div>
        </div>
      </transition>
    </div>

    <!-- Subtle footer controls -->
    <div v-if="!selectedMessage && !showComposer" class="panel-footer">
      <template v-if="messagesState.removed.length">
        <span role="status">已移除 {{ messagesState.removed.length }} 条消息</span>
        <button type="button" class="mini-btn active" @click="undoRemove">撤销</button>
      </template>
      <template v-else>
        <span class="transport-chip" :class="transportBadge.cls" :title="messagesState.saveError || messagesState.cloudflareStatus.error || messagesState.transportStatus.wsError || messagesState.transportStatus.httpError || transportBadge.text">
          {{ transportBadge.text }} · {{ matchingMessages.length }} 条
        </span>
        <button type="button" class="footer-link" title="发送一条模拟消息" @click="triggerSimulatedMessage"><FlaskConical :size="14" /></button>
        <button type="button" class="footer-link" :disabled="!unreadCount" @click="markAllRead"><CheckCheck :size="14" />全部已读</button>
        <button type="button" class="footer-link" title="保留已置顶的消息" :disabled="!messagesState.items.some(m => m.read && !m.snoozed_until && !m.pinned)" @click="clearReadMessages"><Trash2 :size="13" />清理已读</button>
      </template>
    </div>

    <!-- Image Lightbox -->
    <transition name="fade-slide">
      <div v-if="lightboxImage" class="image-lightbox" @click="lightboxImage = null">
        <img :src="lightboxImage" alt="" referrerpolicy="no-referrer" @click.stop />
        <div class="lightbox-bar" @click.stop>
          <button
            v-if="lightboxImage.startsWith('http')"
            type="button"
            class="detail-btn primary"
            @click="openExternalLink(lightboxImage)"
          >
            浏览器打开原图
          </button>
          <button type="button" class="detail-btn" @click="lightboxImage = null">关闭</button>
        </div>
      </div>
    </transition>
  </div>
</template>

<style scoped>
.message-panel {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 10px 14px 10px;
  gap: 8px;
}

.panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.header-left {
  overflow: hidden;
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.section-label {
  font-size: 17px;
  font-weight: 650;
  color: var(--text-primary);
}

.unread-badge {
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: var(--radius-pill);
  background: var(--accent-soft);
  color: var(--accent);
}

.transport-chip {
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 10px;
  padding: 1px 6px;
  border-radius: var(--radius-pill);
  color: var(--text-muted);
  background: rgba(255, 255, 255, 0.05);
}

.transport-chip.online {
  color: var(--status-success);
  background: var(--status-success-soft);
}

.transport-chip.warn {
  color: var(--status-warning);
  background: var(--status-warning-soft);
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.mini-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 29px;
  border: none;
  border-radius: 7px;
  padding: 0 8px;
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
  background: rgba(var(--glass-surface-rgb), 0.45);
  color: var(--text-secondary);
  cursor: pointer;
  transition: background-color 150ms ease, color 150ms ease;
}

.mini-btn.icon-only {
  width: 29px;
  padding: 0;
}

.mini-btn:hover,
.mini-btn.active {
  background: var(--accent-soft);
  color: var(--accent);
}

.due-banner {
  border: 1px solid var(--accent-soft); border-radius: 10px; padding: 9px;
  display: flex; gap: 7px; align-items: center; background: var(--accent-soft);
  color: var(--accent); font-size: 12px; cursor: pointer;
}
.due-banner span { flex:1; text-align:left; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.inbox-tabs {
  flex: none;
  display: flex;
  align-items: center;
  gap: 18px;
  border-bottom: 1px solid var(--border-subtle);
}
.inbox-tabs button, .source-choice {
  background: transparent;
  border: 0;
  position: relative;
  display: flex;
  align-items: center;
  gap: 4px;
  color: var(--text-secondary);
  cursor: pointer;
  font-size: 12px;
  white-space: nowrap;
  padding: 4px 0 9px;
}
.inbox-tabs button[aria-pressed="true"] { color: var(--accent); font-weight: 600; }
.inbox-tabs button[aria-pressed="true"]::after {
  content: ""; position: absolute; inset: auto 0 -1px; height: 2px; background: var(--accent);
  box-shadow: 0 0 9px var(--accent-soft); border-radius: 4px;
}
.inbox-tabs button:hover, .source-choice:hover { color: var(--text-primary); }
.source-choice { margin-left: auto; min-width: 0; }
.source-choice select { cursor: pointer; position:absolute; inset: 0; opacity: 0; width: 100%; }
.source-choice:focus-within { outline: 1px solid var(--accent); }
.source-choice span { overflow: hidden; text-overflow: ellipsis; }
.source-choice svg { flex-shrink: 0; }
.source-choice option, .composer-select option, .reminder-select option { color: var(--text-primary); background: rgb(var(--glass-surface-rgb)); }
.reminder-row { display: flex; align-items: center; gap: 8px; padding: 10px; border-radius: 10px; background: var(--accent-soft); color: var(--accent); font-size: 12px; }
.reminder-row select, .reminder-row button { margin-left: auto; }
.reminder-select { color: var(--text-primary); background: rgb(var(--glass-elevated-rgb)); padding: 5px; border: 1px solid var(--border-subtle); border-radius: 8px; font-size: 12px; cursor: pointer; }
.detail-view .detail-title { font-size: 18px; line-height: 1.5; overflow-wrap: anywhere; }
.detail-view { user-select: text; }
.mini-btn.create-btn { gap: 4px; color: var(--on-accent, #0b1426); background: var(--accent); font-weight: 600; padding: 0 11px; }
.mini-btn.create-btn:hover { filter: brightness(1.12); }
@media (max-width: 395px) {
  .inbox-tabs { gap: 14px; }
}
.pill-context-menu {
  position: fixed;
  z-index: 80;
  min-width: 138px;
  padding: 5px;
  border-radius: 10px;
  background: rgba(var(--glass-elevated-rgb), 0.98);
  border: 1px solid var(--border-highlight);
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.5);
  backdrop-filter: blur(16px);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.pill-menu-title {
  padding: 4px 8px 5px;
  font-size: 10px;
  font-weight: 600;
  color: var(--text-muted);
  border-bottom: 1px solid var(--border-hairline);
  margin-bottom: 2px;
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pill-menu-item {
  border: none;
  border-radius: 7px;
  padding: 6px 8px;
  font-size: 11px;
  text-align: left;
  background: transparent;
  color: var(--text-primary);
  cursor: pointer;
}

.pill-menu-item:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.08);
}

.pill-menu-item.accent {
  color: var(--accent);
}

.pill-menu-item:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.composer-box {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 9px;
  border-radius: 12px;
  background: rgba(var(--glass-elevated-rgb), 0.56);
  border: 1px solid var(--border-hairline);
}

.search-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border-radius: 9px;
  background: rgba(var(--glass-surface-rgb), 0.45);
  border: 1px solid var(--border-hairline);
}

.search-icon {
  color: var(--text-muted);
  flex-shrink: 0;
}

.search-input {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  padding: 2px 0;
  font-size: 11.5px;
  color: var(--text-primary);
  outline: none;
}

.search-input::placeholder {
  color: var(--text-muted);
}

.search-clear {
  border: none;
  background: transparent;
  color: var(--text-muted);
  padding: 2px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
}

.search-clear:hover {
  color: var(--text-primary);
}

.composer-label { font-size: 16px; margin: 5px; color: var(--text-secondary); }
.composer-input,
.composer-textarea,
.composer-select {
  width: 100%;
  border: 1px solid var(--border-hairline);
  border-radius: 8px;
  background: rgba(var(--glass-rgb), 0.55);
  padding: 6px 8px;
  font-size: 13px;
  color: var(--text-primary);
  outline: none;
  resize: none;
}

.composer-input:focus,
.composer-textarea:focus {
  border-color: var(--accent);
}

.composer-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.composer-select {
  flex: 1;
  padding: 4px 6px;
  font-size: 11px;
}

.composer-submit {
  min-height: 32px;
  border: none;
  border-radius: 8px;
  padding: 5px 12px;
  font-size: 11px;
  font-weight: 600;
  background: var(--accent);
  color: var(--on-accent, #0b1426);
  cursor: pointer;
}

.list-viewport {
  flex: 1;
  min-height: 0;
  padding-right: 2px;
}

.list-stack,
.msg-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.empty-state {
  padding: 28px 12px;
  text-align: center;
}

.empty-title {
  margin: 0;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-secondary);
}

.empty-sub {
  margin: 4px 0 0;
  font-size: 11px;
  color: var(--text-muted);
}

.detail-view {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 4px 2px;
}

.detail-nav {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.back-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: none;
  background: transparent;
  padding: 2px 4px;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--accent);
  cursor: pointer;
}

.detail-priority {
  font-size: 10px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: var(--radius-pill);
  background: rgba(255, 255, 255, 0.06);
  color: var(--text-secondary);
}

.detail-priority.p-critical {
  color: var(--status-danger);
  background: var(--status-danger-soft);
}

.detail-priority.p-high {
  color: var(--status-warning);
  background: var(--status-warning-soft);
}

.detail-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--text-primary);
}

.detail-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--text-muted);
}

.detail-content {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 12px;
  background: rgba(var(--glass-surface-rgb), 0.45);
  border: 1px solid var(--border-hairline);
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--text-secondary);
  user-select: text;
}

.rich-heading {
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.4;
}

.rich-heading.h-1 {
  font-size: 13.5px;
}

.rich-heading.h-2 {
  font-size: 13px;
}

.rich-heading.h-3 {
  font-size: 12.5px;
}

.rich-paragraph {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
}

.rich-quote {
  margin: 0;
  padding: 4px 10px;
  border-left: 2px solid var(--accent);
  background: rgba(var(--glass-elevated-rgb), 0.35);
  border-radius: 0 7px 7px 0;
  color: var(--text-secondary);
  white-space: pre-wrap;
}

.rich-list {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.rich-code-card {
  border-radius: 9px;
  overflow: hidden;
  border: 1px solid var(--border-hairline);
  background: rgba(10, 13, 20, 0.72);
}

.rich-code-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 9px;
  background: rgba(255, 255, 255, 0.04);
  border-bottom: 1px solid var(--border-hairline);
}

.rich-code-lang {
  font-family: var(--font-mono);
  font-size: 10px;
  color: var(--text-muted);
}

.rich-code-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.rich-code-btn {
  border: 1px solid var(--border-hairline);
  border-radius: 5px;
  padding: 2px 7px;
  font-size: 10px;
  background: rgba(255, 255, 255, 0.05);
  color: var(--text-secondary);
  cursor: pointer;
}

.rich-code-btn:hover {
  border-color: var(--accent);
  color: var(--accent);
}

.rich-code-body {
  margin: 0;
  padding: 8px 10px;
  max-height: 220px;
  overflow: auto;
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.5;
  color: #cfe0f5;
  white-space: pre;
}

.rich-json-collapsed {
  width: 100%;
  border: none;
  background: transparent;
  padding: 8px 10px;
  text-align: left;
  font-size: 11px;
  color: var(--accent);
  cursor: pointer;
}

.rich-json-collapsed:hover {
  background: rgba(255, 255, 255, 0.03);
}

.rich-empty {
  color: var(--text-muted);
}

.detail-gallery {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.detail-image-btn {
  display: block;
  width: 100%;
  padding: 0;
  border: 1px solid var(--border-hairline);
  border-radius: 11px;
  overflow: hidden;
  background: rgba(0, 0, 0, 0.25);
  cursor: zoom-in;
}

.detail-image-btn img {
  display: block;
  width: 100%;
  max-height: 220px;
  object-fit: contain;
}

.image-lightbox {
  position: fixed;
  inset: 12px;
  z-index: 60;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 14px;
  border-radius: 14px;
  background: rgba(8, 10, 15, 0.9);
  backdrop-filter: blur(14px);
}

.image-lightbox img {
  max-width: 100%;
  max-height: calc(100% - 44px);
  border-radius: 10px;
  object-fit: contain;
}

.lightbox-bar {
  display: flex;
  gap: 8px;
}

.detail-actions {
  flex-wrap: wrap;
  display: flex;
  align-items: center;
  gap: 6px;
}

.detail-btn {
  flex: 1 0 auto;
  border: 1px solid var(--border-hairline);
  border-radius: 9px;
  padding: 6px 8px;
  font-size: 11px;
  background: rgba(var(--glass-surface-rgb), 0.5);
  color: var(--text-secondary);
  cursor: pointer;
  transition: background-color 150ms ease, color 150ms ease;
}

.detail-btn:hover {
  background: rgba(var(--glass-elevated-rgb), 0.72);
  color: var(--text-primary);
}

.detail-btn.primary {
  color: var(--accent);
  background: var(--accent-soft);
}

.detail-btn.danger:hover {
  background: var(--status-danger-soft);
  color: var(--status-danger);
}

.panel-header, .panel-footer { white-space: nowrap; flex-shrink: 0; }
.panel-footer > span { margin-right: auto; font-size: 11px; color: var(--text-secondary); }
.field-error { color: var(--status-danger); font-size: 11px; }
.load-more { color: var(--accent); margin: 4px auto; }
.search-row:focus-within { border-color: var(--accent); }
.composer-box { gap: 12px; min-height: 0; overflow-y: auto; }
.composer-box > * { flex-shrink: 0; }
.composing .list-viewport { display: none; }
.composing .composer-box { flex: 1; }
.composing .composer-textarea { flex: 1 0 48px; }
.composing .composer-row { flex-shrink: 0; }
.composing .header-actions > button:not(.icon-only) { display: none; }
button:disabled { opacity: .45; cursor: default; }
@media (max-width: 395px) {
  .message-panel { padding-inline: 10px; }
  .transport-chip { max-width: 91px; }
  .panel-footer { gap: 2px; }
}
.panel-footer {
  border-top: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 8px 0 0;
}

.footer-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: none;
  background: transparent;
  padding: 4px 6px;
  border-radius: 6px;
  font-size: 11px;
  color: var(--text-muted);
  cursor: pointer;
  transition: color 140ms ease, background-color 140ms ease;
}

.footer-link:hover {
  color: var(--text-secondary);
  background: rgba(255, 255, 255, 0.05);
}
</style>
