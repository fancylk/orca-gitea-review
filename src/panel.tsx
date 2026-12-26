// Gitea PR Review 面板（components UI，无 HTML/CSS、无网络）：
// 打开时按当前工作区分支自动关联 PR（找不到则回落到列表），
// 阅读体验按 GitHub "Files changed" 组织：左侧文件树（路径 + 增删行数）、右侧逐文件卡片、
// 统一/并排视图、隐藏空白变更、Viewed、折叠与按文件懒渲染，最后是合并区。
// 所有 Gitea 请求经 plugin.request 由 worker 转发；token 只存 secrets，面板不回显。
import {
  atom,
  read,
  set,
  update,
  Badge,
  Box,
  Button,
  Callout,
  Checkbox,
  Code,
  EmptyState,
  Field,
  Heading,
  host,
  IconButton,
  Input,
  Link,
  plugin,
  RelativeTime,
  Row,
  secrets,
  Select,
  settings,
  Spinner,
  Stack,
  Switch,
  Text,
  Textarea,
  Tree,
  type OrcaNode,
  type PanelContext
} from 'orca'
import type { DiffFile, DiffHunk, DiffLine, MergeMethod, PRDetail, PRFile, PRSummary } from './protocol'
import { hideWhitespaceChanges, hunkLineCount, toSplitRows } from './diff-view'
import { filterFiles, groupByDir, middleEllipsis } from './file-list'
import './protocol'

const DEFAULT_LINE_LIMIT = 200
const AUTO_EXPAND_LINES = 400
const MAX_AUTO_EXPAND_FILES = 3

type FilterState = 'open' | 'merged' | 'closed' | 'all'

interface Config {
  baseUrl: string
  repo: string
  hasToken: boolean
}

// —— 状态（atoms） ——

const cfg = atom<Config | null>('giteaReview.cfg', null)
const showConfig = atom(false)
const configDraft = atom('giteaReview.configDraft', { baseUrl: '', repo: '', token: '' })
const configSaving = atom(false)

const prs = atom<PRSummary[] | null>(null)
const prsLoading = atom(false)
const prsError = atom<string | null>(null)
const filter = atom<FilterState>('giteaReview.filter', 'open', { persist: 'plugin' })

const selectedNumber = atom<number | null>(null)
const detail = atom<PRDetail | null>(null)
const detailLoading = atom(false)
const detailError = atom<string | null>(null)
const diff = atom<{ number: number; files: DiffFile[] } | null>(null)
const selectedPath = atom<string | null>(null)

const viewedFiles = atom<{ pr: number; paths: string[] }>(
  'giteaReview.viewed',
  { pr: 0, paths: [] },
  { persist: 'plugin' }
)
const expandedFiles = atom<string[]>('giteaReview.expanded', [])
const lineLimits = atom<Record<string, number>>('giteaReview.lineLimits', {})
const viewMode = atom<'unified' | 'split'>('giteaReview.viewMode', 'unified', { persist: 'plugin' })
const hideWhitespace = atom('giteaReview.hideWhitespace', false, { persist: 'plugin' })

const fileFilter = atom('giteaReview.fileFilter', '')
const groupMode = atom<'dir' | 'flat'>('giteaReview.groupMode', 'dir', { persist: 'plugin' })
const hideViewed = atom('giteaReview.hideViewed', false, { persist: 'plugin' })
const collapsedDirs = atom<string[]>('giteaReview.collapsedDirs', [])
const focusedPath = atom<string | null>('giteaReview.focusedPath', null)
const SIDEBAR_RENDER_LIMIT = 50
const sidebarLimit = atom('giteaReview.sidebarLimit', SIDEBAR_RENDER_LIMIT)

interface AssocState {
  status: 'idle' | 'checking' | 'linked' | 'none' | 'error'
  branch: string | null
  message: string | null
}
const assoc = atom<AssocState>('giteaReview.assoc', { status: 'idle', branch: null, message: null })

const notice = atom<string | null>(null)
const actionError = atom<string | null>(null)

const mergeOpen = atom(false)
const mergeMethod = atom<MergeMethod>('squash')
const mergeTitle = atom('')
const mergeMessage = atom('')
const mergeBusy = atom(false)

// —— 帮助函数 ——

function errorMessage(err: unknown): string {
  return err instanceof Error && err.message ? err.message : String(err)
}

function isViewed(pr: number, path: string): boolean {
  const v = read(viewedFiles)
  return v.pr === pr && v.paths.includes(path)
}

function toggleViewed(pr: number, path: string): void {
  update(viewedFiles, (v) => {
    const paths = v.pr === pr ? v.paths : []
    return {
      pr,
      paths: paths.includes(path) ? paths.filter((p) => p !== path) : [...paths, path]
    }
  })
}

function isExpanded(path: string): boolean {
  return read(expandedFiles).includes(path)
}

function expandFile(path: string): void {
  update(expandedFiles, (list) => (list.includes(path) ? list : [...list, path]))
}

function collapseFile(path: string): void {
  update(expandedFiles, (list) => list.filter((p) => p !== path))
}

function selectFile(path: string): void {
  set(selectedPath, path)
  expandFile(path)
}

function lineLimitFor(path: string): number {
  return read(lineLimits)[path] ?? DEFAULT_LINE_LIMIT
}

