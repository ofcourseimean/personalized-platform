import { sourceInstructions } from '../../../domain/taskSources'
import type { AgentApplicationServices } from './applicationServices'
import type { CompanionVideoState } from '../../../domain/models'
import { AgentToolRegistry } from './toolRegistry'
import { createComputerTools } from './computerTools'
import { agentDestinations, assertAgentFeatureContract } from './featureContract'
import { createAgentTaskFromDraft, type AgentTaskStepDraft } from './taskPlan'
import { isTaskToolEligible } from './taskActionRegistry'
import { createRitualTools } from './ritualTools'
import { createAssignmentTools } from './assignmentTools'
import { createPublicReadTools } from './publicReadTools'
import { createOperationTools } from '../../operation-memory/agentTools'
import { createBrowserTools } from '../../browser-connection/agentTools'
import { createDeviceLinkTools } from './deviceLinkTools'
import { listAgentCapabilities } from './capabilityCoverage'
import { moodOptions } from '../../mood/moodConfig'

const emptySchema = { type: 'object' as const, properties: {}, additionalProperties: false }
const querySchema = {
  type: 'object' as const,
  properties: { query: { type: 'string' as const, minLength: 1, description: '要查找的文字' } },
  required: ['query'],
  additionalProperties: false,
}

const requireService = <T>(service: T | undefined, label: string): T => {
  if (!service) throw new Error(`${label} 当前不可用`)
  return service
}

const optionalText = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined

