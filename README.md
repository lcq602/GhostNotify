# GhostDisplay 0.2.0

GhostNotify 仓库中的 Windows 桌面通知中心。可以把看板停在屏幕边缘，接收 RSS、消息中转服务、WebSocket 和 HTTP 消息，也可以直接记录本地提醒。

## 使用便携版

解压整个 `GhostDisplay-0.2.0-windows-x64.zip` 后运行 `GhostDisplay.exe`。若压缩包中包含 `WebView2Loader.dll`，请与程序放在同一目录。需要 Windows x64 和 Microsoft Edge WebView2 Runtime。若已运行旧版，先从托盘退出旧版。程序使用单实例模式。

第一次启动会显示山景时钟和四条使用提示。点击右上角齿轮打开「我的看板」。可以切换系统监控、OKX 行情或仅消息模式，选择主题和强调色，也能开启紧凑列表。已保存的旧版看板模式会保留。

| 操作 | 使用方法 |
| --- | --- |
| 展开或收起 | 默认 Alt+G。也可点击或悬停在贴边提示条上 |
| 鼠标穿透 | 默认 Alt+Shift+P。可按住 Alt 临时操作，或从托盘恢复 |
| 新建提醒 | 先聚焦看板，再按 Ctrl+N 或点击「新建」。选择立即、5 分钟、15 分钟、1 小时、3 小时或明天此时 |
| 稍后提醒 | 悬停已有消息并点击闹钟可延后 15 分钟。也可进入详情选时间。在「稍后」中可移回收件箱 |
| 免打扰 | 点击顶部铃铛，选择 15、30、60 或 120 分钟。继续收信，暂停声音和自动展开 |
| 查找消息 | Ctrl+F 搜索标题、来源或正文。可叠加未读、置顶或来源筛选。Esc 返回 |
| 消息源操作 | 先筛选来源，再右键「来源」菜单。可标记已读、清理或立即同步 |
| 清理消息 | 清理已读保留置顶和待提醒消息。单条删除或批量清理后 7 秒内可以撤销上次操作 |

定时提醒由应用本地处理。程序完全退出时不会唤醒电脑或弹出系统通知，过期的提醒会在下次启动时回到收件箱。运行期间可以收起窗口，程序会继续在托盘工作。

## 接入与数据

- 在设置中配置 RSS 或 Atom。每个订阅响应解压后上限 4 MiB，同时最多处理 4 个订阅。自动同步不播放提示音。
- 「MQTT 消息服务」使用 GhostNotify 的 HTTP 和 WebSocket 中转协议，需提供兼容的中转服务。开发者指南中的令牌是占位符。
- 通用 WebSocket 和 HTTP 接口支持单条消息、数组或 `{"messages": [...]}`。建议发送稳定的全局唯一 `id`。HTTP 端点需允许来自应用的跨域请求。重发相同 ID 会保留本地已读、置顶和稍后提醒状态。
- 新安装默认不启用行情请求。切换到 OKX 后，显示面板时会按设置刷新。监控数据取自本机，GPU 读数取决于驱动支持。
- 桌面数据目录为 `%APPDATA%\com.tauri-app.datacard`，沿用原版标识。备份时请先退出程序。配置、窗口位置、消息和 RSS 去重记录分别保存在 `settings.json`、`window_state.json`、`messages.json`、`rss_seen.json`。最多保留 200 条消息，优先保留待提醒、置顶和未读。
- 配置文件中的令牌仍为明文。请妥善保管数据目录，不要将其加入版本控制。浏览器预览使用 localStorage，仅适合测试数据。

示例消息

```json
{
  "id": "build-2026-12-13-01",
  "source": "CI",
  "title": "构建完成",
  "content": "可以开始验收。",
  "category": "dev",
  "priority": "normal",
  "timestamp": "2026-12-13T09:00:00+08:00"
}
```

## 开发与测试

使用 Node.js 24、npm、稳定版 Rust（2024 edition）、Windows C++ 构建工具和 WebView2。默认建议 MSVC 和 Windows SDK，也可使用匹配的 x64 MinGW-w64 工具链。项目依赖 Windows 注册表和桌面 API。

```powershell
npm ci
npm run tauri -- dev
```

只看前端可运行 `npm run dev`。主界面地址为 `http://127.0.0.1:1420/`，设置页为 `http://127.0.0.1:1420/?view=settings`。系统监控、托盘、全局快捷键和原生网络请求需在桌面端验证。

```powershell
npm run check
npm run test:ui
cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --locked -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --locked --lib
npm run build:portable
```

界面测试默认使用 Edge，可设置 `BROWSER_CHANNEL=chrome`。运行 `build-exe.bat` 也可生成便携版。脚本不会关闭正在运行的进程。原始二进制文件名仍是 `datacard.exe`，便携目录、ZIP 和 SHA-256 校验文件在 `release` 下。
