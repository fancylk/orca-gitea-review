// 解析 unified diff 文本（Gitea GET /pulls/{n}.diff 返回的格式）为按文件分组的结构化 hunks。
// 纯函数，无依赖：worker 与测试都直接使用。
import type { DiffFile, DiffFileStatus, DiffHunk, DiffLine } from './protocol'

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/

const QUOTED_HEADER_RE = /^diff --git "(.+)" "(.+)"$/
const PLAIN_HEADER_RE = /^diff --git a\/(.+) b\/(.+)$/

function stripAbPrefix(value: string): string | null {
  if (value === '/dev/null') return null
  if (value.startsWith('a/') || value.startsWith('b/')) return value.slice(2)
  return value
}

/** 解析 "diff --git a/x b/x" 行（尽力而为，含空格路径）。 */
function parseDiffGitHeader(line: string): { oldPath: string | null; newPath: string | null } {
  const quoted = QUOTED_HEADER_RE.exec(line)
  if (quoted) return { oldPath: quoted[1], newPath: quoted[2] }
  const plain = PLAIN_HEADER_RE.exec(line)
  if (plain) return { oldPath: plain[1], newPath: plain[2] }
  return { oldPath: null, newPath: null }
}

function finalizeFile(
  f: Omit<DiffFile, 'status' | 'oldPath'>,
  meta: {
    minusPath: string | null
    plusPath: string | null
    renameFrom: string | null
    renameTo: string | null
  }
): DiffFile {
  const path = meta.renameTo ?? meta.plusPath ?? meta.renameFrom ?? meta.minusPath ?? f.path
  let status: DiffFileStatus
  if (meta.minusPath === null && meta.plusPath !== null) status = 'added'
  else if (meta.plusPath === null && meta.minusPath !== null) status = 'deleted'
  else if (meta.renameTo !== null) status = 'renamed'
  else if (f.hunks.length === 0 && !f.binary) status = 'changed'
  else status = 'modified'
  const oldPath =
    (meta.renameFrom ?? meta.minusPath ?? null) !== null && (meta.renameFrom ?? meta.minusPath) !== path
      ? (meta.renameFrom ?? meta.minusPath ?? null)
      : null
  return { ...f, path, oldPath, status }
}

/**
 * 解析 unified diff 文本。支持：新增/删除/重命名/权限变更、二进制标记、多 hunk、
 * 「\ No newline at end of file」、CRLF 行尾；无法识别的行被忽略。
 */
export function parseUnifiedDiff(diff: string): DiffFile[] {
  const files: DiffFile[] = []
  let current: Omit<DiffFile, 'status' | 'oldPath'> | null = null
  let hunk: DiffHunk | null = null
  let oldNo = 0
  let newNo = 0
  const meta = { minusPath: null as string | null, plusPath: null as string | null, renameFrom: null as string | null, renameTo: null as string | null }

  const lines = diff.split('\n')
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]
    if (line.endsWith('\r')) line = line.slice(0, -1)
    // 结尾由最后一个 \n 产生的空行
    if (line === '' && i === lines.length - 1) break

    if (line.startsWith('diff --git ')) {
      if (current) files.push(finalizeFile(current, meta))
      const header = parseDiffGitHeader(line)
      current = { path: header.newPath ?? '', oldPath: null, binary: false, additions: 0, deletions: 0, hunks: [] }
      meta.minusPath = header.oldPath
      meta.plusPath = header.newPath
      meta.renameFrom = null
      meta.renameTo = null
      hunk = null
      continue
    }
    if (!current) continue

    if (line.startsWith('Binary files') || line.startsWith('GIT binary patch')) {
      current.binary = true
      hunk = null
      continue
    }

    if (hunk === null) {
      // 文件头区域
      if (line.startsWith('--- ')) {
        meta.minusPath = stripAbPrefix(line.slice(4))
      } else if (line.startsWith('+++ ')) {
        meta.plusPath = stripAbPrefix(line.slice(4))
      } else if (line.startsWith('rename from ')) {
        meta.renameFrom = line.slice('rename from '.length)
      } else if (line.startsWith('rename to ')) {
        meta.renameTo = line.slice('rename to '.length)
      } else if (line.startsWith('@@')) {
        hunk = startHunk(line, current)
        if (hunk) {
          oldNo = hunk.oldStart
          newNo = hunk.newStart
        }
      }
      // old mode / new mode / index / similarity 等忽略
      continue
    }

    // hunk 内容区域
    if (line.startsWith('@@')) {
      hunk = startHunk(line, current)
      if (hunk) {
        oldNo = hunk.oldStart
        newNo = hunk.newStart
      }
      continue
    }
    const mark = line.charAt(0)
    if (mark === ' ') {
      hunk.lines.push({ type: 'context', oldNumber: oldNo || null, newNumber: newNo || null, text: line.slice(1) })
      oldNo++
      newNo++
    } else if (mark === '+') {
      hunk.lines.push({ type: 'add', oldNumber: null, newNumber: newNo || null, text: line.slice(1) })
      newNo++
      current.additions++
    } else if (mark === '-') {
      hunk.lines.push({ type: 'del', oldNumber: oldNo || null, newNumber: null, text: line.slice(1) })
      oldNo++
      current.deletions++
    } else if (mark === '\\') {
      // 「\ No newline at end of file」
    } else {
      // 容错：空行按上下文处理
      hunk.lines.push({ type: 'context', oldNumber: oldNo || null, newNumber: newNo || null, text: line })
      oldNo++
      newNo++
    }
  }
  if (current) files.push(finalizeFile(current, meta))
  return files
}

function startHunk(line: string, file: Omit<DiffFile, 'status' | 'oldPath'>): DiffHunk | null {
  const m = HUNK_RE.exec(line)
  if (!m) return null
  const hunk: DiffHunk = {
    header: line,
    oldStart: Number(m[1]),
    oldLines: m[2] !== undefined ? Number(m[2]) : 1,
    newStart: Number(m[3]),
    newLines: m[4] !== undefined ? Number(m[4]) : 1,
    lines: []
  }
  file.hunks.push(hunk)
  return hunk
}
