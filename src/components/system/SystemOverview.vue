<script setup>
import { computed, ref } from 'vue';
import { useSettings } from '../../composables/useSettings';
import { useSystemInfo } from '../../composables/useSystemInfo';
import { useMarketTickers } from '../../composables/useMarketTickers';
import StatusIndicator from '../common/StatusIndicator.vue';
import CpuWidget from './CpuWidget.vue';
import MemoryWidget from './MemoryWidget.vue';
import GpuWidget from './GpuWidget.vue';

const { settings } = useSettings();
const { system, memoryUsedGB, memoryTotalGB, gpuVramText, uptimeText, statusLabel } = useSystemInfo();
const {
  market,
  refreshMarketTickers,
  formatQuotePrice,
  formatCompactNumber,
  formatSignedPct,
  formatMarketTime,
} = useMarketTickers();
const showAgentsDetail = ref(false);

const isTickerMode = computed(() => settings.top_panel_mode !== 'system');

const gridColsClass = computed(() => {
  const n = market.quotes.length;
  if (n <= 1) return 'cols-1';
  if (n === 2) return 'cols-2';
  return 'cols-3';
});

function getPctValue(quote) {
  if (!quote || quote.error) return 0;
  return settings.okx_change_basis === 'utc8'
    ? Number(quote.change_utc8_pct) || 0
    : Number(quote.change_24h_pct) || 0;
}

function pctToneClass(quote) {
  if (!quote || quote.error) return 'flat';
  const v = getPctValue(quote);
  if (Math.abs(v) < 0.005) return 'flat';
  const redUp = settings.okx_color_scheme === 'red_up';
  if (v > 0) return redUp ? 'tone-red' : 'tone-green';
  return redUp ? 'tone-green' : 'tone-red';
}
</script>

<template>
  <div class="system-overview ghost-scroll">
    <template v-if="isTickerMode">
      <div v-if="market.quotes.length > 0" class="ticker-grid" :class="gridColsClass">
        <div
          v-for="quote in market.quotes"
          :key="quote.inst_id"
          class="ticker-card"
          :title="`${quote.inst_id}${quote.error ? ' · ' + quote.error : ''}`"
        >
          <div class="ticker-head">
            <span class="ticker-name">{{ quote.label || quote.inst_id }}</span>
            <span class="ticker-pct tabular-nums" :class="pctToneClass(quote)">
              {{ quote.error ? '异常' : formatSignedPct(getPctValue(quote)) }}
            </span>
          </div>

          <div class="ticker-price tabular-nums">
            {{ quote.error ? '--' : formatQuotePrice(quote.last) }}
          </div>

          <div v-if="quote.error" class="ticker-sub err">{{ quote.error }}</div>
          <template v-else>
            <div v-if="settings.okx_show_high_low" class="ticker-sub tabular-nums">
              高 {{ formatCompactNumber(quote.high_24h) }} · 低 {{ formatCompactNumber(quote.low_24h) }}
            </div>
            <div v-if="settings.okx_show_volume" class="ticker-sub tabular-nums">
              24h额 {{ formatCompactNumber(quote.vol_ccy_24h) }}
            </div>
            <div v-if="settings.okx_show_open" class="ticker-sub tabular-nums">
              {{ settings.okx_change_basis === 'utc8' ? '零点' : '24h开' }}
              {{ formatQuotePrice(settings.okx_change_basis === 'utc8' ? quote.sod_utc8 : quote.open_24h) }}
            </div>
          </template>
        </div>
      </div>
      <div v-else class="ticker-empty">
        {{ market.loading ? '正在获取行情…' : market.error || '暂无启用的行情标的，请在设置中添加或切换显示模式' }}
      </div>

      <div class="telemetry-bar">
        <div class="status-meta">
          <StatusIndicator
            :status="market.error ? 'danger' : market.loading ? 'warning' : 'healthy'"
            :pulse="!market.loading && !market.error"
          />
          <span class="market-source">OKX · {{ settings.okx_poll_interval_sec || 30 }}s</span>
          <span class="meta-sep">·</span>
          <span class="uptime tabular-nums" :class="{ err: Boolean(market.error) }">
            {{ market.error || formatMarketTime(market.fetchedAt) }}
          </span>
        </div>

        <button
          type="button"
          class="agent-pill"
          :disabled="market.loading"
          title="立即刷新 OKX 行情"
          @click="refreshMarketTickers()"
        >
          <span>{{ market.loading ? '刷新中' : '刷新' }}</span>
        </button>
      </div>
    </template>

    <template v-else>
      <div class="gauges-row" :class="{ 'has-gpu': system.gpu_supported }">
        <CpuWidget
          :usage="system.cpu_usage"
          :cores="system.cpu_cores"
          :brand="system.cpu_brand"
        />
        <MemoryWidget
          :usage="system.memory_usage"
          :used-gb="memoryUsedGB"
          :total-gb="memoryTotalGB"
        />
        <GpuWidget
          v-if="system.gpu_supported"
          :usage="system.gpu_usage ?? 0"
          :name="system.gpu_name || ''"
          :vram-text="gpuVramText"
        />
      </div>

      <div class="telemetry-bar">
        <button
          type="button"
          class="agent-pill"
          :class="{ active: system.active_agents > 0 }"
          @click="showAgentsDetail = !showAgentsDetail"
          title="点击查看检测到的本地 Agent 进程"
        >
          <StatusIndicator
            :status="system.active_agents > 0 ? 'healthy' : 'muted'"
            :pulse="system.active_agents > 0"
          />
          <span class="agent-count tabular-nums">
            {{ system.active_agents }} Agent{{ system.active_agents === 1 ? '' : 's' }}
          </span>
        </button>

        <div class="status-meta">
          <StatusIndicator :status="system.system_status" :label="statusLabel" />
          <span class="meta-sep">·</span>
          <span class="uptime tabular-nums">{{ uptimeText }}</span>
        </div>
      </div>

      <transition name="fade-slide">
        <div v-if="showAgentsDetail" class="agents-popover">
          <div v-if="system.detected_agents.length === 0" class="agents-empty">
            当前未检测到本地 AI / Agent 进程
          </div>
          <div v-else class="agents-list">
            <div
              v-for="agent in system.detected_agents.slice(0, 5)"
              :key="`${agent.pid}-${agent.name}`"
              class="agent-row"
            >
              <span class="agent-name">{{ agent.name }}</span>
              <span class="agent-stats tabular-nums">
                {{ agent.pid ? `PID ${agent.pid}` : '已注册' }} · {{ Math.round(agent.memory_mb) }} MB
              </span>
            </div>
          </div>
        </div>
      </transition>
    </template>
  </div>
