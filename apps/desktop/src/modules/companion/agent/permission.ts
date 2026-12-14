import type { CompanionComputerSettings, CompanionPermission, ComputerCapability, ComputerGrant, ModuleSetting } from '../../../domain/models'
import type { AgentCapability, AgentToolDefinition, AgentToolResult } from './types'
import type { AgentAccessSnapshot } from './context'
import { featuresForTool } from './capabilityCoverage'
import { viewForAgentDestination } from './featureContract'
import { moduleStatus } from '../../../domain/moduleAvailability'
import { publicReadTools } from './publicReadTools'

export interface AgentPermissionPolicy { autoAllow: AgentCapability[] }
export interface AgentPermissionEnvironment {
  policy: AgentPermissionPolicy
  resourcePermissions: CompanionPermission
  computer?: CompanionComputerSettings
  access: AgentAccessSnapshot
  modules?: ModuleSetting[]
}
export interface AgentPermissionDecision { allowed: boolean; requiresConfirmation?: boolean; reason: string }

const protectedComputerCapabilities = new Set<ComputerCapability>(['file_delete', 'process_stop', 'shell'])
const trustedAutomatic = new Set<ComputerCapability>(['applications', 'windows', 'screen_capture', 'screen_record', 'input', 'clipboard_read', 'clipboard_write', 'notifications'])

function cleanTarget(value: unknown) { return typeof value === 'string' ? value.trim().replaceAll('/', '\\').toLocaleLowerCase() : '' }
function grantMatches(grant: ComputerGrant, capability: ComputerCapability, target: string) {
  if (grant.capability !== capability) return false
  const expected = cleanTarget(grant.target)
  if (grant.targetKind === 'global' || expected === '*') return true
  if (!target) return false
  if (grant.targetKind === 'directory') return target === expected || target.startsWith(expected.endsWith('\\') ? expected : `${expected}\\`)
  return target === expected || target.endsWith(`\\${expected}`)
}

export class AgentPermissionEngine {
  private readonly readEnvironment: () => AgentPermissionEnvironment
  constructor(environment: AgentPermissionEnvironment | (() => AgentPermissionEnvironment)) {
    this.readEnvironment = typeof environment === 'function' ? environment : () => environment
  }
  private get environment() { return this.readEnvironment() }

  summary() {
    return { fullAccess: this.environment.resourcePermissions.fullAccess, writePolicy: this.environment.resourcePermissions.writePolicy, computerEnabled: Boolean(this.environment.computer?.enabled) }
  }

  private checkComputer(tool: AgentToolDefinition, args: unknown): AgentPermissionDecision {
    const requirement = tool.computer!
    const config = this.environment.computer
    if (!config?.enabled) return { allowed: false, reason: '请先在 AI 伙伴设置中开启电脑能力' }
    const record = args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {}
    const target = cleanTarget(requirement.targetArgument ? record[requirement.targetArgument] : '')
    const grant = [...config.grants].reverse().find((item) => grantMatches(item, requirement.capability, target))
    if (grant?.mode === 'deny') return { allowed: false, reason: '这项目标已在电脑权限中禁止' }
    if (protectedComputerCapabilities.has(requirement.capability) || requirement.destructive) {
      return { allowed: false, requiresConfirmation: true, reason: '高影响电脑操作需要本次确认' }
    }
    if (grant?.mode === 'allow') return { allowed: true, reason: '目标命中长期授权范围' }
    if (grant?.mode === 'ask') return { allowed: false, requiresConfirmation: true, reason: '目标设置为执行前询问' }
    if (config.profile === 'trusted_workstation' && trustedAutomatic.has(requirement.capability)) return { allowed: true, reason: '受信任工作站允许这项电脑能力' }
    if (config.profile === 'standard' && tool.risk === 'read_only' && (requirement.capability === 'applications' || requirement.capability === 'windows')) return { allowed: true, reason: '标准模式允许读取应用与窗口列表' }
    return { allowed: false, requiresConfirmation: true, reason: '这项电脑能力需要本次确认或长期授权' }
  }