function expandFileFully(path: string): void {
  update(lineLimits, (limits) => ({ ...limits, [path]: Number.MAX_SAFE_INTEGER }))
}

function viewedPaths(number: number): string[] {
  const v = read(viewedFiles)
  return v.pr === number ? v.paths : []
}

/** 侧栏当前可见文件：路径过滤 + “隐藏已查看”。 */
function sidebarFiles(number: number, files: PRFile[]): PRFile[] {
  const viewed = viewedPaths(number)
  const hide = read(hideViewed)
  return filterFiles(files, read(fileFilter)).filter((f) => !(hide && viewed.includes(f.path)))
}

function toggleDir(dir: string): void {
  update(collapsedDirs, (list) => (list.includes(dir) ? list.filter((d) => d !== dir) : [...list, dir]))
}

function focusFile(path: string): void {
  set(focusedPath, path)
  selectFile(path)
}

function showAllFiles(): void {
  set(focusedPath, null)
}

/** 上一个 / 下一个文件：在侧栏当前可见列表里移动，并聚焦对应卡片。 */
function navigateFile(delta: number): void {
  const d = read(detail)
  if (d === null) return
  const list = sidebarFiles(read(selectedNumber) ?? 0, d.files)
  if (list.length === 0) return
  const current = read(selectedPath)
  const index = current === null ? -1 : list.findIndex((f) => f.path === current)
  const next = index < 0 ? (delta > 0 ? 0 : list.length - 1) : Math.min(list.length - 1, Math.max(0, index + delta))
  focusFile(list[next].path)
}

function autoExpand(files: DiffFile[]): string[] {
  const small = files.filter((f) => hunkLineCount(f.hunks) <= AUTO_EXPAND_LINES).slice(0, MAX_AUTO_EXPAND_FILES)
  const chosen = small.length > 0 ? small : files.slice(0, 1)
  return chosen.map((f) => f.path)
}

async function refreshConfig(): Promise<void> {
  const [s, token] = await Promise.all([settings.get(), secrets.get('giteaToken')])
  set(cfg, {
    baseUrl: typeof s.giteaBaseUrl === 'string' && s.giteaBaseUrl ? s.giteaBaseUrl : 'https://gitea.example.com',
    repo: typeof s.repo === 'string' && s.repo ? s.repo : 'acme/example-repo',
    hasToken: !!token
  })
}

let listRun = 0
async function loadPRs(): Promise<void> {
  const run = ++listRun
  set(prsError, null)
  set(prsLoading, true)
  try {
    const f = read(filter)
    const state: 'open' | 'closed' | 'all' = f === 'open' ? 'open' : f === 'all' ? 'all' : 'closed'
    const answer = await plugin.request('listPRs', { state, limit: 50 })
    if (run !== listRun) return
    let list = answer.prs
    if (f === 'merged') list = list.filter((p) => p.hasMerged)
    else if (f === 'closed') list = list.filter((p) => !p.hasMerged)
    set(prs, list)
  } catch (err) {
    if (run !== listRun) return
    set(prs, null)
    set(prsError, errorMessage(err))
  } finally {
    if (run === listRun) set(prsLoading, false)
  }
}

let assocRun = 0
async function autoLinkCurrentBranch(): Promise<void> {
  const run = ++assocRun
  set(assoc, { status: 'checking', branch: null, message: null })
  try {
    if (!host.has('workspace.readContext')) {
      set(assoc, { status: 'error', branch: null, message: null })
      await loadPRs()
      return
    }
    const ctx = await host.call('workspace.readContext')
    if (run !== assocRun) return
    const branch = ctx?.branch?.trim() ?? ''
    if (!branch) {
      // 没有焦点工作区或读不到分支：静默回落到列表，不弹“没有关联 PR”的提示
      set(assoc, { status: 'error', branch: null, message: null })
      await loadPRs()
      return
    }
    set(assoc, { status: 'checking', branch, message: null })
    // 只在 settings.repo 配置的仓库里按分支名找；别的仓库的同名分支不会被打开。
    const found = await plugin.request('findPRByBranch', { branch }, { timeoutMs: 60_000 })
    if (run !== assocRun) return
    if (found.number !== null && found.pr) {
      set(assoc, { status: 'linked', branch, message: null })
      await openPR(found.number)
      if (run !== assocRun) return
      // openPR 会先清空 notice，所以提示放在它完成之后
      set(notice, `已自动打开当前分支 ${branch} 的 PR #${found.number}`)
      return
    }
    const repo = read(cfg)?.repo ?? '配置的仓库'
    set(assoc, { status: 'none', branch, message: `当前分支 ${branch} 在 ${repo} 没有关联 PR` })
    await loadPRs()
  } catch {
    if (run !== assocRun) return
    set(assoc, { status: 'error', branch: null, message: null })
    await loadPRs()
  }
}

