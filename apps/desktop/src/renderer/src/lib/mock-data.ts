/** 与 plugins/editor/src/ffmpeg.ts 的 RATIO_SIZES 保持一致（该文件依赖 node，不能打进渲染层） */
export const RATIO_SIZES = {
  '9:16': { width: 1080, height: 1920 },
  '16:9': { width: 1920, height: 1080 },
  '1:1': { width: 1080, height: 1080 },
}
