use futures_util::future::join_all;
use quick_xml::events::Event;
use quick_xml::reader::Reader;
use serde_json::json;
use std::error::Error as StdError;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::cloudflare::build_http_client;
use crate::models::{CloudflareConfig, GhostMessage, RssFeedConfig, RssFetchResult};

#[derive(Default)]
struct RawEntry {
    title: String,
    link: String,
    summary: String,
    published: String,
    guid: String,
    images: Vec<String>,
}

fn format_reqwest_error(err: &reqwest::Error) -> String {
    if err.is_timeout() {
        return "请求超时（目标订阅源或代理响应过慢）".to_string();
    }
    let mut parts = vec![err.to_string()];
    let mut cur: Option<&dyn StdError> = err.source();
    while let Some(src) = cur {
        parts.push(src.to_string());
        cur = src.source();
    }
    if err.is_connect() {
        return format!("网络连接失败: {}", parts.last().unwrap_or(&parts[0]));
    }
    format!("请求失败: {}", parts.join(" -> "))
}

pub async fn fetch_single_feed(
    feed: &RssFeedConfig,
    max_items: usize,
    net_cfg: &CloudflareConfig,
) -> RssFetchResult {
    let url = feed.url.trim();
    if url.is_empty() || (!url.starts_with("http://") && !url.starts_with("https://")) {
        return RssFetchResult {
            feed_id: feed.id.clone(),
            feed_title: None,
            messages: Vec::new(),
            error: Some("无效的订阅地址（需以 http:// 或 https:// 开头）".to_string()),
        };
    }

    let client = match build_http_client(net_cfg) {
        Ok(c) => c,
        Err(e) => {
            return RssFetchResult {
                feed_id: feed.id.clone(),
                feed_title: None,
                messages: Vec::new(),
                error: Some(e),
            };
        }
    };

    let response = match client
        .get(url)
        .timeout(Duration::from_secs(20))
        .header(
            "User-Agent",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        )
        .header(
            "Accept",
            "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
        )
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            return RssFetchResult {
                feed_id: feed.id.clone(),
                feed_title: None,
                messages: Vec::new(),
                error: Some(format_reqwest_error(&e)),
            };
        }
    };

    if !response.status().is_success() {
        let status_code = response.status().as_u16();
        let cf_mitigated = response
            .headers()
            .get("cf-mitigated")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .eq_ignore_ascii_case("challenge");
        let body_preview = response.text().await.unwrap_or_default();
        let is_cf_challenge = cf_mitigated
            || body_preview.contains("challenges.cloudflare.com")
            || body_preview.contains("<title>Just a moment...</title>");
        let err_msg = if is_cf_challenge {
            format!(
                "目标站点开启了 Cloudflare 人机验证拦截（HTTP {status_code}），无法直接抓取代管实例，请自建 RSSHub 或更换无拦截镜像"
            )
        } else {
            format!("HTTP 状态码 {status_code}")
        };
        return RssFetchResult {
            feed_id: feed.id.clone(),
            feed_title: None,
            messages: Vec::new(),
            error: Some(err_msg),
        };
    }

    let body = match response.text().await {
        Ok(text) => text,
        Err(e) => {
            return RssFetchResult {
                feed_id: feed.id.clone(),
                feed_title: None,
                messages: Vec::new(),
                error: Some(format!("读取响应失败: {e}")),
            };
        }
    };

    parse_feed_xml(&body, feed, max_items.clamp(1, 20))
}

pub async fn fetch_all_feeds(
    feeds: Vec<RssFeedConfig>,
    max_items: usize,
    net_cfg: CloudflareConfig,
) -> Vec<RssFetchResult> {
    let tasks = feeds
        .into_iter()
        .filter(|f| f.enabled)
        .map(|feed| {
            let cfg_ref = &net_cfg;
            async move { fetch_single_feed(&feed, max_items, cfg_ref).await }
        });
    join_all(tasks).await
}

