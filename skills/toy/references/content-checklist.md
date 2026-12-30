# 内容自检清单（发布前）

下面这些是 Toy 平台特有的注意事项——包能传上去、审核也可能过，但页面在 `https://www.bilibili.com/toy/<slug>/` 下会白屏 / 404 / 链接错乱。**create / update 带包体前，先按本清单过一遍**（能跑 `toy_doctor.py` 就先跑，见末尾）。

规则按「官方 FAQ 明说的」+「踩坑攒出来」两类标注。官方 FAQ 见 https://www.bilibili.com/toy/publish/guide（FAQ 内容随版本更新，以线上为准）。

## 1. 资源路径：绝对路径 = 白屏（最高频）

页面实际跑在 `/toy/<slug>/` 子路径下，所以 `/assets/app.js` 会解析到**站点根**而不是包内，导致白屏 / CSS·JS 404 / 图片丢失。

- 用相对路径：`./assets/app.js` 或 `assets/app.js`，不要 `/assets/...`。
- 构建工具设相对 base：
  - Vite：`base: "./"`
  - Webpack：`output.publicPath = "./"`
  - Vue CLI：`publicPath: "./"`
  - CRA：`"homepage": "."`
- JS 里也别用根绝对跳转 `location.href = "/xxx"`，要么拼完整 Toy URL，要么用相对路径。

（官方 FAQ Q1 明说；构建工具配置是踩坑补充。）

## 2. hash：「hash 路由」和「页内锚点定位」都可用 —— 分清概念别混淆

这两件事容易打架，分清楚（**都支持，历史上「锚点不支持」的说法已过时**）：

- ✅ **前端路由的 hash 模式**（如 Vue Router / React Router 的 `#/page` 形式路由）**是推荐的**，兼容性最好：路由都在 `index.html` 内以 `#/xxx` 完成，直接访问 / 刷新都不会 404。
- ⚠️ **history 模式**（`/page2` 这种真实路径路由）：每条路由路径都得对应包内**真实存在的 HTML 文件**，否则刷新 / 直达会 404。要么改 hash 模式，要么为每条路由产出对应 HTML。普通页面间跳转用相对路径即可（如 `./page2.html`）。
- ✅ **页内锚点定位** `<a href="#section">` 跳到同页 `id="section"` 的元素 **已支持**：点击后浏览器在当前页面内解析 fragment、正常滚动定位，无需额外处理。（想要平滑滚动可自行用 JS 增强：`document.getElementById("section")?.scrollIntoView({ behavior: "smooth", block: "start" })`。）
- ⚠️ 慎用 `location.hash` / `history.pushState` / `history.replaceState` 直接改 URL 做页内导航，可能破坏分享与定位。

如果项目自行设置了 `<base href>`，在预览中确认页内锚点仍指向当前页面。

## 3. 发布包检查

### 3.1 包结构与入口

- ZIP **根目录或恰好一个一级子目录**下必须有 `index.html`。多个一级 `index.html` 会有歧义，挑一个当包根。
- 这个入口 `index.html` **解压后不能超过 1MB**，超了提交直接被拒（硬上限，见 §8.1）。
- 框架项目**只传构建产物**（`dist` / `build`），不要传源码（`src/`、`package.json` 那一坨）。先 `npm run build`，确认产物里有 `index.html`。
- 上传支持 `.zip` / `.html` / `.htm` / 文件夹（文件夹会自动打包）。
- 别把 `.git`、`node_modules`、`__MACOSX`、`.DS_Store` 这类打进包里。
- 旧项目里的 `toy.yaml` 只作本地兼容线索读取，不是页面资源，别打进上传包（`toy_doctor.py` 已自动排除）。

（官方 FAQ Q6/Q7/Q11。）

### 3.2 资源命名与缓存复用

**这条 WARN 不阻断发布。** 对可以改名的静态资源，建议在构建时把内容指纹（content hash）写进文件名。内容没变时尽量保留原名，内容变了就换名并更新引用，方便浏览器复用已有缓存。

例如，让构建工具把 `game.js` 输出为 `game.a1b2c3.js`，同步生成 `<script src="./game.a1b2c3.js"></script>`。在 URL 后加 `?v=时间戳` 无法替代内容指纹。它只改变请求地址，每次构建都更新时间戳还会让内容没变的文件也换地址。

#### 如何说明预检结果

