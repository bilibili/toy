# bilibili Toy — Agent Skill + DSH 插件 + MCP Server

[English](README.en.md) · 简体中文

三种方式让 AI Agent 驱动 B 站 **Toy** 创作者平台：

- **Agent Skill（技能包）** — [`skills/toy`](skills/toy/SKILL.md)，采用 [Agent Skills 规范](https://github.com/agentskills/agentskills)。一条命令即可安装到 Claude Code、Codex、Cursor、DeepSeek Harness 等 50+ 主流 Agent。
- **DSH 插件** — [`dsh/`](dsh/)，[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的插件 bundle，内置完整 Web UI 和 `toy_*` 模型工具。
- **MCP Server 与 Agent Plugins 插件** — [`dsh/packages/toy-mcp`](dsh/packages/toy-mcp/README.md) 基于共享核心提供 stdio MCP Server；根目录 [`plugin.json`](plugin.json) + [`mcp.json`](mcp.json) 按 Agent Plugins 1.0.0 把 Skill 与 MCP 打成一个插件包。

三者都封装官方 [`toy`](https://github.com/bilibili/toy) CLI。Skill 承载文档与工作流；DSH 插件和 MCP Server 共享同一套核心与安全闸门（**预览 → 显式确认 → 提交审核**），把约束落实为代码。

## 目录

- [核心特性](#核心特性)
- [快速开始](#快速开始)
- [Skill](#skill)
- [DSH 插件](#dsh-插件)
- [MCP Server 与 Agent Plugins](#mcp-server-与-agent-plugins)
- [项目结构](#项目结构)
- [开发与贡献](#开发与贡献)
- [License](#license)

## 核心特性

| | Skill | DSH 插件 | MCP Server / Agent Plugins |
|---|---|---|---|
| 定位 | 工作流 + 检查清单 | Web UI + 模型工具 | MCP 模型工具 + Skill（Agent Plugins 包） |
| 安全闸门 | 文档约束 | **代码强制**（预览 → 确认 → 提交、包体指纹、预检拦截） | **代码强制**（与 DSH 共享 `toy-core`） |
| 安装方式 | `npx skills add` | `dsh plugin --profile web add <tgz>` | Agent Plugins 1.0.0 客户端加载目录 / 手动配置 MCP |
| 覆盖 Agent | Claude Code · Codex · Cursor · DSH · … 50+ | 仅 DSH | 支持 MCP 或 Agent Plugins 1.0.0 的客户端 |
| 更新方式 | `npx skills update` | 重新 `add` 新 Release tarball | 替换新 Release 归档 |

### 插件安全模型速览

- **预览 → 显式确认 → 提交审核**：发布只上传包体生成预览链接（纯元信息变更则生成变更计划）；提交审核必须在 UI/模型工具拿到明确的人类确认后，用完全相同的参数 + `--yes` 重跑。
- **包体指纹前置**：预览上传前先为包、封面和图标生成内容指纹（纯元数据更新同样覆盖封面/图标）；若预览到提交之间任一文件被改动或删除，提交会在 `--yes` 之前被拒绝，必须重新准备发布。
- **提交失败不复用令牌**：一次性令牌在执行 `--yes` 前消费；提交失败后面板清掉失效预览，结果未知（断网、超时）时面板和 `toy_submit` 都会提示先在「我的 Toy」或审核记录里确认状态，再决定是否重新准备。
- **本地预检拦截**：上传前先跑预检，ERROR 直接拦截；入口 HTML 体积超限、绝对路径等常见白屏陷阱在上传前就暴露。
- **破坏性操作需要 ticket**：`history clear` 这类 `--yes` 操作，需要 Host 在人类确认后下发一次性 ticket，避免误调用抹掉本地流水。

详细设计见 [`dsh/packages/toy/README.md`](dsh/packages/toy/README.md)。

## 快速开始

### 安装 Skill（适合所有 Agent）

```sh
# 交互式：让 CLI 帮你选择目标 Agent
npx skills add bilibili/toy

# 非交互式，指定单个 Agent
npx skills add bilibili/toy -a claude-code      # 项目内：.claude/skills
npx skills add bilibili/toy -a codex -g         # 全局：  ~/.agents/skills
npx skills add bilibili/toy -a codex            # 项目内：.agents/skills
```

`npx skills` 会扫描仓库顶层 [`skills/`](skills/) 目录下的技能。不带 `-a` 时安装到所有支持的 Agent；只想装某一个就显式指定。DSH 自身监控 `<项目>/.agents/skills`（rank 200）和 `~/.agents/skills`（rank 500），所以 `codex` 目标就是 DSH 能识别的那份。

### 安装 DSH 插件

```sh
dsh plugin --profile web add https://github.com/bilibili/toy/releases/latest/download/bilibili-dsh-toy.tgz
```

锁版本、源码构建与重启说明见 [package README](dsh/packages/toy/README.md#install)。

### 前置条件

| 依赖 | 版本 | 说明 |
|---|---|---|
| DeepSeek Harness | `0.2.1-rc.2`（`0.2.x` 线） | 插件 `engines.dsh` 声明的范围，不兼容的运行时会在加载前被拒 |
| `toy` CLI | 推荐 `v0.8.1+` | 需在主机安装，并完成 `toy login`；`toy upgrade` 升到最新。按功能的版本要求见下方说明 |
| 登录态 | — | 面板的「登录」按钮或 `toy_account action=login` 启动 OAuth |
| Node.js | `22.20+` | 仅 `npx skills` 安装与源码构建需要 |

`toy` CLI 版本按功能区分：

- **实时 Toy 广场**（未登录或没有已发布作品的账号所见消费视角首页上的本周必玩、官号视频）：需要 `v0.8.1+`；更旧的 CLI 会在这里报错并提示升级。
- **通知分类**：`v0.6.8+` 由服务端下发分类列表；更旧的 CLI 退回面板内置的分类名，不报错。
- **发布、更新、列表、统计等其余功能**：仓库没有记录明确的最低版本；旧版本可能缺少新功能，遇到问题先 `toy upgrade`。

## Skill

### 包含什么

| 文件 | 作用 |
|---|---|
| [`SKILL.md`](skills/toy/SKILL.md) | 技能定义 + 铁律、工作流、错误处理 |
| `references/installation.md` | CLI 安装与登录指引 |
| `references/content-checklist.md` | Toy 包内容预检清单（白屏陷阱、HTML 体积限制等） |
| `references/error-codes.md` | CLI 错误码与应对方式 |
| `scripts/toy_doctor.py` | 零依赖静态预检脚本，一键跑清单 |

Skill 的本质是一个目录，内含 `SKILL.md`，frontmatter 带小写连字符 `name`（与目录名一致）和 `description`；详见 [Agent Skills 格式规范](https://agentskills.io/specification)。

### 更新

```sh
npx skills check
npx skills update
```

### 关键原则（摘录）

- **AI 调用一律 `--json`**：人类可读表格会因列宽/超链接渲染变化而崩，`--json` 是唯一稳定契约。
- **发布不是一步到位**：带包体的 `create` / `update` 先不加 `--yes` 跑，拿到 `preview_url` 请用户检查，再**主动发起一次显式确认**，明确拿到「提交」答复后才用同参数 + `--yes` 重跑。
- **先过内容预检再发包**：ERROR 必须修、WARN 必须逐条说给用户听（WARN 不改退出码，汇总行照样 `passed`，不说等于没查）。
- **ZIP 包预检**：以 `./` 开头或包含反斜杠的成员路径也能离线检查，入口和引用文件按包内路径解析。
- **登录态失效只重试一次**：执行 `toy login` 后重试**原命令一次**，仍失败就停下，不循环。
- **破坏性和高风险写操作要确认**：`history clear` 删除本机全部发布记录，`--help-json` 带风险标注的命令（如共享存档的授权、撤销、删除）会波及其他作者和玩家，都必须先确认再执行。
- **通知提醒顺带提**：主任务做完后 `toy notify --new --json` 一次，有新通知就一两句带过并给出链接，没有就不说；查通知失败当没查，不影响用户本来要做的事。
- **Deploy Token 只交付一次**：创建后把 token 原样给用户一次，提醒存进 CI 密钥配置，不写进文件、日志或之后的回复。

完整铁律与 8 个典型工作流（首发、更新、统计、发布记录消歧、视频绑定、共享存档、CI 部署凭证、广场浏览）见 [`SKILL.md`](skills/toy/SKILL.md)。

## DSH 插件

[`dsh/`](dsh/) 是一个轻量 pnpm workspace，用于构建 [`@bilibili/dsh-toy`](dsh/packages/toy/package.json)。DSH 加载后，左侧栏会出现 **bilibili Toy** 面板入口。

### Web UI 功能一览

| Tab | 能做什么 |
|---|---|
| **首页** | 按访问者身份展示：创作者看到发布/更新主按钮、账号数据概览（昨日 PV/UV、近 7 天有数据日均/峰值 UV、作品概况、互动）和作品墙；未登录或没有已发布作品的账号看到消费视角首页：通过 CLI 实时读取的 Toy 广场本周必玩、官号视频 feed、登录/创作入口和 Toy 权限申请入口 |
| **发布/更新** | 四段式表单：目标与包、展示信息、访问与活动、预检与预览；可搜索的目标选择器、带历史建议的包体/封面/图标路径、内联校验、本地预检（ERROR/WARN）、**生成预览**；底部固定操作条汇总当前状态并承载预检/生成/提交；提交前仍需勾选「我已检查预览」 |
| **我的 Toy** | 我账号下的全部 Toy（每次 50 条拉取、每页 20 张；超过 1000 个时只加载前 1000 个并给出提示）。支持按标题/slug/ID 搜索、按状态筛选、按更新时间/创建时间/名称排序；选中后打开线上页、看统计、进入更新、复制链接/ID/slug；密码访问的 Toy 会说明平台不向 CLI 返回已有密码，并提供发布平台入口去查看/重置；插件不读取、不存储密码；空状态带发布入口 |
| **数据** | 默认按昨日 PV 降序的排行榜：一行一个 Toy，带该 Toy 的最近趋势和窗口合计，点行进入详情；详情含可搜索选择器、PV 折线 + UV 柱状的混合趋势图（带 Y 轴刻度与悬停当日读数）、次日留存与互动汇总、7/30/90 天窗口、可直达线上页 |
| **历史记录** | 本地发布/更新流水；按标题/路径/ID 搜索；复制路径、「用此路径发布」；清空需要两步确认 |
| **通知** | `toy notify` 通知列表（分类筛选取自服务端下发的分类表），含标题、正文、时间与操作链接；只读，不会清除平台未读角标 |
| **答疑论坛** | 在浏览器打开公开的 Toy 创作者答疑论坛；弹窗被拦截时保留链接卡片兜底 |
| **审核人工客服** | 点击后打开企业微信客服对话，处理审核相关问题 |
| **更多信息** | 公开 Toy 权限、FAQ、SDK、CLI、使用手册、运营白皮书、Toy 广场的链接卡片；每一项都在浏览器打开。不内嵌页面、不抓取未公开接口、不托管登录态 |

顶部栏显示登录账号与 UID、反色 **关注官号** 按钮（跳哔哩哔哩Toy主页），以及刷新、登录/登出和「维护」入口；解析到的 `toy` 二进制路径、CLI 版本与升级、Skill 卡片都收进「维护」弹窗（首页也保留了 Skill 卡片的折叠入口）。审核人工客服与答疑论坛都直接在浏览器打开。本周必玩和官号视频由 `toy plaza` 实时读取（需要 toy CLI ≥ v0.8.1），不再维护静态快照。

发布/更新时的访问密码只传给 CLI，在所有网络负载、摘要与确认弹窗中都会被掩码（`••••`），不会进入模型 transcript。CLI 不会返回已有密码；插件不读取浏览器 cookie、不托管网页登录、不存储密码，密码访问的 Toy 只提供发布平台入口去查看/重置。

### 模型工具

同一套 Host 实现还向模型暴露了 `toy_*` 工具，与 Web UI 共享同一套安全闸门——不会出现 UI 拦住了而工具端漏过的情况。

### 插件不内嵌 Skill

插件不会附带自己的 Skill 副本。Skill 通过上面的 [Skill](#skill) 一节单独安装/更新。面板里的 **Skill** 卡片会展示已安装版本（skills CLI 的 lock 文件哈希）、内容哈希与更新时间，并提供安装/更新入口（运行固定命令、显示输出，不接收自由参数）。

### 配置

所有配置项均可选，默认值以 [`cordis.patch.yml`](dsh/packages/toy/cordis.patch.yml) 注释为准。

| 字段 | 默认 | 作用 |
|---|---|---|
| `binary` | `''` | `toy` 二进制路径；空则先查 PATH，再到 `~/.local/bin/toy` |
| `timeoutMs` | `60000` | 只读 CLI 调用超时 |
| `uploadTimeoutMs` | `600000` | 包体上传与提交超时 |
| `loginTimeoutMs` | `300000` | 浏览器 OAuth 等待超时 |
| `maxOutputBytes` | `8388608` | 单次调用捕获的 stdout/stderr 上限 |
| `precheck` | `block` | `block` / `warn` / `off` |
| `pendingTtlMs` | `1800000` | 预览 → 提交的有效期窗口 |
| `agentsHome` | `''` | 扫描/安装 Skill 的 agents 根目录；空 = `$DSH_AGENTS_HOME` 或 `~/.agents` |
| `skillAgent` | `codex` | `npx skills add` 使用的 agent 名（决定安装路径） |
| `skillTimeoutMs` | `180000` | Skill 安装/更新超时 |
| `env` | `{}` | 传给 `toy` 进程的额外环境变量 |

CLI 进程继承环境时会按变量名分段剔除凭据（`DSH_*` 及含 `KEY`/`TOKEN`/`SECRET`/`PASSWORD`/`CREDENTIAL`/`COOKIE`/`AUTH` 段的变量均不透传，`TOKENIZERS_PARALLELISM`、`AUTHOR` 这类非凭据名称保留），缺什么通过 `env` 显式补充。

### 已知限制

- **包体路径必须是主机路径**。浏览器端还不能从页面拖拽上传，Wizard 接收的是 dsh 所在机器上的目录 / `.zip` / `.html` 路径（历史建议可辅助填写）。
- **纯元信息更新没有预览链接**。CLI 本身不为这类更新生成预览，确认弹窗会展示计划变更的字段。
- **slug 发布后不可改**。更新时拒绝 `slug`；换地址只能删除重建，本 bundle 不做这件事。
- **预检不是最终权威**。上传大小上限跟账号有关，本地不强制，由服务端/CLI 决定。
- **Skill 安装位置有优先级**。项目级（`.agents/skills`）高于用户级（`~/.agents/skills`）；面板卡片更新的是全局作用域，项目内的需自行运行 `npx skills`。

## MCP Server 与 Agent Plugins

DSH 与 MCP 共用 [`dsh/packages/toy-core`](dsh/packages/toy-core) 中的 Harness 无关核心：CLI 进程边界、预检、包/封面/图标指纹、pending store、发布/提交/清史闸门和 `toy_*` 工具契约。DSH 插件保留自己的 Cordis 入口、Typert Remote、Web UI 和 tool cards；[`dsh/packages/toy-mcp`](dsh/packages/toy-mcp/README.md) 是独立的 stdio MCP Server，向模型暴露同样的 8 个 `toy_*` 工具与返回结构。

- **确认通道**：优先使用 MCP `elicitation/create`；客户端不支持时打开只绑定 `127.0.0.1` 的一次性浏览器确认页（校验 `Host`/`Origin`/`Sec-Fetch-Site`，页面内容来自 Host 侧 pending 数据，nonce 不进工具输出或日志）。两者都不可用时 fail closed，绝不提交。
- **登录**：`toy_account action=login` 立即返回授权 URL，之后用 `toy_account action=status` 轮询，不阻塞工具调用。
- **Agent Plugins 1.0.0**：根目录 [`plugin.json`](plugin.json) + [`mcp.json`](mcp.json) 按规范的固定路径打包 `skills/toy` 与 `mcp/server.js`；`npx skills add bilibili/toy` 渠道保持不变。CI 在 `agent-plugin-v*` tag 上构建干净的目录归档（`bilibili-toy-agent-plugin-<version>.tar.gz` / 稳定名 `bilibili-toy-agent-plugin.tar.gz`），不把整个仓库或生成物提交进 git。
- **前置条件**：MCP Server 需要宿主机 Node.js 22+、已安装并登录的 `toy` CLI（与 DSH 相同）；其余环境变量配置见 [toy-mcp README](dsh/packages/toy-mcp/README.md)。
- **Web UI 不在 Agent Plugins 规范内**：其他 harness 得到的是 Skill + MCP 工具，不是 DSH 面板；DSH 继续使用原生插件，其 tarball 仍不内嵌 Skill。

```sh
# 本地验证 Agent Plugins 清单与固定路径
node scripts/build-agent-plugin.mjs --check

# 构建单文件 MCP Server（Agent Plugins 归档使用）
pnpm --dir dsh --filter @bilibili/toy-mcp build
```

## 项目结构

```
plugin.json               # Agent Plugins 1.0.0 清单（Skill + MCP）
mcp.json                  # Agent Plugins MCP 配置（stdio，node ${PLUGIN_ROOT}/mcp/server.js）
mcp/
  server.js               # 本地 checkout 启动器；Release 归档中替换为打包后的单文件 server
scripts/
  build-agent-plugin.mjs  # Agent Plugins 校验与归档目录组装
skills/
  toy/
    SKILL.md              # 技能定义（YAML frontmatter: name, description）
    references/           # 按需加载的支持文档
      installation.md
      content-checklist.md
      error-codes.md
    scripts/
      toy_doctor.py       # 零依赖静态预检脚本
tests/                    # toy_doctor.py 的标准库 unittest 回归（不随 Skill 分发）
dsh/
  package.json            # 私有 pnpm workspace（构建/测试工具链）
  packages/toy-core/      # @bilibili/toy-core：Harness 无关核心 + 共享工具契约
  packages/toy/           # @bilibili/dsh-toy：DSH 适配器（Host、Web UI、tests）
  packages/toy-mcp/       # @bilibili/toy-mcp：stdio MCP 适配器与单文件构建
  packages/dsh-typert-protocol/  # 构建目标使用的 vendored Typert 协议
.github/workflows/        # CI：DSH 插件 / Agent Plugins 的构建、测试与 Release
```

## 开发与贡献

```sh
pnpm --dir dsh install    # 安装构建/测试工具链
pnpm --dir dsh check      # 构建 + 全部 workspace node:test 套件（fake-toy.mjs，不碰真实平台）
node scripts/build-agent-plugin.mjs --check   # 校验根 Agent Plugins 清单/固定路径
python3 -m unittest discover -s tests -p 'test_*.py' -v   # toy_doctor.py 回归（零依赖、离线）
```

贡献者与 AI Agent 的工作规则、验证手册与 Release checklist 见根目录 [`AGENTS.md`](AGENTS.md)；插件开发另见 [`dsh/AGENTS.md`](dsh/AGENTS.md) 和 [`dsh/packages/toy-mcp/README.md`](dsh/packages/toy-mcp/README.md)。

**重要约束（摘录）**

- 永远不要用 Toy 写命令（publish / update / submit / bind / shared-storage 写入 / history clear / login / logout）打真实平台；测试统一使用 `fake-toy.mjs` + 一次性 `DSH_HOME`。只读查询（list / stats / history）允许。
- `skills/toy` 是唯一 Skill 副本：DSH 插件不内嵌它；Agent Plugins 归档从同一目录打包，不要新增 `skill/` 副本或为 Skill 增加构建步骤。
- 不提交 `dsh/packages/toy/lib/`、`dsh/packages/toy-mcp/dist/`、`release/`、`node_modules/`、`*.tgz` 等生成/安装产物。
- 不走 npm 发布渠道；CI 使用自动 `GITHUB_TOKEN` 创建 Release。
- 不推 tag、不 force-push `main`、不合并 PR，除非人类明确要求该操作。

## License

[MIT](LICENSE)