let openRun = 0
async function openPR(number: number): Promise<void> {
  const run = ++openRun
  set(selectedNumber, number)
  set(detail, null)
  set(diff, null)
  set(detailError, null)
  set(detailLoading, true)
  set(notice, null)
  set(actionError, null)
  set(mergeOpen, false)
  set(lineLimits, {})
  set(expandedFiles, [])
  set(selectedPath, null)
  set(focusedPath, null)
  set(fileFilter, '')
  set(collapsedDirs, [])
  set(sidebarLimit, SIDEBAR_RENDER_LIMIT)
  try {
    const [d, df, method] = await Promise.all([
      plugin.request('getPR', { number }, { timeoutMs: 60_000 }),
      plugin.request('getDiff', { number }, { timeoutMs: 60_000 }),
      settings.get('mergeMethod').then((v) => (typeof v === 'string' && v ? (v as MergeMethod) : 'squash'))
    ])
    if (run !== openRun) return
    set(detail, d)
    set(diff, df)
    const first = d.files.length > 0 ? d.files[0].path : null
    set(selectedPath, first)
    const widened = autoExpand(df.files)
    if (first !== null && widened.length === 0) widened.push(first)
    set(expandedFiles, widened)
    set(mergeTitle, `${d.pr.title} (#${d.pr.number})`)
    set(mergeMethod, method)
  } catch (err) {
    if (run !== openRun) return
    set(detailError, errorMessage(err))
  } finally {
    if (run === openRun) set(detailLoading, false)
  }
}

function back(): void {
  set(selectedNumber, null)
  set(detail, null)
  set(diff, null)
  set(detailError, null)
  set(mergeOpen, false)
  set(expandedFiles, [])
  set(lineLimits, {})
  set(focusedPath, null)
  set(fileFilter, '')
  set(collapsedDirs, [])
  set(notice, null)
  // 切回列表时如果还没有列表（例如启动时直接按分支打开了 PR），先拉一次
  if (read(prs) === null) void loadPRs()
}

function openConfigForm(): void {
  const c = read(cfg)
  set(configDraft, { baseUrl: c?.baseUrl ?? '', repo: c?.repo ?? '', token: '' })
  set(showConfig, true)
}

async function saveConfig(): Promise<void> {
  set(configSaving, true)
  set(actionError, null)
  try {
    const draft = read(configDraft)
    const baseUrl = draft.baseUrl.trim().replace(/\/+$/, '')
    const repo = draft.repo.trim()
    if (!/^https?:\/\/.+/.test(baseUrl)) throw new Error('Gitea 地址需要以 http:// 或 https:// 开头')
    if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) throw new Error('仓库需要是 owner/name 形式，例如 acme/example-repo')
    await settings.set('giteaBaseUrl', baseUrl)
    await settings.set('repo', repo)
    if (draft.token.trim()) await secrets.set('giteaToken', draft.token.trim())
    await refreshConfig()
    set(showConfig, false)
    if (read(cfg)?.hasToken) await autoLinkCurrentBranch()
  } catch (err) {
    set(actionError, errorMessage(err))
  } finally {
    set(configSaving, false)
  }
}

async function doMerge(number: number, pr: PRSummary): Promise<void> {
  set(mergeBusy, true)
  set(actionError, null)
  try {
    const title = read(mergeTitle).trim()
    const message = read(mergeMessage).trim()
    await plugin.request(
      'mergePR',
      {
        number,
        method: read(mergeMethod),
        // 空字段省略，避免 undefined 被 host 判为 invalid_params
        ...(title ? { title } : {}),
        ...(message ? { message } : {}),
        confirm: true
      },
      { timeoutMs: 60_000 }
    )
    set(mergeOpen, false)
    await openPR(number)
    set(notice, `PR #${number} 已合并到 ${pr.baseRef}`)
  } catch (err) {
    set(actionError, errorMessage(err))
  } finally {
    set(mergeBusy, false)
  }
}

// —— 面板入口 ——

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    settings.onDidChange(() => {
      void refreshConfig()
    })
  )
  void refreshConfig().then(() => {
    const c = read(cfg)
    if (c) set(configDraft, { baseUrl: c.baseUrl, repo: c.repo, token: '' })
    if (c?.hasToken) void autoLinkCurrentBranch()

  })
}

export default function Panel() {
  const c = read(cfg)
  if (c === null) return <Spinner label="读取配置" />
  if (read(showConfig) || !c.hasToken) return <SetupView />
  return (
    <Stack gap="md">
      {read(notice) !== null ? <Callout tone="success" icon="check" title={read(notice) ?? ''} /> : null}
      {read(actionError) !== null ? (
        <Callout tone="danger" icon="error" title="操作失败">
          {read(actionError) ?? ''}
        </Callout>
      ) : null}
      {read(selectedNumber) === null ? <PRListView /> : <PRDetailView />}
    </Stack>
  )
}

// —— 设置 ——

