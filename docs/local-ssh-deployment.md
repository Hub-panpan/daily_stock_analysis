# 本地 Mac 经 SSH 隧道提供公网访问

当前部署入口为 https://home.iwuqing.cn 。运行链路：

浏览器 → 47.94.153.45 Nginx HTTPS → 127.0.0.1:18006 → SSH 反向隧道 → Mac 127.0.0.1:8001。

项目使用现有生产模式：前端构建到 `static/`，由 `server:app` 同时托管页面和 `/api`，不依赖 Vite 开发服务，也不占用情侣空间的 8000/5173。

## 项目部署日志

### 2026-11-24：确认现有公网访问通道

用户确认以下通道已部署，后续维护以此作为当前部署拓扑：

```text
浏览器
  → 47 服务器 Nginx HTTPS
  → 服务器 127.0.0.1:18006
  → SSH 反向隧道
  → 本地 Mac 8001（前端页面 + 后端 API）
```

本条为用户确认的部署记录，未在本次记录过程中重新执行连通性验证或修改运行配置。

## 本机服务

部署参数保存在用户级 LaunchAgent 中，不写入通用应用默认值：

- `~/Library/LaunchAgents/cn.iwuqing.dsa-home.web.plist`：通过 `main.py --serve-only --host 127.0.0.1 --port 8001` 启动本地 Web/API，保留已配置的调度，不在启动时立即分析。
- `~/Library/LaunchAgents/cn.iwuqing.dsa-home.tunnel.plist`：SSH 隧道，远端仅监听回环地址。
- `~/Library/Logs/dsa-home/`：运行日志。

LaunchAgent 在当前用户登录时启动，退出后自动重启；Mac 休眠、关机、断网或用户未登录时不保证公网可用。

部署使用已有配置 `ADMIN_AUTH_ENABLED=true` 和 `TRUST_X_FORWARDED_FOR=true`。初始管理员密码保存在 `~/.config/dsa-home/admin-password.txt`，仅当前用户可读；凭据哈希由项目现有认证模块管理。登录后可在页面修改密码，修改后该初始密码文件不再代表当前密码。

## 更新与验证

在 `apps/dsa-web/` 执行 `npm run build` 更新前端；后端更新后执行：

```sh
launchctl kickstart -k gui/$(id -u)/cn.iwuqing.dsa-home.web
curl --fail https://home.iwuqing.cn/api/health
curl --fail https://home.iwuqing.cn/api/v1/auth/status
```

认证状态应为 `authEnabled: true`、`passwordSet: true`，未登录访问受保护 API 应返回 401。不要将密码、私有 `.env` 或认证 Cookie 放入公开日志。

## 服务器与回滚

服务器域名配置为 `/etc/nginx/sites-available/home.iwuqing.cn`。切换前的备份位于同目录的 `home.iwuqing.cn.before-dsa-*`。当前 HTTPS 配置将整个站点转发至 18006，并关闭代理缓冲以支持流式响应。

要停止本次部署，先用 `launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/cn.iwuqing.dsa-home.tunnel.plist` 和对应 web plist 卸载本机服务。恢复域名备份后执行 `nginx -t`，通过后再 reload Nginx。旧 18080 前端和 8001 后端保持此前停用状态，单独恢复域名配置不会恢复旧应用。

本机 `.env` 修改前备份位于 `~/.config/dsa-home/env.before-home-*`；如需恢复配置，应仅合并本次涉及的两个配置项，避免覆盖之后的其他修改。

## Codex CLI 主渠道的启动环境

当 `GENERATION_BACKEND=codex_cli` 时，Web LaunchAgent 的 `EnvironmentVariables.PATH` 必须包含本机 `command -v codex` 返回的可执行文件所在目录。LaunchAgent 不读取交互终端的 `.zshrc`，仅在终端中能运行 Codex 不代表后台服务可以找到它。

本次部署在用户级 plist 中记录检测到的 Codex 目录，并保留 Homebrew 和系统命令目录；应用代码与通用配置中不写入本机安装路径。使用同一 macOS 用户的现有 Codex 登录态。可在终端用 `codex login status` 检查登录情况。

修改 plist 后必须先 `launchctl bootout` 再 `launchctl bootstrap` 同一个 web plist，确保新的环境被载入；只重启旧作业不保证更新已加载的配置。Codex 应用移动或更换安装位置后，需同步更新该 PATH。

### 2026-11-24：侧边栏宽度微调

桌面宽屏布局的共用导航侧边栏从 112px 加宽至 144px，为导航文字留出更多空间；首页及其他共用页面同步生效，移动端抽屉宽度不变。菜单图标与文字统一左对齐，主题和语言菜单沿用相同对齐方式。
