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

export async function safeListen(eventName, handler) {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return listen(eventName, handler);
}

export async function safeEmit(eventName, payload = null) {
  if (!isTauriRuntime()) return;
  return emit(eventName, payload);
}

export function getAppWindow() {
  if (!isTauriRuntime()) {
    return null;
  }
  return getCurrentWindow();
}
