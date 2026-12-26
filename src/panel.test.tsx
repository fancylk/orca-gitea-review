// 面板交互测试：mock host 桩掉 worker 请求，验证自动关联、Files changed 查看体验与合并确认。
// 关键验收点：浏览/勾选/折叠不发任何写请求；合并未确认前不发请求，确认时带 confirm=true。
import { assert, mockHost, mount, test } from 'orca/testing'
import type { MockHost } from 'orca/testing'
import * as panel from './panel'
import { sampleDetail, sampleDiffFiles, sampleOpenDetail, sampleOpenPR, samplePR } from './fixtures'

const SETTINGS = {
  giteaBaseUrl: 'https://gitea.example.com',
  repo: 'acme/example-repo',
  mergeMethod: 'squash'
}

interface MergeInput {
  number: number
  method: string
  title?: string
  message?: string
  confirm: boolean
}

function makeHost(merged: MergeInput[]): MockHost {
  return mockHost({
    settings: SETTINGS,
    secrets: { giteaToken: 'tok' },
    requests: {
      'listPRs': ({ state }: { state: 'open' | 'closed' | 'all' }) => ({
        prs: state === 'open' ? [sampleOpenPR] : [sampleOpenPR, samplePR]
      }),
      'getPR': (input: { number: number }) => (input.number === sampleOpenPR.number ? sampleOpenDetail : sampleDetail),
      'getDiff': () => ({ number: sampleDetail.pr.number, files: sampleDiffFiles }),
      'mergePR': (input: MergeInput) => {
        merged.push(input)
        return { merged: true }
      }
    }
  })
}