fn parse_feed_xml(xml: &str, feed: &RssFeedConfig, max_items: usize) -> RssFetchResult {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().allow_dangling_amp = true;
    reader.config_mut().allow_unmatched_ends = true;

    let mut stack: Vec<String> = Vec::new();
    let mut feed_title = String::new();
    let mut entries: Vec<RawEntry> = Vec::new();
    let mut current: Option<RawEntry> = None;
    let now_ms = now_unix_ms();

    loop {
        match reader.read_event() {
            Ok(Event::Start(ref e)) => {
                let tag = e.local_name().as_ref().to_lowercase();
                if tag == "item" || tag == "entry" {
                    current = Some(RawEntry::default());
                } else if tag == "link" {
                    if let Some(ref mut entry) = current {
                        if let Some(href) = extract_atom_link(e) {
                            if entry.link.is_empty() {
                                entry.link = href;
                            }
                        }
                    }
                } else if matches!(tag.as_str(), "enclosure" | "content" | "thumbnail") {
                    if let Some(ref mut entry) = current {
                        if let Some(img_url) = extract_media_image_url(e, &tag) {
                            push_unique_image(&mut entry.images, img_url);
                        }
                    }
                }
                stack.push(tag);
            }
            Ok(Event::Empty(ref e)) => {
                let tag = e.local_name().as_ref().to_lowercase();
                if tag == "link" {
                    if let Some(ref mut entry) = current {
                        if let Some(href) = extract_atom_link(e) {
                            if entry.link.is_empty() {
                                entry.link = href;
                            }
                        }
                    }
                } else if matches!(tag.as_str(), "enclosure" | "content" | "thumbnail") {
                    if let Some(ref mut entry) = current {
                        if let Some(img_url) = extract_media_image_url(e, &tag) {
                            push_unique_image(&mut entry.images, img_url);
                        }
                    }
                }
            }
            Ok(Event::End(ref e)) => {
                let tag = e.local_name().as_ref().to_lowercase();
                if tag == "item" || tag == "entry" {
                    if let Some(entry) = current.take() {
                        if !entry.title.trim().is_empty() || !entry.summary.trim().is_empty() {
                            entries.push(entry);
                            if entries.len() >= max_items {
                                break;
                            }
                        }
                    }
                }
                if let Some(pos) = stack.iter().rposition(|t| t == &tag) {
                    stack.truncate(pos);
                }
            }
            Ok(Event::Text(e)) => {
                let text = e.as_ref();
                append_tag_text(&stack, text, &mut feed_title, current.as_mut());
            }
            Ok(Event::CData(e)) => {
                let text = e.as_ref();
                append_tag_text(&stack, text, &mut feed_title, current.as_mut());
            }
            Ok(Event::GeneralRef(e)) => {
                let decoded = decode_xml_ref(e.as_ref());
                append_tag_text(&stack, &decoded, &mut feed_title, current.as_mut());
            }
            Ok(Event::Eof) => break,
            Err(err) => {
                if entries.is_empty() {
                    return RssFetchResult {
                        feed_id: feed.id.clone(),
                        feed_title: None,
                        messages: Vec::new(),
                        error: Some(format!("XML 解析失败: {err}")),
                    };
                }
                break;
            }
            _ => {}
        }
    }

    let resolved_title = clean_plain_text(&feed_title);
    let source_name = if !feed.name.trim().is_empty() {
        feed.name.trim().to_string()
    } else if !resolved_title.is_empty() {
        resolved_title.clone()
    } else {
        feed.url.clone()
    };

    let messages = entries
        .into_iter()
        .enumerate()
        .map(|(idx, entry)| {
            let title = clean_plain_text(&entry.title);
            let mut images = entry.images;
            for img_url in extract_html_img_srcs(&entry.summary) {
                push_unique_image(&mut images, img_url);
            }
            let summary = clean_plain_text(&entry.summary);
            let link = entry.link.trim().to_string();
            let unique_key = if !entry.guid.trim().is_empty() {
                entry.guid.trim()
            } else if !link.is_empty() {
                &link
            } else {
                &title
            };
            let id = format!("rss_{}_{:016x}", feed.id, fnv1a_hash(unique_key.as_bytes()));
            let timestamp = parse_feed_timestamp(&entry.published)
                .unwrap_or_else(|| now_ms.saturating_sub((idx as u64) * 1000));

            GhostMessage {
                id,
                title: if title.is_empty() {
                    "RSS 更新".to_string()
                } else {
                    title
                },
                content: summary,
                source: source_name.clone(),
                category: feed.category.clone(),
                priority: feed.priority.clone(),
                timestamp,
                read: false,
                pinned: false,
                images,
                metadata: Some(json!({
                    "link": link,
                    "feed_id": feed.id,
                    "feed_url": feed.url,
                })),
            }
        })
        .collect();

    RssFetchResult {
        feed_id: feed.id.clone(),
        feed_title: if resolved_title.is_empty() {
            None
        } else {
            Some(resolved_title)
        },
        messages,
        error: None,
    }
}

