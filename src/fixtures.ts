// 测试与 check 场景共用的样例数据（形状取自真实 Gitea 1.25 响应 / PR 125 与未合并样例 PR）。
// 注意：125 是真实已合并的 PR；7830 是构造的「开启」样例，用于验证合并二次确认流程。
import type { DiffFile, PRDetail, PRFile, PRSummary } from './protocol'
import { parseUnifiedDiff } from './diff'

export const samplePR: PRSummary = {
  number: 125,
  title: 'fix(peereview): 修复评论统计页签未启用扩展列保存误报无权限 (v4.0); #17427;',
  state: 'closed',
  hasMerged: true,
  mergeable: true,
  draft: false,
  user: 'demo-user',
  headRef: 'feature/demo',
  headRepo: 'acme/example-repo',
  headLabel: 'demo-user:feature/demo',
  baseRef: 'dev-4.0',
  updatedAt: '2026-12-23T18:52:37+08:00'
}

export const sampleOpenPR: PRSummary = {
  ...samplePR,
  number: 7830,
  title: 'feat(富文本): v4.0 富文本对比算法更新表格空行对比',
  state: 'open',
  hasMerged: false,
  mergeable: true
}

export const sampleFiles: PRFile[] = [
  { path: '.lattice/reviews/review-log.md', previousPath: null, status: 'changed', additions: 7, deletions: 0, changes: 7 },
  {
    path: 'src/shared-kernel/src/main/java/com/example/sharedkernel/collaboration/infrastructure/providers/CommentTabAccessQueryImpl.java',
    previousPath: null,
    status: 'changed',
    additions: 229,
    deletions: 53,
    changes: 282
  },
  {
    path: 'src/shared-kernel/src/test/java/com/example/sharedkernel/collaboration/infrastructure/providers/CommentTabAccessQueryImplTest.java',
    previousPath: null,
    status: 'changed',
    additions: 137,
    deletions: 0,
    changes: 137
  }
]

export const sampleDetail: PRDetail = { pr: samplePR, files: sampleFiles }

export const sampleOpenDetail: PRDetail = { pr: sampleOpenPR, files: sampleFiles }

export const sampleDiffText = `diff --git a/.lattice/reviews/review-log.md b/.lattice/reviews/review-log.md
index b21c1f709f1..f7436317a16 100644
--- a/.lattice/reviews/review-log.md
+++ b/.lattice/reviews/review-log.md
@@ -1,5 +1,12 @@
 # Review Log
 
+## 2026-12-23 新增段落标题
+- **Scope**: 2 个文件。
+- **Atoms**: clean-code, test-quality
+- **Result**: pass
+- **Key findings**: 修复 3 项问题
+- **Strengths**: 补齐空列表与异常单测
+
 ## 2026-12-23 既有段落
 既有内容一
 既有内容二
diff --git a/src/shared-kernel/src/test/java/com/example/sharedkernel/collaboration/infrastructure/providers/NewTest.java b/src/shared-kernel/src/test/java/com/example/sharedkernel/collaboration/infrastructure/providers/NewTest.java
new file mode 100644
index 00000000000..11111111111
--- /dev/null
+++ b/src/shared-kernel/src/test/java/com/example/sharedkernel/collaboration/infrastructure/providers/NewTest.java
@@ -0,0 +1,2 @@
+第一行新增
+第二行新增
diff --git a/old/deleted.txt b/old/deleted.txt
deleted file mode 100644
index 22222222222..00000000000
--- a/old/deleted.txt
+++ /dev/null
@@ -1,2 +0,0 @@
-被删除的第一行
-被删除的第二行
\\ No newline at end of file
`

export const sampleDiffFiles: DiffFile[] = parseUnifiedDiff(sampleDiffText)
