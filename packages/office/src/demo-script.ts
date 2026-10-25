/**
 * 原型同款假事件脚本（沿用 #40 的「山茶花护手霜 · 抖音种草首发」，积分全部为 0），以及一个不依赖计时器的播放器 DemoRunner。
 * lib/mock.ts（P1-2）和场景的离线兜底（P1-3）共用；测试用 flattenDemo() 跑完整条脚本。
 *
 * 脚本是一棵树：普通节点发一条事件；审批节点发 approval.requested，老板决定后把 onApprove / onReject 另起一条轨道并行推进。
 * 节点上的 lane 默认是员工 id：某员工在等审批时只卡住他自己的 lane；blockAll（报价确认）卡住全部。
 * needs：这些审批都有结果后才执行；afterSteps：这些步骤 done / skipped 后才执行。
 */
import { emptySpend } from './cost-router'
import { EMPLOYEES } from './employees'
import { initialState, makeBrief, reduce } from './state'
import type { ApprovalDecision, ApprovalRequest, Employee, LogKind, OfficeEvent, OfficeState, OutputKind, Route, Step, Task } from './types'

type Gate = { lane: string; wait: number; needs?: string[]; afterSteps?: string[] }
/** 不带 at 的事件：播放时填当前时间 */
export type DemoEvent = OfficeEvent extends infer E ? (E extends OfficeEvent ? Omit<E, 'at'> : never) : never
export type DemoItem =
  | (Gate & { ev: DemoEvent })
  /** 简报：播放到这里时按当时的状态生成 brief.ready */
  | (Gate & { brief: string })
  | (Gate & { approval: Omit<ApprovalRequest, 'createdAt'>; onApprove: DemoItem[]; onReject: DemoItem[] })

export const DEMO_TASK_ID = 't1'
export const DEMO_GOAL = '山茶花护手霜上新：做 3 条 30 秒抖音种草视频（口播 + 封面 + 字幕），上传到草稿箱，我来发布。'

const T = DEMO_TASK_ID
const STEP_DEFS: [string, string, string, string[], Route, Step['gate']?][] = [
  ['s1', 'butler', '拆解任务、给出报价', [], 'cloud'],
  ['s2', 'director', '找 2 条参考爆款，拆成结构卡', ['web.search', 'analyze.video'], 'own'],
  ['s3', 'writer', '按结构卡写 3 版口播文案和标题', ['editor.copywrite'], 'own'],
  ['s4', 'painter', '生成 3 张封面', ['image.generate'], 'cloud', 'credits'],
  ['s5', 'editor', '3 版文案配音', ['editor.tts'], 'own'],
  ['s6', 'editor', 'AI 字幕 + 混剪出片 3 条', ['editor.asr', 'editor.batchMix'], 'cloud', 'credits'],
  ['s7', 'editor', '上传到抖音草稿箱', ['douyin.draftUpload'], 'local', 'external'],
  ['s8', 'butler', '汇总简报', [], 'cloud'],
]
const NEEDS: Record<string, string[]> = { s2: ['s1'], s3: ['s2'], s4: ['s2'], s5: ['s3'], s6: ['s4', 's5'], s7: ['s6'], s8: ['s4', 's7'] }

export function demoSteps(): Step[] {
  return STEP_DEFS.map(([id, expert, title, tools, route, gate]) => ({
    id, expert, title, tools, route, gate, needs: NEEDS[id] ?? [], status: 'pending', progress: 0, note: '', error: null, retries: 0, outputs: [], spent: emptySpend(),
  }))
}

export function demoTask(goal = DEMO_GOAL): Task {
  return { id: T, title: '山茶花护手霜 · 抖音种草首发', goal, owner: 'butler', status: 'draft', steps: [], spent: emptySpend(), outputs: [], createdAt: 0, updatedAt: 0 }
}

