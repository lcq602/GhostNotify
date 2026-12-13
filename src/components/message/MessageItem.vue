<script setup>
import { computed, reactive } from 'vue';
import { AlarmClock, BellRing, BookOpen, Bot, Check, Circle, Clock3, Code2, NotebookPen,
  PanelRightClose, Radio, Rss, Search, Star, Trash2 } from '@lucide/vue';
import { settingsState } from '../../stores/settings';
import { getMessageSourceLabel } from '../../stores/messages';

const props = defineProps({ message: { type: Object, required: true }, now: { type: Number, required: true } });
const emit = defineEmits(['select', 'toggle-read', 'toggle-pin', 'delete', 'remind']);
const brokenImages = reactive(new Set());
const visibleImages = computed(() => settingsState.compact_list ? [] : props.message.images.filter(url => !brokenImages.has(url)));
const sourceLabel = computed(() => getMessageSourceLabel(props.message));
const tips = [BookOpen, Radio, Search, PanelRightClose];
const icon = computed(() => {
  const msg = props.message;
  if (msg.snoozed_until) return Clock3;
  if (msg.id.startsWith('msg_seed_')) return tips[Number(msg.id.slice(-1)) - 1] || BookOpen;
  if (msg.metadata?.feed_id) return Rss;
  if (msg.metadata?.mqtt_id) return Radio;
  return ({ agent: Bot, dev: Code2, news: Rss, system: BellRing })[msg.category] || NotebookPen;
});
const relativeTime = computed(() => {
  const msg = props.message;
  if (msg.snoozed_until) return new Date(msg.snoozed_until).toLocaleString('zh-CN', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  });
  const sec = Math.max(0, Math.floor((props.now - msg.timestamp) / 1000));
  if (sec < 60) return '刚刚';
  if (sec < 3600) return Math.floor(sec / 60) + ' 分钟前';
  if (sec < 86400) return Math.floor(sec / 3600) + ' 小时前';
  return Math.floor(sec / 86400) + ' 天前';
});
</script>

<template>
  <article class="message-item" tabindex="0" :aria-label="message.title"
    :class="{ unread: !message.read, compact: settingsState.compact_list }"
    @click="emit('select', message)" @keydown.enter.self.prevent="emit('select', message)"
    @keydown.space.self.prevent="emit('select', message)">
    <div class="avatar" :class="{ urgent: message.priority === 'critical' }">
      <component :is="icon" :size="17" :stroke-width="1.85" />
      <span v-if="!message.read" class="unread-dot" />
    </div>
    <div class="message-body">
      <div class="message-top">
        <span class="cat-chip">{{ sourceLabel }}</span>
        <span v-if="message.source !== sourceLabel" class="source-name">· {{ message.source }}</span>
        <Star v-if="message.pinned" class="pin-mark" :size="12" fill="currentColor" aria-label="已置顶" />
        <span v-if="message.priority === 'critical'" class="urgent">紧急</span>
        <span v-else-if="message.priority === 'high'" class="pin-mark">重要</span>
        <time class="tabular-nums" :class="{ due: message.snoozed_until }">{{ relativeTime }}</time>
      </div>
      <h4 class="message-title">{{ message.title }}</h4>
      <p v-if="message.content && !settingsState.compact_list" class="message-preview">{{ message.content }}</p>
      <div v-if="visibleImages.length" :class="visibleImages.length === 1 ? 'media-single' : 'media-grid'">
        <div v-for="(url, i) in visibleImages.slice(0, 3)" :key="url" :class="{ 'media-thumb': visibleImages.length > 1 }">
          <img :src="url" alt="" loading="lazy" referrerpolicy="no-referrer" @error="brokenImages.add(url)" />
          <span v-if="i === 2 && visibleImages.length > 3" class="media-more">+{{ visibleImages.length - 3 }}</span>
        </div>
      </div>
      <div v-if="!message.read && message.durationSec > 0" class="countdown-track" aria-hidden="true">
        <div class="countdown-fill" :style="{ animationDuration: message.durationSec + 's' }" />
      </div>
    </div>
    <div class="hover-actions" @click.stop>
      <button class="action-btn" :title="message.snoozed_until ? '移回收件箱' : '15 分钟后提醒'"
              @click="emit('remind', message.id, message.snoozed_until ? 0 : 15)"><AlarmClock :size="14" /></button>
      <button class="action-btn" :title="message.pinned ? '取消置顶' : '置顶消息'" @click="emit('toggle-pin', message.id)">
        <Star :size="14" :fill="message.pinned ? 'currentColor' : 'none'" />
      </button>
      <button v-if="!message.snoozed_until" class="action-btn" :title="message.read ? '标为未读' : '标为已读'"
              @click="emit('toggle-read', message.id, !message.read)">
        <Circle v-if="message.read" :size="14" /><Check v-else :size="14" />
      </button>
      <button class="action-btn danger" title="删除消息" @click="emit('delete', message.id)"><Trash2 :size="13" /></button>
    </div>
  </article>
