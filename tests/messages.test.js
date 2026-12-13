import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { normalizeMessage } from '../src/services/messageTransport';
import { extractRssDedupKeys, pruneStoredMessages, webLink } from '../src/utils/messageData';
import { settingsState, startFocus } from '../src/stores/settings';
import {
  addMessage, clearReadMessages, destroyMessagesStore, initMessagesStore, markAsRead,
  messagesState, onNewMessageArrived, scheduleReminder, togglePinMessage, undoRemove, unreadCount,
  addAndTestRssFeed, fetchCloudflareHistory, syncRssFeeds,
} from '../src/stores/messages';
import { safeEmit, safeInvoke } from '../src/services/tauriBridge';
import { soundPlayer } from '../src/composables/useSound';

vi.mock('../src/services/tauriBridge', () => ({
  isTauriRuntime: () => true,
  safeInvoke: vi.fn(async cmd => cmd === 'load_messages' ? [] : null),
  safeListen: vi.fn(async () => () => {}),
  safeEmit: vi.fn(async () => {}),
}));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout, setInterval, clearInterval }));
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
  vi.spyOn(soundPlayer, 'play').mockImplementation(() => {});
  settingsState.rss_feeds = [];
  startFocus(0);
  vi.clearAllMocks();
});

afterEach(() => {
  destroyMessagesStore();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('incoming data', () => {
  it('normalizes seconds, ISO time and numeric identifiers', () => {
    const msg = normalizeMessage({ id: 0, timestamp: 1700000000 });
    expect(msg.id).toBe('0');
    expect(msg.timestamp).toBe(1700000000000);
    expect(normalizeMessage({ createdAt: '2024-01-01T00:00:00Z' }).timestamp).toBe(1704067200000);
  });

  it('only displays supported image formats and HTTP links', () => {
    const msg = normalizeMessage({ images: ['data:image/svg+xml;base64,AAAA', 'file:///a', 'https://a.test/a.png'] });
    expect(msg.images).toEqual(['https://a.test/a.png']);
    expect(webLink('javascript:alert(1)')).toBe('');
    expect(webLink('https://a:b@host/path')).toBe('');
  });

  it('ignores fragments but retains different articles with the same title', () => {
    const keys = link => extractRssDedupKeys({ id: 'rss_1', title: '日报', metadata: { link } });
    expect(keys('https://a.test/post#top')).toEqual(['rss_1', 'link:https://a.test/post']);
    expect(keys('https://a.test/post#top')).not.toEqual(keys('https://a.test/new'));
  });

  it('keeps scheduled and pinned messages ahead of newer read items', () => {
    const list = [{ id: 1, timestamp: 3, read: true }, { id: 2, timestamp: 2, pinned: true },
      { id: 3, timestamp: 1, read: true, snoozed_until: 500 }];
    expect(pruneStoredMessages(list, 2).map(m => m.id)).toEqual([3, 2]);
  });
});

describe('inbox', () => {
  beforeEach(async () => { await initMessagesStore(); });

  it('does not undo local state or alert twice on replay', () => {
    const arrived = vi.fn();
    onNewMessageArrived(arrived);
    addMessage({ id: 'a', title: 'before' });
    markAsRead('a');
    togglePinMessage('a');
    addMessage({ id: 'a', title: 'updated', read: false, pinned: false });
    expect(messagesState.items[0]).toMatchObject({ read: true, pinned: true, title: 'updated' });
    expect(arrived).toHaveBeenCalledTimes(1);
    expect(soundPlayer.play).toHaveBeenCalledTimes(1);
  });

  it('clears only unpinned read items and restores without duplicating', () => {
    addMessage({ id: 'a', read: true, pinned: true });
    addMessage({ id: 'b', read: true });
    clearReadMessages();
    expect(messagesState.items.map(m => m.id)).toEqual(['a']);
    addMessage({ id: 'b' });
    undoRemove();
    expect(messagesState.items).toHaveLength(2);
  });

  it('snoozes across clearing, then wakes exactly once', async () => {
    const arrived = vi.fn();
    onNewMessageArrived(arrived);
    addMessage({ id: 'a', title: 'later' }, 5);
    await nextTick();
    clearReadMessages();
    expect(unreadCount.value).toBe(0);
    expect(arrived).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(300000);
    expect(unreadCount.value).toBe(1);
    expect(arrived).toHaveBeenCalledTimes(1);
    scheduleReminder('a', 5);
    scheduleReminder('a', 0);
    await vi.advanceTimersByTimeAsync(310000);
    expect(arrived).toHaveBeenCalledTimes(1);
  });

  it('records messages without interrupting focus', async () => {
    startFocus(15);
    addMessage({ id: 'a' });
    expect(unreadCount.value).toBe(1);
    expect(soundPlayer.play).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(900001);
    addMessage({ id: 'b' });
    expect(soundPlayer.play).toHaveBeenCalledTimes(1);
  });

  it('combines concurrent RSS refreshes and ignores deleted feeds', async () => {
    settingsState.rss_feeds = [{ id: 'x', enabled: true, url: 'https://a.test/feed' }];
    const request = Promise.withResolvers();
    safeInvoke.mockReturnValueOnce(request.promise);
    const first = syncRssFeeds();
    expect(syncRssFeeds()).toBe(first);
    settingsState.rss_feeds = [];
    request.resolve([{ feed_id: 'x', messages: [{ id: 'rss_x' }] }]);
    expect(await first).toBe(0);
    expect(messagesState.items).toHaveLength(0);
  });
});

it('sends history from preferences to the inbox without writing a second cache', async () => {
  safeInvoke.mockResolvedValueOnce({ messages: [{ id: 'rss_x' }] });
  await addAndTestRssFeed({ url: 'https://a.test/feed' });
  safeInvoke.mockResolvedValueOnce({ success: true, data: { messages: [{ id: 'mqtt_x' }] } });
  await fetchCloudflareHistory();
  expect(safeEmit).toHaveBeenCalledWith('ghost://import-history', [{ id: 'rss_x' }]);
  expect(safeEmit).toHaveBeenCalledWith('ghost://import-history', [expect.objectContaining({ id: 'mqtt_x' })]);
  await vi.advanceTimersByTimeAsync(500);
  expect(safeInvoke.mock.calls.some(([cmd]) => cmd === 'save_messages')).toBe(false);
});