预检逐个检查包内除根目录 `toy.json` 以外的非 HTML 文件，包括页面没有直接引用的文件。`*.map`、`README.md`、`LICENSE`、`robots.txt` 和 `build-info.json` 等辅助文件如果没有可识别的内容指纹，也计入数量和合计体积，只在示例中排到最后。预检能识别 `app.a1b2c3.js.map` 这类带指纹的文件名。

`toy_doctor.py` 只按文件名识别常见指纹，不比较不同版本的内容，也不查询平台缓存。它可能漏掉自定义指纹，也可能把普通文件名当作指纹。**报告中的合计体积是本地文件大小之和，ZIP 按解压后计算。不能用它估算实际下载量或节省的流量。**

向用户说明时，用报告里的实际数量和一两个文件名。下面以两个资源为例。

> 本地预检没有在 `game.js` 和 `intro.mp4` 这两个文件名中识别出内容指纹。如果这两个文件经常更新，建议在构建时让文件名随内容变化，并同步更新引用，方便复用缓存。这条建议不影响生成预览。

即使没有这条 WARN，也不能保证线上缓存命中。

#### 看构建结果，优先检查大文件和经常更新的资源

打开准备上传的 `dist/` 或 `build/`。即使看到了 `assets/index-Ct-l33m_.js`，也要单独检查脚本、样式、图片、音视频、字体、JSON 等文件，特别是从静态目录直接复制的资源。

| 工具 | 建议核对 |
| --- | --- |
| Vite | 默认应用构建通常给模块图中输出的 JS、CSS 和独立静态资源加指纹。`public/` 文件原样复制，HTML 中的经典脚本（如 `<script src="./game.js"></script>`）也需单独检查。 |
| webpack 5 | 入口 JS 可用 `output.filename: '[name].[contenthash].js'`。另查异步加载的 JS、CSS 提取插件和资源模块的输出文件名。 |
| Rollup | 入口可用 `output.entryFileNames: '[name]-[hash].js'`。另查 `chunkFileNames`、`assetFileNames` 和单独复制的文件。 |

#### 用户希望优化时

先核对辅助文件是否需要随包发布。例如，只在本地调试时使用的 source map（`*.map`）可以在构建时单独保存，并让构建工具同步处理引用。确认无需发布后再从打包范围中排除。保留需要随包分发的许可声明，别为了消除 WARN 改动必须使用固定路径的文件。

1. 优先让构建工具处理引用关系明确的资源。经典脚本可保留原有加载方式，只替换引用路径。直接改成 `type="module"` 可能改变作用域和执行时机。
2. 在构建阶段生成新文件名，同步更新 HTML、CSS 和 JS 里的引用。旧项目有大量固定文件名时，优先在构建流程中批量处理。输出到新目录或新 ZIP，保留原包，避免手工修改压缩产物。
3. 对比两次构建，确认改过的资源换了文件名，引用指向新文件，没改的资源尽量保持原名。重新运行预检，再在预览中检查图片、音视频和按需加载的内容。

动态拼接的路径、运行时 `import()`、Service Worker、manifest 和需要固定地址的文件要单独验证。引用关系不清楚时保留原名。即使没找到静态引用，也不要自动删除 `build-info.json`、`robots.txt` 等文件。

#### 按需拆分稳定依赖

如果只改一行业务代码就让第三方库所在的大文件也换名，可以尝试把稳定依赖拆成独立文件。使用支持 Rollup 配置的 Vite 版本时，可按项目需要配置 `manualChunks`。

```js
// vite.config.js
import { defineConfig } from 'vite'

export default defineConfig({
  base: './',            // 这条是必须的，见 §1
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) return 'vendor'
        }
      }
    }
  }
})
```

拆分后再次构建，确认只改业务代码时依赖文件的名称保持稳定，并在预览中验证加载顺序和功能。

### 3.3 作品声明与投票

仅在需要声明时创建小写 `toy.json`。与 `index.html` 一起放入打包根目录，使用 UTF-8，大小不超过 1 MiB。上传整个目录或 ZIP，单独上传 HTML 会遗漏声明。

```json
{
  "$schema": "https://s1.hdslb.com/bfs/seed/toy/app/sdk/schema/v1/toy.schema.json",
  "schemaVersion": 1,
  "poll": {
    "questions": [
      { "id": "favorite", "options": ["a", "b", "c"], "maxSelections": 2, "resultVisibleTo": "voters" }
    ]
  }
}
```

