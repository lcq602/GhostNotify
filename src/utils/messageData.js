export function parseTimestamp(value, fallback = Date.now()) {
  if (value == null || value === '') return fallback;
  const numeric = Number(value);
  const ms = Number.isFinite(numeric)
    ? (numeric >= 1e9 && numeric < 1e11 ? numeric * 1000 : numeric)
    : typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(ms) && ms >= 0 && ms <= 8.64e15 ? Math.floor(ms) : fallback;
}

export function webLink(candidate) {
  try {
    const url = new URL(String(candidate));
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return '';
    return url.href;
  } catch {
    return '';
  }
}

export function validImage(value) {
  return Boolean(webLink(value)) ||
    (value.length <= 2_000_000 && /^data:image\/(?:png|gif|jpeg|webp|avif);base64,[a-z0-9+/]+=*$/i.test(value));
}

export function isRssMessage(msg) {
  return Boolean(msg?.metadata?.feed_url || msg?.metadata?.feed_id || String(msg?.id).startsWith('rss_'));
}

export function extractRssDedupKeys(msg) {
  if (!isRssMessage(msg)) return [];
  const keys = msg.id ? [String(msg.id)] : [];
  const link = webLink(msg.metadata?.link);
  if (link) keys.push('link:' + link.split('#')[0]);
  // Repeated headlines are common. Prefer stable article links over the title.
  const title = String(msg.title || '').trim();
  if (!link && title) keys.push('title:' + (msg.metadata?.feed_url || msg.source || '') + '::' + title);
  return keys;
}

export function pruneStoredMessages(items, max = 200) {
  if (items.length <= max) return items;
  const rank = (m) => m.snoozed_until ? 3 : m.pinned ? 2 : m.read ? 0 : 1;
  return [...items].sort((a, b) => rank(b) - rank(a) || b.timestamp - a.timestamp).slice(0, max);
}

// Use the original timestamp only. A generated "now" would change on every poll.
export function httpMessageId(item) {
  if (item.id != null && item.id !== '') return String(item.id);
  const key = JSON.stringify([
    item.source, item.title, item.content ?? item.message ?? item.text,
    item.timestamp ?? item.createdAt ?? item.created_at, item.image, item.images, item.metadata?.link,
  ]);
  let hash = 2166136261;
  for (let i = 0; i < key.length; ++i) hash = Math.imul(hash ^ key.charCodeAt(i), 16777619);
  return 'http_' + (hash >>> 0).toString(36);
}
