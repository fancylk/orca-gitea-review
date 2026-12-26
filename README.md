# Gitea PR Review

Orca 侧边栏插件，专注于**查看 Gitea Pull Request**：打开面板时按当前工作区分支自动找到关联 PR，文件用 GitHub "Files changed" 的方式浏览（文件树、逐文件卡片、统一/并排 diff、隐藏空白、Viewed、折叠、大文件懒渲染），需要时可以二次确认后合并 PR。

面板本身无网络：所有 Gitea 请求都由插件的 trusted-worker（独立 Node 进程）转发。token 只存 `secrets:own`，不会进 settings、storage 或代码。


> 截图使用内置样例数据，避免把真实 PR 内容留在仓库；设置页与自动关联行为是真实面板逻辑。

## 功能

### 自动关联当前分支的 PR

- 面板加载（或保存配置、点“关联当前分支”）时调用 `orca.host.call('workspace.readContext')` 读取当前工作区的 `branch`。
- worker 的 `findPRByBranch({ branch })` 只在 `settings.repo` 配置的仓库里搜索：`GET /pulls?state=all&limit=50`（必要时翻页），匹配 `head.ref` 或 `head.label`（`owner:branch`）。
- 同一分支有多个 PR 时：优先最新的 **open**；没有 open 时回落到最新的已合并/已关闭 PR（这样合并后仍能自动打开该 PR）。
- 找到就自动打开详情、加载 diff；没找到则回落到 PR 列表，并提示“当前分支 … 在 owner/repo 没有关联 PR”。
- 手动：列表顶部/详情页的“关联当前分支”按钮可重新定位；“← 返回列表”随时切回列表。
- 读不到工作区（`readContext` 为 `null`）时静默回落到列表，不误报。
- **只看分支名**：Gitea API 和 `readContext` 都不提供 GitHub 式 linked review 元数据，本插件不读仓库路径、不跨仓库匹配，只搜索配置的 `repo`；同名分支在不同仓库不会互相干扰，但同一仓库 clone 的同名分支无法进一步区分。

### 查看体验（GitHub "Files changed" 风格）

- **Files changed 侧栏**：标题 + 文件总数 + 总 `+X −Y`；顶部筛选框按路径即时过滤（大小写不敏感、也匹配重命名前路径，清空恢复全部，无匹配有提示）。
- **文件列表项**：长路径省略中间、悬停显示完整路径（tooltip），`+N −M` 着色；`Viewed` 勾选后路径加 `✓`、整行变灰，并自动折叠右侧卡片；点击路径定位/聚焦该文件卡片。当前选中项高亮。
- **分组**：`目录` / `平铺` 两档；目录节点可折叠并显示该目录下文件数。
- **批量与导航**：`Collapse all` / `Expand all`、`隐藏已查看`（隐藏已看过的文件）、`← 上一个文件` / `下一个文件 →`（在筛选后的可见列表里移动并聚焦），底部显示 `已查看 x/y`。
- **按需渲染**：侧栏一次最多渲染 50 个文件，更多时显示“显示更多文件（剩余 N）”；筛选始终在完整文件列表上执行。空状态覆盖“无文件 / 无匹配 / 全部已查看被隐藏”。
- **右侧逐文件卡片**：文件头（路径、`+N −M`、状态、重命名来源、Viewed、折叠按钮）独立于 diff 滚动区（近似 sticky），下面按需渲染 diff；点侧栏文件时右侧进入单文件聚焦视图，可用“显示全部文件”返回多卡片。
- **统一 / 并排**：`diff 视图` 在“统一”与“并排”间切换；并排按删除/新增顺序左右配对，缺一侧留空。
- **双侧行号**：统一视图旧/新行号两列；新增行绿色底、删除行红色底，hunk 头灰色底。
- **隐藏空白变更**：只改了空白（缩进、空格）的删除/新增对会被过滤，hunk 内其余行不动。
- **Viewed**：每个文件一个 `Viewed` 勾选框；勾选后自动折叠该文件并计入 `已查看 x/y`，状态只存在插件自身持久化（`persisted: plugin`）。
- **折叠 / 展开**：文件卡片头可逐个折叠；`Collapse all` / `Expand all` 一次处理全部；默认只展开小文件（≤400 行，最多 3 个）。
- **大文件**：单文件超过 200 行默认只渲染前 200 行，并提示行数，可用“仍然展开全部（N 行）”显式渲染全文。
- **合并区**：绿色“可以合并到 base”框（冲突时红色、已合并时灰色），显示目标分支、合并方式与可合并性；按钮二次确认（显示目标分支与提交标题）后才写入远端，默认 `squash`。已合并/有冲突/已关闭的 PR 按钮禁用。