- `$schema` 供编辑器补全，已有声明可省略。`schemaVersion` 必填。题目与选项展示文案放在页面中。
- 题目代号和选项代号使用 1–64 个英文字母、数字、短横线或下划线。同一作品的题号、同一道题的选项均不能重复或仅大小写不同。默认最多 50 题，每题 2–20 个候选项，额度可分别放宽。
- 每票默认选 1 项，须满足 `1 ≤ minSelections ≤ maxSelections ≤ 20`。最少选择数须小于选项数，最多选择数不能超过选项数。使用 `everyoneAfterClose` 时填写带时区的 `poll.closeAt`。
- 预览不能投票。上线后可用 `submitPollVote` 提交、`getPollResults` 按题查询或 `getAllPollResults` 查询全部结果。不要自动产生测试票。

## 4. 封面（poster）与图标（icon）是两回事

- **封面（`--poster`）**：列表卡片/详情头图用的大图。格式 `.png` / `.jpg` / `.jpeg`（官方）；建议 **4:3 横图**（约 `1200x900`），竖图在卡片里会被裁剪难看；优先**本地图**，别用远程热链（可能失效或显示成通用图）。
- **图标（`--icon`）**：另一个独立字段，不是封面的小尺寸版本，别把同一张图两边混着传。格式 `.png` / `.jpg` / `.jpeg`；另有体积与边长上限，取值**以 `--help-json` 的 flag usage 为准**。CLI 按**图片内容**校验，改扩展名不改内容是没用的。
- 两者都在打包上传前就近校验，不会传完才失败。

（封面格式出自官方 FAQ Q7；比例/本地图是踩坑补充。icon 的体积/边长上限由 CLI 校验，取值看 `--help-json`。）

## 5. slug（页面地址）发布后不可改

- 服务端实际约束：只含**字母、数字、下划线、连字符**（`[A-Za-z0-9_-]`），最长 **64 字节**。首字符无限制。
- 风格上建议小写连字符（lowercase-hyphen-case），便于分享 —— 但这是偏好，不是服务端规则。
- **发布后地址不可修改**，要换地址只能删了重发。所以 update 时**保留原 slug**，别为改名走删除-重建（除非用户明确要换地址）。

（官方 FAQ Q8。）

## 6. 发布≠立即可见；分享带 index.html

- 提交后进审核，通过才上线。审核四态：**审核中 / 已发布 / 未通过（看拒绝原因改了重提）/ 超时（可重提）**。别跟用户承诺「发完马上能开」。
- 分享时使用完整地址 `https://www.bilibili.com/toy/<slug>/index.html`。只发目录地址可能导致访问失败。

（审核流程/四态出自官方 FAQ Q3/Q4；带 `index.html` 是踩坑补充。）

## 7. 用了云存储 / 共享存档 / 排行榜：调用节奏

页面能打开时，SDK 请求仍可能因调用过于频繁而失败。发布前检查请求发起的时机和频率。

调用频率分两层限制：
- **按 Toy**：同一个 Toy 的全部玩家共享一份额度，上线后玩家越多，单人能摊到的请求越少。
- **按玩家**：同一个玩家也有单独的上限。进页面时同时发出一批请求、定时轮询这类写法，即使玩家不多也会被拦，自己预览时就可能撞上。

超限的请求被拒，SDK reject，错误 `type` 为 `http_error`、`code` 为 `307044`（「请求过于频繁，请稍后再试」）。

涉及的能力：`getCloudStorage` / `setCloudStorage` / `removeCloudStorage` / `getSharedStorage` / `setSharedStorage` / `removeSharedStorage` / `submitScore` / `getRankList` / `getMyRank`。充电、内容检测、身份令牌等其他限流接口的做法见官方 SDK 文档「频率限制与最佳实践」。

> 具体限制以官方 SDK 文档为准。避免写死请求频率，遇到限流时按下面的建议退避重试。

五条形态要求（与官方 SDK 文档「频率限制与最佳实践」同源）：

1. **云存储当存档，不当内存**：游玩中先读写页面内存变量，只在结算、过关、页面隐藏这类关键节点落盘。不要每次得分、每次点击都写。
2. **批量代替循环**：一次 `setCloudStorage` 带多个键值对、一次 `getCloudStorage` 带多个 key，不要 `for` 循环逐 key 调，也不要在进页面时用 `Promise.all` 同时发出多个单 key 请求。
3. **读结果本地缓存，不轮询**：榜单和存档拉一次后本地复用；确需刷新交给用户手动触发，不要 `setInterval` 定期拉。
4. **排行榜按事件提交**：`submitScore` 只增不减且幂等，结算时提交一次即可；重复提交同分不会覆盖成绩，但一样消耗额度。
5. **失败退避重试，不立即重试**：catch 后先判断是不是 `307044`，是则**指数退避**后再试并给玩家明确提示。原样立即重试会把偶发限流放大成持续限流。

