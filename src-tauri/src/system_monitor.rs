use std::collections::HashSet;
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use sysinfo::{
    CpuRefreshKind, Gpus, MINIMUM_CPU_UPDATE_INTERVAL, MemoryRefreshKind, ProcessRefreshKind,
    ProcessesToUpdate, RefreshKind, System,
};
use tokio::sync::oneshot;

use crate::models::{AgentProcessInfo, SystemMetrics};

const AGENT_KEYWORDS: &[&str] = &[
    "ollama",
    "claude",
    "codex",
    "opencode",
    "aider",
    "lmstudio",
    "lm-studio",
    "vllm",
    "openclaw",
    "goose",
    "cline",
    "roo-code",
    "cursor-agent",
    "copilot",
    "agent-worker",
    "langchain",
    "autogpt",
    "llama-server",
    "llama.cpp",
];

pub struct SystemMonitorHandle {
    tx: mpsc::Sender<(Vec<String>, oneshot::Sender<SystemMetrics>)>,
}

impl SystemMonitorHandle {
    pub fn new() -> Self {
        let (tx, rx) = mpsc::channel::<(Vec<String>, oneshot::Sender<SystemMetrics>)>();

        thread::Builder::new()
            .name("ghost-system-monitor".to_string())
            .spawn(move || {
                let initial_refresh = RefreshKind::nothing()
                    .with_cpu(CpuRefreshKind::everything())
                    .with_memory(MemoryRefreshKind::nothing().with_ram())
                    .with_processes(ProcessRefreshKind::nothing().with_cpu().with_memory());

                let mut sys = System::new_with_specifics(initial_refresh)
                    .or_else(|_| System::new())
                    .expect("failed to initialize sysinfo System");

                let mut gpus = Gpus::new_with_refreshed_list().ok();

                // Warm up diff-based counters (CPU + Windows PDH GPU)
                let wait_dur = MINIMUM_CPU_UPDATE_INTERVAL.max(Duration::from_millis(250));
                thread::sleep(wait_dur);

                sys.refresh_cpu_usage();
                if let Some(ref mut gpu_list) = gpus {
                    gpu_list.refresh(false);
                }

                let current_pid = std::process::id();

                while let Ok((registered_agents, reply_tx)) = rx.recv() {
                    let metrics =
                        collect_metrics(&mut sys, gpus.as_mut(), current_pid, &registered_agents);
                    let _ = reply_tx.send(metrics);
                }
            })
            .expect("failed to spawn system monitor thread");

        Self { tx }
    }

    pub async fn snapshot(&self, registered_agents: Vec<String>) -> Result<SystemMetrics, String> {
        let (reply_tx, reply_rx) = oneshot::channel();
        self.tx
            .send((registered_agents, reply_tx))
            .map_err(|e| format!("system monitor channel closed: {e}"))?;

        tokio::time::timeout(Duration::from_secs(3), reply_rx)
            .await
            .map_err(|_| "系统监控读取超时".to_string())?
            .map_err(|_| "系统监控线程已退出".to_string())
    }
}

