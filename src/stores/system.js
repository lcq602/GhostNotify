import { reactive } from 'vue';
import { safeInvoke } from '../services/tauriBridge';

export const systemState = reactive({
  cpu_usage: 0,
  cpu_cores: 0,
  cpu_brand: '',
  memory_used_bytes: 0,
  memory_total_bytes: 0,
  memory_usage: 0,
  gpu_supported: false,
  gpu_usage: null,
  gpu_name: null,
  gpu_vram_used_bytes: null,
  gpu_vram_total_bytes: null,
  active_agents: 0,
  detected_agents: [],
  system_status: 'healthy',
  uptime_seconds: 0,
  timestamp: 0,
  loading: true,
  error: '',
});

let pollTimer = null;
let inFlight = false;

export async function refreshSystemMetrics() {
  if (inFlight) return;
  inFlight = true;
  try {
    const data = await safeInvoke('get_system_metrics', {}, () => ({
      cpu_usage: 0,
      cpu_cores: navigator?.hardwareConcurrency || 8,
      cpu_brand: 'Browser Preview',
      memory_used_bytes: 0,
      memory_total_bytes: 0,
      memory_usage: 0,
      gpu_supported: false,
      gpu_usage: null,
      gpu_name: null,
      gpu_vram_used_bytes: null,
      gpu_vram_total_bytes: null,
      active_agents: 0,
      detected_agents: [],
      system_status: 'healthy',
      uptime_seconds: 0,
      timestamp: Date.now(),
    }));

    if (data) {
      Object.assign(systemState, data);
      systemState.loading = false;
      systemState.error = '';
    }
  } catch (err) {
    systemState.loading = false;
    systemState.error = String(err || '系统监控读取失败');
  } finally {
    inFlight = false;
  }
}

export function startSystemPolling(intervalMs = 2000) {
  stopSystemPolling();
  refreshSystemMetrics();
  const safeMs = Math.max(800, Number(intervalMs) || 2000);
  pollTimer = window.setInterval(refreshSystemMetrics, safeMs);
}

export function stopSystemPolling() {
  if (pollTimer) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}