function SetupView() {
  const c = read(cfg)
  const draft = read(configDraft)
  const saving = read(configSaving)
  return (
    <Stack gap="md">
      <Heading level={2}>Gitea PR Review · 设置</Heading>
      {read(showConfig) && c.hasToken ? (
        <Button variant="ghost" size="sm" onPress={() => set(showConfig, false)}>
          ← 返回
        </Button>
      ) : null}
      <Field label="Gitea 地址" description="Gitea 服务根地址，例如 https://gitea.example.com">
        <Input
          label="Gitea 地址"
          labelHidden
          value={draft.baseUrl}
          placeholder="https://gitea.example.com"
          onChange={(v) => update(configDraft, (d) => ({ ...d, baseUrl: v }))}
        />
      </Field>
      <Field label="仓库" description="owner/name，例如 acme/example-repo">
        <Input
          label="仓库"
          labelHidden
          value={draft.repo}
          placeholder="acme/example-repo"
          onChange={(v) => update(configDraft, (d) => ({ ...d, repo: v }))}
        />
      </Field>
      <Field
        label="访问令牌"
        description="Gitea → 设置 → 应用 → 生成新令牌（勾选 repository）。仅保存到本机插件的加密存储（secrets），不会出现在设置或代码里。"
      >
        <Input
          label="访问令牌"
          labelHidden
          type="password"
          placeholder={c.hasToken ? '已配置（留空保持不变）' : '粘贴访问令牌'}
          value={draft.token}
          onChange={(v) => update(configDraft, (d) => ({ ...d, token: v }))}
        />
      </Field>
      <Row gap="sm">
        <Button variant="solid" disabled={saving} onPress={() => void saveConfig()}>
          {saving ? '保存中…' : '保存并加载'}
        </Button>
      </Row>
      <Text muted size="xs">
        地址与仓库保存在插件设置（settings），令牌保存在加密存储（secrets:own）。
      </Text>
    </Stack>
  )
}

// —— PR 列表 ——

const FILTER_OPTIONS: { value: FilterState; label: string }[] = [
  { value: 'open', label: '开启' },
  { value: 'merged', label: '已合并' },
  { value: 'closed', label: '已关闭' },
  { value: 'all', label: '全部' }
]

function PRListView() {
  const c = read(cfg)
  const list = read(prs)
  const loading = read(prsLoading)
  const error = read(prsError)
  const a = read(assoc)
  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Heading level={2}>PR · {c.repo}</Heading>
        <Row gap="xs">
          <IconButton
            icon="link"
            label="关联当前分支"
            tooltip={a.branch ? `当前分支：${a.branch}` : '读取当前工作区分支并自动打开关联 PR'}
            onPress={() => void autoLinkCurrentBranch()}
          />
          <IconButton icon="refresh" label="刷新列表" onPress={() => void loadPRs()} />
          <IconButton icon="settings" label="设置" onPress={openConfigForm} />
        </Row>
      </Row>
      <Text muted size="xs" truncate>
        当前工作区分支：{a.branch ?? '未读取'}
        {a.status === 'checking' ? ' · 匹配中…' : ''}
      </Text>
      {a.status === 'none' && a.message !== null ? (
        <Callout tone="warning" icon="info" title="当前分支没有关联 PR">
          {a.message}
        </Callout>
      ) : null}
      {a.status === 'linked' && a.branch !== null ? (
        <Callout tone="success" icon="link" title="已按当前分支关联">
          当前分支 {a.branch} 已自动打开关联 PR。
        </Callout>
      ) : null}
      <Row gap="sm" wrap align="center">
        <Select
          label="状态筛选"
          value={read(filter)}
          options={FILTER_OPTIONS}
          onChange={(v) => {
            set(filter, v as FilterState)
            void loadPRs()
          }}
        />
        <Button
          size="sm"
          variant="outline"
          icon="link"
          disabled={a.status === 'checking'}
          onPress={() => void autoLinkCurrentBranch()}
        >
          {a.status === 'checking' ? '匹配当前分支…' : '关联当前分支'}
        </Button>
      </Row>
      {error !== null ? (
        <Callout tone="danger" icon="error" title="加载失败">
          {error}
        </Callout>
      ) : null}
      {loading ? (
        <Spinner label="加载 PR 列表" />
      ) : list === null || list.length === 0 ? (
        <EmptyState title="没有 PR" description="当前筛选条件下没有拉取请求。" icon="folder" />
      ) : (
        <PRTable prs={list} />
      )}
      <Text muted size="xs">
        选中列表项打开 PR；也可以用“关联当前分支”按分支名自动定位。
      </Text>
    </Stack>
  )
}

function PRTable({ prs }: { prs: PRSummary[] }) {
  return (
    <Tree
      label="PR 列表"
      maxHeight="lg"
      items={prs.map((p) => ({
        key: String(p.number),
        label: `#${p.number} ${p.title}`,
        description: p.hasMerged ? '已合并' : p.state === 'open' ? '开启' : '已关闭',
        icon: 'branch'
      }))}
      onSelect={({ key }) => void openPR(Number(key))}
    />
  )
}

// —— PR 详情 ——

