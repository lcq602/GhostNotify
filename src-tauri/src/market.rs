use futures_util::stream::{self, StreamExt};
use serde_json::Value;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::cloudflare::build_http_client;
use crate::models::{CloudflareConfig, OkxMarketSnapshot, OkxTickerItemConfig, OkxTickerQuote};

const OKX_TICKER_ENDPOINT: &str = "https://www.okx.com/api/v5/market/ticker";

fn parse_f64_field(item: &Value, key: &str) -> f64 {
    item.get(key)
        .and_then(|v| {
            v.as_str()
                .and_then(|s| s.trim().parse::<f64>().ok())
                .or_else(|| v.as_f64())
        })
        .filter(|n| n.is_finite())
        .unwrap_or(0.0)
}

fn parse_u64_field(item: &Value, key: &str) -> u64 {
    item.get(key)
        .and_then(|v| {
            v.as_str()
                .and_then(|s| s.trim().parse::<u64>().ok())
                .or_else(|| v.as_u64())
        })
        .unwrap_or(0)
}

fn calc_pct(last: f64, base: f64) -> f64 {
    if base > 0.0 && last.is_finite() {
        ((last - base) / base) * 100.0
    } else {
        0.0
    }
}

pub fn parse_okx_ticker_response(raw_json: &str, inst_id: &str, label: &str) -> OkxTickerQuote {
    let display_label = if label.trim().is_empty() {
        inst_id.split('-').next().unwrap_or(inst_id).to_string()
    } else {
        label.trim().to_string()
    };

    let make_err = |msg: String| OkxTickerQuote {
        inst_id: inst_id.to_string(),
        label: display_label.clone(),
        last: 0.0,
        open_24h: 0.0,
        high_24h: 0.0,
        low_24h: 0.0,
        vol_24h: 0.0,
        vol_ccy_24h: 0.0,
        sod_utc8: 0.0,
        change_24h_pct: 0.0,
        change_utc8_pct: 0.0,
        ts: 0,
        error: Some(msg),
    };

    let parsed: Value = match serde_json::from_str(raw_json) {
        Ok(v) => v,
        Err(e) => return make_err(format!("JSON 解析失败: {e}")),
    };

    let code = parsed.get("code").and_then(|v| v.as_str()).unwrap_or("");
    if code != "0" {
        let msg = parsed
            .get("msg")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("OKX 接口返回异常");
        return make_err(format!("{msg} (code: {code})"));
    }

    let Some(item) = parsed
        .get("data")
        .and_then(|d| d.as_array())
        .and_then(|arr| arr.first())
    else {
        return make_err("未查询到该交易对行情数据".to_string());
    };

    let last = parse_f64_field(item, "last");
    let open_24h = parse_f64_field(item, "open24h");
    let high_24h = parse_f64_field(item, "high24h");
    let low_24h = parse_f64_field(item, "low24h");
    let vol_24h = parse_f64_field(item, "vol24h");
    let vol_ccy_24h = parse_f64_field(item, "volCcy24h");
    let sod_utc8 = parse_f64_field(item, "sodUtc8");
    let ts = parse_u64_field(item, "ts");

    OkxTickerQuote {
        inst_id: item
            .get("instId")
            .and_then(|v| v.as_str())
            .unwrap_or(inst_id)
            .to_string(),
        label: display_label,
        last,
        open_24h,
        high_24h,
        low_24h,
        vol_24h,
        vol_ccy_24h,
        sod_utc8,
        change_24h_pct: calc_pct(last, open_24h),
        change_utc8_pct: calc_pct(last, sod_utc8),
        ts,
        error: None,
    }
}

fn build_inst_id_candidates(raw_input: &str) -> Vec<String> {
    let clean = raw_input.trim().to_uppercase();
    if clean.is_empty() {
        return Vec::new();
    }
    let mut candidates = Vec::new();
    if clean.contains('-') {
        candidates.push(clean.clone());
        if let Some(base) = clean.strip_suffix("-USDT")
            && !base.is_empty()
        {
            candidates.push(format!("{base}-USDT-SWAP"));
        }
    } else {
        // Support plain stock / coin codes like "SNDK", "NVDA", "BTC":
        // try spot first (BTC-USDT), then perpetual swap (SNDK-USDT-SWAP / NVDA-USDT-SWAP)
        candidates.push(format!("{clean}-USDT"));
        candidates.push(format!("{clean}-USDT-SWAP"));
        candidates.push(format!("{clean}-USD-SWAP"));
    }
    candidates
}

async fn fetch_exact_inst_id(
    client: &reqwest::Client,
    inst_id: &str,
    label: &str,
) -> OkxTickerQuote {
    let request_url = match url::Url::parse_with_params(OKX_TICKER_ENDPOINT, &[("instId", inst_id)])
    {
        Ok(u) => u,
        Err(e) => {
            let mut quote = parse_okx_ticker_response("{}", inst_id, label);
            quote.error = Some(format!("地址构造失败: {e}"));
            return quote;
        }
    };

    let resp = client
        .get(request_url)
        .header("Accept", "application/json")
        .send()
        .await;

    match resp {
        Ok(r) => {
            let status = r.status();
            let text = r.text().await.unwrap_or_default();
            if !status.is_success() {
                let mut quote = parse_okx_ticker_response("{}", inst_id, label);
                quote.error = Some(format!("HTTP {}", status.as_u16()));
                return quote;
            }
            parse_okx_ticker_response(&text, inst_id, label)
        }
        Err(e) => {
            let mut quote = parse_okx_ticker_response("{}", inst_id, label);
            quote.error = Some(if e.is_timeout() {
                "请求超时".to_string()
            } else {
                format!("网络错误: {e}")
            });
            quote
        }
    }
}

