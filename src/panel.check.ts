// `orca plugin check .` 的场景：每个场景在 mock host 上渲染面板，
// requests 直接桩掉 worker 的 Gitea 请求，check 期间不会发起任何网络访问。
import { defineCheck } from 'orca/testing'
import { sampleDetail, sampleDiffFiles, sampleOpenPR, samplePR } from './fixtures'

const base = {
  settings: { giteaBaseUrl: 'https://gitea.example.com', repo: 'acme/example-repo', mergeMethod: 'squash' },
  secrets: { giteaToken: 'token-for-check' }
} as const

export default defineCheck({
  // 未配置 token → 显示设置界面
  setup: {},
  // 已配置 token → 显示 PR 列表
  list: {
    ...base,
    requests: {
      'listPRs': () => ({ prs: [sampleOpenPR, samplePR] })
    }
  },
  // 列表加载失败 → 显示错误
  listError: {
    ...base,
    requests: {
      'listPRs': () => {
        throw new Error('无法连接 Gitea（http://example.invalid）：boom')
      }
    }
  },
  // 列表为空 → 空状态
  empty: {
    ...base,
    requests: {
      'listPRs': () => ({ prs: [] })
    }
  },
  // 当前分支关联到 PR → 自动打开详情（文件树 + 逐文件 diff）
  autoLinked: {
    ...base,
    results: {
      'workspace.readContext': {
        branch: 'feature/demo',
        displayName: 'example-repo',
        terminals: []
      }
    },
    requests: {
      findPRByBranch: () => ({ number: 125, pr: samplePR }),
      getPR: () => sampleDetail,
      getDiff: () => ({ number: 125, files: sampleDiffFiles })
    }
  }
})