export function buildDemoScript(goal = DEMO_GOAL): DemoItem[] {
  let outN = 0
  const e = (lane: string, ev: DemoEvent, wait = 300, extra: Partial<Gate> = {}): DemoItem => ({ lane, wait, ev, ...extra })
  const st = (emp: string, status: 'idle' | 'working', activity: string, wait = 300, extra: Partial<Gate> & { place?: 'meeting' | 'work' } = {}) => {
    const { place, ...g } = extra
    return e(emp, { type: 'employee.status', employeeId: emp, status, activity, ...(status === 'working' ? { taskId: T } : {}), ...(place ? { place } : {}) }, wait, g)
  }
  const lg = (emp: string, kind: LogKind, text: string, detail?: string, wait = 700, extra: Partial<Gate> = {}) =>
    e(emp, { type: 'log', employeeId: emp, entry: { at: 0, kind, text, detail, taskId: T } }, wait, extra)
  const say = (emp: string, text: string, wait = 600) => e(emp, { type: 'say', taskId: T, from: emp, text }, wait)
  const sp = (emp: string, step: string, route: Route, calls: number, tool: string, note: string, wait = 400, extra: Partial<Gate> = {}) =>
    e(emp, { type: 'spend', taskId: T, stepId: step, employeeId: emp, route, tool, credits: 0, calls, note }, wait, extra)
  const emp = (step: string) => STEP_DEFS.find((d) => d[0] === step)![1]
  const started = (step: string, wait = 300) => e(emp(step), { type: 'step.started', taskId: T, stepId: step, employeeId: emp(step) }, wait)
  const prog = (step: string, progress: number, note?: string, wait = 300) => e(emp(step), { type: 'step.progress', taskId: T, stepId: step, progress, note }, wait)
  const done = (step: string, note?: string, wait = 300, extra: Partial<Gate> = {}) => e(emp(step), { type: 'step.done', taskId: T, stepId: step, note }, wait, extra)
  const out = (em: string, step: string, kind: OutputKind, name: string, wait = 400) =>
    e(em, { type: 'step.output', taskId: T, stepId: step, output: { id: 'o' + ++outN, kind, name, taskId: T, stepId: step, employeeId: em, at: 0 } }, wait)
  const ho = (from: string, to: string, what: string, wait = 600) => e(from, { type: 'handoff', taskId: T, from, to, what }, wait)
  const status = (s: Task['status'], lane = 'main', wait = 200, reason?: string) => e(lane, { type: 'task.status', taskId: T, status: s, reason }, wait)
  const ap = (
    a: Pick<ApprovalRequest, 'id' | 'employeeId' | 'kind' | 'title'> & Partial<ApprovalRequest>,
    onApprove: DemoItem[], onReject: DemoItem[], wait = 600,
  ): DemoItem => ({
    lane: a.blockAll ? 'main' : a.employeeId, wait,
    approval: { taskId: T, cls: a.tool ?? a.kind, batch: false, blockAll: false, credits: 0, ...a },
    onApprove, onReject,
  })

  function directorPart(): DemoItem[] {
    return [
      st('director', 'working', '搜索参考爆款', 400),
      started('s2'),
      prog('s2', 10),
      lg('director', 'think', '先搜近 30 天护手霜赛道点赞 10 万以上的视频，挑节奏快、开头 3 秒有钩子的。'),
      lg('director', 'tool', 'web.search × 3', 'q="护手霜 种草" 近30天 点赞>10万\nq="冬天 手干 急救"\nq="办公室 护手霜 测评"', 1000),
      sp('director', 's2', 'own', 3, 'web.search', '联网搜索 3 次（DeepSeek Search API）'),
      lg('director', 'result', '找到 12 条，选 2 条：《冬天手裂口 7 天救回来》52.1 万赞、《打工人工位护手》31.4 万赞', undefined, 800),
      prog('s2', 35, '拆片 1/2'),
      st('director', 'working', '拆片 1/2'),
      lg('director', 'tool', 'analyze.video · 参考 1', '抽帧 48 张 · 镜头切分 14 段 · 口播转写 212 字', 1100),
      prog('s2', 65, '拆片 2/2'),
      st('director', 'working', '拆片 2/2'),
      lg('director', 'tool', 'analyze.video · 参考 2', '抽帧 36 张 · 镜头切分 11 段 · 口播转写 168 字', 1000),
      lg('director', 'tool', 'clone.read · 参考 1', '粗读 3 页 · 细读 4 段 · 读字 3 页 · 核对 14 条（删 2）· 格式：口播种草', 900),
      lg('director', 'output', '爆款结构卡：0–3 秒痛点钩子 → 对比实验 → 质地特写 → 价格锚点 → 引导评论', '钩子句式：「冬天手干到裂口的姐妹看过来」\n节奏：平均 2.1 秒一切，字幕全程居中大字', 800),
      out('director', 's2', 'card', '爆款结构卡'),
      done('s2'),
      ho('director', 'writer', '结构卡 + 2 条参考的口播转写'),
      st('director', 'idle', ''),
      say('director', '结构卡交给文案了，画师可以按「质地特写」那段的画面做封面。', 300),
      st('writer', 'working', '写口播 1/3', 300),
      started('s3', 100),
      prog('s3', 10, '1/3', 100),
      st('painter', 'working', '构思封面', 200),
      started('s4', 100),
      prog('s4', 5, undefined, 100),
      lg('writer', 'think', '三版切三个人群：裂口急救、工位不油腻、送礼。都用结构卡的钩子开头。', undefined, 500),
      lg('painter', 'think', '三张统一米白底，产品居中，标题大字放上三分之一，和账号主页风格一致。', undefined, 400),
      lg('writer', 'tool', 'editor.copywrite · 第 1 版', '直连 api.deepseek.com（自用 Key）\n输入 2.4k tokens → 输出 410 tokens', 700),
      sp('writer', 's3', 'own', 1, 'editor.copywrite', '自用 DeepSeek'),
      ap({ id: 'A1', employeeId: 'painter', stepId: 's4', kind: 'credits', tool: 'image.generate', cls: 'image.generate', batch: true, route: 'cloud', title: '生成 3 张封面',
        desc: 'image.generate × 3 · grsai 云端 · 1080×1920', items: [{ name: '封面 · 裂口急救', credits: 0 }, { name: '封面 · 工位不油腻', credits: 0 }, { name: '封面 · 送礼', credits: 0 }] }, [
        lg('painter', 'tool', 'image.generate · 3 张', 'model=gpt-image  route=cloud(grsai)\nsize=1080x1920  n=3', 600),
        prog('s4', 30, '1/3'),
        st('painter', 'working', '生成封面 1/3'),
        out('painter', 's4', 'image', '封面 · 裂口急救', 1300),
        prog('s4', 62, '2/3'),
        st('painter', 'working', '生成封面 2/3'),
        out('painter', 's4', 'image', '封面 · 工位不油腻', 1300),
        prog('s4', 90, '3/3'),
        st('painter', 'working', '生成封面 3/3'),
        out('painter', 's4', 'image', '封面 · 送礼', 1300),
        sp('painter', 's4', 'cloud', 3, 'image.generate', '3 张'),
        done('s4'),
        lg('painter', 'result', '3 张封面已存入素材库「山茶花护手霜/封面」', undefined, 300),
        ho('painter', 'editor', '3 张封面'),
        st('painter', 'idle', ''),
      ], [
        lg('painter', 'log', '老板没批生图 → 改用素材库里已有的 3 张产品图加标题字，本机处理，不扣积分', undefined, 600),
        st('painter', 'working', '套标题字 1/3'),
        prog('s4', 50),
        out('painter', 's4', 'image', '封面（素材库图）', 1600),
        done('s4', '改用素材库图'),
        ho('painter', 'editor', '3 张素材库封面'),
        st('painter', 'idle', ''),
      ]),
      prog('s3', 40, '2/3', 1000),
      st('writer', 'working', '写口播 2/3'),
      lg('writer', 'tool', 'editor.copywrite · 第 2 版', '直连 api.deepseek.com（自用 Key）\n输入 2.5k tokens → 输出 388 tokens', 900),
      sp('writer', 's3', 'own', 1, 'editor.copywrite', '自用 DeepSeek'),
      prog('s3', 72, '3/3', 700),
      st('writer', 'working', '写口播 3/3'),
      lg('writer', 'tool', 'editor.copywrite · 第 3 版', '直连 api.deepseek.com（自用 Key）\n输入 2.5k tokens → 输出 402 tokens', 900),
      sp('writer', 's3', 'own', 1, 'editor.copywrite', '自用 DeepSeek'),
      lg('writer', 'output', '3 版口播 + 标题', '① 冬天手干到裂口的姐妹看过来…（92 字 · 约 28 秒）\n② 工位上抹完不油不粘，键盘照敲…（88 字）\n③ 送闺蜜不踩雷的小心意…（85 字）', 600),
      out('writer', 's3', 'text', '口播文案 3 版'),
      done('s3'),
      ho('writer', 'editor', '3 版口播文案'),
      st('writer', 'idle', ''),
      ...editorPart(),
    ]
  }

  function asrApproval(n: number, then: DemoItem[]): DemoItem {
    return ap({ id: 'A3' + n, employeeId: 'editor', stepId: 's6', kind: 'credits', tool: 'editor.asr', cls: 'editor.asr', batch: true, route: 'cloud', title: `第 ${n}/3 条：AI 字幕`,
      desc: 'editor.asr · 云端语音识别 · 逐字时间轴', items: [{ name: `第 ${n} 条配音 · 约 28 秒`, credits: 0 }] }, [
      lg('editor', 'tool', `editor.asr · 第 ${n} 条`, 'route=cloud  时长 28.4s → 字幕 31 行', 700),
      sp('editor', 's6', 'cloud', 1, 'editor.asr', `第 ${n} 条字幕`),
      ...then,
    ], [
      lg('editor', 'log', `第 ${n} 条不用 AI 字幕：直接按文案切句生成字幕（本机，不扣积分，时间轴略粗）`, undefined, 600),
      ...then,
    ])
  }
  const render = (n: number, wait = 1200): DemoItem[] => [
    st('editor', 'working', `出片 ${n}/3`, 200, { afterSteps: ['s4'] }), // 出片要等封面
    lg('editor', 'tool', `editor.batchMix · 第 ${n} 条`, '本机 FFmpeg · 1080×1920 · 30fps · 素材 9 段 + 封面 + 配音 + 字幕', wait),
  ]

  function editorPart(): DemoItem[] {
    return [
      st('editor', 'working', '配音 1/3', 400),
      started('s5'),
      prog('s5', 10),
      lg('editor', 'think', '先配音，按配音时长卡片段；三条都用「温柔女声」，语速 1.1。'),
      lg('editor', 'tool', 'editor.tts × 3', '直连火山语音（自用 Key） voice=温柔女声 speed=1.1', 900),
      prog('s5', 45, '2/3'),
      st('editor', 'working', '配音 2/3', 800),
      prog('s5', 80, '3/3', 800),
      st('editor', 'working', '配音 3/3'),
      sp('editor', 's5', 'own', 3, 'editor.tts', '自用火山语音 3 次'),
      done('s5', undefined, 400),
      lg('editor', 'result', '配音 3 段：28.4s / 26.9s / 27.6s', undefined, 300),
      st('editor', 'working', 'AI 字幕 1/3'),
      started('s6'),
      prog('s6', 5, '1/3'),
      asrApproval(1, [
        ...render(1),
        prog('s6', 33, '1/3 完成'),
        out('editor', 's6', 'video', '成片 1 · 裂口急救'),
        st('editor', 'working', 'AI 字幕 2/3'),
        asrApproval(2, [
          ...render(2, 1400),
          lg('editor', 'error', 'ffmpeg 退出码 1：clip_07.mp4 第 3.2 秒解码失败（文件损坏）', 'Invalid NAL unit size (1830 > 1204)\nError while decoding stream #0:0', 400),
          e('editor', { type: 'step.failed', taskId: T, stepId: 's6', error: '第 2 条出片失败：clip_07.mp4 损坏', retries: 0, willRetry: true }, 300),
          st('editor', 'working', '出片失败，准备重试'),
          e('editor', { type: 'step.retry', taskId: T, stepId: 's6', attempt: 1, maxRetries: 2, note: '宿主重跑失败槽位：跳过损坏的 clip_07.mp4，从素材库换同场景的 clip_11.mp4（不重新配音、不重复调用字幕）' }, 1200),
          prog('s6', 50, '重试 1/2'),
          st('editor', 'working', '重试出片 2/3'),
          lg('editor', 'tool', 'editor.batchMix · 第 2 条（重试 1/2）', '本机 FFmpeg · clip_07 → clip_11', 1400),
          lg('editor', 'result', '第 2 条重试成功', undefined, 300),
          prog('s6', 66, '2/3 完成'),
          out('editor', 's6', 'video', '成片 2 · 工位不油腻'),
          st('editor', 'working', 'AI 字幕 3/3'),
          asrApproval(3, [
            ...render(3),
            done('s6'),
            out('editor', 's6', 'video', '成片 3 · 送礼'),
            lg('editor', 'result', '3 条成片已存入素材库「山茶花护手霜/成片」，每条约 28 秒', undefined, 300),
            st('editor', 'working', '准备上传'),
            started('s7'),
            prog('s7', 5),
            ap({ id: 'A4', employeeId: 'editor', stepId: 's7', kind: 'external', tool: 'douyin.draftUpload', cls: 'douyin.draftUpload', route: 'local', title: '上传 3 条视频到抖音草稿箱',
              desc: 'douyin.draftUpload · 账号「山茶花小铺」 · 只进草稿箱，不会公开发布', items: [{ name: '成片 1 · 裂口急救', credits: 0 }, { name: '成片 2 · 工位不油腻', credits: 0 }, { name: '成片 3 · 送礼', credits: 0 }] }, [
              lg('editor', 'tool', 'douyin.draftUpload · 1/3', '本机抖音窗口 · 账号「山茶花小铺」', 900),
              prog('s7', 40, '1/3'),
              lg('editor', 'tool', 'douyin.draftUpload · 2/3', undefined, 900),
              prog('s7', 70, '2/3'),
              lg('editor', 'tool', 'douyin.draftUpload · 3/3', undefined, 900),
              done('s7'),
              lg('editor', 'result', '3 条已进草稿箱，等老板发布', undefined, 300),
              st('editor', 'idle', ''),
            ], [
              lg('editor', 'log', '老板没批上传：不对外发送，3 条成片留在素材库', undefined, 500),
              e('editor', { type: 'step.skipped', taskId: T, stepId: 's7', reason: '老板拒绝' }, 300),
              st('editor', 'idle', ''),
            ]),
          ]),
        ]),
      ]),
      // 管家汇总：等封面和上传两个审批都有结果、两步都结束
      st('butler', 'working', '汇总简报', 800, { needs: ['A1', 'A4'], afterSteps: ['s4', 's7'] }),
      e('butler', { type: 'step.started', taskId: T, stepId: 's8', employeeId: 'butler' }, 300, { needs: ['A1', 'A4'], afterSteps: ['s4', 's7'] }),
      prog('s8', 30),
      lg('butler', 'tool', 'llm.chat · 汇总简报', 'model=deepseek-chat  route=cloud', 1000),
      sp('butler', 's8', 'cloud', 1, 'llm.chat', '汇总简报'),
      done('s8'),
      status('done', 'butler'),
      { lane: 'butler', wait: 200, brief: T },
      st('butler', 'idle', ''),
    ]
  }

  return [
    e('main', { type: 'task.created', task: demoTask(goal) }, 0),
    st('butler', 'working', '读任务', 500, { place: 'meeting' }),
    lg('butler', 'think', '老板要 3 条 30 秒种草视频，最后上传草稿箱由老板发布。先让导演找参考爆款出结构卡，文案和画师并行，剪辑师最后出片。'),
    lg('butler', 'tool', 'llm.chat · 拆解任务', 'model=deepseek-chat  route=cloud\n输入 1.2k tokens → 输出 640 tokens', 900),
    e('butler', { type: 'task.planned', taskId: T, steps: demoSteps() }, 600),
    started('s1', 0),
    prog('s1', 60, undefined, 0),
    sp('butler', 's1', 'cloud', 1, 'llm.chat', '拆解任务'),
    lg('butler', 'result', '拆成 8 步，派给 4 位员工；第 4、6、7 步需要老板审批', undefined, 300),
    e('butler', { type: 'task.quoted', taskId: T, quote: demoQuote() }, 500),
    say('butler', '老板，任务拆好了：8 步，云端约 6 次调用、自用 API 约 9 次调用（积分暂不计）。生图、AI 字幕会再单独问您，上传草稿箱也要您点头。', 300),
    ap({ id: 'A0', employeeId: 'butler', stepId: 's1', kind: 'quote', cls: 'quote', blockAll: true, title: '确认报价，开工',
      desc: '按步骤列出路由和预计调用次数；扣费或对外发送的操作执行时会再单独问您。', items: demoSteps().map((s) => ({ name: s.title, credits: 0 })) }, [
      done('s1', undefined, 200),
      status('running', 'main', 100),
      say('butler', '收到，开工。', 200),
      ho('butler', 'director', '任务卡：产品卖点 + 目标人群（办公室女性 25–35）'),
      st('butler', 'idle', '等员工回报', 200),
      ...directorPart(),
    ], [
      say('butler', '好的，任务已取消，后面的步骤都没动。', 400),
      done('s1', undefined, 100),
      status('canceled', 'main', 200, '老板取消报价'),
      st('butler', 'idle', ''),
      { lane: 'main', wait: 300, brief: T },
    ]),
  ]
}

