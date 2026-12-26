// worker 侧的 Gitea API 客户端：只有这里知道 HTTP 与 Gitea 的字段名。
// 使用 globalThis.fetch（Node 18+ 自带），测试通过替换 globalThis.fetch 打桩。
import type { DiffFile, MergeMethod, PRFile, PRSummary, ReviewCommentInput, ReviewEvent } from './protocol'

export interface GiteaConfig {
  baseUrl: string
  repo: string
  token: string | null
}

/** 带 HTTP 状态的 Gitea 错误。 */
export class GiteaError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = 'GiteaError'
    this.status = status
  }
}

function statusText(status: number): string {
  switch (status) {
    case 401:
      return '认证失败（token 无效或过期）'
    case 403:
      return '没有权限执行该操作'
    case 404:
      return '未找到（请检查仓库与 PR 编号）'
    case 409:
      return '冲突：PR 状态已变化（可能已合并或已有相同 review）'
    case 422:
      return '请求被 Gitea 拒绝（PR 可能已合并或不可合并）'
    case 423:
      return '仓库被锁定'
    default:
      return `Gitea 返回 ${status}`
  }
}

async function request(
  cfg: GiteaConfig,
  path: string,
  init: { method?: string; body?: unknown; accept?: string } = {}
): Promise<Response> {
  const headers: Record<string, string> = { Accept: init.accept ?? 'application/json' }
  if (cfg.token) headers.Authorization = `token ${cfg.token}`
  if (init.body !== undefined) headers['Content-Type'] = 'application/json'
  const url = `${cfg.baseUrl}/api/v1/repos/${cfg.repo}${path}`
  let res: Response
  try {
    res = await globalThis.fetch(url, {
      method: init.method ?? 'GET',
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body)
    })
  } catch (err) {
    throw new Error(`无法连接 Gitea（${cfg.baseUrl}）：${err instanceof Error ? err.message : String(err)}`)
  }
  if (!res.ok) {
    let detail = ''
    try {
      const body = (await res.json()) as { message?: string }
      if (body && typeof body.message === 'string') detail = body.message
    } catch {
      // 非 JSON 响应体，忽略
    }
    throw new GiteaError(res.status, detail ? `${statusText(res.status)}：${detail}` : statusText(res.status))
  }
  return res
}

// —— Gitea 原始响应的最小形状 ——

interface RawPR {
  number: number
  title: string
  state: string
  merged?: boolean
  mergeable?: boolean | null
  draft?: boolean
  updated_at?: string
  user?: { login?: string }
  head?: { ref?: string; label?: string; repo?: { full_name?: string } | null }
  base?: { ref?: string }
}

interface RawFile {
  filename: string
  previous_filename?: string
  status?: string
  additions?: number
  deletions?: number
  changes?: number
}

function normalizePR(raw: RawPR): PRSummary {
  return {
    number: raw.number,
    title: raw.title,
    state: raw.state === 'closed' ? 'closed' : 'open',
    hasMerged: raw.merged === true,
    mergeable: raw.mergeable ?? null,
    draft: raw.draft === true,
    user: raw.user?.login ?? '',
    headRef: raw.head?.ref ?? '',
    headRepo: raw.head?.repo?.full_name ?? null,
    headLabel: raw.head?.label ?? '',
    baseRef: raw.base?.ref ?? '',
    updatedAt: raw.updated_at ?? ''
  }
}

/** GET /repos/{repo}/pulls?state=… */
export async function listPulls(cfg: GiteaConfig, state: 'open' | 'closed' | 'all', limit: number): Promise<PRSummary[]> {
  const res = await request(cfg, `/pulls?state=${state}&type=pull_requests&limit=${limit}&sort=recentupdate`)
  const body = (await res.json()) as RawPR[]
  return Array.isArray(body) ? body.map(normalizePR) : []
}

const BRANCH_PAGE_LIMIT = 50
// 示例仓库 PR 较多，按分支找可能翻到第 5~10 页；20 页（1000 个 PR）足够覆盖近期分支。
const BRANCH_MAX_PAGES = 20

/** 分支名匹配：head.ref 精确相等，或 head.label 去掉 `owner:` 前缀后相等。 */
function matchesBranch(pr: PRSummary, branch: string): boolean {
  if (pr.headRef === branch) return true
  const label = pr.headLabel
  if (label === branch) return true
  const sep = label.indexOf(':')
  return sep >= 0 && label.slice(sep + 1) === branch
}

/**
 * 在配置的仓库里按分支名找 PR（state=all，必要时翻页）。
 * 排序：open 优先，其次 updatedAt 新→旧；调用方取第一条。
 */