### 评论与 Review（本版本面板不提供入口）

上一版的行内评论草稿、批量提交 review、单条评论入口已从面板移除，按本轮要求聚焦查看体验。worker 的 `postComment` / `submitReview` 方法与 confirm 门禁仍然保留（供 CLI / 自动化或后续 UI 使用），面板不再渲染评论气泡和 Review 栏，因此日常浏览没有任何写远端的机会。

## 安装

### 从本地文件夹安装

```sh
orca plugin install /Users/taoge/orca/projects/orca-gitea-review
```

需要在本机运行代码或访问 Orca 能力时，Orca 会先打印指纹，再执行：

```sh
orca plugin install /Users/taoge/orca/projects/orca-gitea-review --approve <fingerprint>
```

### 开发调试

```sh
orca plugin validate .
orca plugin test .
orca plugin check .
orca plugin dev load .
orca plugin dev watch .        # 载入并跟随日志/重载，Ctrl-C 卸载
orca plugin open local.gitea-review --panel gitea-review
```

### 卸载

```sh
orca plugin uninstall local.gitea-review
```

## 配置

### 1. Gitea 访问令牌

在 Gitea：**头像 → 设置 → 应用 → 生成新令牌**，权限至少勾选 `repository`（浏览只需读权限；用 CLI 调用评论/合并接口则需要写权限）。

首次打开面板会显示设置表单，把 token 粘进“访问令牌”并“保存并加载”。token 写入插件的加密存储：

- 键名：`giteaToken`
- 能力：`secrets:own`
- 面板不会明文回显（输入框为密码框；已配置时显示“已配置（留空保持不变）”）

不要把 token 写进 settings、配置文件或 README。

### 2. 地址、仓库与合并方式（`settings:own`）

`orca-plugin.json` 的 `contributes.settings` 声明了默认值，Orca 的 **Settings → Plugins → Gitea PR Review** 或面板内的“设置”按钮都可以改：

| key | 默认值 | 说明 |
| --- | --- | --- |
| `giteaBaseUrl` | `https://gitea.example.com` | Gitea 根地址（不要带 `/api/v1`） |
| `repo` | `acme/example-repo` | `owner/name`，本插件一次只处理一个仓库，自动关联也只在这个仓库里查 |
| `mergeMethod` | `squash` | 合并对话框默认选中：`squash / merge / rebase / rebase-merge / fast-forward-only` |

### 3. 能力

- `workspace:read`：读取当前工作区分支（`workspace.readContext`），用于自动关联 PR
- `settings:own`、`secrets:own`、`storage:own`：配置、token 与插件自己状态

## Worker 方法（`plugin.request`）

面板调用、worker 用 `orca.panels.handle` 注册。类型定义在 `src/protocol.ts`。