export function demoQuote() {
  const items = [
    { stepId: 's1', tool: 'llm.chat', route: 'cloud' as const, calls: 1 },
    { stepId: 's2', tool: 'web.search', route: 'own' as const, calls: 3 },
    { stepId: 's2', tool: 'analyze.video', route: 'local' as const, calls: 0 },
    { stepId: 's3', tool: 'editor.copywrite', route: 'own' as const, calls: 3 },
    { stepId: 's4', tool: 'image.generate', route: 'cloud' as const, calls: 3 },
    { stepId: 's5', tool: 'editor.tts', route: 'own' as const, calls: 3 },
    { stepId: 's6', tool: 'editor.asr', route: 'cloud' as const, calls: 1 },
    { stepId: 's6', tool: 'editor.batchMix', route: 'local' as const, calls: 0 },
    { stepId: 's7', tool: 'douyin.draftUpload', route: 'local' as const, calls: 0 },
    { stepId: 's8', tool: 'llm.chat', route: 'cloud' as const, calls: 1 },
  ].map((i) => ({ ...i, credits: 0 }))
  return {
    items,
    totalCredits: 0,
    ownCalls: items.reduce((n, i) => n + (i.route === 'own' ? i.calls : 0), 0),
    cloudCalls: items.reduce((n, i) => n + (i.route === 'cloud' ? i.calls : 0), 0),
  }
}

