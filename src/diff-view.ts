// diff 展示层的纯函数：并排视图配对、隐藏空白变更。与 gitea/diff 解析无关，便于单测。
import type { DiffLine } from './protocol'

/** 并排视图的一行：左右两侧各放一条 diff 行，缺一侧时为 null。 */
export interface SplitRow {
  left: DiffLine | null
  right: DiffLine | null
}

/** 归一化：去掉全部空白，用来判断「只改了空白」。 */
export function normalizedLineText(text: string): string {
  return text.replace(/\s+/g, '')
}

/**
 * 去掉只改了空白的删除/新增对：在一个 hunk 里，连续的 `-` 行后紧跟连续 `+` 行时按顺序配对，
 * 文本去掉空白后相同则两边都不显示；文本真有差异或数量不等的行保留。
 */
export function hideWhitespaceChanges(lines: DiffLine[]): DiffLine[] {
  const out: DiffLine[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (line.type !== 'del') {
      out.push(line)
      i++
      continue
    }
    const dels: DiffLine[] = []
    const adds: DiffLine[] = []
    let j = i
    while (j < lines.length && lines[j].type === 'del') {
      dels.push(lines[j])
      j++
    }
    let k = j
    while (k < lines.length && lines[k].type === 'add') {
      adds.push(lines[k])
      k++
    }
    if (adds.length === 0) {
      out.push(line)
      i++
      continue
    }
    const keptDels: DiffLine[] = []
    const keptAdds: DiffLine[] = []
    const paired = Math.min(dels.length, adds.length)
    for (let p = 0; p < paired; p++) {
      if (normalizedLineText(dels[p].text) !== normalizedLineText(adds[p].text)) {
        keptDels.push(dels[p])
        keptAdds.push(adds[p])
      }
    }
    out.push(...keptDels, ...keptAdds, ...dels.slice(paired), ...adds.slice(paired))
    i = k
  }
  return out
}

/** 统一视图 → 并排视图：上下文行两边都有；连续的删除与新增按顺序左右配对，剩余的一侧留空。 */
export function toSplitRows(lines: DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (line.type === 'context') {
      rows.push({ left: line, right: line })
      i++
      continue
    }
    if (line.type === 'del') {
      const dels: DiffLine[] = []
      const adds: DiffLine[] = []
      let j = i
      while (j < lines.length && lines[j].type === 'del') {
        dels.push(lines[j])
        j++
      }
      let k = j
      while (k < lines.length && lines[k].type === 'add') {
        adds.push(lines[k])
        k++
      }
      const count = Math.max(dels.length, adds.length)
      for (let p = 0; p < count; p++) {
        rows.push({ left: dels[p] ?? null, right: adds[p] ?? null })
      }
      i = k
      continue
    }
    rows.push({ left: null, right: line })
    i++
  }
  return rows
}

/** hunk 内可见行数（用于大文件阈值与「仍然展开全部」提示）。 */
export function hunkLineCount(hunks: readonly { lines: readonly DiffLine[] }[]): number {
  return hunks.reduce((total, hunk) => total + hunk.lines.length, 0)
}
