<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { BellOff } from '@lucide/vue';
import { settingsState, startFocus } from '../../stores/settings';

defineProps({ preview: Boolean });
const now = ref(new Date());
const time = computed(() => now.value.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }));
const date = computed(() => now.value.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' }));
const night = computed(() => now.value.getHours() >= 18 || now.value.getHours() < 6);
const minutes = computed(() => Math.ceil((settingsState.focus_until - now.value.getTime()) / 60000));
let timer;
onMounted(() => {
  function tick() {
    now.value = new Date();
    timer = setTimeout(tick, 60000 - Date.now() % 60000);
  }
  tick();
});
onBeforeUnmount(() => clearTimeout(timer));
</script>

<template>
  <section class="daybreak" :class="{ daylight: !night }">
    <svg class="panorama" viewBox="0 0 400 104" preserveAspectRatio="xMaxYMid slice" aria-hidden="true">
      <defs>
        <linearGradient id="sky" x1="0" y1="0" x2="0.2" y2="1">
          <stop stop-color="var(--zenith)"/><stop offset=".62" stop-color="var(--haze)"/><stop offset="1" stop-color="var(--horizon)"/>
        </linearGradient>
        <linearGradient id="sea" x1="0" y1="0" x2="0.1" y2="1">
          <stop stop-color="var(--glint)"/><stop offset="1" stop-color="var(--near)"/>
        </linearGradient>
        <linearGradient id="shade">
          <stop stop-color="#101c39"/><stop offset=".24" stop-color="#101c39" stop-opacity=".87"/>
          <stop offset=".64" stop-color="#152345" stop-opacity="0"/>
        </linearGradient>
        <radialGradient id="halo"><stop stop-color="#fff0c2" stop-opacity=".6"/><stop offset="1" stop-color="#ffe9cc" stop-opacity="0"/></radialGradient>
        <path id="pine" d="M0 0 -2.3 7 -1 6 -4 11 -2 10 -5 15 -1 14 -1 17 1 17 1 14 5 15 2 10 4 11 1 6 2.3 7Z"/>
        <g id="trees">
          <use href="#pine" transform="translate(0 4) scale(.75)"/><use href="#pine" x="5"/>
          <use href="#pine" transform="translate(11 7) scale(.6)"/><use href="#pine" x="15" y="2"/>
        </g>
      </defs>
      <path fill="url(#sky)" d="M0 0H400V104H0Z"/>
      <g v-if="night" fill="white">
        <circle v-for="i in 43" :key="i" :cx="(i*139)%395" :cy="(i*i*173)%56" :r="i%3 ? .5 : .9" :opacity=".48+(i%5)/10"/>
        <path d="M215 11l.75 2.2 2.25.8-2.25.7L215 17l-.75-2.3L212 14l2.25-.8ZM362 23l1 3 3 1-3 1-1 3-1-3-3-1 3-1Z"/>
      </g>
      <circle cx="292" cy="37" r="49" fill="url(#halo)"/>
      <circle cx="292" cy="37" r="14" fill="#fff5d8"/>
      <g stroke="#ffe8d2" stroke-linecap="round" fill="none" opacity=".52">
        <path d="M236 36h35m-21-4h12m37 11h41m-35 3h19M166 42h36m-27-3h9"/>
      </g>
      <path fill="var(--far)" d="M0 66L146 44 182 50 210 35 220 44 226 43 258 58 269 54 280 59 305 55 321 44 331 47 355 33 372 42 400 29V84H0Z"/>
      <path fill="#fff3e3" opacity=".4" d="M190 46l20-11 10 9-10-5-3 4-2-1ZM342 41l13-8 13 7-12-3-5 4 1-3Z"/>
      <path fill="var(--ridge)" d="M0 55L178 43 201 53 213 52 243 65 269 71 305 62 343 54 384 37 400 43V80H0Z"/>
      <path fill="url(#sea)" d="M0 71H400V104H0Z"/>
      <path stroke="#fff1c8" opacity=".62" stroke-linecap="round" d="M276 72h27m-20 2h19m-12 3h5m-12 3h14m-5 3h9m-17 4h11m-5 6h4"/>
      <path stroke="#dfedff" opacity=".4" d="M224 76h20m23 4h10m24 4h23m-70 4h22m28 5h35m-96 4h30m8 3h21"/>
      <g fill="var(--near)">
        <path d="M0 28L166 50 190 62 235 77 262 80 188 82 0 89ZM400 42L374 54 362 62 337 71 309 76 400 79Z"/>
        <use href="#trees" transform="translate(186 47) scale(.9)"/><use href="#trees" transform="translate(202 58) scale(.64)"/>
        <use href="#trees" transform="translate(213 64) scale(.5)"/><use href="#trees" transform="translate(223 69) scale(.35)"/>
        <use href="#trees" transform="translate(331 66) scale(.35)"/><use href="#trees" transform="translate(340 59) scale(.64)"/>
        <use href="#trees" transform="translate(351 49) scale(.9)"/><use href="#trees" transform="translate(370 32) scale(1.5)"/>
      </g>
      <g fill="#101e39">
        <path d="M0 47L161 64 199 80 220 90 235 94 259 99 265 104H0ZM400 65L374 79 357 90 344 94 319 104H400Z"/>
        <use href="#trees" transform="translate(152 19) scale(3.2)"/><use href="#trees" transform="translate(173 49) scale(2.25)"/>
        <use href="#trees" transform="translate(194 67) scale(1.3)"/><use href="#trees" transform="translate(213 79) scale(.85)"/>
        <use href="#trees" transform="translate(341 80) scale(.8)"/><use href="#trees" transform="translate(358 64) scale(1.4)"/>
        <use href="#trees" transform="translate(375 30) scale(2.7)"/>
      </g>
      <path fill="url(#shade)" d="M0 0H400V104H0Z"/>
    </svg>
    <div class="clock-copy">
      <time class="tabular-nums">{{ time }}</time>
      <button v-if="!preview && minutes > 0" title="结束免打扰" @click="startFocus(0)"><BellOff :size="12"/>免打扰 · {{ minutes }} 分钟</button>
      <span v-else>{{ date }}</span>
    </div>
  </section>
</template>

<style scoped>
.daybreak {
  --zenith:#203467; --haze:#8169bb; --horizon:#ffc7ae;
  --glint:#dfb3ed; --far:#817bbd; --ridge:#4c5398; --near:#263a72;
  position:relative; isolation:isolate; border-radius:15px; overflow:hidden;
  min-height:80px; height:clamp(84px,15vh,118px); flex-shrink:0;
  display:flex; align-items:center; background:#233361; color:#fff;
  box-shadow:inset 0 0 0 1px #ffffff16;
}
.daylight {
  --zenith:#3967a5; --haze:#74c3d4; --horizon:#ffdfb3; --glint:#a8e1dc;
  --far:#6197ab; --ridge:#326990; --near:#1c496b;
}
.panorama { position:absolute; inset:0; width:100%; height:100%; z-index:-1; }
.clock-copy { display:grid; gap:6px; padding-left:19px; text-shadow:0 1px 4px #131d3680; }
time { font:600 36px/1 var(--font-display); letter-spacing:-1.4px; }
span, button { font-size:12px; color:#e4ecff; letter-spacing:.04em; }
button { border:0; display:flex; align-items:center; gap:5px; padding:0; background:transparent; cursor:pointer; }
</style>