/**
 * 不依赖计时器的播放器：next() 取下一条可以发的事件（同时归约进 state），null 表示要么在等审批、要么播完了（看 ended）。
 * 播放方按返回的 wait（毫秒，1× 速度）自己延时；审批用 resolve() 回答。
 */
export class DemoRunner {
  state: OfficeState
  private tracks: DemoItem[][]
  private rr = 0
  private pendingMap = new Map<string, { item: Extract<DemoItem, { approval: unknown }>; lane: string }>()
  private resolved = new Set<string>()
  private sameKind = new Set<string>()

  constructor(items: DemoItem[] = buildDemoScript(), private employees: Employee[] = EMPLOYEES, private now: () => number = Date.now) {
    this.tracks = [items.slice()]
    this.state = initialState(employees)
  }

  get pending(): string[] { return [...this.pendingMap.keys()] }
  get ended(): boolean { return !this.pendingMap.size && this.tracks.every((t) => !t.length) }

  private apply(ev: OfficeEvent) {
    this.state = reduce(this.state, ev, this.employees)
    return ev
  }

  private eligible(it: DemoItem) {
    for (const p of this.pendingMap.values()) if (p.item.approval.blockAll || p.lane === it.lane) return false
    if (it.needs?.some((n) => !this.resolved.has(n))) return false
    const task = this.state.tasks[DEMO_TASK_ID]
    if (it.afterSteps?.some((id) => { const s = task?.steps.find((x) => x.id === id)?.status; return s !== 'done' && s !== 'skipped' })) return false
    return true
  }

