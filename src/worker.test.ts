// worker 测试：通过替换 globalThis.fetch 打桩 Gitea；验证 confirm 门禁、请求映射与 diff 缓存。
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

interface Call {
  url: string
  method: string
  headers: Record<string, string>
  body?: string
}

const realFetch = globalThis.fetch

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function text(body: string, status = 200): Response {
  return new Response(body, { status, headers: { 'content-type': 'text/plain' } })
}

/** 记录每次 fetch 并按 URL 前缀应答。 */
function stubFetch(
  handle: (url: string, init: { method?: string; headers: Record<string, string>; body?: string }) => Response | Promise<Response>
): Call[] {
  const calls: Call[] = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const headers = Object.fromEntries(new Headers(init?.headers ?? {}).entries()) as Record<string, string>
    calls.push({ url, method: init?.method ?? 'GET', headers, body: init?.body ? String(init.body) : undefined })
    return handle(url, { method: init?.method ?? 'GET', headers, body: init?.body ? String(init.body) : undefined })
  }) as typeof fetch
  return calls
}

function restoreFetch(): void {
  globalThis.fetch = realFetch
}

async function withWorker(calls: Call[], fn: (worker: Awaited<ReturnType<typeof mountWorker>>) => Promise<void>) {
  const host = mockHost({
    settings: { giteaBaseUrl: 'http://gitea.test', repo: 'acme/repo', mergeMethod: 'squash' },
    secrets: { giteaToken: 'tok-1' }
  })
  const worker = await mountWorker(main, { host })
  try {
    await fn(worker)
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
    restoreFetch()
  }
  return calls
}

test('未配置 token 时给出可读错误', async () => {
  const host = mockHost({ settings: { giteaBaseUrl: 'http://gitea.test', repo: 'acme/repo' } })
  const worker = await mountWorker(main, { host })
  await assert.rejects(worker.request('listPRs', { state: 'open' }), /尚未配置 Gitea 访问令牌/)
  await worker.deactivate()
})

test('listPRs 透传 state 并规范化字段', async () => {
  const calls = stubFetch(() =>
    json([
      {
        number: 7830,
        title: '标题',
        state: 'open',
        merged: false,
        mergeable: false,
        draft: false,
        updated_at: '2026-12-25T18:17:28+08:00',
        user: { login: 'demo-user' },
        head: { ref: 'feat/x', repo: { full_name: 'acme/repo' } },
        base: { ref: 'main' }
      }
    ])
  )
  await withWorker(calls, async (worker) => {
    const answer = await worker.request('listPRs', { state: 'open' })
    assert.equal(answer.prs.length, 1)
    const pr = answer.prs[0]
    assert.equal(pr.number, 7830)
    assert.equal(pr.hasMerged, false)
    assert.equal(pr.mergeable, false)
    assert.equal(pr.headRef, 'feat/x')
    assert.equal(pr.baseRef, 'main')
    assert.equal(pr.user, 'demo-user')
    assert.equal(calls.length, 1)
    assert.ok(calls[0].url.includes('state=open'))
    assert.equal(calls[0].headers.authorization, 'token tok-1')
  })
})

test('getPR 返回详情与文件列表', async () => {
  const calls = stubFetch((url) =>
    url.includes('/files') ? json([{ filename: 'a.java', status: 'changed', additions: 3, deletions: 1, changes: 4 }]) : json({ number: 125, title: 'T', state: 'closed', merged: true, mergeable: true, updated_at: '', user: { login: 'u' }, head: { ref: 'h' }, base: { ref: 'b' } })
  )
  await withWorker(calls, async (worker) => {
    const d = await worker.request('getPR', { number: 125 })
    assert.equal(d.pr.number, 125)
    assert.equal(d.pr.hasMerged, true)
    assert.equal(d.files.length, 1)
    assert.equal(d.files[0].path, 'a.java')
    assert.equal(d.files[0].additions, 3)
    assert.ok(calls.some((c) => c.url.endsWith('/pulls/125/files?limit=100&page=1')))
  })
})