fn extract_atom_link(e: &quick_xml::events::BytesStart<'_>) -> Option<String> {
    let mut href = None;
    let mut rel = String::new();
    for attr in e.attributes().flatten() {
        let key = attr.key.as_ref().to_lowercase();
        let val = attr.value.to_string();
        if key == "href" {
            href = Some(val);
        } else if key == "rel" {
            rel = val.to_lowercase();
        }
    }
    if rel.is_empty() || rel == "alternate" {
        href
    } else {
        None
    }
}

fn is_valid_image_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    trimmed.starts_with("https://") || trimmed.starts_with("http://") || trimmed.starts_with("data:image/")
}

fn push_unique_image(images: &mut Vec<String>, candidate: String) {
    let clean = candidate.trim().to_string();
    if images.len() >= 4 || !is_valid_image_url(&clean) {
        return;
    }
    if !images.iter().any(|existing| existing == &clean) {
        images.push(clean);
    }
}

fn extract_media_image_url(e: &quick_xml::events::BytesStart<'_>, tag: &str) -> Option<String> {
    let mut url = None;
    let mut mime = String::new();
    let mut medium = String::new();

    for attr in e.attributes().flatten() {
        let key = attr.key.local_name().as_ref().to_ascii_lowercase();
        let val = attr.value.trim().to_string();
        match key.as_str() {
            "url" | "src" | "href" if url.is_none() => url = Some(val),
            "type" => mime = val.to_ascii_lowercase(),
            "medium" => medium = val.to_ascii_lowercase(),
            _ => {}
        }
    }

    let candidate = url?;
    if !is_valid_image_url(&candidate) {
        return None;
    }
    if tag == "thumbnail" || medium == "image" || mime.starts_with("image/") {
        return Some(candidate);
    }
    // Fallback by common image file extension when enclosure/content lacks explicit type
    let lower_path = candidate
        .split('?')
        .next()
        .unwrap_or(&candidate)
        .to_ascii_lowercase();
    if [".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif"]
        .iter()
        .any(|ext| lower_path.ends_with(ext))
    {
        return Some(candidate);
    }
    None
}

fn extract_html_img_srcs(html: &str) -> Vec<String> {
    let mut out = Vec::new();
    let lower = html.to_ascii_lowercase();
    let mut search_from = 0usize;

    while out.len() < 4 {
        let Some(rel_idx) = lower[search_from..].find("<img") else {
            break;
        };
        let img_start = search_from + rel_idx;
        let Some(rel_end) = lower[img_start..].find('>') else {
            break;
        };
        let tag_raw = &html[img_start..img_start + rel_end + 1];
        let tag_lower = &lower[img_start..img_start + rel_end + 1];

        for attr_key in ["src=", "data-src="] {
            if let Some(pos) = tag_lower.find(attr_key) {
                let after = tag_raw[pos + attr_key.len()..].trim_start();
                let extracted = if let Some(rest) = after.strip_prefix('"') {
                    rest.split('"').next()
                } else if let Some(rest) = after.strip_prefix('\'') {
                    rest.split('\'').next()
                } else {
                    after.split_whitespace().next()
                };
                if let Some(url) = extracted {
                    let clean = url.replace("&amp;", "&");
                    if is_valid_image_url(&clean) && !out.contains(&clean) {
                        out.push(clean);
                        break;
                    }
                }
            }
        }
        search_from = img_start + rel_end + 1;
    }
    out
}

fn append_tag_text(
    stack: &[String],
    text: &str,
    feed_title: &mut String,
    current: Option<&mut RawEntry>,
) {
    let Some(active) = stack.last().map(|s| s.as_str()) else {
        return;
    };

    if let Some(entry) = current {
        match active {
            "title" => entry.title.push_str(text),
            "link" => {
                if entry.link.is_empty() {
                    entry.link.push_str(text);
                }
            }
            "description" | "summary" | "content" | "encoded" => {
                // Prefer richest text without concatenating duplicate summary+content blindly
                if active == "description" || active == "summary" || entry.summary.is_empty() {
                    entry.summary.push_str(text);
                }
            }
            "pubdate" | "published" | "updated" | "date" => {
                if entry.published.is_empty() || active == "pubdate" || active == "published" {
                    entry.published.push_str(text);
                }
            }
            "guid" | "id" => entry.guid.push_str(text),
            _ => {}
        }
    } else if active == "title" {
        let parent = stack.iter().rev().nth(1).map(|s| s.as_str());
        if matches!(parent, Some("channel" | "feed")) && feed_title.len() < 120 {
            feed_title.push_str(text);
        }
    }
}

