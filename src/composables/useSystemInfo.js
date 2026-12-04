import { computed, watch } from 'vue';
import { settingsState } from '../stores/settings';
import {
  refreshSystemMetrics,
  startSystemPolling,
  stopSystemPolling,
  systemState,
} from '../stores/system';

export function formatBytesToGB(bytes) {
  if (!bytes || bytes <= 0) return '0.0';
  return (bytes / (1024 * 1024 * 1024)).toFixed(1);
}

export function formatUptime(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const mins = Math.floor((total % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

export function useSystemInfo() {
  const memoryUsedGB = computed(() => formatBytesToGB(systemState.memory_used_bytes));
  const memoryTotalGB = computed(() => formatBytesToGB(systemState.memory_total_bytes));
  const gpuVramText = computed(() => {
    if (!systemState.gpu_vram_total_bytes) return '';
    return `${formatBytesToGB(systemState.gpu_vram_used_bytes || 0)} / ${formatBytesToGB(systemState.gpu_vram_total_bytes)} GB`;
  });
  const uptimeText = computed(() => formatUptime(systemState.uptime_seconds));

  const statusLabel = computed(() => {
    if (systemState.system_status === 'high') return '高负载';
    if (systemState.system_status === 'elevated') return '较忙碌';
    return '运行平稳';
  });

  let stopWatch = null;
  let stopVisibleWatch = null;

  function startMonitoring(visibleRef = null) {
    const syncPolling = () => {
      if (visibleRef && !visibleRef.value) {
        stopSystemPolling();
      } else {
        startSystemPolling(settingsState.refresh_interval_ms);
      }
    };

    syncPolling();
    if (!stopWatch) {
      stopWatch = watch(
        () => settingsState.refresh_interval_ms,
        () => syncPolling(),
      );
    }
    if (visibleRef && !stopVisibleWatch) {
      stopVisibleWatch = watch(visibleRef, (isVisible) => {
        if (isVisible) {
          startSystemPolling(settingsState.refresh_interval_ms);
        } else {
          stopSystemPolling();
        }
      });
    }
  }

  function stopMonitoring() {
    stopSystemPolling();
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
    system: systemState,
    memoryUsedGB,
    memoryTotalGB,
    gpuVramText,
    uptimeText,
    statusLabel,
    refreshSystemMetrics,
    startMonitoring,
    stopMonitoring,
  };
}