```js
try {
  await toy.setCloudStorage({ coins: '100' })
} catch (error) {
  if (error.type === 'http_error' && error.code === 307044) {
    // 触发频率限制：建议指数退避后重试，并给玩家明确提示
  } else {
    // 其他错误（未登录 / 参数非法等），按业务逻辑处理
  }
}
```

`toy_doctor.py` 能机检其中一部分（轮询、循环内调用、高频回调内调用、有没有认 `307044`），都是 **WARN 不是 ERROR** —— 限流不会让页面打不开，且静态匹配对压缩产物必然有误判。**第 1 条「是否只在关键节点落盘」和第 4 条「是否按事件提交」机器判不了**，要看代码或问用户。

## 8. HTML 文档体积与加载性能

| 哪个文件 | 阈值 | 后果 | doctor |
| --- | --- | --- | --- |
| **入口 index.html**（包根那个，或唯一一级子目录下那个） | **1MB**（解压后） | 提交被拒，**发不出去** | **ERROR** |
| 其他 HTML（如 `page2.html`） | 12MB 起提示 | 大量内联数据可能拖慢加载 | WARN |

### 8.1 入口 index.html 超 1MB：提交会被拒

入口 `index.html` 解压后超过 1MB 时，`create` / `update` / `preview` 都会被拒，报 `307000`，文案形如：

> index.html 解压后超过 1MB 上限，请将内联的脚本、样式或图片拆成独立文件后重新打包

几个口径细节，省得误判：

- **只管入口这一个文件。** 其他 HTML 多大都不在这条限制里，整包体积是另一条限额（见本页末尾）。
- **按解压后体积检查。** ZIP 压缩后的大小无法说明入口 HTML 是否超限。
- **入口判定与发布一致**：包根有 `index.html` 就是它；没有、而恰好只有一个一级子目录带 `index.html`（如 `dist/index.html`），那个就是入口。**单个 HTML 直传时它本身就是入口。**
- **预览也拦**，不存在「先出预览链接看看」绕过去的路径。
- 上限有可能调整，真被拒时**以报错文案里的数字为准**。

处方和下面 8.2 完全一样（照形态走），区别只在：这个**必须改完才能发**，不是「可以先发着」。

### 8.2 其他 HTML 文档过大时的加载提示

非入口 HTML 达到 12MB 时，预检会提示 WARN，不阻断发布。大量内联数据可能增加传输和解析时间，弱网下更明显。把图片、脚本和数据拆成独立资源后，浏览器可以分别加载和缓存它们。

### 8.3 处方（8.1 / 8.2 共用）：先分清是哪一种形态

两种提示都会尽量定位大块数据。根据报告选择对应的处理方式。

| doctor 说 | 形态 | 看哪一节 |
| --- | --- | --- |
| `N <script data="..."> chunks ... single-file packer` | 打包器把数据拆成许多小块放进属性 | 形态一 |
| `one inline <script> id="game-data" type="application/json"` | 一个巨大的内联数据块 | 形态二 |
| `3 oversized <img src="..."> values` | 几张 base64 内联大图 | 形态二的第 3 条 |
| 只说体积，没说形态 | 没定位到（超大单标签，或 payload 就是正文本身） | 往下看「实在改不了」 |

### 形态一：成百上千个块 → 换导出格式

用 **TurboWarp Packager**（packager.turbowarp.org）的话，就是导出时选项选错了：

1. 左侧找到 **Environment**（环境）。
2. 从 **Plain HTML**（单个 HTML 文件）改成 **Zip**。
3. 重新 Package，下载到的 zip 里是 `index.html` + 一堆独立资源文件。
4. **直接上传这个 zip**，不用解压。

别的打包器同理：找那个「单文件 / Single file / 合并成一个 HTML」的选项，关掉它。

### 形态二：一整块内联数据 → 把数据挪成外部文件

doctor 会告诉你是哪一个块、在第几行（比如 `<script id="game-data">` 在第 482 行）。这是项目自己的代码放进去的，要改的是**你的源码或构建脚本**：

1. 把那个块里的内容单独存成一个文件，比如 `data/game-data.json`。
2. HTML 里删掉这个块，改成运行时去取：

```js
const data = await fetch('./data/game-data.json').then(r => r.json())
```