fn decode_xml_ref(raw: &str) -> String {
    match raw {
        "amp" => "&".to_string(),
        "lt" => "<".to_string(),
        "gt" => ">".to_string(),
        "quot" => "\"".to_string(),
        "apos" => "'".to_string(),
        _ if raw.starts_with("#x") || raw.starts_with("#X") => u32::from_str_radix(&raw[2..], 16)
            .ok()
            .and_then(char::from_u32)
            .map(|c| c.to_string())
            .unwrap_or_default(),
        _ if raw.starts_with('#') => raw[1..]
            .parse::<u32>()
            .ok()
            .and_then(char::from_u32)
            .map(|c| c.to_string())
            .unwrap_or_default(),
        _ => String::new(),
    }
}

fn clean_plain_text(input: &str) -> String {
    let mut out = String::with_capacity(input.len().min(512));
    let mut in_tag = false;
    let mut prev_space = false;

    for ch in input.chars() {
        match ch {
            '<' => {
                in_tag = true;
            }
            '>' => {
                in_tag = false;
                if !prev_space && !out.is_empty() {
                    out.push(' ');
                    prev_space = true;
                }
            }
            _ if in_tag => {}
            c if c.is_whitespace() => {
                if !prev_space && !out.is_empty() {
                    out.push(' ');
                    prev_space = true;
                }
            }
            c => {
                out.push(c);
                prev_space = false;
            }
        }
    }

    let decoded = out
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&#x27;", "'");

    let trimmed = decoded.trim();
    if trimmed.chars().count() > 360 {
        let truncated: String = trimmed.chars().take(357).collect();
        format!("{truncated}…")
    } else {
        trimmed.to_string()
    }
}

fn fnv1a_hash(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn parse_feed_timestamp(raw: &str) -> Option<u64> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }

    // Try ISO 8601 / RFC 3339: e.g. 2026-12-01T08:30:00Z or 2026-12-01T08:30:00+08:00
    if s.len() >= 10 && s.as_bytes().get(4) == Some(&b'-') && s.as_bytes().get(7) == Some(&b'-') {
        let year = s[0..4].parse::<i64>().ok()?;
        let month = s[5..7].parse::<u32>().ok()?;
        let day = s[8..10].parse::<u32>().ok()?;
        let (hour, min, sec, tz_offset_sec) = if s.len() >= 19 {
            let h = s[11..13].parse::<i64>().unwrap_or(0);
            let m = s[14..16].parse::<i64>().unwrap_or(0);
            let sec = s[17..19].parse::<i64>().unwrap_or(0);
            let offset = parse_tz_offset(&s[19..]);
            (h, m, sec, offset)
        } else {
            (0, 0, 0, 0)
        };
        return civil_to_unix_ms(year, month, day, hour, min, sec, tz_offset_sec);
    }

    // Try RFC 2822: e.g. "Mon, 01 Dec 2026 08:30:00 +0000" or "01 Dec 2026 08:30:00 GMT"
    let after_comma = s.split(',').next_back()?.trim();
    let parts: Vec<&str> = after_comma.split_whitespace().collect();
    if parts.len() >= 4 {
        let day = parts[0].parse::<u32>().ok()?;
        let month = parse_month_abbr(parts[1])?;
        let year = parts[2].parse::<i64>().ok()?;
        let mut hms = parts[3].split(':');
        let hour = hms.next().and_then(|v| v.parse::<i64>().ok()).unwrap_or(0);
        let min = hms.next().and_then(|v| v.parse::<i64>().ok()).unwrap_or(0);
        let sec = hms.next().and_then(|v| v.parse::<i64>().ok()).unwrap_or(0);
        let offset = parts.get(4).map(|tz| parse_tz_offset(tz)).unwrap_or(0);
        return civil_to_unix_ms(year, month, day, hour, min, sec, offset);
    }

    None
}

fn parse_month_abbr(abbr: &str) -> Option<u32> {
    match abbr.to_ascii_lowercase().as_str() {
        "jan" => Some(1),
        "feb" => Some(2),
        "mar" => Some(3),
        "apr" => Some(4),
        "may" => Some(5),
        "jun" => Some(6),
        "jul" => Some(7),
        "aug" => Some(8),
        "sep" => Some(9),
        "oct" => Some(10),
        "nov" => Some(11),
        "dec" => Some(12),
        _ => None,
    }
}

