<script setup>
import { computed, reactive } from 'vue';
import { useMessages } from '../../composables/useMessages';
import IconSvg from '../common/IconSvg.vue';

const { getMessageSourceLabel } = useMessages();

const props = defineProps({
  message: {
    type: Object,
    required: true,
  },
});

const brokenImages = reactive({});
const visibleImages = computed(() =>
  Array.isArray(props.message.images)
    ? props.message.images.filter((url) => url && !brokenImages[url])
    : [],
);

const emit = defineEmits(['select', 'toggle-read', 'toggle-pin', 'delete']);

const sourceLabel = computed(() => getMessageSourceLabel(props.message));

const showExtraSource = computed(() => {
  const src = String(props.message.source || '').trim();
  return Boolean(src && src !== sourceLabel.value);
});

const sourceChipStyle = computed(() => {
  const meta = props.message.metadata || {};
  const s = String(props.message.source || '').toLowerCase();
  if (meta.mqtt_id || s.includes('mqtt') || s.includes('cloudflare') || s.includes('relay')) {
    return { color: '#7ad4a6', borderColor: 'rgba(98, 201, 150, 0.28)' };
  }
  if (meta.feed_id || meta.feed_url || String(props.message.id || '').startsWith('rss_') || s.includes('rss')) {
    return { color: 'var(--accent)', borderColor: 'var(--accent-soft)' };
  }
  return { color: '#b4a5f7', borderColor: 'rgba(180, 165, 247, 0.28)' };
});

const relativeTime = computed(() => {
  const diffSec = Math.max(0, Math.floor((Date.now() - props.message.timestamp) / 1000));
  if (diffSec < 45) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`;
  return `${Math.floor(diffSec / 86400)}d`;
});
</script>

<template>
  <article
    class="message-item"
    :class="[
      `priority-${message.priority}`,
      { 'is-unread': !message.read, 'is-pinned': message.pinned },
    ]"
    @click="emit('select', message)"
  >
    <span class="priority-accent" aria-hidden="true" />

    <div class="message-body">
      <div class="message-top">
        <div class="message-badges">
          <span v-if="!message.read" class="unread-dot" title="未读" />
          <span class="cat-chip" :style="sourceChipStyle">{{ sourceLabel }}</span>
          <span v-if="showExtraSource" class="source-name">{{ message.source }}</span>
          <span v-if="message.pinned" class="pin-mark" title="已置顶">置顶</span>
        </div>
        <span class="time-text tabular-nums">{{ relativeTime }}</span>
      </div>

      <h4 class="message-title">{{ message.title }}</h4>
      <p v-if="message.content" class="message-preview">{{ message.content }}</p>

      <div v-if="visibleImages.length === 1" class="media-single">
        <img
          :src="visibleImages[0]"
          alt=""
          loading="lazy"
          referrerpolicy="no-referrer"
          @error="brokenImages[visibleImages[0]] = true"
        />
      </div>
      <div v-else-if="visibleImages.length > 1" class="media-grid">
        <div
          v-for="(imgUrl, idx) in visibleImages.slice(0, 3)"
          :key="imgUrl"
          class="media-thumb"
        >
          <img
            :src="imgUrl"
            alt=""
            loading="lazy"
            referrerpolicy="no-referrer"
            @error="brokenImages[imgUrl] = true"
          />
          <span v-if="idx === 2 && visibleImages.length > 3" class="media-more">
            +{{ visibleImages.length - 3 }}
          </span>
        </div>
      </div>

      <div
        v-if="!message.read && message.durationSec > 0"
        class="countdown-track"
        aria-hidden="true"
      >
        <div
          class="countdown-fill"
          :style="{ animationDuration: `${message.durationSec}s` }"
        />
      </div>
    </div>

    <div class="hover-actions" @click.stop>
      <button
        type="button"
        class="action-btn"
        :title="message.pinned ? '取消置顶' : '置顶消息'"
        @click="emit('toggle-pin', message.id)"
      >
        <IconSvg name="star" :size="11" :filled="message.pinned" />
      </button>
      <button
        type="button"
        class="action-btn"
        :title="message.read ? '标为未读' : '标为已读'"
        @click="emit('toggle-read', message.id, !message.read)"
      >
        <IconSvg :name="message.read ? 'circle' : 'check'" :size="11" />
      </button>
      <button
        type="button"
        class="action-btn danger"
        title="删除消息"
        @click="emit('delete', message.id)"
      >
        <IconSvg name="close" :size="11" />
      </button>
    </div>
  </article>
</template>

<style scoped>
.message-item {
  position: relative;
  display: flex;
  align-items: stretch;
  gap: 10px;
  padding: 9px 10px 9px 12px;
  border-radius: 12px;
  background: rgba(var(--glass-surface-rgb), 0.34);
  border: 1px solid transparent;
  cursor: pointer;
  transition:
    background-color 180ms ease,
    border-color 180ms ease,
    transform 200ms var(--ease-spring);
}

.message-item:hover {
  background: rgba(var(--glass-elevated-rgb), 0.52);
  border-color: var(--border-hairline);
  transform: translateY(-1px);
}

.message-item.is-unread {
  background: rgba(var(--glass-elevated-rgb), 0.44);
}

.priority-accent {
  position: absolute;
  left: 4px;
  top: 9px;
  bottom: 9px;
  width: 2px;
  border-radius: 99px;
  background: var(--text-muted);
  opacity: 0.45;
}

.priority-critical .priority-accent {
  background: var(--status-danger);
  opacity: 0.95;
}

.priority-high .priority-accent {
  background: var(--status-warning);
  opacity: 0.85;
}

.priority-normal .priority-accent {
  background: var(--accent);
  opacity: 0.6;
}

.priority-low .priority-accent {
  background: var(--text-muted);
  opacity: 0.3;
}

.message-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.message-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.message-badges {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.unread-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent);
  box-shadow: 0 0 6px var(--accent);
  flex-shrink: 0;
}

.cat-chip {
  font-size: 10px;
  font-weight: 500;
  padding: 1px 6px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid transparent;
  color: var(--text-secondary);
  flex-shrink: 0;
}

[data-theme='frost'] .cat-chip {
  background: rgba(18, 24, 38, 0.06);
}

.source-name {
  font-size: 10.5px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pin-mark {
  font-size: 9.5px;
  color: var(--status-warning);
  opacity: 0.9;
  flex-shrink: 0;
}

.time-text {
  font-size: 10px;
  color: var(--text-muted);
  flex-shrink: 0;
}

.message-title {
  margin: 0;
  font-size: var(--msg-font-size, 13px);
  font-weight: 600;
  line-height: 1.4;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.message-item:not(.is-unread) .message-title {
  font-weight: 500;
  color: var(--text-secondary);
}

.message-preview {
  margin: 0;
  font-size: calc(var(--msg-font-size, 13px) - 1.5px);
  line-height: 1.45;
  color: var(--text-muted);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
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
  bottom: 7px;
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

.message-item:hover .hover-actions {
  opacity: 1;
  pointer-events: auto;
}

.action-btn {
  width: 20px;
  height: 20px;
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