| 方法 | 输入 | 输出 | 远端调用 |
| --- | --- | --- | --- |
| `listPRs` | `{ state: 'open'\|'closed'\|'all', limit?: number }` | `{ prs: PRSummary[] }` | `GET /pulls?state=…&sort=recentupdate` |
| `findPRByBranch` | `{ branch }` | `{ number: number\|null, pr: PRSummary\|null }` | `GET /pulls?state=all&limit=50[&page=n]`，按 `head.ref` / `head.label` 匹配 |
| `getPR` | `{ number }` | `{ pr, files }` | `GET /pulls/{n}` + `GET /pulls/{n}/files`（自动翻页，每页 100） |
| `getDiff` | `{ number, refresh?: boolean }` | `{ number, files: DiffFile[] }` | `GET /pulls/{n}.diff`，按文件解析 hunks；worker 内 60 秒缓存 |
| `postComment` | `{ number, path, side, position, body, confirm }` | `{ posted, reviewId }` | 面板不调用；供 CLI/自动化，`confirm=true` 才写 |
| `submitReview` | `{ number, event, body?, comments, confirm }` | `{ posted, reviewId }` | 面板不调用；供 CLI/自动化，`confirm=true` 才写 |
| `mergePR` | `{ number, method, title?, message?, confirm }` | `{ merged }` | `POST /pulls/{n}/merge`（`Do`/`MergeTitleField`/`MergeMessageField`），面板合并按钮调用 |

写操作门禁：

- `postComment`、`submitReview`、`mergePR` 没有 `confirm === true` 一律在 worker 本地拒绝，不发出请求。
- `mergePR` 必须显式给 `method`（面板默认取 settings 的 `squash`）。
- 合并成功后 worker 清掉该 PR 的 diff 缓存。

## 安全与数据

- 面板 frame 无网络，所有 HTTP 只在 worker 里发生（`src/gitea.ts` 用 `globalThis.fetch`）。
- token 只读自 `orca.secrets.get('giteaToken')`；面板保存时 `orca.secrets.set`。
- 浏览操作（列表、详情、diff、自动关联）全部只读；合并是唯一从面板触发的写操作，且要二次确认。
- 仓库内没有任何 token 或真实凭据。

## 已知限制

- **仅桌面版 Orca**：插件面板、`orca plugin shot` 都依赖桌面 app；`orca serve` 无窗口。
- **不能打开原生 diff 标签**：Orca issue 56158，所以 diff 由面板自己渲染，样式与编辑器 diff 不完全一致。
- **仅按分支名匹配**：不读 GitHub 式 linked review 元数据，也不读工作区路径；只在 `settings.repo` 里查，读不到分支时回落到列表。同名分支在另一仓库不会被打开；同一仓库的多份 clone 里同名分支无法进一步区分。
- **分支搜索有上限**：按 `recentupdate` 倒序翻页，最多 20 页（1000 个 PR）；找到 open 立即停止，没有 open 才继续翻页找已合并的回落 PR。更早的分支可能超出范围，此时请用列表或 Gitea 网页打开。
- **自动关联需要焦点工作区**：`workspace.readContext` 只看当前焦点工作区；没有打开工作区时返回 `null`，此时面板退回 PR 列表。
- **侧栏没有真正的滚动定位**：Orca 面板 API 没有 `scrollIntoView`，所以点击侧栏文件时右侧切换为“单文件聚焦视图”（`显示全部文件` 返回），而不是滚动到对应卡片。
- **Viewed 没有删除线**：Orca 的 `Text` 不支持删除线，Viewed 用 `✓` 前缀 + 整行灰底表示；取消勾选恢复。
- **侧栏不是虚拟列表**：大 PR 采用按需渲染（每次 50 个文件 + “显示更多”），筛选在完整列表上即时计算；超大 PR 首次筛选仍要遍历文件数组（纯内存操作）。
- **悬停完整路径**：完整路径通过按钮 tooltip 显示，触屏/键盘场景请结合右侧卡片头路径。
- **自研 unified diff 解析**（`src/diff.ts`）：覆盖 Gitea 常见输出；二进制文件只显示“二进制”标记；重命名/权限变更没有文本 diff 时给提示。
- **大 diff 未做真虚拟滚动**：按文件懒渲染（折叠的卡片不渲染内容）+ 单文件默认 200 行 + “仍然展开全部”，但整个 PR 的 `.diff` 文本仍一次请求。
- **合并区可合并性可能未知**：Gitea 有时不返回 `mergeable`（或返回 `null`），面板显示“可合并性未知”，最终以合并接口结果为准。
- **单仓库**：`repo` 一次只配一个仓库；切换仓库后列表与自动关联都基于新仓库。
- **评论 UI 已移除**：worker 接口仍在，但没有面板入口；`position` 语义（`new_position`/`old_position`）按 Gitea 版本可能偏移，直接用 CLI 调用前请在 Gitea 核对。