  next(): { ev: OfficeEvent; wait: number } | null {
    this.tracks = this.tracks.filter((t) => t.length)
    for (let k = 0; k < this.tracks.length; k++) {
      const i = (this.rr + k) % this.tracks.length
      const q = this.tracks[i]
      const it = q[0]
      if (!this.eligible(it)) continue
      q.shift()
      this.rr = i + 1
      const at = this.now()
      if ('approval' in it) {
        const approval: ApprovalRequest = { ...it.approval, createdAt: at }
        if (approval.batch && this.sameKind.has(approval.cls)) {
          this.resolved.add(approval.id)
          this.tracks.push(it.onApprove.slice())
          return { ev: this.apply({ type: 'approval.requested', at, approval, auto: true }), wait: it.wait }
        }
        this.pendingMap.set(approval.id, { item: it, lane: it.lane })
        return { ev: this.apply({ type: 'approval.requested', at, approval }), wait: it.wait }
      }
      if ('brief' in it) {
        const task = this.state.tasks[it.brief]
        const approvals = this.state.inbox.flatMap((x) => (x.type === 'approval' ? [x] : []))
        return { ev: this.apply({ type: 'brief.ready', at, taskId: it.brief, brief: makeBrief(task, this.state.outputs, approvals, at) }), wait: it.wait }
      }
      return { ev: this.apply({ ...it.ev, at } as OfficeEvent), wait: it.wait }
    }
    return null
  }

