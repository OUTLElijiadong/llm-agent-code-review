/**
 * 管理员总览大屏聚合 API
 * 服务器状态 / 安全态势 / 登录来源地图 / Agent 活跃状态
 */
import { get } from './http'

/** 服务器运行状态 */
export interface SystemStatus {
  available: boolean
  collected_at: string
  process_uptime_seconds: number
  cpu_percent?: number
  memory_percent?: number
  memory_used_mb?: number
  memory_total_mb?: number
  disk_percent?: number
  disk_used_gb?: number
  disk_total_gb?: number
  load_avg?: number[] | null
  uptime_seconds?: number
}

/** 安全态势 */
export interface SecurityPosture {
  level: 'ok' | 'suspicious' | 'attack'
  signals: Array<{ type: string; severity: string; title: string; detail: string }>
  brute_force_ips: Array<{ ip: string; fails: number }>
  login_failed_24h: number
  login_success_24h: number
  malware_infected_total: number
  malware_infected_24h: number
  top_login_ips: Array<{ ip: string; count: number }>
  note: string
  collected_at: string
}

/** 登录来源地理点 */
export interface GeoPoint {
  ip: string
  country?: string
  city?: string
  latitude: number
  longitude: number
  count: number
}

/** Agent 活跃状态 */
export interface AgentActivity {
  agent_code: string
  name: string
  status: 'idle' | 'thinking' | 'working' | 'blocked' | 'error' | 'disabled'
  calls_today: number
  /** 真实模型调用次数；与不产生模型 Token 的本地工具调用分开。 */
  model_calls_today?: number
  /** 今日模型调用记录的 Token 总量。 */
  model_tokens_today?: number
  /** 今日无法从模型日志核算完整 Token 用量的调用次数。 */
  model_unknown_usage_calls_today?: number
  /** 本地工具调用次数，不等同于模型计费。 */
  tool_calls_today?: number
  purpose: string
  is_enabled: number
  last_seen_at?: string | null
  activity_source?: 'event_bus' | 'tool_log' | 'none' | string
}

/** 管理端平台级每日模型 Token 汇总。tokens 为 null 表示该日只有缺失用量的调用。 */
export interface DailyTokenUsage {
  date: string
  tokens: number | null
  calls: number
  known_calls: number
  unknown_calls: number
}

export interface PlatformCostUsageDay {
  date: string
  tokens: number | null
  input_tokens: number | null
  output_tokens: number | null
  calls: number
  settled_calls: number
  unknown_calls: number
  pending_calls: number
  actual_cost_cny_micros: number
}

export interface PlatformCostUsageTrend {
  timezone: 'UTC'
  days: number
  start_date: string
  end_date: string
  total_tokens: number | null
  input_tokens: number | null
  output_tokens: number | null
  calls: number
  settled_calls: number
  unknown_calls: number
  pending_calls: number
  actual_cost_cny_micros: number
  daily: PlatformCostUsageDay[]
}

export interface TokenUsageTrend {
  timezone: 'UTC'
  days: number
  start_date: string
  end_date: string
  total_tokens: number
  known_calls: number
  unknown_calls: number
  daily: DailyTokenUsage[]
  platform_cost: PlatformCostUsageTrend
}

export function getSystemStatus(): Promise<SystemStatus> {
  return get<SystemStatus>('/admin/overview/system')
}

export function getSecurityPosture(): Promise<SecurityPosture> {
  return get<SecurityPosture>('/admin/overview/security')
}

export function getLoginGeo(): Promise<GeoPoint[]> {
  return get<GeoPoint[]>('/admin/overview/geo')
}

export function getAgentsActivity(): Promise<AgentActivity[]> {
  return get<AgentActivity[]>('/admin/overview/agents-activity')
}

export function getTokenUsageTrend(days = 30): Promise<TokenUsageTrend> {
  return get<TokenUsageTrend>('/admin/overview/token-usage', { days })
}