fn parse_tz_offset(raw: &str) -> i64 {
    let trimmed = raw.trim();
    let idx = trimmed.find(['+', '-', 'Z', 'z']);
    let Some(pos) = idx else {
        return 0;
    };
    let slice = &trimmed[pos..];
    if slice.starts_with('Z') || slice.starts_with('z') {
        return 0;
    }
    let sign = if slice.starts_with('-') { -1 } else { 1 };
    let digits: String = slice[1..].chars().filter(|c| c.is_ascii_digit()).collect();
    if digits.len() >= 4 {
        let hh = digits[0..2].parse::<i64>().unwrap_or(0);
        let mm = digits[2..4].parse::<i64>().unwrap_or(0);
        sign * (hh * 3600 + mm * 60)
    } else if digits.len() == 2 {
        let hh = digits.parse::<i64>().unwrap_or(0);
        sign * hh * 3600
    } else {
        0
    }
}

fn civil_to_unix_ms(
    year: i64,
    month: u32,
    day: u32,
    hour: i64,
    min: i64,
    sec: i64,
    tz_offset_sec: i64,
) -> Option<u64> {
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let m = month as i64;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + day as i64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    let secs = days * 86400 + hour * 3600 + min * 60 + sec - tz_offset_sec;
    if secs < 0 {
        return None;
    }
    Some((secs as u64) * 1000)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_feed() -> RssFeedConfig {
        RssFeedConfig {
            id: "testfeed".to_string(),
            name: String::new(),
            url: "https://example.com/feed.xml".to_string(),
            category: "news".to_string(),
            priority: "normal".to_string(),
            enabled: true,
        }
    }

    #[test]
    fn parses_rss_2_feed() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0">
          <channel>
            <title>AI Weekly</title>
            <item>
              <title>Model Release &amp; Benchmark</title>
              <link>https://example.com/post-1</link>
              <description>&lt;p&gt;Fast local inference &amp;amp; low latency.&lt;/p&gt;</description>
              <pubDate>Mon, 01 Dec 2026 08:30:00 +0000</pubDate>
              <guid>post-1</guid>
            </item>
          </channel>
        </rss>"#;

        let res = parse_feed_xml(xml, &sample_feed(), 5);
        assert!(res.error.is_none());
        assert_eq!(res.feed_title.as_deref(), Some("AI Weekly"));
        assert_eq!(res.messages.len(), 1);
        let msg = &res.messages[0];
        assert_eq!(msg.title, "Model Release & Benchmark");
        assert_eq!(msg.source, "AI Weekly");
        assert!(msg.content.contains("Fast local inference"));
        assert_eq!(
            msg.metadata.as_ref().and_then(|m| m.get("link")).and_then(|v| v.as_str()),
            Some("https://example.com/post-1")
        );
    }

    #[test]
    fn parses_atom_feed() {
        let xml = r#"<?xml version="1.0" encoding="utf-8"?>
        <feed xmlns="http://www.w3.org/2005/Atom">
          <title>Rust Blog</title>
          <entry>
            <title>Rust 1.97 Released</title>
            <link rel="alternate" href="https://blog.rust-lang.org/post" />
            <id>tag:rust,1</id>
            <updated>2026-12-01T10:00:00Z</updated>
            <summary>Highlights from the latest release.</summary>
          </entry>
        </feed>"#;

        let res = parse_feed_xml(xml, &sample_feed(), 5);
        assert!(res.error.is_none());
        assert_eq!(res.feed_title.as_deref(), Some("Rust Blog"));
        assert_eq!(res.messages.len(), 1);
        assert_eq!(res.messages[0].title, "Rust 1.97 Released");
        assert_eq!(
            res.messages[0]
                .metadata
                .as_ref()
                .and_then(|m| m.get("link"))
                .and_then(|v| v.as_str()),
            Some("https://blog.rust-lang.org/post")
        );
    }

    #[test]
    fn parses_images_from_enclosure_and_html() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/">
          <channel>
            <title>Photo Feed</title>
            <item>
              <title>Gallery Post</title>
              <link>https://example.com/gallery</link>
              <enclosure url="https://example.com/cover.jpg" type="image/jpeg" />
              <media:thumbnail url="https://example.com/thumb.webp" />
              <description>&lt;p&gt;Look:&lt;/p&gt;&lt;img src="https://example.com/inline.png?w=800&amp;amp;q=80" /&gt;</description>
            </item>
          </channel>
        </rss>"#;

        let res = parse_feed_xml(xml, &sample_feed(), 5);
        assert!(res.error.is_none());
        assert_eq!(res.messages.len(), 1);
        assert_eq!(
            res.messages[0].images,
            vec![
                "https://example.com/cover.jpg",
                "https://example.com/thumb.webp",
                "https://example.com/inline.png?w=800&q=80",
            ]
        );
    }
}
