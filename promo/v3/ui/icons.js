// 细线图标（24 网格，描边 1.5，颜色跟随 currentColor）。只画轮廓，不用实心方块。
const S = (d, extra = '') => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" ${extra}>${d}</svg>`

export const ICONS = {
  // 生图：画框 + 远山 + 小星
  image: S('<rect x="3.5" y="4.5" width="17" height="15" rx="3.5"/><path d="M4 17l4.6-4.6a1.6 1.6 0 0 1 2.3 0L16 17.5"/><path d="M13.5 15l1.6-1.6a1.6 1.6 0 0 1 2.3 0l2.6 2.6"/><path d="M15.5 7.2v2.6M14.2 8.5h2.6"/>'),
  // 生视频：圆角屏 + 播放
  video: S('<rect x="3.5" y="5" width="17" height="14" rx="3.5"/><path d="M10.2 9.4v5.2a.5.5 0 0 0 .76.43l4.1-2.6a.5.5 0 0 0 0-.86l-4.1-2.6a.5.5 0 0 0-.76.43z"/>'),
  // 剪辑：剪刀
  cut: S('<circle cx="6.5" cy="7" r="2.6"/><circle cx="6.5" cy="17" r="2.6"/><path d="M8.6 8.6L19.5 18M8.6 15.4L19.5 6"/>'),
  // 专家团：三个人
  team: S('<circle cx="12" cy="8.2" r="3"/><path d="M6.5 19.5a5.5 5.5 0 0 1 11 0"/><circle cx="5.2" cy="10" r="2"/><path d="M2.5 17.5a3.6 3.6 0 0 1 3.9-3.3"/><circle cx="18.8" cy="10" r="2"/><path d="M21.5 17.5a3.6 3.6 0 0 0-3.9-3.3"/>'),
  // 获客：靶心
  leads: S('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4.2"/><circle cx="12" cy="12" r=".9"/><path d="M17.5 6.5l2.5-2.5"/>'),
  plus: S('<path d="M12 6v12M6 12h12"/>'),
  attach: S('<path d="M19 11.5l-6.8 6.8a4.2 4.2 0 0 1-6-6l7.4-7.4a2.8 2.8 0 0 1 4 4l-7.3 7.3a1.4 1.4 0 0 1-2-2l6.6-6.6"/>'),
  send: S('<path d="M12 18.5V6M6.8 11L12 5.8 17.2 11"/>', 'stroke-width="1.8"'),
  play: '<svg viewBox="0 0 10 10"><path d="M3 1.8v6.4L8.2 5z" fill="currentColor"/></svg>',
  user: S('<circle cx="12" cy="9" r="3.4"/><path d="M5.8 19a6.2 6.2 0 0 1 12.4 0"/>'),
  spark: S('<path d="M12 4.5c.6 3.6 2.4 5.4 6 6-3.6.6-5.4 2.4-6 6-.6-3.6-2.4-5.4-6-6 3.6-.6 5.4-2.4 6-6z"/>'),
}
export const RAIL = [
  { id: 'image', label: '生图' }, { id: 'video', label: '生视频' }, { id: 'cut', label: '剪辑' },
  { id: 'team', label: '专家团' }, { id: 'leads', label: '获客' },
]
