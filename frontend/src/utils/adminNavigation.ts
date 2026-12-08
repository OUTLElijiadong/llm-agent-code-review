export const ADMIN_NAVIGATION_GROUPS = [
  {
    key: 'platform',
    title: '平台治理',
    paths: [
      '/butler-council', '/admin/governance', '/admin/operations', '/admin/security-center',
      '/admin/access', '/admin/platform', '/admin/enterprise-asset-publications',
    ],
  },
  {
    key: 'billing_ops',
    title: '计费与对账 · 审批定价',
    paths: [
      '/admin/billing-rate-reviews', '/admin/billing-refund-reviews', '/admin/billing-reviews',
      '/admin/billing-pricing', '/admin/billing-refunds',
    ],
  },
  {
    key: 'billing_reconcile',
    title: '计费与对账 · 核对权益',
    paths: [
      '/admin/billing-statements', '/admin/billing-reservations', '/admin/billing-entitlements',
      '/billing',
    ],
  },
  {
    key: 'workspace',
    title: '工作区',
    paths: ['/usage', '/enterprise', '/my-agents', '/agent-assets', '/remote-pentests'],
  },
  {
    key: 'community',
    title: '社区与支持',
    paths: ['/forum', '/support'],
  },
] as const

export type AdminNavigationGroupKey = typeof ADMIN_NAVIGATION_GROUPS[number]['key']