</template>

<style scoped>
.message-item {
  position:relative; display:flex; align-items:flex-start; gap:11px; padding:12px;
  border-radius:13px; background:rgba(var(--glass-surface-rgb),.54);
  border:1px solid var(--border-hairline); cursor:pointer;
  transition: background-color .18s ease, border-color .18s ease;
}
.message-item.compact { padding-block:7px; }
.unread { background:rgba(var(--glass-elevated-rgb),.72); }
.message-item:hover, .message-item:focus-within { border-color:var(--border-highlight); background:rgb(var(--glass-elevated-rgb)); }
.avatar {
  position:relative; flex:0 0 32px; height:32px; display:grid; place-items:center;
  background:color-mix(in srgb, currentColor 13%, transparent); color:var(--accent); border-radius:10px;
}
.lucide-radio, .lucide-bot { color:var(--source-local); }
.lucide-search, .lucide-code { color:var(--status-success); }
.lucide-rss, .lucide-panel-right-close, .pin-mark { color:var(--status-warning); }
.avatar:has(.lucide-radio,.lucide-bot) { color:var(--source-local); }
.avatar:has(.lucide-search,.lucide-code) { color:var(--status-success); }
.avatar:has(.lucide-rss,.lucide-panel-right-close) { color:var(--status-warning); }
.urgent { color:var(--status-danger); }
.unread-dot {
  position:absolute; top:-2px; right:-2px; width:8px; height:8px; border-radius:50%;
  background:var(--accent); box-shadow:0 0 0 2px rgb(var(--glass-elevated-rgb));
}
.message-body { flex:1; min-width:0; display:grid; gap:3px; grid-template-columns:minmax(0,1fr); }
.message-top { display:flex; align-items:center; gap:6px; font-size:11px; color:var(--text-secondary); white-space:nowrap; }
.cat-chip, .source-name, .message-title { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.source-name { color:var(--text-muted); }
time { margin-left:auto; color:var(--text-muted); font-size:10.5px; }
time.due { color:var(--accent); }
.message-title { margin:0; font-size:var(--msg-font-size,13px); font-weight:600; line-height:1.5; }
.message-item:not(.unread) .message-title { color:var(--text-secondary); font-weight:500; }
.message-preview {
  margin:0; font-size:calc(var(--msg-font-size,13px) - 1px); line-height:1.5;
  overflow-wrap:anywhere; color:var(--text-secondary); display:-webkit-box;
  -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden;
}

.media-single {
  margin-top: 5px;
  border-radius: 9px;
  overflow: hidden;
  border: 1px solid var(--border-hairline);
  background: rgba(0, 0, 0, 0.22);
}

.media-single img {
  display: block;
  width: 100%;
  max-height: 112px;
  object-fit: cover;
}

.media-grid {
  margin-top: 5px;
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 5px;
}

.media-thumb {
  position: relative;
  height: 62px;
  border-radius: 7px;
  overflow: hidden;
  border: 1px solid var(--border-hairline);
  background: rgba(0, 0, 0, 0.22);
}

.media-thumb img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.media-more {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
  font-size: 12px;
  font-weight: 600;
}

.countdown-track {
  margin-top: 4px;
  height: 2px;
  width: 100%;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.06);
  overflow: hidden;
}

.countdown-fill {
  height: 100%;
  width: 100%;
  background: var(--accent);
  transform-origin: left center;
  animation: ghost-countdown linear forwards;
}

@keyframes ghost-countdown {
  from {
    transform: scaleX(1);
  }
  to {
    transform: scaleX(0);
  }
}

.hover-actions {
  position: absolute;
  right: 8px;
  top: 5px;
  display: flex;
  align-items: center;
  gap: 3px;
  opacity: 0;
  pointer-events: none;
  padding: 2px 4px;
  border-radius: 8px;
  background: rgba(var(--glass-rgb), 0.88);
  backdrop-filter: blur(8px);
  border: 1px solid var(--border-hairline);
  transition: opacity 150ms ease;
}

.message-item:focus-within .hover-actions,
.message-item:hover .hover-actions {
  opacity: 1;
  pointer-events: auto;
}

.action-btn {
  width: 24px;
  height: 24px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background-color 140ms ease, color 140ms ease;
}

.action-btn:hover {
  background: rgba(255, 255, 255, 0.09);
  color: var(--text-primary);
}

.action-btn.danger:hover {
  color: var(--status-danger);
  background: var(--status-danger-soft);
}
</style>