test('阅读链路：列表 → 文件树 → diff，折叠与统一/并排切换', async () => {
  const merged: MergeInput[] = []
  const host = makeHost(merged)
  const view = await mount(panel, { host })
  await view.settled()

  // #125 是已合并 PR：切到「已合并」筛选后从列表打开
  assert.ok(view.find({ type: 'Tree', label: 'PR 列表' }), 'PR 列表应显示')
  await view.select({ type: 'Select', label: '状态筛选' }, 'merged')
  await view.settled()
  await view.selectItem({ type: 'Tree', label: 'PR 列表' }, '125')
  await view.settled()

  // 详情：标题、分支、变更文件总数
  assert.ok(view.find({ type: 'Heading', text: /修复评论统计页签/ }))
  assert.ok(view.find({ type: 'Text', text: /feature\/demo/ }))
  assert.ok(view.find({ type: 'Text', text: 'Files changed' }))
  assert.ok(view.find({ type: 'Text', text: /3 个文件/ }))
  assert.ok(view.find({ type: 'Text', text: /已查看\s*0\s*\/\s*3/ }))
  const path = '.lattice/reviews/review-log.md'
  assert.ok(view.find({ type: 'Text', text: '+## 2026-12-23 新增段落标题' }))

  // 折叠 / 展开
  await view.press({ type: 'IconButton', label: `折叠 ${path}` })
  await view.settled()
  assert.equal(view.find({ type: 'Text', text: '+## 2026-12-23 新增段落标题' }), null, 'fold 后应隐藏 diff 行')
  await view.press({ type: 'IconButton', label: `展开 ${path}` })
  await view.settled()
  assert.ok(view.find({ type: 'Text', text: '+## 2026-12-23 新增段落标题' }))

  // 统一 / 并排切换仍然渲染同一行
  await view.select({ type: 'Select', label: 'diff 视图' }, 'split')
  assert.ok(view.find({ type: 'Text', text: '+## 2026-12-23 新增段落标题' }))
  await view.select({ type: 'Select', label: 'diff 视图' }, 'unified')
  assert.ok(view.find({ type: 'Text', text: '+## 2026-12-23 新增段落标题' }))

  // 阅读阶段不产生任何写请求
  assert.equal(merged.length, 0)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('合并流程：二次确认显示目标分支与提交标题，squash 默认', async () => {
  const merged: MergeInput[] = []
  const host = makeHost(merged)
  const view = await mount(panel, { host })
  await view.settled()

  // 打开未合并的 PR #7830
  await view.selectItem({ type: 'Tree', label: 'PR 列表' }, '7830')
  await view.settled()

  // #125 已合并 → 合并按钮禁用；#7830 开启 → 可合并
  const mergeButton = view.find({ type: 'Button', text: '合并…' })
  assert.ok(mergeButton)
  assert.equal(mergeButton!.disabled, false)

  await view.press({ type: 'Button', text: '合并…' })

  const callout = view.find({ type: 'Callout', text: /dev-4\.0/ })
  assert.ok(callout, '确认框应显示目标分支')
  assert.ok(view.find({ type: 'Text', text: /将把 PR/ }))

  // 默认提交标题 = PR 标题 (#编号)
  const titleInput = view.find({ type: 'Input', label: '提交标题' })
  assert.ok(titleInput)
  assert.equal(view.valueOf(titleInput!), 'feat(富文本): v4.0 富文本对比算法更新表格空行对比 (#7830)')

  // 默认合并方式来自 settings（squash）
  const methodSelect = view.find({ type: 'Select', label: '合并方式' })
  assert.ok(methodSelect)
  assert.equal(view.valueOf(methodSelect!), 'squash')

  // 未确认前没有写请求
  assert.equal(merged.length, 0)
  await view.press({ type: 'Button', text: '确认合并' })
  await view.settled()

  assert.equal(merged.length, 1)
  assert.equal(merged[0].number, 7830)
  assert.equal(merged[0].method, 'squash')
  assert.equal(merged[0].confirm, true)
  assert.equal(merged[0].title, 'feat(富文本): v4.0 富文本对比算法更新表格空行对比 (#7830)')
  assert.ok(view.find({ type: 'Callout', text: /已合并到 dev-4\.0/ }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('状态筛选：merged 走 closed 并由面板过滤', async () => {
  const merged: MergeInput[] = []
  const host = makeHost(merged)
  const view = await mount(panel, { host })
  await view.settled()

  const requestsBefore = host.callsOf('plugin.request').length
  await view.select({ type: 'Select', label: '状态筛选' }, 'merged')
  await view.settled()

  const requests = host.callsOf('plugin.request') as { name: string; input?: { state?: string } }[]
  assert.equal(requests.length, requestsBefore + 1)
  const last = requests[requests.length - 1]
  assert.equal(last.name, 'listPRs')
  assert.equal(last.input?.state, 'closed')
  // merged 过滤后只剩已合并的 #125
  assert.ok(view.find({ type: 'Tree', label: 'PR 列表', text: /125/ }))
  assert.equal(view.findAll({ type: 'Tree', label: 'PR 列表' }).length, 1)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('首次使用：填写 token 保存后进入列表，token 只存 secrets', async () => {
  const merged: MergeInput[] = []
  const host = mockHost({
    settings: SETTINGS,
    secrets: {},
    requests: {
      'listPRs': () => ({ prs: [sampleOpenPR] })
    }
  })
  const view = await mount(panel, { host })
  await view.settled()

  // 未配置 token → 设置界面，且地址/仓库预填
  assert.ok(view.find({ type: 'Input', label: 'Gitea 地址' }))
  assert.equal(view.valueOf({ type: 'Input', label: 'Gitea 地址' }), 'https://gitea.example.com')
  assert.equal(view.valueOf({ type: 'Input', label: '仓库' }), 'acme/example-repo')

  await view.type({ type: 'Input', label: '访问令牌' }, 'secret-token', { replace: true })
  await view.press({ type: 'Button', text: '保存并加载' })
  await view.settled()

  // token 只进 secrets，未进 settings/storage
  assert.equal(host.data().secrets.giteaToken, 'secret-token')
  assert.equal((host.data().settings as Record<string, unknown>).giteaToken, undefined)
  assert.ok(view.find({ type: 'Tree', label: 'PR 列表' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

// —— 当前分支自动关联 ——

const BRANCH = 'feature/demo'
const READ_CONTEXT = { branch: BRANCH, displayName: 'example-repo', terminals: [] }

function autoLinkHost(branchResult: { number: number | null; pr: unknown }, listRequests = true): MockHost {
  return mockHost({
    settings: SETTINGS,
    secrets: { giteaToken: 'tok' },
    results: { 'workspace.readContext': READ_CONTEXT },
    requests: {
      ...(listRequests ? { listPRs: () => ({ prs: [sampleOpenPR] }) } : {}),
      findPRByBranch: (input: { branch: string }) =>
        input.branch === BRANCH
          ? (branchResult as { number: number | null; pr: ReturnType<typeof JSON.parse> })
          : { number: null, pr: null },
      getPR: (input: { number: number }) => (input.number === 125 ? sampleDetail : sampleOpenDetail),
      getDiff: () => ({ number: 125, files: sampleDiffFiles })
    }
  })
}

test('启动时按当前分支自动打开关联 PR，并提示来源', async () => {
  const host = autoLinkHost({ number: 125, pr: samplePR })
  const view = await mount(panel, { host })
  await view.settled()

  assert.equal(host.callsOf('workspace.readContext').length, 1)
  const requests = host.callsOf('plugin.request') as { name?: string; input?: { branch?: string } }[]
  const find = requests.filter((c) => c.name === 'findPRByBranch')
  assert.equal(find.length, 1)
  assert.equal(find[0].input?.branch, BRANCH)
  assert.ok(view.find({ type: 'Heading', text: /修复评论统计页签/ }))
  assert.ok(view.find({ type: 'Callout', text: /已自动打开当前分支/ }))
  // 已合并 PR：合并按钮禁用
  const mergeButton = view.find({ type: 'Button', text: '合并…' })
  assert.equal(mergeButton!.disabled, true)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('当前分支没有关联 PR：回落到列表并提示，不误开任何 PR', async () => {
  const host = mockHost({
    settings: SETTINGS,
    secrets: { giteaToken: 'tok' },
    results: { 'workspace.readContext': { ...READ_CONTEXT, branch: 'demo-user/no-such-branch' } },
    requests: {
      listPRs: () => ({ prs: [sampleOpenPR] }),
      findPRByBranch: () => ({ number: null, pr: null }),
      getPR: () => sampleDetail,
      getDiff: () => ({ number: 125, files: sampleDiffFiles })
    }
  })
  const view = await mount(panel, { host })
  await view.settled()

  assert.ok(view.find({ type: 'Tree', label: 'PR 列表' }))
  assert.ok(view.find({ type: 'Callout', text: /没有关联 PR/ }))
  assert.ok(view.find({ type: 'Callout', text: /demo-user\/no-such-branch/ }))
  assert.ok(view.find({ type: 'Callout', text: /acme\/example-repo/ }))
  assert.equal(view.findAll({ type: 'Heading', text: /修复评论统计页签/ }).length, 0)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('可手动回到列表并再次按分支关联', async () => {
  const host = autoLinkHost({ number: 125, pr: samplePR })
  const view = await mount(panel, { host })
  await view.settled()
  assert.ok(view.find({ type: 'Heading', text: /修复评论统计页签/ }))

  await view.press({ type: 'Button', text: '← 返回列表' })
  assert.ok(view.find({ type: 'Tree', label: 'PR 列表' }))

  await view.press({ type: 'Button', text: '关联当前分支' })
  await view.settled()
  assert.ok(view.find({ type: 'Heading', text: /修复评论统计页签/ }))
  const requests = host.callsOf('plugin.request') as { name?: string }[]
  assert.equal(requests.filter((c) => c.name === 'findPRByBranch').length, 2)
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('文件卡片：Viewed 勾选与折叠/展开影响 diff 渲染', async () => {
  const host = autoLinkHost({ number: 125, pr: samplePR })
  const view = await mount(panel, { host })
  await view.settled()
  const path = '.lattice/reviews/review-log.md'
  await view.select({ type: 'Select', label: '状态筛选' }, 'merged').catch(() => {})
  const addedLine = view.find({ type: 'Text', text: '+## 2026-12-23 新增段落标题' })
  assert.ok(addedLine, '默认展开的小文件应渲染 diff 行')

  await view.press({ type: 'IconButton', label: `折叠 ${path}` })
  await view.settled()
  assert.equal(view.find({ type: 'Text', text: '+## 2026-12-23 新增段落标题' }), null, 'fold 后应隐藏 diff 行')
  await view.press({ type: 'IconButton', label: `展开 ${path}` })
  await view.settled()
  assert.ok(view.find({ type: 'Text', text: '+## 2026-12-23 新增段落标题' }))

  // Viewed：勾选后自动折叠该文件，且状态只写到插件自身 persisted
  await view.toggle({ type: 'Checkbox', label: 'Viewed' })
  await view.settled()
  // 用整棵树断言折叠：勾选 Viewed 后该文件的 diff 行不再绘制
  assert.ok(!JSON.stringify(view.tree()).includes('h0-l2'), 'Viewed 后应自动折叠')
  const persisted = view.persisted.plugin['giteaReview.viewed'] as { pr: number; paths: string[] }
  assert.equal(persisted.pr, 125)
  assert.ok(persisted.paths.includes(path))

  await view.toggle({ type: 'Checkbox', label: 'Viewed' })
  await view.settled()
  assert.equal(
    (view.persisted.plugin['giteaReview.viewed'] as { paths: string[] }).paths.includes(path),
    false
  )

  // 取消 Viewed 不会自动展开，手动展开后再切换统一 / 并排
  await view.press({ type: 'IconButton', label: `展开 ${path}` })
  await view.select({ type: 'Select', label: 'diff 视图' }, 'split')
  assert.ok(view.find({ type: 'Text', text: '+## 2026-12-23 新增段落标题' }))
  await view.select({ type: 'Select', label: 'diff 视图' }, 'unified')
  assert.ok(view.find({ type: 'Text', text: '+## 2026-12-23 新增段落标题' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('大文件默认截断并可“仍然展开全部”', async () => {
  const bigLines = Array.from({ length: 260 }, (_, i) => ({ type: 'add' as const, oldNumber: null, newNumber: i + 1, text: `line ${i}` }))
  const bigFile = { ...sampleDiffFiles[0], path: '.lattice/reviews/big.md', additions: 260, deletions: 0, hunks: [{ header: '@@ -0,0 +1,260 @@', oldStart: 0, oldLines: 0, newStart: 1, newLines: 260, lines: bigLines }] }
  const host = mockHost({
    settings: SETTINGS,
    secrets: { giteaToken: 'tok' },
    results: { 'workspace.readContext': READ_CONTEXT },
    requests: {
      findPRByBranch: () => ({ number: 125, pr: samplePR }),
      getPR: () => ({ pr: samplePR, files: [{ path: bigFile.path, previousPath: null, status: 'added', additions: 260, deletions: 0, changes: 260 }] }),
      getDiff: () => ({ number: 125, files: [bigFile] })
    }
  })
  const view = await mount(panel, { host })
  await view.settled()
  assert.ok(view.find({ type: 'Text', text: /该文件较大（共 260 行）/ }))
  assert.equal(view.find({ type: 'Text', text: '+line 259' }), null)
  await view.press({ type: 'Button', text: /仍然展开全部/ })
  assert.ok(view.find({ type: 'Text', text: '+line 259' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

// —— Files changed 侧栏：筛选、分组、隐藏已查看、上/下一个 ——

const FIRST_FILE = '.lattice/reviews/review-log.md'

test('按路径即时筛选，清空后恢复全部，无匹配有提示', async () => {
  const merged: MergeInput[] = []
  const host = autoLinkHost({ number: 125, pr: samplePR })
  const view = await mount(panel, { host })
  await view.settled()
  assert.ok(view.find({ type: 'Text', text: 'Files changed' }))
  assert.equal(view.findAll({ type: 'IconButton', label: /折叠|展开/ }).length, 3)

  await view.type({ type: 'Input', label: '筛选文件' }, 'CommentTab', { replace: true })
  await view.settled()
  assert.equal(view.find({ type: 'Button', text: FIRST_FILE }), null)
  assert.ok(view.find({ type: 'Button', text: /Impl\.java/ }))
  assert.ok(view.find({ type: 'Text', text: /显示\s*2\s*\/\s*3/ }))

  await view.type({ type: 'Input', label: '筛选文件' }, 'no-such-file', { replace: true })
  await view.settled()
  assert.ok(view.find({ type: 'Text', text: /没有匹配/ }))
  assert.equal(view.find({ type: 'Button', text: FIRST_FILE }), null)
  assert.equal(view.find({ type: 'Button', text: /Impl\.java/ }), null)

  await view.type({ type: 'Input', label: '筛选文件' }, '', { replace: true })
  await view.settled()
  assert.ok(view.find({ type: 'Button', text: FIRST_FILE }))
  assert.equal(view.findAll({ type: 'IconButton', label: /折叠|展开/ }).length, 3)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('目录分组可折叠，平铺模式没有目录节点', async () => {
  const merged: MergeInput[] = []
  const host = autoLinkHost({ number: 125, pr: samplePR })
  const view = await mount(panel, { host })
  await view.settled()

  // 目录分组：目录头显示文件数，折叠后该目录的文件行隐藏
  assert.ok(view.find({ type: 'Button', text: /reviews \(1\)/ }))
  await view.press({ type: 'Button', text: /reviews \(1\)/ })
  await view.settled()
  assert.equal(view.find({ type: 'Button', text: FIRST_FILE }), null)
  await view.press({ type: 'Button', text: /reviews \(1\)/ })
  await view.settled()
  assert.ok(view.find({ type: 'Button', text: FIRST_FILE }))

  // 平铺：不再有目录节点，三个文件都在
  await view.select({ type: 'Select', label: '分组方式' }, 'flat')
  await view.settled()
  assert.equal(view.find({ type: 'Button', text: /reviews \(1\)/ }), null)
  assert.ok(view.find({ type: 'Button', text: FIRST_FILE }))
  assert.ok(view.find({ type: 'Button', text: /Impl\.java/ }))
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('隐藏已查看：Viewed 文件从列表消失，计数保留', async () => {
  const merged: MergeInput[] = []
  const host = autoLinkHost({ number: 125, pr: samplePR })
  const view = await mount(panel, { host })
  await view.settled()

  await view.toggle({ type: 'Checkbox', label: 'Viewed' })
  await view.settled()
  assert.ok(view.find({ type: 'Text', text: /已查看\s*1\s*\/\s*3/ }))

  await view.toggle({ type: 'Switch', label: '隐藏已查看' })
  await view.settled()
  assert.equal(view.find({ type: 'Button', text: `✓ ${FIRST_FILE}` }), null)
  assert.equal(view.find({ type: 'Button', text: FIRST_FILE }), null)
  assert.ok(view.find({ type: 'Text', text: /已查看\s*1\s*\/\s*3/ }))
  assert.ok(view.find({ type: 'Text', text: /显示\s*2\s*\/\s*3/ }))

  await view.toggle({ type: 'Switch', label: '隐藏已查看' })
  await view.settled()
  assert.ok(view.find({ type: 'Button', text: `✓ ${FIRST_FILE}` }))
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('上一个 / 下一个文件：切换聚焦卡片，首尾按钮禁用', async () => {
  const merged: MergeInput[] = []
  const host = autoLinkHost({ number: 125, pr: samplePR })
  const view = await mount(panel, { host })
  await view.settled()

  // 初始：多卡片视图，选中第一个文件；上一个是禁用的
  assert.equal(view.findAll({ type: 'IconButton', label: /折叠|展开/ }).length, 3)
  const prevButton = view.find({ type: 'Button', text: '← 上一个文件' })
  assert.equal(prevButton!.disabled, true)

  await view.press({ type: 'Button', text: '下一个文件 →' })
  await view.settled()
  assert.ok(view.find({ type: 'Text', text: /已定位/ }))
  assert.equal(view.findAll({ type: 'IconButton', label: /折叠|展开/ }).length, 1)
  assert.ok(view.find({ type: 'Text', text: /CommentTabAccessQueryImpl\.java/ }))

  await view.press({ type: 'Button', text: '下一个文件 →' })
  await view.settled()
  assert.ok(view.find({ type: 'Text', text: /CommentTabAccessQueryImplTest\.java/ }))
  assert.equal(view.find({ type: 'Button', text: '下一个文件 →' })!.disabled, true)

  await view.press({ type: 'Button', text: '← 上一个文件' })
  await view.settled()
  assert.ok(view.find({ type: 'Text', text: /CommentTabAccessQueryImpl\.java/ }))

  // 点击侧栏文件也定位；显示全部文件回到多卡片
  await view.press({ type: 'Button', text: FIRST_FILE })
  await view.settled()
  assert.ok(view.find({ type: 'Text', text: /已定位.*review-log\.md/ }))
  await view.press({ type: 'Button', text: '显示全部文件' })
  await view.settled()
  assert.equal(view.find({ type: 'Text', text: /已定位/ }), null)
  assert.equal(view.findAll({ type: 'IconButton', label: /折叠|展开/ }).length, 3)
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('Collapse all / Expand all 批量折叠与展开全部文件', async () => {
  const merged: MergeInput[] = []
  const host = autoLinkHost({ number: 125, pr: samplePR })
  const view = await mount(panel, { host })
  await view.settled()
  assert.ok(view.find({ type: 'Text', text: '+## 2026-12-23 新增段落标题' }))

  await view.press({ type: 'Button', text: 'Collapse all' })
  await view.settled()
  assert.equal(view.findAll({ type: 'IconButton', label: `展开 ${FIRST_FILE}` }).length, 1)
  assert.equal(view.findAll({ type: 'IconButton', label: `折叠 ${FIRST_FILE}` }).length, 0)

  await view.press({ type: 'Button', text: 'Expand all' })
  await view.settled()
  assert.equal(view.findAll({ type: 'IconButton', label: `折叠 ${FIRST_FILE}` }).length, 1)
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('没有变更文件时显示空状态', async () => {
  const merged: MergeInput[] = []
  const host = mockHost({
    settings: SETTINGS,
    secrets: { giteaToken: 'tok' },
    results: { 'workspace.readContext': READ_CONTEXT },
    requests: {
      findPRByBranch: () => ({ number: 125, pr: samplePR }),
      getPR: () => ({ pr: samplePR, files: [] }),
      getDiff: () => ({ number: 125, files: [] })
    }
  })
  const view = await mount(panel, { host })
  await view.settled()
  assert.ok(view.find({ type: 'Text', text: '这个 PR 没有变更文件' }))
  assert.equal(view.findAll({ type: 'IconButton', label: /折叠|展开/ }).length, 0)
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('大文件列表按需渲染：先显示 50 个，点“显示更多”补齐', async () => {
  const many = Array.from({ length: 60 }, (_, i) => ({
    path: `bulk/dir/file-${i}.txt`,
    previousPath: null,
    status: 'added',
    additions: 1,
    deletions: 0,
    changes: 1
  }))
  const host = mockHost({
    settings: SETTINGS,
    secrets: { giteaToken: 'tok' },
    results: { 'workspace.readContext': READ_CONTEXT },
    requests: {
      findPRByBranch: () => ({ number: 125, pr: samplePR }),
      getPR: () => ({ pr: samplePR, files: many }),
      getDiff: () => ({ number: 125, files: [] })
    }
  })
  const view = await mount(panel, { host })
  await view.settled()
  assert.ok(view.find({ type: 'Button', text: /显示更多文件（剩余\s*10/ }))
  assert.ok(view.find({ type: 'Button', text: /file-49\.txt/ }))
  assert.equal(view.find({ type: 'Button', text: /file-59\.txt/ }), null)

  await view.press({ type: 'Button', text: /显示更多文件/ })
  await view.settled()
  assert.equal(view.find({ type: 'Button', text: /显示更多文件/ }), null)
  assert.ok(view.find({ type: 'Button', text: /file-59\.txt/ }))
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})