3. 如果块里是 base64 图片（`data:image/png;base64,...`），更好的做法是**存成真正的图片文件**再用 `<img src="./img/xxx.png">` —— base64 比原图还大三分之一，而且一张都没法单独缓存。

### 两条容易走错的地方

- ⚠️ **不要让 AI 或脚本逐字节把内联块剪出来。** 那是几十 MB，重写不可能保真，失败还是静默的 —— 页面照样打开，跑到一半才坏。要改的是产出这份 HTML 的那一步（导出选项或构建脚本），不是改这份 HTML。
- ⚠️ **反过来不成立：文档小不等于加载快。** 引擎项目（Unity / Godot / Cocos）导出的 HTML 一般只有几十 KB，payload 在外部 wasm / 资源包里，这一节对它们**不适用** —— 那种慢是另一回事，跟资源包体积和引擎初始化有关，不在本节范围。

### 实在改不了

分两种情况：

- **非入口文档**（8.2）只报 WARN。说明加载风险后可以继续预览。
- **入口 index.html**（8.1）：没有「实在改不了」这个选项 —— 超 1MB 服务端就是拒，硬传只会拿到 `307000`。**不要替用户硬改那份 HTML**（理由见上面「两条容易走错的地方」），要么回到导出选项 / 构建脚本，要么如实告诉用户这个包当前发不出去、需要先改产出方式。

两种情况下 doctor 都只报体积、形态、块数和行号，不读出块里的内容。

## 9. 外部网络请求与能力权限自检

提审前，确认项目使用的能力已获授权，所有外部请求的目标域名都在已获批的清单内。

- **精确主机名一致**：外部服务访问权限按**精确主机名（host）**匹配，主域名与子域名互不通用（例如获批 `example.com` 不代表允许请求 `www.example.com` 或 `api.example.com`）。提审前核对代码里的 `fetch`、`XMLHttpRequest`、`WebSocket` 等请求目标域名与已获批清单逐字一致，并清理测试阶段残留的示例外链或无关域名。
- **包内同源资源规范**：加载包内音效、JSON、WASM 等静态资源，统一使用相对路径（如 `./assets/step.wav`）或 `new URL('./assets/step.wav', import.meta.url)`，不要把外部 URL 占位符或运行时动态拼域名的变量直接传入请求函数。
- **优先使用平台 SDK**：云存档、排行榜、玩家输入内容检测、账号标识等能力优先接入官方 Toy SDK（`toy-sdk.js`），减少自建外部后端带来的域名申请与跨域维护成本。

## 自动化预检

带包体发布前，先运行 `toy_doctor.py`。如果环境缺少 Python 3 或脚本无法运行，按 §1–§9 手动检查。

`scripts/toy_doctor.py` 使用 Python 标准库，支持目录、ZIP 和单个 HTML 文件，也能校验封面尺寸和比例。它检查 HTML/CSS 中的资源引用，按 §3.2 逐个检查资源文件名。对 `.js`、`.mjs` 和内联脚本，脚本内容只检查 §7 的调用频率风险，不推断运行时生成的资源路径。**整包上传限额**因账号而异，以 CLI 和平台反馈为准。

HTML 体积按 §8 检查。入口 `index.html` 解压后超过 1MB 报 ERROR，非入口 HTML 达到 12MB 报 WARN。

将下面的路径替换为 Skill 目录和实际要上传的文件或目录。如果提供了封面或 slug，可追加 `--poster cover.png` 或 `--slug my-toy`。

```bash
python3 "<skill-dir>/scripts/toy_doctor.py" "<path>" --json
```

- 有 ERROR（退出码 1）→ 先把问题给用户、修完再上传，别硬传。
- 只有 WARN 时退出码为 **0**，文本模式会显示 `OK: ... passed with N warning(s)`，`--json` 的 `"ok": true` 只表示没有 ERROR。**逐条说明 WARN 后继续预览**。遇到大文档按 §8 给出具体操作步骤。
- 关于页内锚点：`href="#section"` 页内锚点定位**已支持**（见第 2 节），`toy_doctor.py` 不再对其报错。`#/path`、`#!/path` 形式的框架 hash 路由本就正常。
- 缓存复用（§3.2）只报一条 WARN，列出未识别出常见指纹的资源数量、合计体积和最多 5 个示例。优先展示大文件、脚本和样式，接着展示其他普通资源，再列出 `.min.js`、`.min.css` 等压缩文件，最后是辅助文件。
- 本地检查不能预测发布和审核结果。页面功能请在预览中验证。
