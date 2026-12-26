// parseUnifiedDiff 的单元测试（纯函数，无 Gitea 依赖）。
import { assert, test } from 'orca/testing'
import { parseUnifiedDiff } from './diff'

test('解析修改文件的行号与增删行', () => {
  const diff = [
    'diff --git a/a.java b/a.java',
    'index 111..222 100644',
    '--- a/a.java',
    '+++ b/a.java',
    '@@ -10,4 +10,5 @@ class A {',
    ' 上下文一',
    '-旧行',
    '+新行',
    '+另一新行',
    ' 上下文二'
  ].join('\n')
  const files = parseUnifiedDiff(diff)
  assert.equal(files.length, 1)
  const f = files[0]
  assert.equal(f.path, 'a.java')
  assert.equal(f.status, 'modified')
  assert.equal(f.binary, false)
  assert.equal(f.additions, 2)
  assert.equal(f.deletions, 1)
  assert.equal(f.hunks.length, 1)
  const h = f.hunks[0]
  assert.equal(h.oldStart, 10)
  assert.equal(h.oldLines, 4)
  assert.equal(h.newStart, 10)
  assert.equal(h.newLines, 5)
  assert.deepEqual(
    h.lines.map((l) => [l.type, l.oldNumber, l.newNumber]),
    [
      ['context', 10, 10],
      ['del', 11, null],
      ['add', null, 11],
      ['add', null, 12],
      ['context', 12, 13]
    ]
  )
})

test('新增文件（-0,0）与删除文件（+0,0）', () => {
  const diff = [
    'diff --git a/new.txt b/new.txt',
    'new file mode 100644',
    'index 000..111 100644',
    '--- /dev/null',
    '+++ b/new.txt',
    '@@ -0,0 +1,2 @@',
    '+one',
    '+two',
    'diff --git a/gone.txt b/gone.txt',
    'deleted file mode 100644',
    'index 222..000 100644',
    '--- a/gone.txt',
    '+++ /dev/null',
    '@@ -1,1 +0,0 @@',
    '-only line'
  ].join('\n')
  const files = parseUnifiedDiff(diff)
  assert.equal(files.length, 2)
  const added = files[0]
  assert.equal(added.status, 'added')
  assert.equal(added.additions, 2)
  assert.deepEqual(
    added.hunks[0].lines.map((l) => [l.type, l.oldNumber, l.newNumber]),
    [
      ['add', null, 1],
      ['add', null, 2]
    ]
  )
  const deleted = files[1]
  assert.equal(deleted.status, 'deleted')
  assert.equal(deleted.path, 'gone.txt')
  assert.equal(deleted.deletions, 1)
  assert.deepEqual(
    deleted.hunks[0].lines.map((l) => [l.type, l.oldNumber, l.newNumber]),
    [['del', 1, null]]
  )
})

test('重命名与纯重命名（无 ---/+++ 行）', () => {
  const renamed = parseUnifiedDiff(
    [
      'diff --git a/old-name.java b/new-name.java',
      'similarity index 95%',
      'rename from old-name.java',
      'rename to new-name.java',
      'index 111..222 100644',
      '--- a/old-name.java',
      '+++ b/new-name.java',
      '@@ -1,1 +1,1 @@',
      '-x',
      '+y'
    ].join('\n')
  )
  assert.equal(renamed.length, 1)
  assert.equal(renamed[0].status, 'renamed')
  assert.equal(renamed[0].path, 'new-name.java')
  assert.equal(renamed[0].oldPath, 'old-name.java')

  const pure = parseUnifiedDiff(
    [
      'diff --git a/pure-old.md b/pure-new.md',
      'similarity index 100%',
      'rename from pure-old.md',
      'rename to pure-new.md'
    ].join('\n')
  )
  assert.equal(pure.length, 1)
  assert.equal(pure[0].status, 'renamed')
  assert.equal(pure[0].path, 'pure-new.md')
  assert.equal(pure[0].oldPath, 'pure-old.md')
  assert.equal(pure[0].hunks.length, 0)
})

test('二进制文件与权限变更', () => {
  const files = parseUnifiedDiff(
    [
      'diff --git a/logo.png b/logo.png',
      'index 111..222 100644',
      'Binary files a/logo.png and b/logo.png differ',
      'diff --git a/script.sh b/script.sh',
      'old mode 100644',
      'new mode 100755'
    ].join('\n')
  )
  assert.equal(files.length, 2)
  assert.equal(files[0].binary, true)
  assert.equal(files[0].hunks.length, 0)
  assert.equal(files[0].status, 'modified')
  assert.equal(files[1].binary, false)
  assert.equal(files[1].hunks.length, 0)
  assert.equal(files[1].status, 'changed')
})

test('忽略「No newline」标记并容忍 CRLF 行尾', () => {
  const diff = [
    'diff --git a/a.txt b/a.txt',
    'index 111..222 100644',
    '--- a/a.txt',
    '+++ b/a.txt',
    '@@ -1,1 +1,1 @@',
    '-old\r',
    '+new\r',
    '\\ No newline at end of file\r',
    ''
  ].join('\n')
  const files = parseUnifiedDiff(diff)
  assert.equal(files.length, 1)
  assert.equal(files[0].hunks[0].lines.length, 2)
  assert.equal(files[0].hunks[0].lines[0].text, 'old')
  assert.equal(files[0].hunks[0].lines[1].text, 'new')
})

test('多 hunk 连续行号', () => {
  const files = parseUnifiedDiff(
    [
      'diff --git a/m.java b/m.java',
      'index 111..222 100644',
      '--- a/m.java',
      '+++ b/m.java',
      '@@ -1,2 +1,2 @@',
      ' a',
      '-b',
      '+B',
      '@@ -10,2 +10,2 @@',
      ' c',
      '-d',
      '+D'
    ].join('\n')
  )
  assert.equal(files[0].hunks.length, 2)
  const second = files[0].hunks[1]
  assert.deepEqual(
    second.lines.map((l) => [l.type, l.oldNumber, l.newNumber]),
    [
      ['context', 10, 10],
      ['del', 11, null],
      ['add', null, 11]
    ]
  )
})

test('fixtures 样例可被完整解析', async () => {
  const { sampleDiffFiles } = await import('./fixtures')
  assert.equal(sampleDiffFiles.length, 3)
  assert.equal(sampleDiffFiles[0].path, '.lattice/reviews/review-log.md')
  assert.equal(sampleDiffFiles[1].status, 'added')
  assert.equal(sampleDiffFiles[2].status, 'deleted')
})
