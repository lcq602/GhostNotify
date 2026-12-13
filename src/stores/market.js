import { reactive } from 'vue';
import { isTauriRuntime, safeInvoke } from '../services/tauriBridge';
import { settingsState } from './settings';

export const marketState = reactive({
  quotes: [],
  fetchedAt: 0,
  loading: false,
  error: '',
});

let pollTimer = null;
let request = null;

async function fetchInBrowserFallback(symbols, signal) {
  const active = symbols.filter((s) => s && s.enabled && s.inst_id);
  const now = Date.now();
  const quotes = await Promise.all(
    active.map(async (item) => {
      const instId = String(item.inst_id).trim().toUpperCase();
      const label = String(item.label || '').trim() || instId.split('-')[0];
      try {
        const res = await fetch(
          `https://www.okx.com/api/v5/market/ticker?instId=${encodeURIComponent(instId)}`,
          { signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]) },
        );
        const json = await res.json();
        const d = json?.data?.[0];
        if (json?.code !== '0' || !d) {
          return {
            inst_id: instId,
            label,
            last: 0,
            open_24h: 0,
            high_24h: 0,
            low_24h: 0,
            vol_24h: 0,
            vol_ccy_24h: 0,
            sod_utc8: 0,
            change_24h_pct: 0,
            change_utc8_pct: 0,
            ts: 0,
            error: json?.msg || '无数据',
          };
        }
        const last = Number(d.last) || 0;
        const open24h = Number(d.open24h) || 0;
        const sodUtc8 = Number(d.sodUtc8) || 0;
        return {
          inst_id: d.instId || instId,
          label,
          last,
          open_24h: open24h,
          high_24h: Number(d.high24h) || 0,
          low_24h: Number(d.low24h) || 0,
          vol_24h: Number(d.vol24h) || 0,
          vol_ccy_24h: Number(d.volCcy24h) || 0,
          sod_utc8: sodUtc8,
          change_24h_pct: open24h > 0 ? ((last - open24h) / open24h) * 100 : 0,
          change_utc8_pct: sodUtc8 > 0 ? ((last - sodUtc8) / sodUtc8) * 100 : 0,
          ts: Number(d.ts) || now,
          error: null,
        };
      } catch (err) {
        return {
          inst_id: instId,
          label,
          last: 0,
          open_24h: 0,
          high_24h: 0,
          low_24h: 0,
          vol_24h: 0,
          vol_ccy_24h: 0,
          sod_utc8: 0,
          change_24h_pct: 0,
          change_utc8_pct: 0,
          ts: 0,
          error: String(err?.message || '预览模式网络受限'),
        };
      }
    }),
  );
  return { quotes, fetched_at: now, error: null };
}

export async function refreshMarketTickers(customSymbols = null) {
  if (request) return marketState;
  const sourceList = Array.isArray(customSymbols)
    ? customSymbols
    : settingsState.okx_tickers || [];
  const active = sourceList
    .filter((t) => t && t.enabled !== false && String(t.inst_id || '').trim())
    .map((t) => ({
      inst_id: String(t.inst_id).trim().toUpperCase(),
      label: String(t.label || '').trim(),
      enabled: true,
    }));

  if (active.length === 0) {
    marketState.quotes = [];
    marketState.fetchedAt = Date.now();
    marketState.error = '';
    marketState.loading = false;
    return marketState;
  }

  const controller = new AbortController();
  request = controller;
  marketState.loading = true;
  try {
    const snapshot = isTauriRuntime()
      ? await safeInvoke('fetch_okx_tickers', { symbols: active }, null)
      : await fetchInBrowserFallback(active, controller.signal);
    if (controller.signal.aborted) return marketState;

    if (snapshot && Array.isArray(snapshot.quotes)) {
      marketState.quotes = snapshot.quotes;
      marketState.fetchedAt = snapshot.fetched_at || Date.now();
      marketState.error = snapshot.error || '';
    }
  } catch (err) {
    if (controller.signal.aborted) return marketState;
    marketState.error = String(err?.message || err || 'OKX 行情获取失败');
  } finally {
    if (request === controller) {
      marketState.loading = false;
      request = null;
    }
  }
  return marketState;
}

export function startMarketPolling(intervalSec = 30) {
  stopMarketPolling();
  refreshMarketTickers();
  const safeMs = Math.max(10, Number(intervalSec) || 30) * 1000;
  pollTimer = window.setInterval(() => {
    refreshMarketTickers();
  }, safeMs);
}

export function stopMarketPolling() {
  request?.abort();
  request = null;
  marketState.loading = false;
  if (pollTimer) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}