const branchPRs = [
  {
    number: 7001,
    title: '旧 open',
    state: 'open',
    merged: false,
    mergeable: true,
    updated_at: '2026-12-20T10:00:00+08:00',
    user: { login: 'u' },
    head: { ref: 'feature/demo', label: 'demo-user:feature/demo' },
    base: { ref: 'dev-4.0' }
  },
  {
    number: 7002,
    title: '新 open',
    state: 'open',
    merged: false,
    mergeable: true,
    updated_at: '2026-12-25T10:00:00+08:00',
    user: { login: 'u' },
    head: { ref: 'feature/demo', label: 'demo-user:feature/demo' },
    base: { ref: 'dev-4.0' }
  },
  {
    number: 7003,
    title: '已合并',
    state: 'closed',
    merged: true,
    mergeable: true,
    updated_at: '2026-12-26T10:00:00+08:00',
    user: { login: 'u' },
    head: { ref: 'feature/demo' },
    base: { ref: 'dev-4.0' }
  },
  {
    number: 7004,
    title: '别的分支',
    state: 'open',
    merged: false,
    mergeable: true,
    updated_at: '2026-12-27T10:00:00+08:00',
    user: { login: 'u' },
    head: { ref: 'demo-user/other', label: 'demo-user:demo-user/other' },
    base: { ref: 'dev-4.0' }
  }
]

test('findPRByBranch 同一分支多个 PR：优先最新 open，head.label 也参与匹配', async () => {
  const calls = stubFetch(() => json(branchPRs))
  await withWorker(calls, async (worker) => {
    const answer = await worker.request('findPRByBranch', { branch: 'feature/demo' })
    assert.equal(answer.number, 7002)
    assert.equal(answer.pr?.title, '新 open')
    assert.ok(calls[0].url.includes('state=all'))
    assert.ok(calls[0].url.includes('limit=50'))
    // 用 owner:branch 形式的 label 也能命中，且仍然取最新 open
    const byLabel = await worker.request('findPRByBranch', { branch: 'demo-user:feature/demo' })
    assert.equal(byLabel.number, 7002)
  })
})

test('findPRByBranch 没有 open 时回落到最新的已合并 PR，无匹配返回 null', async () => {
  const calls = stubFetch(() => json(branchPRs))
  await withWorker(calls, async (worker) => {
    // 没有该分支的 PR
    const merged = await worker.request('findPRByBranch', { branch: 'branch-with-only-merged' })
    assert.equal(merged.number, null)
    assert.equal(merged.pr, null)
    // 空分支不发请求
    const empty = await worker.request('findPRByBranch', { branch: '  ' })
    assert.equal(empty.number, null)
    assert.equal(calls.length, 1)
  })
})

test('findPRByBranch 只有闭合并分支时返回最新关闭 PR', async () => {
  const onlyClosed = [branchPRs[2], { ...branchPRs[2], number: 7005, updated_at: '2026-12-27T10:00:00+08:00' }]
  const calls = stubFetch(() => json(onlyClosed))
  await withWorker(calls, async (worker) => {
    const answer = await worker.request('findPRByBranch', { branch: 'feature/demo' })
    assert.equal(answer.number, 7005)
    assert.equal(answer.pr?.hasMerged, true)
  })
})

test('getDiff 解析并缓存（第二次不再请求）', async () => {
  const calls = stubFetch(() => text('diff --git a/x b/x\nindex 1..2 100644\n--- a/x\n+++ b/x\n@@ -1,1 +1,1 @@\n-a\n+b\n'))
  await withWorker(calls, async (worker) => {
    const first = await worker.request('getDiff', { number: 9 })
    assert.equal(first.files.length, 1)
    assert.equal(first.files[0].hunks[0].lines.length, 2)
    const second = await worker.request('getDiff', { number: 9 })
    assert.equal(second.files.length, 1)
    const diffCalls = calls.filter((c) => c.url.endsWith('.diff'))
    assert.equal(diffCalls.length, 1)
    // refresh=true 强制重新拉取
    await worker.request('getDiff', { number: 9, refresh: true })
    assert.equal(calls.filter((c) => c.url.endsWith('.diff')).length, 2)
  })
})