</template>

<style scoped>
.system-overview {
  max-height: 36vh;
  flex-shrink: 0;
  position: relative;
  padding: 10px 14px 10px;
  border-bottom: 1px solid var(--border-hairline);
}

.gauges-row {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 8px;
  align-items: center;
}

.gauges-row.has-gpu {
  grid-template-columns: repeat(3, 1fr);
}

.ticker-grid {
  display: grid;
  gap: 7px;
}

.ticker-grid.cols-1 {
  grid-template-columns: 1fr;
}

.ticker-grid.cols-2 {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.ticker-grid.cols-3 {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.ticker-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 9px;
  border-radius: var(--radius-well);
  background: rgba(var(--glass-surface-rgb), 0.56);
  border: 1px solid var(--border-hairline);
  min-width: 0;
  transition: background-color 180ms ease, border-color 180ms ease;
}

.ticker-card:hover {
  background: rgba(var(--glass-elevated-rgb), 0.7);
  border-color: var(--border-subtle);
}

.ticker-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  min-width: 0;
}

.ticker-name {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ticker-pct {
  flex-shrink: 0;
  font-size: 10px;
  font-weight: 600;
  line-height: 1.2;
  padding: 1.5px 5px;
  border-radius: 5px;
}

.ticker-pct.tone-green {
  color: var(--status-success);
  background: var(--status-success-soft);
}

.ticker-pct.tone-red {
  color: var(--status-danger);
  background: var(--status-danger-soft);
}

.ticker-pct.flat {
  color: var(--text-muted);
  background: rgba(255, 255, 255, 0.06);
}

.ticker-price {
  font-size: 14px;
  font-weight: 650;
  line-height: 1.2;
  letter-spacing: -0.01em;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ticker-sub {
  font-size: 9.5px;
  line-height: 1.25;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ticker-sub.err,
.uptime.err {
  color: var(--status-danger);
}

.ticker-empty {
  padding: 14px 8px;
  text-align: center;
  font-size: 11px;
  color: var(--text-muted);
  border-radius: var(--radius-well);
  background: rgba(var(--glass-surface-rgb), 0.35);
}

.market-source {
  color: var(--text-secondary);
  font-weight: 500;
}

.telemetry-bar {
  margin-top: 8px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 8px;
  border-radius: 10px;
  background: rgba(var(--glass-surface-rgb), 0.34);
}

.agent-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 8px;
  border: none;
  border-radius: var(--radius-pill);
  background: rgba(var(--glass-elevated-rgb), 0.32);
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 180ms ease, color 180ms ease;
}

.agent-pill:hover {
  background: rgba(var(--glass-elevated-rgb), 0.62);
  color: var(--text-primary);
}

.agent-pill.active {
  color: var(--text-primary);
  background: var(--status-success-soft);
}

.status-meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--text-muted);
}

.meta-sep {
  opacity: 0.45;
}

.uptime {
  font-size: 11px;
  color: var(--text-muted);
}

.agents-popover {
  margin-top: 8px;
  padding: 8px 10px;
  border-radius: 10px;
  background: rgba(var(--glass-elevated-rgb), 0.55);
  border: 1px solid var(--border-hairline);
  font-size: 11px;
}

.agents-empty {
  color: var(--text-muted);
  text-align: center;
  padding: 4px 0;
}

.agents-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.agent-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.agent-name {
  color: var(--text-primary);
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.agent-stats {
  color: var(--text-muted);
  font-size: 10px;
  flex-shrink: 0;
}
</style>
