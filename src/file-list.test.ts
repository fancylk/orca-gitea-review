// 侧栏纯函数测试：中间省略、过滤与目录分组。
import { assert, test } from 'orca/testing'
import { dirOf, filterFiles, groupByDir, middleEllipsis } from './file-list'
import type { PRFile } from './protocol'

const files: PRFile[] = [
  { path: '.lattice/reviews/review-log.md', previousPath: null, status: 'changed', additions: 7, deletions: 0, changes: 7 },
  {
    path: 'src/shared-kernel/src/main/java/com/example/CommentTabAccessQueryImpl.java',
    previousPath: null,
    status: 'changed',
    additions: 229,
    deletions: 53,
    changes: 282
  },
  {
    path: 'src/shared-kernel/src/test/java/com/example/CommentTabAccessQueryImplTest.java',
    previousPath: 'src/old/CommentTabAccessQueryImplTest.java',
    status: 'renamed',
    additions: 137,
    deletions: 0,
    changes: 137
  }
]

test('middleEllipsis：短路径原样，长路径保留头尾', () => {
  assert.equal(middleEllipsis('.lattice/reviews/review-log.md'), '.lattice/reviews/review-log.md')
  const long = 'src/shared-kernel/src/main/java/com/example/CommentTabAccessQueryImpl.java'
  const short = middleEllipsis(long, 30)
  assert.equal(short.length, 30)
  assert.ok(short.includes('…'))
  assert.ok(short.startsWith('src'))
  assert.ok(short.endsWith('Impl.java'))
  assert.equal(middleEllipsis('abcdefghij', 10), 'abcdefghij')
})

test('filterFiles：按路径即时过滤，大小写不敏感，清空恢复全部', () => {
  assert.equal(filterFiles(files, '').length, 3)
  assert.equal(filterFiles(files, '   ').length, 3)
  assert.equal(filterFiles(files, 'commenttab').length, 2)
  assert.equal(filterFiles(files, '.LATTICE').length, 1)
  const renamed = filterFiles(files, 'old/comment')
  assert.equal(renamed.length, 1)
  assert.equal(renamed[0].path, files[2].path)
  assert.equal(filterFiles(files, 'no-such-file').length, 0)
})

test('dirOf 与 groupByDir：目录分组、组内排序与文件数', () => {
  assert.equal(dirOf('a/b/c.java'), 'a/b')
  assert.equal(dirOf('README.md'), '.')
  const groups = groupByDir(files)
  assert.equal(groups.length, 3)
  assert.equal(groups[0].dir, '.lattice/reviews')
  assert.equal(groups[0].files.length, 1)
  assert.equal(groups[1].files.length, 1)
  assert.equal(groups[2].files.length, 1)
  assert.ok(groups[1].dir.includes('/main/'))
  assert.ok(groups[2].dir.includes('/test/'))
  assert.ok(groups[1].files[0].path.endsWith('CommentTabAccessQueryImpl.java'))
  assert.ok(groups[2].files[0].path.endsWith('CommentTabAccessQueryImplTest.java'))
})
