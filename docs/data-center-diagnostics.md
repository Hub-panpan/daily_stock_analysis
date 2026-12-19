# 数据中心

Web 数据中心位于 `/data`，用于查看数据源能力、数据集质量与运行时优先级。概览使用 `GET /api/v1/data/overview`，不读取系统配置原始值，也不自行拼接 screening、provider 或配置探针。

## 本地日线

点击「检查行情」调用 `GET /api/v1/data/daily-quality`。范围为最近 30 个自然日窗口内有记录的沪深京六位代码，ETF 按项目代码前缀识别。核对最近五个已收盘交易日，从窗口内首次观测开始计算缺口。量价异常包括价格非正、开收盘超出高低区间、成交量为负或字段非有限值。停牌、上市时间及复权口径需另行核实。

「补齐缺口」调用 `POST /api/v1/data/daily-quality/{code}/repair`，重新检查该代码，从数据源请求对应时段，仅插入通过校验的缺失日期。重复日期跳过，已有行保留。交易日历不可用时返回 503。补齐后重新检查，未取得有效行情的日期继续显示。

## 页面内容

- Provider 能力：卡片展示运行状态及 `dataset_markets` 给出的精确数据集/市场支持关系；页面顶部汇总已配置的 Provider 数量，不在卡片中单独展示 enabled/configured 标志。
- 数据集质量：`ok`、`degraded`、`partial`、`unconfigured`、`unavailable`、`unknown`、`stale`，以及当前来源、最近成功时间和脱敏诊断。
- 路由优先级：每个运行场景的 provider 顺序及其配置来源。
- Overview warnings：接口认为需要关注、但不应阻断其他块展示的警告代码。

## 状态边界

- 页面不会根据“已知 provider 名称”把冷启动状态推断为 `ok`；后端返回 `unknown` 时原样展示。
- 页面不会把 Provider 的 `markets` 与 `datasets` 计算笛卡尔积；精确支持范围以 `dataset_markets` 为准。
- 多市场数据集使用不同 provider 时，顶层 `source` 合法地为空；页面会读取 `coverage.markets`，按市场展示实际来源，而不是显示成 `--`。
- Overview 请求失败时整页显示可重试错误；接口成功但 provider/dataset 均为空时显示 empty 状态。
- 单个 provider 或 dataset 的 `partial`、`unknown`、`stale`、`unavailable` 只影响对应条目，其余条目继续展示。

## 安全边界

该页面不调用 `/api/v1/system/config`，不展示 API Key、Token、Cookie 或原始环境变量。需要修改配置时仅跳转到 Settings，由现有配置脱敏和权限边界负责处理。

## 验证与回滚

前端测试使用与 `DataCapabilityOverviewResponse` 同形的 payload，覆盖 success、cold-start unknown、warning、empty、error 和 retry。回滚页面时可移除 `/data` 路由、导航、API/type、页面及文档；后端 capability 契约不受影响。

## 浏览器验收

`cd apps/dsa-web && npx playwright test --config playwright.fixture.config.ts` 使用固定 API fixture 渲染真实页面，不依赖后端服务或密钥。CI 的 `web-gate` 安装 Chromium、执行验收，并将截图上传为 `web-ui-evidence-<head SHA>` artifact（保留 30 天）；截图不提交到仓库。该验收验证页面交互和展示，不代表实时 provider/LLM 可用性。

桌面导航在短窗口中仅滚动链接列表，主题、语言与退出控件保留在可见区域；主题菜单不进入滚动裁剪容器。浏览器验收包括 1280×720、认证与选股均开启时的设置/退出可达性、主题菜单及取消退出。