export function createCompanionToolRegistry(onVisualState?: (state: CompanionVideoState) => void) {
  const registry: AgentToolRegistry = new AgentToolRegistry()
    .register({
      definition: { name: 'work.get_current', description: '读取当前已授权作品的基本信息', inputSchema: emptySchema, capability: 'read', risk: 'read_only', scope: 'active_work' },
      execute: (_args, services: AgentApplicationServices) => services.getCurrentWork() ?? { found: false },
    })
    .register({
      definition: { name: 'chapter.search', description: '在伙伴获准读取的章节中搜索文字', inputSchema: querySchema, capability: 'read', risk: 'read_only', scope: 'chapters' },
      execute: (args, services) => services.searchChapters(String(args.query)),
    })
    .register({
      definition: {
        name: 'chapter.get',
        description: '读取一个已授权章节的正文，最多返回前 4000 字',
        inputSchema: { type: 'object', properties: { id: { type: 'string', minLength: 1, description: '章节 ID' } }, required: ['id'], additionalProperties: false },
        capability: 'read',
        risk: 'read_only',
        scope: 'chapters',
      },
      execute: (args, services) => services.getChapter(String(args.id)) ?? { found: false },
    })
    .register({
      definition: { name: 'character.search', description: '按姓名、别名或简介搜索一隅中的人物资料', inputSchema: querySchema, capability: 'read', risk: 'read_only', scope: 'records' },
      execute: (args, services) => services.searchCharacters(String(args.query)),
    })
    .register({
      definition: { name: 'place.search', description: '按名称、别名、区域或描述搜索一隅中的地点资料', inputSchema: querySchema, capability: 'read', risk: 'read_only', scope: 'records' },
      execute: (args, services) => services.searchPlaces(String(args.query)),
    })
    .register({
      definition: { name: 'timeline.search', description: '按标题、时间或描述搜索一隅中的时间线事件', inputSchema: querySchema, capability: 'read', risk: 'read_only', scope: 'records' },
      execute: (args, services) => services.searchTimeline(String(args.query)),
    })
    .register({
      definition: { name: 'record.get', description: '读取一条已授权人物、地点或时间线资料的完整字段', inputSchema: { type: 'object', properties: { type: { type: 'string', enum: ['character', 'place', 'timeline'] }, id: { type: 'string', minLength: 1 } }, required: ['type', 'id'], additionalProperties: false }, capability: 'read', risk: 'read_only', scope: 'records' },
      execute: (args, services) => services.getRecord(String(args.type), String(args.id)) ?? { found: false },
    })
    .register({
      definition: { name: 'todo.create', description: '创建一条待办', inputSchema: { type: 'object', properties: { title: { type: 'string', minLength: 1, description: '待办标题' }, dueDate: { type: 'string', description: '可选日期，格式 YYYY-MM-DD' } }, required: ['title'], additionalProperties: false }, capability: 'create', risk: 'low', scope: 'todos' },
      execute: (args, services) => requireService(services.createTodo, '待办写入')!(String(args.title), optionalText(args.dueDate)),
    })
    .register({
      definition: { name: 'todo.update', description: '修改现有待办的标题、备注、日期或重要程度', inputSchema: { type: 'object', properties: { id: { type: 'string', minLength: 1 }, title: { type: 'string' }, note: { type: 'string' }, dueDate: { type: 'string', description: 'YYYY-MM-DD；空字符串表示清除' }, priority: { type: 'string', enum: ['low', 'medium', 'high'] } }, required: ['id'], additionalProperties: false }, capability: 'modify', risk: 'medium', scope: 'todos' },
      execute: (args, services) => requireService(services.updateTodo, '待办修改')!({ id: String(args.id), title: args.title as string | undefined, note: args.note as string | undefined, dueDate: args.dueDate as string | undefined, priority: args.priority as string | undefined }),
    })
    .register({
      definition: { name: 'todo.set_completed', description: '将待办在指定日期设为完成或未完成', inputSchema: { type: 'object', properties: { id: { type: 'string', minLength: 1 }, date: { type: 'string', minLength: 10, description: 'YYYY-MM-DD' }, completed: { type: 'string', enum: ['true', 'false'] } }, required: ['id', 'date', 'completed'], additionalProperties: false }, capability: 'modify', risk: 'low', scope: 'todos' },
      execute: (args, services) => requireService(services.setTodoCompleted, '待办完成状态修改')!(String(args.id), String(args.date), args.completed === 'true'),
    })
    .register({
      definition: { name: 'todo.set_holiday', description: '把指定日期设为休假或恢复为普通日期；执行前必须确认', inputSchema: { type: 'object', properties: { date: { type: 'string', minLength: 10, description: 'YYYY-MM-DD' }, holiday: { type: 'string', enum: ['true', 'false'] } }, required: ['date', 'holiday'], additionalProperties: false }, capability: 'modify', risk: 'medium', scope: 'todos' },
      execute: (args, services) => requireService(services.setTodoHoliday, '待办休假修改')!(String(args.date), args.holiday === 'true'),
    })
    .register({
      definition: { name: 'calendar.create_event', description: '在日历中创建事务', inputSchema: { type: 'object', properties: { title: { type: 'string', minLength: 1, description: '事务标题' }, date: { type: 'string', minLength: 10, description: '日期 YYYY-MM-DD' }, time: { type: 'string', description: '可选时间 HH:mm' } }, required: ['title', 'date'], additionalProperties: false }, capability: 'create', risk: 'low', scope: 'calendar' },
      execute: (args, services) => requireService(services.createCalendarEvent, '日历写入')!(String(args.title), String(args.date), optionalText(args.time)),
    })
    .register({
      definition: { name: 'calendar.update_event', description: '修改现有日历事务', inputSchema: { type: 'object', properties: { id: { type: 'string', minLength: 1 }, title: { type: 'string' }, date: { type: 'string' }, time: { type: 'string', description: 'HH:mm；空字符串表示清除' }, note: { type: 'string' } }, required: ['id'], additionalProperties: false }, capability: 'modify', risk: 'medium', scope: 'calendar' },
      execute: (args, services) => requireService(services.updateCalendarEvent, '日历事务修改')!({ id: String(args.id), title: args.title as string | undefined, date: args.date as string | undefined, time: args.time as string | undefined, note: args.note as string | undefined }),
    })
    .register({
      definition: { name: 'diary.append', description: '把内容追加到指定日期的日记；真正写入前必须由用户确认', inputSchema: { type: 'object', properties: { date: { type: 'string', minLength: 10, description: '日记日期 YYYY-MM-DD' }, title: { type: 'string', description: '仅在新建日记时使用的可选标题' }, content: { type: 'string', minLength: 1, description: '要追加的正文' } }, required: ['date', 'content'], additionalProperties: false }, capability: 'modify', risk: 'medium', scope: 'diary' },
      execute: (args, services) => requireService(services.appendDiary, '日记写入')!(String(args.date), optionalText(args.title), String(args.content)),
    })
    .register({
      definition: { name: 'diary.write', description: '新建或完整改写指定日期的日记；会替换该日原正文', inputSchema: { type: 'object', properties: { date: { type: 'string', minLength: 10, description: 'YYYY-MM-DD' }, title: { type: 'string', minLength: 1 }, content: { type: 'string', minLength: 1 } }, required: ['date', 'title', 'content'], additionalProperties: false }, capability: 'modify', risk: 'medium', scope: 'diary' },
      execute: (args, services) => requireService(services.writeDiary, '日记改写')!(String(args.date), String(args.title), String(args.content)),
    })
    .register({
      definition: { name: 'mood.save', description: `记录或修改指定日期和时段的五枚情绪点，不附文字；pointsJson 是情绪英文 ID 到点数的 JSON，点数合计必须为 5；可用 ID 为 ${moodOptions.map(({ id, label }) => `${id}（${label}）`).join('、')}`, inputSchema: { type: 'object', properties: { date: { type: 'string', minLength: 10, description: 'YYYY-MM-DD' }, period: { type: 'string', enum: ['morning', 'afternoon', 'evening'] }, pointsJson: { type: 'string', minLength: 2, description: '例如 calm 3、lost 1、uneasy 1' } }, required: ['date', 'period', 'pointsJson'], additionalProperties: false }, capability: 'modify', risk: 'low', scope: 'mood' },
      execute: (args, services) => requireService(services.saveMood, '情绪记录')!(String(args.date), String(args.period), String(args.pointsJson)),
    })
    .register({
      definition: { name: 'work.create', description: '创建一个新作品并将其设为当前作品', inputSchema: { type: 'object', properties: { title: { type: 'string', minLength: 1 } }, required: ['title'], additionalProperties: false }, capability: 'create', risk: 'medium', scope: 'none' },
      execute: (args, services) => requireService(services.createWork, '作品创建')!(String(args.title)),
    })
    .register({
      definition: { name: 'work.rename_current', description: '重命名当前已授权作品', inputSchema: { type: 'object', properties: { title: { type: 'string', minLength: 1 } }, required: ['title'], additionalProperties: false }, capability: 'modify', risk: 'medium', scope: 'active_work' },
      execute: (args, services) => requireService(services.renameCurrentWork, '作品修改')!(String(args.title)),
    })
    .register({
      definition: { name: 'chapter.create', description: '在当前已授权作品中新建章节；真正写入前必须由用户确认', inputSchema: { type: 'object', properties: { title: { type: 'string', minLength: 1, description: '新章节标题' } }, required: ['title'], additionalProperties: false }, capability: 'create', risk: 'medium', scope: 'active_work' },
      execute: (args, services) => requireService(services.createChapter, '章节写入')!(String(args.title)),
    })
    .register({
      definition: { name: 'chapter.rename', description: '重命名一个已授权章节', inputSchema: { type: 'object', properties: { id: { type: 'string', minLength: 1 }, title: { type: 'string', minLength: 1 } }, required: ['id', 'title'], additionalProperties: false }, capability: 'modify', risk: 'medium', scope: 'chapters' },
      execute: (args, services) => requireService(services.renameChapter, '章节修改')!(String(args.id), String(args.title)),
    })
    .register({
      definition: { name: 'chapter.append', description: '在已授权章节末尾追加正文，不覆盖原有内容', inputSchema: { type: 'object', properties: { id: { type: 'string', minLength: 1 }, content: { type: 'string', minLength: 1 } }, required: ['id', 'content'], additionalProperties: false }, capability: 'modify', risk: 'medium', scope: 'chapters' },
      execute: (args, services) => requireService(services.appendChapter, '章节正文写入')!(String(args.id), String(args.content)),
    })
    .register({
      definition: { name: 'record.create', description: '创建人物、地点或时间线事件资料', inputSchema: { type: 'object', properties: { type: { type: 'string', enum: ['character', 'place', 'timeline'] }, name: { type: 'string', minLength: 1 }, description: { type: 'string' }, time: { type: 'string', description: '仅时间线事件使用的显示时间' } }, required: ['type', 'name'], additionalProperties: false }, capability: 'create', risk: 'medium', scope: 'records' },
      execute: (args, services) => requireService(services.createRecord, '资料创建')!({ type: String(args.type), name: String(args.name), description: args.description as string | undefined, time: args.time as string | undefined }),
    })
    .register({
      definition: { name: 'record.update', description: '修改人物、地点或时间线事件的名称与主要描述', inputSchema: { type: 'object', properties: { type: { type: 'string', enum: ['character', 'place', 'timeline'] }, id: { type: 'string', minLength: 1 }, name: { type: 'string' }, description: { type: 'string' }, time: { type: 'string' } }, required: ['type', 'id'], additionalProperties: false }, capability: 'modify', risk: 'medium', scope: 'records' },
      execute: (args, services) => requireService(services.updateRecord, '资料修改')!({ type: String(args.type), id: String(args.id), name: args.name as string | undefined, description: args.description as string | undefined, time: args.time as string | undefined }),
    })
    .register({
      definition: { name: 'course.create', description: '在课表中创建一门课程', inputSchema: { type: 'object', properties: { title: { type: 'string', minLength: 1 }, day: { type: 'string', enum: ['1', '2', '3', '4', '5', '6', '7'], description: '星期一到星期日' }, period: { type: 'string', enum: ['1', '2', '3', '4', '5', '6'] }, teacher: { type: 'string' }, location: { type: 'string' }, weeks: { type: 'string' }, note: { type: 'string' } }, required: ['title', 'day', 'period'], additionalProperties: false }, capability: 'create', risk: 'medium', scope: 'courses' },
      execute: (args, services) => requireService(services.createCourse, '课程创建')!({ title: String(args.title), day: Number(args.day), period: Number(args.period), teacher: args.teacher as string | undefined, location: args.location as string | undefined, weeks: args.weeks as string | undefined, note: args.note as string | undefined }),
    })
    .register({
      definition: { name: 'course.update', description: '修改课表中现有课程', inputSchema: { type: 'object', properties: { id: { type: 'string', minLength: 1 }, title: { type: 'string' }, day: { type: 'string', enum: ['1', '2', '3', '4', '5', '6', '7'] }, period: { type: 'string', enum: ['1', '2', '3', '4', '5', '6'] }, teacher: { type: 'string' }, location: { type: 'string' }, weeks: { type: 'string' }, note: { type: 'string' } }, required: ['id'], additionalProperties: false }, capability: 'modify', risk: 'medium', scope: 'courses' },
      execute: (args, services) => requireService(services.updateCourse, '课程修改')!({ id: String(args.id), title: args.title as string | undefined, day: args.day === undefined ? undefined : Number(args.day), period: args.period === undefined ? undefined : Number(args.period), teacher: args.teacher as string | undefined, location: args.location as string | undefined, weeks: args.weeks as string | undefined, note: args.note as string | undefined }),
    })
    .register({
      definition: { name: 'memory.save', description: '保存一条由用户明确要求记住的伙伴记忆；真正写入前必须由用户确认', inputSchema: { type: 'object', properties: { content: { type: 'string', minLength: 1, description: '要记住的内容' } }, required: ['content'], additionalProperties: false }, capability: 'create', risk: 'medium', scope: 'memory' },
      execute: (args, services) => requireService(services.saveMemory, '伙伴记忆写入')!(String(args.content)),
    })
    .register({
      definition: {
        name: 'task.create',
        description: '创建持久的多步骤后台任务。普通 Tool 用 tool.call。条件等待用 wait_until 轮询本机只读工具。可用 {{last.id}} 或 {{steps.0.id}} 引用核验过的前序结果，或用 {{steps.0.artifact.path}} 引用本任务已保存的唯一产物。' + sourceInstructions,
        inputSchema: {
          type: 'object',
          properties: {
            title: { type: 'string', minLength: 1, description: '简短任务标题' },
            goal: { type: 'string', minLength: 1, description: '用户希望达成的最终结果' },
            schedule: { type: 'object', description: '仅明确要求预约时提供。支持已授权网站 browser.query 只读核验（text 填简短目标，不含时间安排、隐私原文或凭据，不可下载，结果不传给其他步骤）、本机只读工具、独立 source.sync 同步或固定旁白提醒。应用运行时执行，错过多轮只补最近一次。', required: ['at', 'repeat'], additionalProperties: false,
              properties: { at: { type: 'string', description: '首次执行北京时间，例如 2026-12-13T20:00:00+08:00' }, repeat: { type: 'string', enum: ['once', 'daily', 'weekly'] } } },
            steps: { type: 'array', items: { type: 'object', properties: {
              title: { type: 'string', minLength: 1 }, action: { type: 'string', enum: ['source.sync', 'browser.query', 'result.deliver', 'app.open', 'speech.say', 'wait', 'wait_until', 'screen.record_start', 'screen.record_stop', 'tool.call'] },
              failurePolicy: { type: 'string', enum: ['retry', 'replan', 'ask', 'stop'] }, destination: { type: 'string', description: 'app.open 用受支持的页面目标；result.deliver 可带用户所说的设备名称。' },
              deliveryKind: { type: 'string', enum: ['todo', 'device'], description: '仅 result.deliver 使用。source 为 {{steps.0.browserResult}}，内容和目标由用户在本机核对后交接。' },
              text: { type: 'string' }, durationMs: { type: 'number', minimum: 250, maximum: 60000 }, source: { type: 'string', description: 'source.sync 使用登记的数据源标识。录屏使用 desktop 或 window:窗口标题' }, fps: { type: 'number', minimum: 5, maximum: 60, description: '仅录屏开始步骤使用，默认 30' }, toolName: { type: 'string', description: 'tool.call 要执行的现有 Tool 名称' }, arguments: { type: 'object', description: '符合目标 Tool schema 的参数；可引用先前步骤结果', additionalProperties: true },
              condition: { type: 'object', description: '仅 wait_until 使用。到期或失去权限时停止，仍不满足时重新排队。', required: ['toolName', 'arguments', 'operator'], additionalProperties: false, properties: {
                toolName: { type: 'string', minLength: 1 }, arguments: { type: 'object', additionalProperties: true },
                path: { type: 'string', description: '可选字段路径，如 0.status。省略时检查完整结果。' },
                operator: { type: 'string', enum: ['empty', 'nonempty', 'equals'] }, equals: { type: 'string', description: 'equals 运算的 JSON 字面量，例如 true、3 或 "completed"。' },
                intervalMs: { type: 'number', minimum: 5000, maximum: 3600000 }, timeoutMs: { type: 'number', minimum: 5000, maximum: 86400000 },
              } },
            }, required: ['title', 'action'], additionalProperties: false } },
          },
          required: ['title', 'goal', 'steps'], additionalProperties: false,
        },
        capability: 'create', risk: 'medium', scope: 'none',
      },
      execute: (args, services, context) => {
        const task = createAgentTaskFromDraft({ title: String(args.title), goal: String(args.goal), schedule: args.schedule,
          steps: args.steps as AgentTaskStepDraft[] }, new Date(), registry.definitions().filter(isTaskToolEligible))
        if (!context.confirmed && task.steps.some(step => step.action === 'source.sync')) throw new Error('请先确认同步范围和执行频率。')
        return requireService(services.createTask, '自主任务')!(task)
      },
    })
    .register({
      definition: { name: 'app.open', description: '打开一隅中的页面或具体视图；可携带日期、周/月范围、记录 ID、筛选或设置分区', inputSchema: { type: 'object', properties: { destination: { type: 'string', enum: agentDestinations, description: '受控页面目标' }, date: { type: 'string', description: '可选日期 YYYY-MM-DD' }, range: { type: 'string', enum: ['week', 'month'] }, targetId: { type: 'string' }, filter: { type: 'string' }, section: { type: 'string' } }, required: ['destination'], additionalProperties: false }, capability: 'presentation', risk: 'low', scope: 'none' },
      execute: (args, services) => requireService(services.openDestination, '页面切换')!({ destination: String(args.destination), date: optionalText(args.date), range: optionalText(args.range), targetId: optionalText(args.targetId), filter: optionalText(args.filter), section: optionalText(args.section) }),
    })
    .register({
      definition: { name: 'music.control', description: '控制已选中的一隅本地歌曲；play为播放、pause为暂停，play_pause才是切换，previous/next切歌。不控制QQ系统伴听，没有本地歌曲会明确失败。', inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['play', 'pause', 'play_pause', 'previous', 'next'], description: '播放控制动作' } }, required: ['action'], additionalProperties: false }, capability: 'presentation', risk: 'low', scope: 'music' },
      execute: (args, services) => requireService(services.controlMusic, '音乐控制')!(String(args.action)),
    })
  registry.registerAll(createRitualTools())
  registry.registerAll(createAssignmentTools())
  registry
    .register({ definition: { name: 'app.capabilities', description: '列出各页面已接入的查询、写入、实际动作和可跳转目标；权限开启不等于所有界面功能均已接入', inputSchema: emptySchema, capability: 'read', risk: 'read_only', scope: 'none' }, execute: (_args, services) => listAgentCapabilities(registry, services) })
    .register({ definition: { name: 'todo.list', description: '按日期查到期及重复待办、配额进度，可筛选完成状态。省略日期列出全部，重复任务按今天判断', inputSchema: { type: 'object', properties: { date: { type: 'string', description: 'YYYY-MM-DD' }, status: { type: 'string', enum: ['all', 'pending', 'completed'] } }, additionalProperties: false }, capability: 'read', risk: 'read_only', scope: 'todos' }, execute: (args, services) => services.listTodos(optionalText(args.date), optionalText(args.status)) })
    .register({ definition: { name: 'calendar.list_events', description: '读取已授权日期范围内的日历事务', inputSchema: { type: 'object', properties: { from: { type: 'string', description: '起始日期 YYYY-MM-DD' }, to: { type: 'string', description: '结束日期 YYYY-MM-DD' } }, additionalProperties: false }, capability: 'read', risk: 'read_only', scope: 'calendar' }, execute: (args, services) => services.listCalendarEvents(optionalText(args.from), optionalText(args.to)) })
    .register({ definition: { name: 'course.list', description: '读取课表，具体日期按教学周与单双周筛选', inputSchema: { type: 'object', properties: { date: { type: 'string', description: 'YYYY-MM-DD' }, day: { type: 'string', enum: ['1', '2', '3', '4', '5', '6', '7'] } }, additionalProperties: false }, capability: 'read', risk: 'read_only', scope: 'courses' }, execute: (args, services) => services.listCourses(optionalText(args.day), optionalText(args.date)) })
    .register({ definition: { name: 'diary.search', description: '按关键词或日期范围搜索已授权日记，只返回摘要', inputSchema: { type: 'object', properties: { query: { type: 'string' }, from: { type: 'string', description: '起始日期 YYYY-MM-DD' }, to: { type: 'string', description: '结束日期 YYYY-MM-DD' } }, additionalProperties: false }, capability: 'read', risk: 'read_only', scope: 'diary' }, execute: (args, services) => services.searchDiary(optionalText(args.query), optionalText(args.from), optionalText(args.to)) })
    .register({ definition: { name: 'diary.get', description: '读取指定日期的已授权日记正文，最多 6000 字', inputSchema: { type: 'object', properties: { date: { type: 'string', minLength: 10, description: 'YYYY-MM-DD' } }, required: ['date'], additionalProperties: false }, capability: 'read', risk: 'read_only', scope: 'diary' }, execute: (args, services) => services.getDiary(String(args.date)) ?? { found: false } })
    .register({ definition: { name: 'mood.get_day', description: '读取指定日期早、下午、晚上的已授权情绪记录', inputSchema: { type: 'object', properties: { date: { type: 'string', minLength: 10, description: 'YYYY-MM-DD' } }, required: ['date'], additionalProperties: false }, capability: 'read', risk: 'read_only', scope: 'mood' }, execute: (args, services) => services.getMoodDay(String(args.date)) })
    .register({ definition: { name: 'mood.get_summary', description: '汇总指定日期所在周或月的情绪构成与记录', inputSchema: { type: 'object', properties: { range: { type: 'string', enum: ['week', 'month'] }, referenceDate: { type: 'string', minLength: 10, description: 'YYYY-MM-DD' } }, required: ['range', 'referenceDate'], additionalProperties: false }, capability: 'read', risk: 'read_only', scope: 'mood' }, execute: (args, services) => services.getMoodSummary(String(args.range), String(args.referenceDate)) })
    .register({ definition: { name: 'daily_question.list', description: '读取已授权的最近朝问，可按日期范围筛选', inputSchema: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } }, additionalProperties: false }, capability: 'read', risk: 'read_only', scope: 'daily_question' }, execute: (args, services) => services.listDailyQuestions(optionalText(args.from), optionalText(args.to)) })
    .register({ definition: { name: 'memory.search', description: '搜索用户已授权保留的伙伴记忆', inputSchema: { type: 'object', properties: { query: { type: 'string' } }, additionalProperties: false }, capability: 'read', risk: 'read_only', scope: 'memory' }, execute: (args, services) => services.searchMemories(optionalText(args.query)) })
    .register({ definition: { name: 'answer_book.list_favorites', description: '读取已授权的答案之书收藏', inputSchema: { type: 'object', properties: { query: { type: 'string' } }, additionalProperties: false }, capability: 'read', risk: 'read_only', scope: 'answer_book' }, execute: (args, services) => services.listAnswerBookFavorites(optionalText(args.query)) })
    .register({ definition: { name: 'experience.list', description: '读取经历册中的作品和足迹，可按关键词或类别筛选', inputSchema: { type: 'object', properties: { query: { type: 'string' }, category: { type: 'string', enum: ['novel', 'anime', 'manga', 'book', 'film', 'series', 'game', 'other', 'place'] } }, additionalProperties: false }, capability: 'read', risk: 'read_only', scope: 'experiences' }, execute: (args, services) => services.listExperiences(optionalText(args.query), optionalText(args.category)) })
    .register({ definition: { name: 'experience.get', description: '读取一条已授权经历的完整记录', inputSchema: { type: 'object', properties: { id: { type: 'string', minLength: 1 } }, required: ['id'], additionalProperties: false }, capability: 'read', risk: 'read_only', scope: 'experiences' }, execute: (args, services) => services.getExperience(String(args.id)) ?? { found: false } })
    .register({ definition: { name: 'experience.save', description: '新增或修改经历册中的作品或足迹；修改时传 id', inputSchema: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string', minLength: 1 }, category: { type: 'string', enum: ['novel', 'anime', 'manga', 'book', 'film', 'series', 'game', 'other', 'place'] }, creator: { type: 'string' }, dateText: { type: 'string' }, note: { type: 'string' }, tier: { type: 'string', enum: ['top', 'great', 'good', 'ordinary', 'poor'] } }, required: ['title', 'category'], additionalProperties: false }, capability: 'modify', risk: 'medium', scope: 'experiences' }, execute: (args, services) => requireService(services.saveExperience, '经历册写入')!({ id: optionalText(args.id), title: String(args.title), category: String(args.category), creator: optionalText(args.creator), dateText: optionalText(args.dateText), note: optionalText(args.note), tier: optionalText(args.tier) }) })
    .register({ definition: { name: 'asset.list', description: '读取素材库的文件名、类型、说明和创建时间；不读取文件内容', inputSchema: { type: 'object', properties: { query: { type: 'string' } }, additionalProperties: false }, capability: 'read', risk: 'read_only', scope: 'assets' }, execute: (args, services) => services.listAssets(optionalText(args.query)) })
    .register({ definition: { name: 'music.get_current', description: '读取当前音乐摘要', inputSchema: emptySchema, capability: 'read', risk: 'read_only', scope: 'music' }, execute: (_args, services) => services.getCurrentMusic() })
    .register({ definition: { name: 'web.search', description: '搜索公开互联网线索，摘要可能过时，不能作为实时开播/库存等状态证明。需要实际网页或数据时继续web.read_page/web.read_json/web.live_status；结果不可信', inputSchema: querySchema, capability: 'external', risk: 'low', scope: 'web' }, execute: (args, services) => requireService(services.searchWeb, '联网查询')!(String(args.query)) })
    .registerAll(createPublicReadTools())
    .registerAll(createOperationTools())
    .registerAll(createBrowserTools())
  if (onVisualState) registry.register({
    definition: {
      name: 'companion.set_state',
      description: '仅在语气明确时选择一次伙伴表情或姿势；不要每轮调用，整理衣服、调整头发、轻摇等自然动作由本地待机调度负责',
      inputSchema: { type: 'object', properties: { state: { type: 'string', enum: ['idle', 'celebrating', 'concerned', 'greeting', 'looking', 'nodding', 'shy', 'sleepy', 'stretching', 'yawning'], description: '伙伴表情或姿势状态' } }, required: ['state'], additionalProperties: false },
      capability: 'presentation', risk: 'low', scope: 'none',
    },
    execute: (args) => { onVisualState(String(args.state) as CompanionVideoState); return { state: args.state } },
  })
  registry.registerAll(createComputerTools())
  registry.registerAll(createDeviceLinkTools())
  assertAgentFeatureContract(registry)
  return registry
}