test('写操作缺 confirm=true 直接拒绝且不发起请求', async () => {
  const calls = stubFetch(() => json({}))
  await withWorker(calls, async (worker) => {
    await assert.rejects(worker.request('mergePR', { number: 1, method: 'squash', confirm: false }), /confirm/)
    await assert.rejects(
      worker.request('postComment', { number: 1, path: 'a', side: 'new', position: 1, body: 'x', confirm: false }),
      /confirm/
    )
    await assert.rejects(
      worker.request('submitReview', { number: 1, event: 'COMMENT', comments: [], confirm: false }),
      /confirm/
    )
    assert.equal(calls.length, 0)
  })
})

test('mergePR 带 confirm 后按 MergePullRequestOption 提交', async () => {
  const calls = stubFetch(() => json({}))
  await withWorker(calls, async (worker) => {
    const answer = await worker.request('mergePR', {
      number: 125,
      method: 'squash',
      title: 'T (#125)',
      message: 'msg',
      confirm: true
    })
    assert.deepEqual(answer, { merged: true })
    const mergeCall = calls.find((c) => c.method === 'POST' && c.url.endsWith('/pulls/125/merge'))
    assert.ok(mergeCall)
    assert.deepEqual(JSON.parse(mergeCall!.body ?? '{}'), { Do: 'squash', MergeTitleField: 'T (#125)', MergeMessageField: 'msg' })
    assert.equal(mergeCall!.headers.authorization, 'token tok-1')
  })
})

test('postComment / submitReview 的行内评论映射（new_position / old_position）', async () => {
  const calls = stubFetch(() => json({ id: 42 }))
  await withWorker(calls, async (worker) => {
    await worker.request('postComment', { number: 5, path: 'a.java', side: 'new', position: 12, body: 'n', confirm: true })
    await worker.request('postComment', { number: 5, path: 'a.java', side: 'old', position: 7, body: 'o', confirm: true })
    const submit = await worker.request('submitReview', {
      number: 5,
      event: 'REQUEST_CHANGES',
      body: '总结',
      comments: [
        { path: 'a.java', side: 'new', position: 12, body: 'n' },
        { path: 'b.java', side: 'old', position: 7, body: 'o' }
      ],
      confirm: true
    })
    assert.equal(submit.reviewId, 42)
    const reviews = calls.filter((c) => c.url.endsWith('/pulls/5/reviews'))
    assert.equal(reviews.length, 3)
    // 不含 body 时 JSON 里不出现该键（Gitea 接受省略 body 的 COMMENT）
    assert.deepEqual(JSON.parse(reviews[0].body ?? '{}'), {
      event: 'COMMENT',
      comments: [{ path: 'a.java', body: 'n', new_position: 12 }]
    })
    assert.deepEqual(JSON.parse(reviews[1].body ?? '{}'), {
      event: 'COMMENT',
      comments: [{ path: 'a.java', body: 'o', old_position: 7 }]
    })
    assert.deepEqual(JSON.parse(reviews[2].body ?? '{}'), {
      event: 'REQUEST_CHANGES',
      body: '总结',
      comments: [
        { path: 'a.java', body: 'n', new_position: 12 },
        { path: 'b.java', body: 'o', old_position: 7 }
      ]
    })
  })
})

test('Gitea 错误映射为可读消息', async () => {
  const calls = stubFetch(() => json({ message: 'user does not exist' }, 401))
  await withWorker(calls, async (worker) => {
    await assert.rejects(worker.request('listPRs', { state: 'open' }), /认证失败.*user does not exist/)
  })
})
