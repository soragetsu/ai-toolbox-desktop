import type { FastifyInstance } from 'fastify'
import { int, str } from '../http'
import type { AppContext } from '../context'

const opt = (v: unknown, name: string, max = 500) => (v === undefined || v === null || v === '' ? undefined : str(v, name, { max }))

/** 关键词获客（需登录）：官方关键词视频搜索 → 评论列表 → 公开回复评论，见 docs/DOUYIN.md */
export function douyinSearchRoutes(app: FastifyInstance, ctx: AppContext) {
  const { douyin } = ctx

  app.post('/v1/douyin/search/videos', async (req) => {
    const b: any = req.body ?? {}
    return douyin.searchVideos(req.user!.id, {
      openId: opt(b.openId, 'openId', 128), keyword: str(b.keyword, 'keyword', { max: 50 }),
      cursor: int(b.cursor, 'cursor', { min: 0, def: 0 }), count: int(b.count, 'count', { min: 1, max: 20, def: 10 }),
    })
  })

  app.post('/v1/douyin/search/comments', async (req) => {
    const b: any = req.body ?? {}
    return douyin.searchComments(req.user!.id, {
      openId: opt(b.openId, 'openId', 128), secItemId: str(b.secItemId, 'secItemId', { max: 200 }), keyword: opt(b.keyword, 'keyword', 50),
      itemTitle: opt(b.itemTitle, 'itemTitle'), itemUrl: opt(b.itemUrl, 'itemUrl', 1000),
      cursor: int(b.cursor, 'cursor', { min: 0, def: 0 }), count: int(b.count, 'count', { min: 1, max: 50, def: 20 }),
    })
  })

  // 只能按 ID 回复本人拉到的评论：视频 / 评论参数由服务端取出，防止越权
  app.post('/v1/douyin/search/reply', async (req) => {
    const b: any = req.body ?? {}
    return douyin.searchReply(req.user!.id, int(b.id, 'id', { min: 1 }), str(b.text, 'text', { min: 1, max: 100 }))
  })
}