function PRDetailView() {
  const number = read(selectedNumber) ?? 0
  const d = read(detail)
  const loading = read(detailLoading)
  const error = read(detailError)
  if (loading) return <Spinner label="加载 PR" />
  if (error !== null) {
    return (
      <Stack gap="sm">
        <Button variant="ghost" size="sm" onPress={back}>
          ← 返回列表
        </Button>
        <Callout tone="danger" icon="error" title="加载失败">
          {error}
        </Callout>
        <Button variant="outline" size="sm" icon="refresh" onPress={() => void openPR(number)}>
          重试
        </Button>
      </Stack>
    )
  }
  if (d === null) return null
  const { pr } = d
  const canMerge = !pr.hasMerged && pr.state === 'open' && pr.mergeable !== false
  const c = read(cfg)
  const diffFiles = read(diff)?.files ?? []
  const totalAdds = d.files.reduce((n, f) => n + f.additions, 0)
  const totalDels = d.files.reduce((n, f) => n + f.deletions, 0)
  const focused = read(focusedPath)
  const a = read(assoc)
  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Button variant="ghost" size="sm" onPress={back}>
          ← 返回列表
        </Button>
        <Row gap="xs">
          <IconButton
            icon="link"
            label="关联当前分支"
            tooltip={a.branch ? `当前分支：${a.branch}` : '按当前工作区分支重新定位 PR'}
            onPress={() => void autoLinkCurrentBranch()}
          />
          <IconButton icon="refresh" label="刷新 PR" onPress={() => void openPR(number)} />
        </Row>
      </Row>
      <Heading level={2}>{pr.title}</Heading>
      <Row gap="xs" wrap>
        <Badge>#{pr.number}</Badge>
        <Badge tone={pr.hasMerged ? 'success' : pr.state === 'open' ? 'accent' : 'warning'}>
          {pr.hasMerged ? '已合并' : pr.state === 'open' ? '开启' : '已关闭'}
        </Badge>
        {pr.draft ? <Badge tone="warning">草稿</Badge> : null}
        {pr.hasMerged ? null : (
          <Badge tone={pr.mergeable === true ? 'success' : pr.mergeable === false ? 'danger' : 'neutral'}>
            {pr.mergeable === true ? '可合并' : pr.mergeable === false ? '不可合并' : '可合并性未知'}
          </Badge>
        )}
      </Row>
      <Text muted size="xs">
        {pr.user} · {pr.headRef} → {pr.baseRef} · 更新于 <RelativeTime at={Date.parse(pr.updatedAt)} format="short" />
      </Text>
      {a.branch !== null && a.status === 'linked' ? (
        <Text muted size="xs" truncate>
          已按当前分支关联：{a.branch}
        </Text>
      ) : null}

      <Box direction="row" gap="sm" align="start">
        <Box width="45%" minWidth={160}>
          <FileSidebar number={number} files={d.files} totalAdds={totalAdds} totalDels={totalDels} />
        </Box>
        <Box grow>
          <Stack gap="sm">
            <Row gap="sm" wrap align="center">
              <Select
                label="diff 视图"
                value={read(viewMode)}
                options={[
                  { value: 'unified', label: '统一' },
                  { value: 'split', label: '并排' }
                ]}
                onChange={(v) => set(viewMode, v === 'split' ? 'split' : 'unified')}
              />
              <Switch
                label="隐藏空白变更"
                checked={read(hideWhitespace)}
                onChange={(checked) => set(hideWhitespace, checked)}
              />
            </Row>
            {focused !== null ? (
              <Box border radius="sm" background="muted" padding="xs">
                <Row justify="between" align="center" wrap>
                  <Text size="xs" muted truncate>
                    已定位：{focused}
                  </Text>
                  <Button size="xs" variant="ghost" icon="expand" onPress={showAllFiles}>
                    显示全部文件
                  </Button>
                </Row>
              </Box>
            ) : null}
            <FilesPanel number={number} files={d.files} diffFiles={diffFiles} focused={focused} />
          </Stack>
        </Box>
      </Box>

      {read(mergeOpen) ? <MergeDialog pr={pr} /> : null}
      <MergeBox pr={pr} canMerge={canMerge} baseUrl={c.baseUrl} repo={c.repo} />
    </Stack>
  )
}

// —— 合并（二次确认，显示目标分支与提交标题） ——

const MERGE_METHODS: { value: MergeMethod; label: string }[] = [
  { value: 'squash', label: 'squash（压缩提交）' },
  { value: 'merge', label: 'merge（保留提交）' },
  { value: 'rebase', label: 'rebase' },
  { value: 'rebase-merge', label: 'rebase-merge' },
  { value: 'fast-forward-only', label: 'fast-forward-only' }
]

function MergeDialog({ pr }: { pr: PRSummary }) {
  const method = read(mergeMethod)
  const title = read(mergeTitle)
  const message = read(mergeMessage)
  const busy = read(mergeBusy)
  return (
    <Callout tone="danger" icon="warning" title="确认合并">
      <Stack gap="sm">
        <Text size="sm">
          将把 PR <Code>#{pr.number}</Code> 合并到目标分支 <Code>{pr.baseRef}</Code>，此操作会写入远端仓库。
        </Text>
        <Select label="合并方式" value={method} options={MERGE_METHODS} onChange={(v) => set(mergeMethod, v as MergeMethod)} />
        <Field label="提交标题">
          <Input label="提交标题" labelHidden value={title} onChange={(v) => set(mergeTitle, v)} />
        </Field>
        <Textarea label="提交说明" rows={2} placeholder="可选" value={message} onChange={(v) => set(mergeMessage, v)} />
        <Row gap="sm">
          <Button variant="outline" disabled={busy} onPress={() => set(mergeOpen, false)}>
            取消
          </Button>
          <Button variant="solid" tone="danger" disabled={busy} onPress={() => void doMerge(pr.number, pr)}>
            {busy ? '合并中…' : '确认合并'}
          </Button>
        </Row>
      </Stack>
    </Callout>
  )
}

// —— 文件树 + diff（GitHub "Files changed" 风格） ——

function statusLabel(status: string): string {
  if (status === 'added') return '新增'
  if (status === 'deleted') return '删除'
  if (status === 'renamed') return '重命名'
  if (status === 'changed') return '权限/元数据'
  if (status === 'copied') return '复制'
  return '修改'
}