export async function findPullsByBranch(cfg: GiteaConfig, branch: string): Promise<PRSummary[]> {
  const wanted = branch.trim()
  if (!wanted) return []
  const matches: PRSummary[] = []
  for (let page = 1; page <= BRANCH_MAX_PAGES; page++) {
    const res = await request(
      cfg,
      `/pulls?state=all&type=pull_requests&limit=${BRANCH_PAGE_LIMIT}&page=${page}&sort=recentupdate`
    )
    const body = (await res.json()) as RawPR[]
    if (!Array.isArray(body) || body.length === 0) break
    for (const raw of body) {
      const pr = normalizePR(raw)
      if (matchesBranch(pr, wanted)) matches.push(pr)
    }
    if (body.length < BRANCH_PAGE_LIMIT) break
    // sort=recentupdate 是倒序：一旦找到 open，就是最新的 open，后面的页只会更旧，可以停止。
    // 没有 open 时才继续翻页找已合并/已关闭的回落 PR。
    if (matches.some((pr) => pr.state === 'open' && !pr.hasMerged)) break
  }
  return matches.sort((a, b) => {
    const aOpen = a.state === 'open' && !a.hasMerged ? 1 : 0
    const bOpen = b.state === 'open' && !b.hasMerged ? 1 : 0
    if (aOpen !== bOpen) return bOpen - aOpen
    const aTime = Date.parse(a.updatedAt) || 0
    const bTime = Date.parse(b.updatedAt) || 0
    return bTime - aTime
  })
}

/** GET /repos/{repo}/pulls/{n} */
export async function getPull(cfg: GiteaConfig, number: number): Promise<PRSummary> {
  const res = await request(cfg, `/pulls/${number}`)
  return normalizePR((await res.json()) as RawPR)
}

const FILES_PAGE_LIMIT = 100
const FILES_MAX_PAGES = 20

/** GET /repos/{repo}/pulls/{n}/files（自动翻页）。 */
export async function getPullFiles(cfg: GiteaConfig, number: number): Promise<PRFile[]> {
  const files: PRFile[] = []
  for (let page = 1; page <= FILES_MAX_PAGES; page++) {
    const res = await request(cfg, `/pulls/${number}/files?limit=${FILES_PAGE_LIMIT}&page=${page}`)
    const body = (await res.json()) as RawFile[]
    if (!Array.isArray(body)) break
    for (const f of body) {
      files.push({
        path: f.filename,
        previousPath: f.previous_filename ?? null,
        status: f.status ?? 'modified',
        additions: f.additions ?? 0,
        deletions: f.deletions ?? 0,
        changes: f.changes ?? 0
      })
    }
    if (body.length < FILES_PAGE_LIMIT) break
  }
  return files
}

/** GET /repos/{repo}/pulls/{n}.diff（原始 diff 文本）。 */
export async function getRawDiff(cfg: GiteaConfig, number: number): Promise<string> {
  const res = await request(cfg, `/pulls/${number}.diff`, { accept: 'text/plain' })
  return res.text()
}

/** Gitea 的 review comment 载荷：new_position 或 old_position 二选一。 */
export interface ApiReviewComment {
  path: string
  body: string
  new_position?: number
  old_position?: number
}

export function toApiComment(c: ReviewCommentInput): ApiReviewComment {
  return c.side === 'old'
    ? { path: c.path, body: c.body, old_position: c.position }
    : { path: c.path, body: c.body, new_position: c.position }
}

/** POST /repos/{repo}/pulls/{n}/reviews（event 存在则立即提交该 review）。 */
export async function createReview(
  cfg: GiteaConfig,
  number: number,
  payload: { event: ReviewEvent; body?: string; comments: ApiReviewComment[] }
): Promise<{ id: number }> {
  const res = await request(cfg, `/pulls/${number}/reviews`, {
    method: 'POST',
    body: { event: payload.event, body: payload.body, comments: payload.comments }
  })
  const review = (await res.json()) as { id?: number }
  return { id: review.id ?? 0 }
}

/** POST /repos/{repo}/pulls/{n}/merge（Gitea 1.25：MergePullRequestOption{Do, MergeTitleField, …}）。 */
export async function mergePull(
  cfg: GiteaConfig,
  number: number,
  opts: { method: MergeMethod; title?: string; message?: string }
): Promise<void> {
  await request(cfg, `/pulls/${number}/merge`, {
    method: 'POST',
    body: {
      Do: opts.method,
      ...(opts.title !== undefined && opts.title !== '' ? { MergeTitleField: opts.title } : {}),
      ...(opts.message !== undefined && opts.message !== '' ? { MergeMessageField: opts.message } : {})
    }
  })
}
