import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MessageTransportClient } from '../src/services/messageTransport';

let client, onMessage;
beforeEach(() => {
  vi.useFakeTimers();
  onMessage = vi.fn();
  client = new MessageTransportClient({ onMessage });
});
afterEach(() => {
  client.destroy();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('runs one poll at a time, deduplicates missing IDs and stops on destroy', async () => {
  const request = Promise.withResolvers();
  const data = { ok: true, json: async () => [{ title: 'same' }] };
  vi.stubGlobal('fetch', vi.fn().mockReturnValueOnce(request.promise).mockResolvedValue(data));
  client.configureHttpPolling('https://a.test/messages', 5);
  await vi.advanceTimersByTimeAsync(10000);
  expect(fetch).toHaveBeenCalledTimes(1);
  request.resolve(data);
  await vi.advanceTimersByTimeAsync(6000);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(onMessage).toHaveBeenCalledTimes(1);
  client.destroy();
  await vi.advanceTimersByTimeAsync(6000);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('ignores slow responses after a change of endpoint', async () => {
  const old = Promise.withResolvers();
  vi.stubGlobal('fetch', vi.fn().mockReturnValueOnce(old.promise)
    .mockResolvedValue({ ok: true, json: async () => ({ messages: [{ id: 'new', title: 'current' }] }) }));
  client.configureHttpPolling('https://old.test');
  client.configureHttpPolling('https://new.test');
  expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
  old.resolve({ ok: true, json: async () => ({ title: 'obsolete' }) });
  await vi.advanceTimersByTimeAsync(1);
  expect(onMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'new' }));
});

it('reconnects dropped sockets and rejects callbacks from obsolete sockets', async () => {
  const connections = [];
  vi.stubGlobal('WebSocket', class {
    constructor() { connections.push(this); }
    close() { this.onclose(); }
  });
  client.connectWebSocket('wss://a.test');
  const first = connections[0];
  first.onclose();
  await vi.advanceTimersByTimeAsync(1000);
  expect(connections).toHaveLength(2);
  first.onmessage({ data: 'old' });
  connections[1].onmessage({ data: 'Hello' });
  expect(onMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ content: 'Hello' }));
  client.disconnectWebSocket();
  await vi.advanceTimersByTimeAsync(60000);
  expect(connections).toHaveLength(2);
});

it('rejects non-network endpoints', () => {
  client.configureHttpPolling('file:///test');
  client.connectWebSocket('https://a.test');
  expect(client.status).toMatchObject({ httpState: 'error', wsState: 'error' });
});