// —— 变更文件侧栏（GitHub Files changed） ——

function FileRow({ number, file, viewed, selected }: { number: number; file: PRFile; viewed: boolean; selected: boolean }) {
  const label = middleEllipsis(file.path, 30)
  return (
    <Box background={selected ? 'accent' : viewed ? 'muted' : 'none'} radius="sm" paddingX="xs" paddingY="xs">
      <Stack gap="none">
        <Button
          variant="ghost"
          size="xs"
          tooltip={file.path}
          onPress={() => focusFile(file.path)}
        >
          {viewed ? `✓ ${label}` : label}
        </Button>
        <Row gap="xs" align="center">
          <Checkbox
            label="Viewed"
            checked={viewed}
            onChange={(checked) => applyViewed(number, file.path, checked)}
          />
          <Badge tone="success">+{file.additions}</Badge>
          <Badge tone="danger">−{file.deletions}</Badge>
        </Row>
      </Stack>
    </Box>
  )
}

function DirHeader({ dir, count, collapsed }: { dir: string; count: number; collapsed: boolean }) {
  return (
    <Button
      size="xs"
      variant="ghost"
      icon={collapsed ? 'expand' : 'collapse'}
      tooltip={dir}
      onPress={() => toggleDir(dir)}
    >
      {`${middleEllipsis(dir, 24)} (${count})`}
    </Button>
  )
}

function FileSidebar({
  number,
  files,
  totalAdds,
  totalDels
}: {
  number: number
  files: PRFile[]
  totalAdds: number
  totalDels: number
}) {
  const query = read(fileFilter)
  const viewedStore = read(viewedFiles)
  const viewed = viewedStore.pr === number ? viewedStore.paths : []
  const visible = sidebarFiles(number, files)
  const shown = visible.slice(0, read(sidebarLimit))
  const selected = read(selectedPath)
  const currentIndex = selected === null ? -1 : visible.findIndex((f) => f.path === selected)
  const canPrev = visible.length > 0 && currentIndex !== 0
  const canNext = visible.length > 0 && currentIndex !== visible.length - 1
  const viewedCount = files.filter((f) => viewed.includes(f.path)).length
  const mode = read(groupMode)
  const collapsed = read(collapsedDirs)
  const groups = mode === 'dir' ? groupByDir(shown) : null
  const empty =
    files.length === 0
      ? '这个 PR 没有变更文件'
      : visible.length === 0
        ? query.trim()
          ? `没有匹配“${query.trim()}”的文件`
          : read(hideViewed)
            ? '所有文件都已查看（已隐藏）'
            : '没有可显示的文件'
        : null
  return (
    <Stack gap="xs">
      <Text size="sm" weight="semibold">
        Files changed
      </Text>
      <Text muted size="xs">
        {files.length} 个文件 · +{totalAdds} −{totalDels}
      </Text>
      <Input
        label="筛选文件"
        value={query}
        placeholder="按路径筛选文件"
        onChange={(value) => set(fileFilter, value)}
      />
      <Row gap="xs" wrap align="center">
        <Select
          label="分组方式"
          value={mode}
          options={[
            { value: 'dir', label: '目录' },
            { value: 'flat', label: '平铺' }
          ]}
          onChange={(value) => set(groupMode, value === 'flat' ? 'flat' : 'dir')}
        />
        <Switch
          label="隐藏已查看"
          checked={read(hideViewed)}
          onChange={(checked) => set(hideViewed, checked)}
        />
      </Row>
      <Row gap="xs" wrap align="center">
        <Button
          size="xs"
          variant="ghost"
          icon="collapse"
          onPress={() => {
            set(focusedPath, null)
            set(expandedFiles, [])
          }}
        >
          Collapse all
        </Button>
        <Button
          size="xs"
          variant="ghost"
          icon="expand"
          onPress={() => {
            set(focusedPath, null)
            set(expandedFiles, files.map((f) => f.path))
          }}
        >
          Expand all
        </Button>
      </Row>
      <Row gap="xs" wrap>
        <Button
          size="xs"
          variant="outline"
          disabled={!canPrev}
          onPress={() => navigateFile(-1)}
        >
          ← 上一个文件
        </Button>
        <Button
          size="xs"
          variant="outline"
          disabled={!canNext}
          onPress={() => navigateFile(1)}
        >
          下一个文件 →
        </Button>
      </Row>
      <Text muted size="xs">
        已查看 {viewedCount}/{files.length}
        {visible.length !== files.length ? ` · 显示 ${visible.length}/${files.length}` : ''}
      </Text>
      {empty !== null ? (
        <Text muted size="sm">
          {empty}
        </Text>
      ) : (
        <Box scroll="y" maxHeight={520}>
          <Stack gap="xs">
            {groups !== null
              ? groups.map((group) => (
                  <Stack key={group.dir} gap="none">
                    <DirHeader dir={group.dir} count={group.files.length} collapsed={collapsed.includes(group.dir)} />
                    {collapsed.includes(group.dir)
                      ? null
                      : group.files.map((file) => (
                          <FileRow
                            key={file.path}
                            number={number}
                            file={file}
                            viewed={viewed.includes(file.path)}
                            selected={selected === file.path}
                          />
                        ))}
                  </Stack>
                ))
              : shown.map((file) => (
                  <FileRow
                    key={file.path}
                    number={number}
                    file={file}
                    viewed={viewed.includes(file.path)}
                    selected={selected === file.path}
                  />
                ))}
            {visible.length > shown.length ? (
              <Button
                size="xs"
                variant="ghost"
                icon="expand"
                onPress={() => update(sidebarLimit, (n) => n + SIDEBAR_RENDER_LIMIT)}
              >
                显示更多文件（剩余 {visible.length - shown.length}）
              </Button>
            ) : null}
          </Stack>
        </Box>
      )}
    </Stack>
  )
}