async fn fetch_single_ticker(
    client: &reqwest::Client,
    cfg: &OkxTickerItemConfig,
) -> OkxTickerQuote {
    let candidates = build_inst_id_candidates(&cfg.inst_id);
    let label = cfg.label.trim();
    if candidates.is_empty() {
        return parse_okx_ticker_response("{}", "", label);
    }

    let mut last_quote: Option<OkxTickerQuote> = None;
    for candidate in &candidates {
        let quote = fetch_exact_inst_id(client, candidate, label).await;
        if quote.error.is_none() {
            return quote;
        }
        let is_missing_id = quote
            .error
            .as_deref()
            .map(|e| e.contains("51001") || e.contains("未查询到"))
            .unwrap_or(false);
        last_quote = Some(quote);
        if !is_missing_id {
            break;
        }
    }

    last_quote.unwrap_or_else(|| parse_okx_ticker_response("{}", &cfg.inst_id, label))
}

pub async fn fetch_okx_market_snapshot(
    symbols: &[OkxTickerItemConfig],
    net_cfg: &CloudflareConfig,
) -> OkxMarketSnapshot {
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    let active: Vec<OkxTickerItemConfig> = symbols
        .iter()
        .filter(|s| s.enabled && !s.inst_id.trim().is_empty())
        .cloned()
        .collect();

    if active.is_empty() {
        return OkxMarketSnapshot {
            quotes: Vec::new(),
            fetched_at: now_ms,
            error: None,
        };
    }

    let client = match build_http_client(net_cfg) {
        Ok(c) => c,
        Err(e) => {
            return OkxMarketSnapshot {
                quotes: Vec::new(),
                fetched_at: now_ms,
                error: Some(e),
            };
        }
    };

    let quotes: Vec<_> = stream::iter(active.into_iter().map(|symbol| {
        let client = client.clone();
        async move { fetch_single_ticker(&client, &symbol).await }
    }))
    .buffered(4)
    .collect()
    .await;
    let first_err = if quotes.iter().all(|q| q.error.is_some()) {
        quotes.first().and_then(|q| q.error.clone())
    } else {
        None
    };

    OkxMarketSnapshot {
        quotes,
        fetched_at: now_ms,
        error: first_err,
    }
}

#[cfg(test)]
mod tests {
    use super::{build_inst_id_candidates, parse_okx_ticker_response};

    #[test]
    fn builds_smart_candidates_for_plain_stock_and_crypto_codes() {
        assert_eq!(
            build_inst_id_candidates("sndk"),
            vec!["SNDK-USDT", "SNDK-USDT-SWAP", "SNDK-USD-SWAP"]
        );
        assert_eq!(
            build_inst_id_candidates("SNDK-USDT"),
            vec!["SNDK-USDT", "SNDK-USDT-SWAP"]
        );
        assert_eq!(
            build_inst_id_candidates("SNDK-USDT-SWAP"),
            vec!["SNDK-USDT-SWAP"]
        );
    }

    #[test]
    fn parses_okx_ticker_payload_and_pct() {
        let sample = r#"{
            "code":"0",
            "msg":"",
            "data":[{
                "instType":"SPOT",
                "instId":"BTC-USDT",
                "last":"96500.5",
                "open24h":"94000.0",
                "high24h":"97200.0",
                "low24h":"93500.0",
                "vol24h":"12345.67",
                "volCcy24h":"1180000000.5",
                "sodUtc8":"95000.0",
                "ts":"1733200000000"
            }]
        }"#;
        let q = parse_okx_ticker_response(sample, "BTC-USDT", "BTC");
        assert!(q.error.is_none());
        assert_eq!(q.inst_id, "BTC-USDT");
        assert_eq!(q.label, "BTC");
        assert!((q.last - 96500.5).abs() < 0.001);
        assert!((q.high_24h - 97200.0).abs() < 0.001);
        assert!((q.low_24h - 93500.0).abs() < 0.001);
        assert!((q.change_24h_pct - 2.6601).abs() < 0.01);
        assert!((q.change_utc8_pct - 1.5794).abs() < 0.01);
        assert_eq!(q.ts, 1733200000000);
    }

    #[test]
    fn surfaces_okx_api_error_cleanly() {
        let sample = r#"{"code":"51001","msg":"Instrument ID does not exist","data":[]}"#;
        let q = parse_okx_ticker_response(sample, "BAD-PAIR", "");
        assert_eq!(q.label, "BAD");
        assert!(q.error.unwrap_or_default().contains("51001"));
    }
}
