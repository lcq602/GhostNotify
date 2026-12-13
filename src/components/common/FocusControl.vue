<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { Bell, BellOff, Check } from '@lucide/vue';
import { settingsState, startFocus } from '../../stores/settings';

const open = ref(false);
const root = ref(null);
const now = ref(Date.now());
let timer;
function setMinutes(minutes) {
  now.value = Date.now();
  startFocus(minutes);
  open.value = false;
}
function closeOutside(event) {
  if (!root.value?.contains(event.target)) open.value = false;
}
onMounted(() => {
  window.addEventListener('pointerdown', closeOutside);
  timer = setInterval(() => {
    now.value = Date.now();
    if (settingsState.focus_until && settingsState.focus_until <= now.value) startFocus(0);
  }, 10000);
});
onBeforeUnmount(() => {
  window.removeEventListener('pointerdown', closeOutside);
  clearInterval(timer);
});
</script>
<template>
  <div ref="root" class="focus-control" @keydown.esc.stop="open = false">
    <button class="focus-button" :class="{ active: settingsState.focus_until > now }"
            title="免打扰" :aria-expanded="open" @click="open = !open">
      <BellOff v-if="settingsState.focus_until > now" :size="16" />
      <Bell v-else :size="16" />
    </button>
    <div v-if="open" class="focus-menu">
      <strong>免打扰</strong>
      <p>照常接收消息，暂停声音和自动展开。</p>
      <button v-if="settingsState.focus_until > now" @click="setMinutes(0)">
        结束免打扰 <Check :size="14" />
      </button>
      <button v-for="m in [15, 30, 60, 120]" :key="m" @click="setMinutes(m)">
        {{ m < 60 ? m + ' 分钟' : m / 60 + ' 小时' }}
      </button>
    </div>
  </div>
</template>
<style scoped>
.focus-control { position:relative; }
button { display:flex; align-items:center; justify-content:space-between; color:var(--text-secondary); background:transparent; border:0; border-radius:8px; cursor:pointer; }
.focus-button { width:29px; height:29px; justify-content:center; }
button:hover, .active { color:var(--accent); background:var(--accent-soft); }
.focus-menu { position:absolute; top:34px; right:-76px; width:224px; padding:14px 9px 9px; border:1px solid var(--border-highlight); background:rgb(var(--glass-elevated-rgb)); border-radius:14px; box-shadow:0 12px 36px #05081666; z-index:60; }
strong, p { padding:0 7px; }
p { font-size:11px; color:var(--text-secondary); margin:4px 0 10px; }
.focus-menu button { width:100%; padding:8px; font-size:12px; }
</style>