function FilesPanel({
  number,
  files,
  diffFiles,
  focused
}: {
  number: number
  files: PRFile[]
  diffFiles: DiffFile[]
  focused: string | null
}) {
  const expanded = read(expandedFiles)
  const viewedStore = read(viewedFiles)
  const target = focused === null ? files : files.filter((f) => f.path === focused)
  if (target.length === 0) {
    return (
      <Text muted size="sm">
        当前定位的文件不在这个 PR 的变更列表里（可能被筛选或隐藏）。
      </Text>
    )
  }
  return (
    <Stack gap="sm">
      {target.map((file) => {
        const df = diffFiles.find(
          (f) => f.path === file.path || (file.previousPath !== null && f.oldPath === file.previousPath)
        )
        return (
          <FileCard
            key={file.path}
            number={number}
            file={file}
            diffFile={df}
            // Viewed 的文件始终折叠（GitHub 行为）；取消勾选后可用“展开”重新打开
            expanded={
              expanded.includes(file.path) &&
              !(viewedStore.pr === number && viewedStore.paths.includes(file.path))
            }
          />
        )
      })}
    </Stack>
  )
}

function applyViewed(number: number, path: string, checked: boolean): void {
  if (isViewed(number, path) === checked) return
  toggleViewed(number, path)
  if (checked) collapseFile(path)
}

function FileCard({
  number,
  file,
  diffFile,
  expanded
}: {
  number: number
  file: PRFile
  diffFile: DiffFile | undefined
  expanded: boolean
}) {
  const viewedStore = read(viewedFiles)
  const viewed = viewedStore.pr === number && viewedStore.paths.includes(file.path)
  // Viewed 的文件始终折叠：即使父级 expanded 里还留着路径，也不渲染卡片内容。
  const shownExpanded = expanded && !viewed
  const total = diffFile ? hunkLineCount(diffFile.hunks) : 0
  const truncated = total > lineLimitFor(file.path)
  const limit = Math.min(total, lineLimitFor(file.path))
  return (
    <Box border radius="md" background="card">
      <Box background="muted" paddingX="xs" paddingY="xs">
        <Stack gap="xs">
          <Row gap="xs" align="center">
            <IconButton
              icon={shownExpanded ? 'collapse' : 'expand'}
              label={shownExpanded ? `折叠 ${file.path}` : `展开 ${file.path}`}
              size="xs"
              disabled={viewed && !shownExpanded}
              tooltip={viewed && !shownExpanded ? 'Viewed 的文件已折叠；取消勾选后可展开' : undefined}
              onPress={() => (shownExpanded ? collapseFile(file.path) : selectFile(file.path))}
            />
            <Box width="76%">
              <Text size="xs" weight="semibold" truncate>
                {file.path}
              </Text>
            </Box>
          </Row>
          <Row gap="xs" wrap align="center">
            <Badge tone="success">+{file.additions}</Badge>
            <Badge tone="danger">−{file.deletions}</Badge>
            {file.status !== 'changed' && file.status !== 'modified' ? <Badge>{statusLabel(file.status)}</Badge> : null}
            {file.previousPath !== null ? (
              <Text muted size="xs" truncate>
                ← {file.previousPath}
              </Text>
            ) : null}
            <Box grow />
            <Checkbox
              label="Viewed"
              checked={viewed}
              onChange={(checked) => applyViewed(number, file.path, checked)}
            />
          </Row>
        </Stack>
      </Box>
      {shownExpanded ? (
        <Box padding="xs" scroll="y" maxHeight={640}>
          {diffFile === undefined ? (
            <Text muted size="sm">
              此文件没有文本 diff（二进制、重命名或仅权限变更）。
            </Text>
          ) : diffFile.binary ? (
            <Stack gap="xs">
              <Text muted size="sm">
                二进制文件，没有可展示的文本 diff。
              </Text>
              <Text muted size="xs">
                文件大小变化：+{file.additions} −{file.deletions}
              </Text>
            </Stack>
          ) : (
            <Stack gap="none">
              {renderDiffBody(diffFile, limit)}
              {truncated ? (
                <Box background="muted" radius="sm" padding="xs">
                  <Stack gap="xs">
                    <Text muted size="xs">
                      该文件较大（共 {total} 行），默认只渲染前 {limit} 行。
                    </Text>
                    <Button
                      size="sm"
                      variant="outline"
                      icon="expand"
                      onPress={() => expandFileFully(diffFile.path)}
                    >
                      仍然展开全部（{total} 行）
                    </Button>
                  </Stack>
                </Box>
              ) : null}
            </Stack>
          )}
        </Box>
      ) : null}
    </Box>
  )
}

