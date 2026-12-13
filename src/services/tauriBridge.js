import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';

export function isTauriRuntime() {
  return typeof window !== 'undefined' && Boolean(window.__TAURI_INTERNALS__);
}

export async function safeInvoke(command, args = {}, fallback = null) {
  if (!isTauriRuntime()) {
    return typeof fallback === 'function' ? fallback() : fallback;
  }
  return invoke(command, args);
}

const previewBus = typeof window !== 'undefined' && !isTauriRuntime() && typeof BroadcastChannel !== 'undefined'
  ? new BroadcastChannel('ghostdisplay.preview') : null;

export async function safeListen(eventName, handler, local = false) {
  if (!isTauriRuntime()) {
    const receive = ({ data }) => {
      if (data.eventName === eventName) handler(data);
    };
    previewBus?.addEventListener('message', receive);
    return () => previewBus?.removeEventListener('message', receive);
  }
  return listen(eventName, handler, local ? { target: getCurrentWindow().label } : undefined);
}

export async function safeEmit(eventName, payload = null) {
  if (!isTauriRuntime()) return previewBus?.postMessage({ eventName, payload });
  return emit(eventName, payload);
}

export function getAppWindow() {
  if (!isTauriRuntime()) {
    return null;
  }
  return getCurrentWindow();
}