  resolve(approvalId: string, decision: ApprovalDecision): OfficeEvent | null {
    const p = this.pendingMap.get(approvalId)
    if (!p) return null
    this.pendingMap.delete(approvalId)
    this.resolved.add(approvalId)
    if (decision === 'approve_same_kind' && p.item.approval.batch) this.sameKind.add(p.item.approval.cls)
    this.tracks.push((decision === 'reject' ? p.item.onReject : p.item.onApprove).slice())
    return this.apply({ type: 'approval.resolved', at: this.now(), approvalId, decision })
  }
}

/** 按给定的决定（默认全部 approve）跑完整条脚本，返回事件序列和最终状态（测试 / 截图用） */
export function flattenDemo(decide: (a: ApprovalRequest) => ApprovalDecision = () => 'approve', items = buildDemoScript()) {
  let t = 0
  const runner = new DemoRunner(items, EMPLOYEES, () => t)
  const events: OfficeEvent[] = []
  for (let guard = 0; guard < 10000; guard++) {
    const r = runner.next()
    if (r) { t += r.wait; events.push(r.ev); continue }
    const id = runner.pending[0]
    if (!id) break
    const a = runner.state.inbox.find((x) => x.id === id)
    if (!a || a.type !== 'approval') break
    t += 500
    const ev = runner.resolve(id, decide(a))
    if (ev) events.push(ev)
  }
  return { events, state: runner.state, ended: runner.ended }
}