  check(tool: AgentToolDefinition, args: unknown): AgentPermissionDecision {
    const destination = tool.name === 'app.open' && args && typeof args === 'object' && 'destination' in args ? viewForAgentDestination(String(args.destination)) : undefined
    const views = destination ? [destination] : featuresForTool(tool).map((feature) => feature.view)
    const disabled = views.some(view => { const status = moduleStatus(this.environment.modules ?? [], view); return !status.enabled || !status.available })
    if (disabled) return { allowed: false, reason: '这个功能已关闭，请先在“功能与导航”中开启；完整程序权限不会自动打开模块' }
    const companionStatus = moduleStatus(this.environment.modules ?? [], 'companion')
    if (tool.name.startsWith('operation.') && (!companionStatus.enabled || !companionStatus.available)) return { allowed: false, reason: 'AI伙伴功能已关闭，不能使用操作记忆' }
    if (tool.name.startsWith('browser.') && (!companionStatus.enabled || !companionStatus.available)) return { allowed: false, reason: 'AI伙伴功能已关闭，不能读取浏览器' }
    if (publicReadTools.has(tool.name) && (!companionStatus.enabled || !companionStatus.available)) return { allowed: false, reason: 'AI伙伴功能已关闭，不能读取公开来源' }
    if (tool.name.startsWith('device.')) {
      if (!companionStatus.enabled || !companionStatus.available) return { allowed: false, reason: 'AI伙伴功能已关闭，不能调用跨设备联动' }
      if (tool.name === 'device.send_file') return { allowed: false, requiresConfirmation: true, reason: '发送前确认本机文件和目标设备' }
      if (tool.name === 'device.choose_file') {
        return { allowed: false, requiresConfirmation: true, reason: '请确认要接收的同名文件' }
      }
      if (tool.name === 'device.run' && typeof args === 'object' && args !== null && (args as { action?: string }).action === 'assist') {
        return { allowed: false, requiresConfirmation: true, reason: '让其他设备上的小鱼执行软件操作前，需要你在当前设备确认' }
      }
      return { allowed: true, reason: '已配对可信设备联动' }
    }
    if (tool.computer) return this.checkComputer(tool, args)
    if (tool.capability === 'delete' || tool.capability === 'system' || tool.risk === 'high' || tool.risk === 'critical') return { allowed: false, reason: '高风险、删除或系统操作不向伙伴开放' }
    if (tool.capability === 'external' && tool.scope !== 'web') return { allowed: false, reason: '未登记的外部能力不向伙伴开放' }
    const full = this.environment.resourcePermissions.fullAccess
    if (tool.name === 'browser.review_form' && !full && !this.environment.resourcePermissions.writeActions) return { allowed:false, reason:'未开启写入操作' }
    if ((tool.scope === 'fortune' || tool.scope === 'truth') && !full) return { allowed: false, reason: '请先在 AI 伙伴设置中开启“完整程序权限”以使用本地抽签或抽卡' }
    if (tool.scope === 'active_work' && !this.environment.access.activeWorkAllowed) return { allowed: false, reason: '当前作品未授权给伙伴访问' }
    if (tool.scope === 'records' && !full && !this.environment.resourcePermissions.records) return { allowed: false, reason: '人物资料未授权给伙伴读取' }
    const personalScopes = {
      todos: ['todos', '待办'], calendar: ['calendar', '日历事务'], courses: ['courses', '课表'], daily_question: ['dailyQuestions', '朝问'], diary: ['diary', '日记'], mood: ['mood', '情绪记录'], memory: ['memories', '伙伴记忆'], answer_book: ['answerBook', '答案之书收藏'], experiences: ['experiences', '经历册'], assets: ['assets', '素材库'], music: ['musicContext', '音乐信息'], web: ['internet', '联网查询'],
    } as const
    if (tool.scope in personalScopes) {
      const [permission, label] = personalScopes[tool.scope as keyof typeof personalScopes]
      if (!full && !this.environment.resourcePermissions[permission]) return { allowed: false, reason: `${label}未授权给伙伴读取` }
    }
    if (tool.scope === 'chapters') {
      const id = typeof args === 'object' && args !== null && 'id' in args ? String((args as { id: unknown }).id) : undefined
      if (id && !this.environment.access.chapterIds.has(id)) return { allowed: false, reason: '目标章节未授权给伙伴读取' }
      if (!id && this.environment.access.chapterIds.size === 0) return { allowed: false, reason: '没有已授权的章节可供查询' }
    }
    if ((tool.capability === 'create' || tool.capability === 'modify') && !full && !this.environment.resourcePermissions.writeActions) return { allowed: false, reason: '请先在 AI 伙伴设置中开启“允许提出写入操作”' }
    if (tool.capability === 'create' || tool.capability === 'modify') {
      if (this.environment.resourcePermissions.writePolicy === 'balanced' && tool.risk === 'low') return { allowed: true, reason: '平衡模式允许低风险写入自动执行' }
      return { allowed: false, requiresConfirmation: true, reason: '写入操作需要用户逐次确认' }
    }
    if (publicReadTools.has(tool.name)) return { allowed: true, reason: '已授联网范围内的匿名公开只读查询；不使用登录或电脑接管权限' }
    if (tool.capability === 'external' && tool.scope === 'web') return { allowed: true, reason: '用户已允许联网查询' }
    if (!this.environment.policy.autoAllow.includes(tool.capability)) return { allowed: false, reason: `能力 ${tool.capability} 未获自动执行许可` }
    return { allowed: true, reason: '已通过统一权限检查' }
  }
}
export function permissionDeniedResult(reason: string): AgentToolResult { return { success: false, error: { code: 'PermissionDenied', message: reason } } }