function renderDiffBody(file: DiffFile, limit: number): OrcaNode[] {
  const mode = read(viewMode)
  const hidden = read(hideWhitespace)
  const nodes: OrcaNode[] = []
  let remaining = limit
  for (let h = 0; h < file.hunks.length && remaining > 0; h++) {
    const hunk = file.hunks[h]
    const lines = hidden ? hideWhitespaceChanges(hunk.lines) : hunk.lines
    if (lines.length === 0) continue
    nodes.push(<HunkHeaderRow key={`hunk-${h}`} hunk={hunk} />)
    if (mode === 'split') {
      const rows = toSplitRows(lines)
      for (let r = 0; r < rows.length && remaining > 0; r++) {
        const row = rows[r]
        nodes.push(
          <SplitLineRow key={`h${h}-r${r}`} left={row.left} right={row.right} />
        )
        remaining -= (row.left ? 1 : 0) + (row.right ? 1 : 0)
      }
    } else {
      for (let i = 0; i < lines.length && remaining > 0; i++) {
        const line = lines[i]
        nodes.push(<UnifiedLineRow key={`h${h}-l${i}`} line={line} />)
        remaining--
      }
    }
  }
  if (nodes.length === 0) {
    nodes.push(
      <Text key="empty" muted size="sm">
        此文件只有空白变更（已按“隐藏空白变更”过滤）。
      </Text>
    )
  }
  return nodes
}

function HunkHeaderRow({ hunk }: { hunk: DiffHunk }) {
  return (
    <Box background="muted" radius="sm" paddingX="xs" paddingY="xs">
      <Text muted size="xs">
        <Code>{hunk.header}</Code>
      </Text>
    </Box>
  )
}

function linePrefix(line: DiffLine): string {
  return line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '
}

function lineBackground(line: DiffLine): 'success' | 'danger' | 'none' {
  if (line.type === 'add') return 'success'
  if (line.type === 'del') return 'danger'
  return 'none'
}

function UnifiedLineRow({ line }: { line: DiffLine }) {
  return (
    <Box background={lineBackground(line)} radius="sm">
      <Row gap="xs" align="start">
        <Box width={44} shrink={false}>
          <Text size="xs" muted>
            {line.oldNumber ?? ''}
          </Text>
        </Box>
        <Box width={44} shrink={false}>
          <Text size="xs" muted>
            {line.newNumber ?? ''}
          </Text>
        </Box>
        <Text size="xs">{linePrefix(line) + line.text}</Text>
      </Row>
    </Box>
  )
}

function SplitLineRow({ left, right }: { left: DiffLine | null; right: DiffLine | null }) {
  return (
    <Row gap="none" align="start">
      <Box width="50%" background={left ? lineBackground(left) : 'none'} radius="sm">
        {left ? (
          <Row gap="xs" align="start">
            <Box width={40} shrink={false}>
              <Text size="xs" muted>
                {left.oldNumber ?? ''}
              </Text>
            </Box>
            <Text size="xs">{linePrefix(left) + left.text}</Text>
          </Row>
        ) : (
          <Text size="xs" muted>
            {' '}
          </Text>
        )}
      </Box>
      <Box width="50%" background={right ? lineBackground(right) : 'none'} radius="sm">
        {right ? (
          <Row gap="xs" align="start">
            <Box width={40} shrink={false}>
              <Text size="xs" muted>
                {right.newNumber ?? ''}
              </Text>
            </Box>
            <Text size="xs">{linePrefix(right) + right.text}</Text>
          </Row>
        ) : (
          <Text size="xs" muted>
            {' '}
          </Text>
        )}
      </Box>
    </Row>
  )
}

// —— 合并区（GitHub 风格，二次确认后写入） ——

function MergeBox({ pr, canMerge, baseUrl, repo }: { pr: PRSummary; canMerge: boolean; baseUrl: string; repo: string }) {
  const merged = pr.hasMerged
  const conflict = !merged && pr.mergeable === false
  const method = read(mergeMethod)
  return (
    <Box border radius="md" padding="sm" background={merged ? 'muted' : conflict ? 'danger' : 'success'}>
      <Stack gap="xs">
        <Row justify="between" align="center" wrap>
          <Text size="sm" weight="semibold">
            {merged
              ? `已合并到 ${pr.baseRef}`
              : conflict
                ? '存在冲突，暂时无法合并'
                : `可以合并到 ${pr.baseRef}`}
          </Text>
          <Badge tone={merged ? 'neutral' : conflict ? 'danger' : 'success'}>
            {merged ? '已合并' : conflict ? '不可合并' : pr.mergeable === true ? '可合并' : '可合并性未知'}
          </Badge>
        </Row>
        <Text size="xs" muted>
          目标分支 {pr.baseRef} · 合并方式 {method} · 合并会写入远端仓库
        </Text>
        <Row gap="sm" wrap align="center">
          <Button
            size="sm"
            variant="solid"
            tone={merged ? 'neutral' : 'success'}
            icon="check"
            disabled={!canMerge}
            onPress={() => {
              set(mergeTitle, `${pr.title} (#${pr.number})`)
              set(mergeMessage, '')
              set(mergeOpen, true)
            }}
          >
            合并…
          </Button>
          <Link href={`${baseUrl}/${repo}/pulls/${pr.number}`}>在 Gitea 打开</Link>
        </Row>
      </Stack>
    </Box>
  )
}
