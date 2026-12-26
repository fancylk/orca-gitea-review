// 展示层纯函数测试：并排配对与隐藏空白变更。
import { assert, test } from 'orca/testing'
import { hideWhitespaceChanges, hunkLineCount, normalizedLineText, toSplitRows } from './diff-view'
import type { DiffLine } from './protocol'

function context(oldNumber: number, newNumber: number, text: string): DiffLine {
  return { type: 'context', oldNumber, newNumber, text }
}
function del(oldNumber: number, text: string): DiffLine {
  return { type: 'del', oldNumber, newNumber: null, text }
}
function add(newNumber: number, text: string): DiffLine {
  return { type: 'add', oldNumber: null, newNumber, text }
}

test('并排视图：上下文两边都有，删除与新增按顺序配对，多出的一侧留空', () => {
  const lines: DiffLine[] = [
    context(1, 1, 'same'),
    del(2, '旧一'),
    del(3, '旧二'),
    add(2, '新一'),
    add(3, '新二'),
    add(4, '新三'),
    context(4, 5, 'tail')
  ]
  const rows = toSplitRows(lines)
  assert.equal(rows.length, 5)
  assert.equal(rows[0].left?.text, 'same')
  assert.equal(rows[0].right?.text, 'same')
  assert.equal(rows[1].left?.text, '旧一')
  assert.equal(rows[1].right?.text, '新一')
  assert.equal(rows[2].left?.text, '旧二')
  assert.equal(rows[2].right?.text, '新二')
  assert.equal(rows[3].left, null)
  assert.equal(rows[3].right?.text, '新三')
  assert.equal(rows[4].left?.text, 'tail')
  assert.equal(rows[4].right?.text, 'tail')
})

test('并排视图：只有删除或只有新增时另一侧留空', () => {
  const onlyDel = toSplitRows([del(1, 'gone'), context(2, 1, 'ctx')])
  assert.equal(onlyDel[0].left?.text, 'gone')
  assert.equal(onlyDel[0].right, null)
  const onlyAdd = toSplitRows([context(1, 1, 'ctx'), add(2, 'new')])
  assert.equal(onlyAdd[1].left, null)
  assert.equal(onlyAdd[1].right?.text, 'new')
})

test('隐藏空白变更：只改空白的删除/新增对不显示，真实改动保留', () => {
  const lines: DiffLine[] = [
    context(1, 1, 'head'),
    del(2, 'const a = 1;'),
    add(2, 'const   a   =   1;'),
    del(3, 'real old'),
    add(3, 'real new'),
    context(4, 4, 'tail')
  ]
  const hidden = hideWhitespaceChanges(lines)
  const texts = hidden.map((l) => `${l.type}:${l.text}`)
  assert.deepEqual(texts, ['context:head', 'del:real old', 'add:real new', 'context:tail'])
  assert.equal(normalizedLineText('a b\tc'), 'abc')
})

test('隐藏空白变更：数量不等时保留未配对的行', () => {
  const lines: DiffLine[] = [del(1, 'same'), add(1, ' same '), add(2, 'extra')]
  const hidden = hideWhitespaceChanges(lines)
  assert.equal(hidden.length, 1)
  assert.equal(hidden[0].type, 'add')
  assert.equal(hidden[0].text, 'extra')
})

test('hunkLineCount 汇总所有 hunk 的行数', () => {
  assert.equal(hunkLineCount([{ lines: [context(1, 1, 'a'), add(2, 'b')] }, { lines: [del(1, 'c')] }]), 3)
})
