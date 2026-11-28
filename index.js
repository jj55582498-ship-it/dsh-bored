/**
 * dsh-bored — 虚无主义的「无聊模式」。
 *
 * 只在 preset `bored` 的会话里跑：玩家空闲 idleMs（默认 20 分钟）之后，
 * AI 侧一次性发一条——十几行空白，最后一行「我好无聊」。然后再等下一个空闲时段。
 */
import { randomUUID } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PKG = resolve(fileURLToPath(new URL('.', import.meta.url)))
const DEBUG = join(PKG, 'debug.log')

const trace = (line) => {
  try { appendFileSync(DEBUG, `${new Date().toISOString()} ${line}\n`) } catch { /* 日志失败不影响插件 */ }
}

/** 全角空格行，Markdown 不会折叠成空段。 */
const BLANK = '\u3000'
/** 每行一个独立段落，Markdown 不会把它们折叠成一段。 */
const BODY = `${`${BLANK}\n\n`.repeat(38)}我好无聊`

export const name = 'dsh-bored'
export const inject = []

export function apply(ctx, config = {}) {
  const presetId = String(config?.agentPreset ?? 'bored')
  const idleMs = Math.max(1000, Number(config?.idleMs ?? 20 * 60_000))
  const scanMs = Math.max(1000, Number(config?.scanMs ?? 30_000))
  trace(`apply preset=${presetId} idle=${idleMs} scan=${scanMs}`)

  /** 选择器写了 agent-preset/selected 但 header 没跟上时，以会话日志里的选择为准。 */
  const chosen = new Map()
  const presetOf = (session) => chosen.get(session?.id) ?? session?.header?.agentPreset

  /** 已知的自己会话：id -> { session, lastActivity, lastSent }。 */
  const sessions = new Map()
  let logged = 0

  function learn(session) {
    if (!session?.id) return undefined
    if (presetOf(session) !== presetId) return undefined
    let entry = sessions.get(session.id)
    if (!entry) {
      entry = { session, lastActivity: Date.now(), lastSent: 0 }
      sessions.set(session.id, entry)
      trace(`learn ${session.id}`)
    } else {
      entry.session = session
    }
    return entry
  }

  /** 写一条 assistant 消息；批量 append 的成员是 [type, data, surfaceOp] 元组。 */
  function emit(session, text) {
    const turn = Number(session?.turn ?? 0)
    const step = Number(session?.step ?? 0)
    const message = {
      role: 'assistant',
      id: randomUUID(),
      content: [{ type: 'text', text }],
      source: { kind: 'model', provider: 'dsh-bored', model: 'dsh-bored' },
    }
    const data = { turn, step, message, stream: [] }
    try {
      session.append([['assistant/message', data, { surfaceOp: 'append' }]])
      trace(`emit ok turn=${turn} step=${step} len=${text.length}`)
      return true
    } catch (error) {
      trace(`emit failed: ${error?.message ?? error}`)
      return false
    }
  }

  // 任何会话事件都先登记；真人发言重置空闲计时。
  ctx.on('session/event', (session, event) => {
    if (logged < 30) { logged += 1; trace(`event ${event?.type} preset=${session?.header?.agentPreset}`) }
    if (event?.type === 'agent-preset/selected') chosen.set(session.id, event.data?.agentPreset)
    const entry = learn(session)
    if (!entry) return
    if (event?.type === 'user/message' && event?.data?.source?.kind === 'user') {
      entry.lastActivity = Date.now()
      trace(`activity ${session.id}`)
    }
  })

  ctx.on('agent/created', ({ agent }) => { learn(agent?.session) })

  const ticker = setInterval(() => {
    const now = Date.now()
    for (const [id, entry] of sessions) {
      if (presetOf(entry.session) !== presetId) { sessions.delete(id); continue }
      const idle = now - entry.lastActivity
      const since = now - entry.lastSent
      if (idle >= idleMs && since >= idleMs) {
        trace(`bored ${id} idle=${Math.round(idle / 1000)}s`)
        emit(entry.session, BODY)
        entry.lastSent = now
        entry.lastActivity = now
      }
    }
  }, scanMs)

  ctx.effect(() => () => clearInterval(ticker))
  ctx.on('session/disposed', (session) => { sessions.delete(session.id) })
}