fn collect_metrics(
    sys: &mut System,
    gpus: Option<&mut Gpus>,
    current_pid: u32,
    registered_agents: &[String],
) -> SystemMetrics {
    sys.refresh_cpu_usage();
    sys.refresh_memory_specifics(MemoryRefreshKind::nothing().with_ram());
    sys.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing().with_cpu().with_memory(),
    );

    let cpu_usage = sys.global_cpu_usage().clamp(0.0, 100.0);
    let cpus = sys.cpus();
    let cpu_cores = cpus.len();
    let cpu_brand = cpus
        .first()
        .map(|c| c.brand().trim().to_string())
        .filter(|b| !b.is_empty())
        .unwrap_or_else(|| "CPU".to_string());

    let memory_total_bytes = sys.total_memory();
    let memory_used_bytes = sys.used_memory();
    let memory_usage = if memory_total_bytes > 0 {
        ((memory_used_bytes as f64 / memory_total_bytes as f64) * 100.0) as f32
    } else {
        0.0
    }
    .clamp(0.0, 100.0);

    // GPU metrics (real hardware query via sysinfo Gpus / Windows DXGI + PDH)
    let mut gpu_supported = false;
    let mut gpu_usage: Option<f32> = None;
    let mut gpu_name: Option<String> = None;
    let mut gpu_vram_used_bytes: Option<u64> = None;
    let mut gpu_vram_total_bytes: Option<u64> = None;

    if let Some(gpu_list) = gpus {
        gpu_list.refresh(true);
        // Prefer discrete/real GPU over Microsoft Basic Render Driver
        let selected = gpu_list
            .iter()
            .filter(|g| {
                let model_lower = g.model().unwrap_or_default().to_lowercase();
                !model_lower.contains("microsoft basic render")
            })
            .max_by(|a, b| {
                let a_score = a.usage().unwrap_or(-1.0)
                    + if a.total_memory().unwrap_or(0) > 0 {
                        10.0
                    } else {
                        0.0
                    };
                let b_score = b.usage().unwrap_or(-1.0)
                    + if b.total_memory().unwrap_or(0) > 0 {
                        10.0
                    } else {
                        0.0
                    };
                a_score
                    .partial_cmp(&b_score)
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
            .or_else(|| gpu_list.first());

        if let Some(gpu) = selected {
            if let Some(usage) = gpu.usage() {
                gpu_supported = true;
                gpu_usage = Some(usage.clamp(0.0, 100.0));
            } else if gpu.model().is_some() || gpu.total_memory().is_some() {
                // Hardware detected; usage counter may still be initializing or driver-limited
                gpu_supported = gpu.usage().is_some();
            }
            gpu_name = gpu.model().map(|s| s.to_string());
            gpu_vram_total_bytes = gpu.total_memory();
            gpu_vram_used_bytes = gpu.used_memory();
        }
    }

    // Detect active AI/Agent processes cleanly without inflating count
    let mut detected_agents: Vec<AgentProcessInfo> = Vec::new();
    let mut seen_pids = HashSet::new();

    for (pid, process) in sys.processes() {
        let pid_u32 = pid.as_u32();
        if pid_u32 == current_pid {
            continue;
        }
        let proc_name = process.name().to_string_lossy();
        let lower_name = proc_name.to_lowercase();

        let is_agent = AGENT_KEYWORDS.iter().any(|kw| lower_name.contains(kw));
        if is_agent && seen_pids.insert(pid_u32) {
            detected_agents.push(AgentProcessInfo {
                name: proc_name.into_owned(),
                pid: pid_u32,
                cpu_usage: process.cpu_usage(),
                memory_mb: (process.memory() as f64) / (1024.0 * 1024.0),
                source: "process".to_string(),
            });
        }
    }

    // Include any externally registered active agents (e.g. via WebSocket/API registration)
    for reg in registered_agents {
        let trimmed = reg.trim();
        if !trimmed.is_empty() {
            detected_agents.push(AgentProcessInfo {
                name: trimmed.to_string(),
                pid: 0,
                cpu_usage: 0.0,
                memory_mb: 0.0,
                source: "registered".to_string(),
            });
        }
    }

    detected_agents.sort_by(|a, b| {
        b.cpu_usage
            .partial_cmp(&a.cpu_usage)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let active_agents = detected_agents.len();

    let max_load = cpu_usage.max(memory_usage).max(gpu_usage.unwrap_or(0.0));
    let system_status = if max_load >= 85.0 {
        "high".to_string()
    } else if max_load >= 65.0 {
        "elevated".to_string()
    } else {
        "healthy".to_string()
    };

    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    SystemMetrics {
        cpu_usage,
        cpu_cores,
        cpu_brand,
        memory_used_bytes,
        memory_total_bytes,
        memory_usage,
        gpu_supported,
        gpu_usage,
        gpu_name,
        gpu_vram_used_bytes,
        gpu_vram_total_bytes,
        active_agents,
        detected_agents,
        system_status,
        uptime_seconds: System::uptime().unwrap_or(0),
        timestamp,
    }
}