## 验收记录

- `orca plugin validate .`：`ok`（manifest、能力、面板入口、settings 均通过；新增 `workspace:read`）。
- `orca plugin inspect .`：无异常，列出 `workspace:read / storage:own / settings:own / secrets:own` 与面板。
- `orca plugin check .`：5 个场景（setup / list / listError / empty / autoLinked）全部渲染成功，`autoLinked` 显示“已自动打开当前分支 … 的 PR #125”。
- `orca plugin test .`：42/42 通过（diff 解析、diff-view 并排/空白过滤、file-list 中间省略/过滤/分组、worker 分支匹配与 confirm 门禁、面板自动关联/无匹配回落/手动重新关联/Viewed 折叠与变灰/隐藏已查看/目录折叠/平铺/筛选/上一下一个/批量折叠/大文件展开/侧栏按需渲染/空状态）。
- **真实 PR 125（acme/example-repo）**：
  - `/pulls/125`：已合并，base `dev-4.0`；
  - `/pulls/125/files`：3 个文件；
  - `/pulls/125.diff`：32,658 字节 → 解析为 3 个文件；
  - 分支 `feature/demo` 可被 `findPRByBranch` 匹配到 #125（已有单测覆盖，并用真实 Gitea 只读验证过 worker 的 `getPR`/`getDiff`/`listPRs`）；
  - 浏览与自动关联过程不产生任何写请求；合并/评论的 confirm 门禁在单测中验证。
- 验收过程**没有**向真实 PR 提交评论、review 或执行合并。

## 文件清单

```
orca-plugin.json                manifest（manifestVersion 2 / trusted-worker / panels / settings / workspace:read 等能力）
src/worker.ts                   worker：listPRs / findPRByBranch / getPR / getDiff / 评论与合并方法 + confirm 门禁 + diff 缓存
src/gitea.ts                    Gitea REST 客户端、分支匹配与错误映射
src/diff.ts                     unified diff → 结构化 hunks
src/diff-view.ts                并排配对、隐藏空白、行数统计
src/file-list.ts                侧栏纯函数：中间省略、路径过滤、目录分组
src/protocol.ts                 面板与 worker 的共享类型（PluginRequests 声明）
src/panel.tsx                   面板 UI（components、无网络）：自动关联 + Files changed 查看 + 合并
src/fixtures.ts                 测试与截图样例数据
src/diff.test.ts                diff 解析单测
src/diff-view.test.ts           并排/空白过滤单测
src/file-list.test.ts           中间省略/过滤/分组单测
src/worker.test.ts              worker 单测（fetch 打桩、分支匹配、confirm 门禁）
src/panel.test.tsx              面板交互测试（自动关联、侧栏筛选/分组/隐藏 Viewed/上一个下一个/批量折叠、大文件、合并确认）
src/panel.check.ts              orca plugin check 场景（含 autoLinked）
（截图请在自己的环境里补充）
```

## 开发命令

```sh
orca plugin validate .    # 离线校验 manifest 与全部入口
orca plugin test .        # Node 里跑插件自己的测试
orca plugin check .       # 渲染每个 check 场景
orca plugin dev request . findPRByBranch --data '{"branch":"feature/demo"}'   # 按面板方式调用 worker
orca plugin shot .        # 面板截图（写到 .orca/shots/）
npx -y -p typescript tsc -p . --noEmit   # 类型检查（typings 由 orca plugin types . 生成到 .orca/types）
```
