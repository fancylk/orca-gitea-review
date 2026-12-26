// 变更文件侧栏的纯函数：中间省略、路径过滤、按目录分组。与 UI 无关，便于单测。
import type { PRFile } from './protocol'

/** 长路径省略中间：保留头尾，用 … 连接；短于 max 时原样返回。 */
export function middleEllipsis(text: string, max = 44): string {
  const limit = Math.max(8, Math.floor(max))
  if (text.length <= limit) return text
  const head = Math.ceil((limit - 1) / 2)
  const tail = Math.floor((limit - 1) / 2)
  return `${text.slice(0, head)}…${text.slice(text.length - tail)}`
}

/** 文件所在目录；顶层文件返回 `.`。 */
export function dirOf(path: string): string {
  const slash = path.lastIndexOf('/')
  return slash >= 0 ? path.slice(0, slash) : '.'
}

/** 按路径即时过滤（大小写不敏感，也匹配重命名前的路径）；空查询返回全部。 */
export function filterFiles(files: readonly PRFile[], query: string): PRFile[] {
  const q = query.trim().toLowerCase()
  if (!q) return files.slice()
  return files.filter((f) => {
    if (f.path.toLowerCase().includes(q)) return true
    return f.previousPath !== null && f.previousPath.toLowerCase().includes(q)
  })
}

export interface DirGroup {
  dir: string
  files: PRFile[]
}

/** 按目录分组：目录按名字排序，组内文件按路径排序。 */
export function groupByDir(files: readonly PRFile[]): DirGroup[] {
  const map = new Map<string, PRFile[]>()
  for (const file of files) {
    const dir = dirOf(file.path)
    const group = map.get(dir)
    if (group) group.push(file)
    else map.set(dir, [file])
  }
  return [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([dir, group]) => ({
      dir,
      files: group.slice().sort((x, y) => x.path.localeCompare(y.path))
    }))
}
