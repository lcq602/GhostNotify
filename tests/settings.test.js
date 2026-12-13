import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { destroySettingsStore, flushSettings, initSettingsStore, settingsSave, settingsState } from '../src/stores/settings';
import { safeInvoke, safeListen } from '../src/services/tauriBridge';

vi.mock('../src/services/tauriBridge', () => ({
  isTauriRuntime: () => true,
  safeInvoke: vi.fn(),
  safeListen: vi.fn(async () => () => {}),
}));

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('localStorage', { removeItem: vi.fn(), setItem: vi.fn() });
  safeInvoke.mockResolvedValueOnce({ settings_version: 6, okx_tickers: [], font_size: 12 });
  await initSettingsStore();
});
afterEach(() => {
  destroySettingsStore();
  vi.unstubAllGlobals();
});

it('respects an intentionally empty ticker list and keeps desktop tokens out of local storage', async () => {
  expect(settingsState.okx_tickers).toEqual([]);
  settingsState.cloudflare.publish_token = 'dummy';
  await flushSettings();
  expect(localStorage.setItem).not.toHaveBeenCalled();
});

it('merges remote changes without echoing them or dropping pending edits', async () => {
  settingsState.font_size = 14;
  safeListen.mock.calls[0][1]({ payload: { font_size: 13, sound_enabled: false } });
  await flushSettings();
  expect(settingsState.font_size).toBe(14);
  expect(settingsState.sound_enabled).toBe(false);
  expect(safeInvoke).toHaveBeenLastCalledWith('save_settings', { patch: { font_size: 14 } });
});

it('keeps failed settings available for retry and serializes concurrent edits', async () => {
  settingsState.theme = 'slate';
  safeInvoke.mockRejectedValueOnce(new Error('disk full'));
  expect(await flushSettings()).toBe(false);
  expect(settingsSave.state).toBe('error');
  const request = Promise.withResolvers();
  safeInvoke.mockReturnValueOnce(request.promise);
  const retry = flushSettings();
  settingsState.theme = 'frost';
  request.resolve();
  expect(await retry).toBe(true);
  expect(settingsSave.state).toBe('saved');
  expect(safeInvoke).toHaveBeenLastCalledWith('save_settings', { patch: { theme: 'frost' } });
});
