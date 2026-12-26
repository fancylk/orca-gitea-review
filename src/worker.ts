// 插件自己的 worker（独立 Node 进程，有网络）：面板 frame 无网络，所有 Gitea 请求都在这里转发。
// 读操作：listPRs / getPR / getDiff；写操作：postComment / submitReview / mergePR，
// 三个写操作都必须带 confirm=true 才会真正写入远端，否则直接拒绝。
import type { OrcaWorkerApi } from 'orca/worker'
import { parseUnifiedDiff } from './diff'
import {
  createReview,
  findPullsByBranch,
  getPull,
  getPullFiles,
  getRawDiff,
  listPulls,
  mergePull,
  toApiComment
} from './gitea'
import type { DiffFile, ReviewCommentInput } from './protocol'

const TOKEN_KEY = 'giteaToken'
const DEFAULT_BASE_URL = 'https://gitea.example.com'
const DEFAULT_REPO = 'acme/example-repo'
const DIFF_CACHE_TTL_MS = 60_000
const BRANCH_CACHE_TTL_MS = 120_000

const CONFIRM_MESSAGE = '需要显式 confirm=true 才会写入远端，已拒绝执行'

interface CacheEntry {
  at: number
  files: DiffFile[]
}

export default function activate(orca: OrcaWorkerApi): void {
  const diffCache = new Map<number, CacheEntry>()
  const branchCache = new Map<string, { at: number; number: number | null; pr: PRSummary | null }>()

  async function loadConfig() {
    const settings = await orca.settings.get()
    const baseUrl =
      typeof settings.giteaBaseUrl === 'string' && settings.giteaBaseUrl.trim()
        ? settings.giteaBaseUrl.trim().replace(/\/+$/, '')
        : DEFAULT_BASE_URL
    const repo = typeof settings.repo === 'string' && settings.repo.trim() ? settings.repo.trim() : DEFAULT_REPO
    const token = await orca.secrets.get(TOKEN_KEY)
    return { baseUrl, repo, token: token && token.trim() ? token.trim() : null }
  }

  function withToken(cfg: Awaited<ReturnType<typeof loadConfig>>) {
    if (!cfg.token) {
      throw new Error('尚未配置 Gitea 访问令牌：请在面板的设置里填写 token（保存在加密存储 secrets 中）')
    }
    return cfg
  }

  orca.panels.handle('listPRs', async ({ state, limit }) => {
    const cfg = withToken(await loadConfig())
    return { prs: await listPulls(cfg, state, limit ?? 50) }
  })

  orca.panels.handle('findPRByBranch', async ({ branch }) => {
    const wanted = typeof branch === 'string' ? branch.trim() : ''
    if (!wanted) return { number: null, pr: null }
    const cached = branchCache.get(wanted)
    if (cached && Date.now() - cached.at < BRANCH_CACHE_TTL_MS) {
      return { number: cached.number, pr: cached.pr }
    }
    const cfg = withToken(await loadConfig())
    const matches = await findPullsByBranch(cfg, wanted)
    const pr = matches[0] ?? null
    const answer = { number: pr?.number ?? null, pr }
    branchCache.set(wanted, { at: Date.now(), ...answer })
    orca.log(`branch ${wanted}: ${matches.length} matching PR(s), using #${pr?.number ?? '-'}`)
    return answer
  })

  orca.panels.handle('getPR', async ({ number }) => {
    const cfg = withToken(await loadConfig())
    const [pr, files] = await Promise.all([getPull(cfg, number), getPullFiles(cfg, number)])
    return { pr, files }
  })

  orca.panels.handle('getDiff', async ({ number, refresh }) => {
    const cfg = withToken(await loadConfig())
    const cached = diffCache.get(number)
    if (!refresh && cached && Date.now() - cached.at < DIFF_CACHE_TTL_MS) {
      return { number, files: cached.files }
    }
    const raw = await getRawDiff(cfg, number)
    const files = parseUnifiedDiff(raw)
    diffCache.set(number, { at: Date.now(), files })
    orca.log(`parsed diff for PR #${number}: ${files.length} file(s)`)
    return { number, files }
  })

  orca.panels.handle('postComment', async ({ number, path, side, position, body, confirm }) => {
    if (confirm !== true) throw new Error(`postComment ${CONFIRM_MESSAGE}`)
    if (!body.trim()) throw new Error('评论内容不能为空')
    const cfg = withToken(await loadConfig())
    const review = await createReview(cfg, number, { event: 'COMMENT', comments: [toApiComment({ path, side, position, body })] })
    orca.log(`posted inline comment on ${path} (PR #${number}, review ${review.id})`)
    return { posted: true, reviewId: review.id }
  })

  orca.panels.handle('submitReview', async ({ number, event, body, comments, confirm }) => {
    if (confirm !== true) throw new Error(`submitReview ${CONFIRM_MESSAGE}`)
    if (comments.length === 0 && !body?.trim() && event !== 'APPROVE') {
      throw new Error('没有可提交的内容（无评论草稿且总结为空）')
    }
    const cfg = withToken(await loadConfig())
    const mapped: ReviewCommentInput[] = comments.map((c) => ({
      path: c.path,
      side: c.side,
      position: c.position,
      body: c.body
    }))
    const review = await createReview(cfg, number, {
      event,
      body: body?.trim() ? body : undefined,
      comments: mapped.map(toApiComment)
    })
    orca.log(`submitted ${event} review with ${mapped.length} comment(s) (PR #${number}, review ${review.id})`)
    return { posted: true, reviewId: review.id }
  })

  orca.panels.handle('mergePR', async ({ number, method, title, message, confirm }) => {
    if (confirm !== true) throw new Error(`mergePR ${CONFIRM_MESSAGE}`)
    const cfg = withToken(await loadConfig())
    await mergePull(cfg, number, { method, title, message })
    diffCache.delete(number)
    orca.log(`merged PR #${number} (${method})`)
    return { merged: true }
  })
}
