export const ENTERPRISE_SECTION_LABELS = {
  chat: '企业聊天',
  forum: '企业论坛',
  announcement: '企业公告',
  knowledge: '企业知识库',
  assets: '企业 Agent 与 Skill',
  projects: '企业项目',
  'remote-tests': '企业远测申请与审批',
  'assistant-approvals': '企业小菱审批',
  management: '企业组织管理',
  usage: '企业用量',
} as const

export type EnterpriseSection = keyof typeof ENTERPRISE_SECTION_LABELS

export function readEnterpriseSection(value: unknown): EnterpriseSection | null {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(ENTERPRISE_SECTION_LABELS, value)
    ? value as EnterpriseSection : null
}

export function readEnterpriseId(value: unknown): number | null {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return null
  const id = Number(value)
  return Number.isSafeInteger(id) ? id : null
}

export function isEnterprisePath(path: string): boolean {
  return /^\/enterprise\/?$/i.test(path)
}

export function isEnterpriseDestinationRendered(section: EnterpriseSection | null, enterpriseId: number | null): boolean {
  if (typeof document === 'undefined') return false
  const pages = document.querySelectorAll<HTMLElement>('[data-xiaoling-page="/enterprise"]')
  if (pages.length !== 1) return false
  const page = pages[0]
  const renderedId = readEnterpriseId(page.dataset.xiaolingEnterprise)
  return renderedId !== null && (enterpriseId === null || renderedId === enterpriseId)
    && (section === null || page.dataset.xiaolingSection === section)
}
