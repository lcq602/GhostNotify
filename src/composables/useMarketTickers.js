import { watch } from 'vue';
import { settingsState } from '../stores/settings';
import {
  marketState,
  refreshMarketTickers,
  startMarketPolling,
  stopMarketPolling,
} from '../stores/market';

export function formatQuotePrice(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return '--';
  if (n >= 1000) {
    return n.toLocaleString('en-US', {
      minimumFractionDigits: 1,
      maximumFractionDigits: 2,
    });
  }
  if (n >= 10) {
    return n.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }
  if (n >= 1) {
    return n.toFixed(3);
  }
  return n.toPrecision(4);
}

export function formatCompactNumber(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return '--';
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return formatQuotePrice(n);
}

export function formatSignedPct(pct) {
  const n = Number(pct);
  if (!Number.isFinite(n)) return '0.00%';
  const sign = n > 0 ? '+' : '';
  return `${sign}${n.toFixed(2)}%`;
}

export function formatMarketTime(ts) {
  if (!ts) return '--:--:--';
  try {
    return new Date(ts).toLocaleTimeString('zh-CN', {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '--:--:--';
  }
}

export function useMarketTickers() {
  let stopWatch = null;
  let stopVisibleWatch = null;

  function startMarketMonitoring(visibleRef = null) {
    const shouldPoll = () =>
      settingsState.top_panel_mode === 'ticker' && (!visibleRef || Boolean(visibleRef.value));

    const sync = () => {
      if (shouldPoll()) {
        startMarketPolling(settingsState.okx_poll_interval_sec);
      } else {
        stopMarketPolling();
      }
    };

    sync();

    if (!stopWatch) {
      stopWatch = watch(
        () => [
          settingsState.top_panel_mode,
          settingsState.okx_poll_interval_sec,
          JSON.stringify(settingsState.okx_tickers || []),
        ],
        () => sync(),
      );
    }

    if (visibleRef && !stopVisibleWatch) {
      stopVisibleWatch = watch(visibleRef, () => sync());
    }
  }

  function stopMarketMonitoring() {
    stopMarketPolling();
    if (stopWatch) {
      stopWatch();
      stopWatch = null;
    }
    if (stopVisibleWatch) {
      stopVisibleWatch();
      stopVisibleWatch = null;
    }
  }

  return {
    market: marketState,
    refreshMarketTickers,
    startMarketMonitoring,
    stopMarketMonitoring,
    formatQuotePrice,
    formatCompactNumber,
    formatSignedPct,
    formatMarketTime,
  };
}
