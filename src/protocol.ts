// 面板与 worker 的共享契约：数据类型声明一次，两端共用（panel.tsx 与 worker.ts 都引用本文件）。
export {}

// —— 共享数据类型 ——

/** PR 摘要（列表与详情共用）。 */
export interface PRSummary {
  number: number
  title: string
  state: 'open' | 'closed'
  /** Gitea 的 merged 字段：已合并为 true（state 同时变为 closed）。 */
  hasMerged: boolean
  /** null 表示未知（列表接口可能不带该字段）。 */
  mergeable: boolean | null
  draft: boolean
  user: string
  headRef: string
  headRepo: string | null
  /** Gitea 的 head.label，通常是 owner:branch；用于按分支名匹配。 */
  headLabel: string
  baseRef: string
  updatedAt: string
}

/** 变更文件（来自 Gitea /pulls/{n}/files）。 */
export interface PRFile {
  path: string
  previousPath: string | null
  status: string
  additions: number
  deletions: number
  changes: number
}

/** PR 详情 + 变更文件列表。 */
export interface PRDetail {
  pr: PRSummary
  files: PRFile[]
}

export type DiffLineType = 'context' | 'add' | 'del'

/** 统一 diff 中的一行；oldNumber / newNumber 为空表示该侧没有这一行。 */
export interface DiffLine {
  type: DiffLineType
  oldNumber: number | null
  newNumber: number | null
  text: string
}

/** 一个 @@ hunk，带解析出的新旧起始行号。 */
export interface DiffHunk {
  header: string
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  lines: DiffLine[]
}

export type DiffFileStatus = 'added' | 'deleted' | 'renamed' | 'modified' | 'changed'

/** 解析后的单个文件 diff。 */
export interface DiffFile {
  path: string
  oldPath: string | null
  status: DiffFileStatus
  binary: boolean
  additions: number
  deletions: number
  hunks: DiffHunk[]
}

export type MergeMethod = 'merge' | 'rebase' | 'rebase-merge' | 'squash' | 'fast-forward-only'

export type ReviewEvent = 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES'

/** 行内评论（提交给 Gitea 的一条评论的描述）。 */
export interface ReviewCommentInput {
  path: string
  side: 'old' | 'new'
  position: number
  body: string
}

/** 面板本地的草稿评论；保存草稿不会写远端，提交 review / 单独提交时才发送。 */
export interface DraftComment extends ReviewCommentInput {
  id: string
}

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    /** 拉取 PR 列表（open / closed / all；merged 由面板在 closed 里筛选）。 */
    'listPRs': {
      input: { state: 'open' | 'closed' | 'all'; limit?: number }
      output: { prs: PRSummary[] }
    }
    /** PR 详情 + 变更文件列表（/pulls/{n} 与 /pulls/{n}/files）。 */
    'getPR': { input: { number: number }; output: PRDetail }
    /** 按分支名在当前仓库里找 PR：优先最新的 open，其次最新的已合并/已关闭。 */
    'findPRByBranch': { input: { branch: string }; output: { number: number | null; pr: PRSummary | null } }
    /** 拉取 /pulls/{n}.diff 并解析为按文件分组的结构化 hunks。 */
    'getDiff': {
      input: { number: number; refresh?: boolean }
      output: { number: number; files: DiffFile[] }
    }
    /** 提交单条行内评论（Gitea review comment API）；confirm=true 才会真正写入。 */
    'postComment': {
      input: { number: number; path: string; side: 'old' | 'new'; position: number; body: string; confirm: boolean }
      output: { posted: boolean; reviewId: number }
    }
    /** 批量提交 review：行内评论 + COMMENT / APPROVE / REQUEST_CHANGES；confirm=true 才会真正写入。 */
    'submitReview': {
      input: { number: number; event: ReviewEvent; body?: string; comments: ReviewCommentInput[]; confirm: boolean }
      output: { posted: boolean; reviewId: number }
    }
    /** 合并 PR；必须带 confirm=true 与 merge method（默认 squash）。 */
    'mergePR': {
      input: { number: number; method: MergeMethod; title?: string; message?: string; confirm: boolean }
      output: { merged: boolean }
    }
  }
}
