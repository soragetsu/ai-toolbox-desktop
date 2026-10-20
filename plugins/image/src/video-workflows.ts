/**
 * Wan 视频工作流（ComfyUI API 格式），依据 ComfyUI 官方示例改写：
 * - https://comfyanonymous.github.io/ComfyUI_examples/wan/    （Wan2.1：t2v 1.3B / i2v 14B 480p）
 * - https://comfyanonymous.github.io/ComfyUI_examples/wan22/  （Wan2.2：TI2V 5B / 14B 高低噪双模型）
 * 节点 ID 与官方 JSON 保持一致，方便对照；输出用核心节点 SaveWEBM（vp9），下载后再转 mp4。
 * 模型文件名可通过 settings.videoModels[presetId] 覆盖（{ unet, unetLow, vae, clip, clipVision }）。
 */
export type VideoModelId = 'wan2.2-5b' | 'wan2.1-1.3b' | 'wan2.1-14b-i2v' | 'wan2.2-14b'
export type VideoRatio = '16:9' | '9:16' | '1:1'

export interface VideoModelPreset {
  id: VideoModelId
  name: string
  desc: string
  modes: ('t2v' | 'i2v')[]
  fps: number
  /** 建议显存（GB） */
  vram: number
  sizes: Record<VideoRatio, [number, number]>
  steps: number
  cfg: number
  files: { unet: string; unetLow?: string; vae: string; clip: string; clipVision?: string; unetI2v?: string; unetLowI2v?: string }
}

export const VIDEO_MODELS: Record<VideoModelId, VideoModelPreset> = {
  'wan2.2-5b': {
    id: 'wan2.2-5b', name: 'Wan2.2 TI2V 5B', desc: '文生 + 图生一体，720p 24fps，消费级显卡首选', modes: ['t2v', 'i2v'], fps: 24, vram: 8,
    sizes: { '16:9': [1280, 704], '9:16': [704, 1280], '1:1': [960, 960] }, steps: 30, cfg: 5,
    files: { unet: 'wan2.2_ti2v_5B_fp16.safetensors', vae: 'wan2.2_vae.safetensors', clip: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors' },
  },
  'wan2.1-1.3b': {
    id: 'wan2.1-1.3b', name: 'Wan2.1 T2V 1.3B', desc: '仅文生视频，480p 16fps，速度快、显存占用低', modes: ['t2v'], fps: 16, vram: 8,
    sizes: { '16:9': [832, 480], '9:16': [480, 832], '1:1': [624, 624] }, steps: 30, cfg: 6,
    files: { unet: 'wan2.1_t2v_1.3B_fp16.safetensors', vae: 'wan_2.1_vae.safetensors', clip: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors' },
  },
  'wan2.1-14b-i2v': {
    id: 'wan2.1-14b-i2v', name: 'Wan2.1 I2V 14B 480p', desc: '仅图生视频，首帧还原度高，需 CLIP Vision', modes: ['i2v'], fps: 16, vram: 24,
    sizes: { '16:9': [832, 480], '9:16': [480, 832], '1:1': [624, 624] }, steps: 20, cfg: 6,
    files: { unet: 'wan2.1_i2v_480p_14B_fp16.safetensors', vae: 'wan_2.1_vae.safetensors', clip: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors', clipVision: 'clip_vision_h.safetensors' },
  },
  'wan2.2-14b': {
    id: 'wan2.2-14b', name: 'Wan2.2 14B 高低噪', desc: '画质最好，高噪 + 低噪双模型两段采样，建议 24GB+ 或云端', modes: ['t2v', 'i2v'], fps: 16, vram: 24,
    sizes: { '16:9': [1280, 704], '9:16': [704, 1280], '1:1': [960, 960] }, steps: 20, cfg: 3.5,
    files: {
      unet: 'wan2.2_t2v_high_noise_14B_fp8_scaled.safetensors', unetLow: 'wan2.2_t2v_low_noise_14B_fp8_scaled.safetensors',
      unetI2v: 'wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors', unetLowI2v: 'wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors',
      vae: 'wan_2.1_vae.safetensors', clip: 'umt5_xxl_fp8_e4m3fn_scaled.safetensors',
    },
  },
}

/** 官方示例中的中文负面提示词 */
export const WAN_NEGATIVE =
  '色调艳丽，过曝，静态，细节模糊不清，字幕，风格，作品，画作，画面，静止，整体发灰，最差质量，低质量，JPEG压缩残留，丑陋的，残缺的，多余的手指，画得不好的手部，画得不好的脸部，畸形的，毁容的，形态畸形的肢体，手指融合，静止不动的画面，杂乱的背景，三条腿，背景人很多，倒着走'

export interface VideoWorkflowInput {
  prompt: string
  negative?: string
  /** 图生视频：已上传到 ComfyUI 的首帧文件名（/upload/image 返回的 name，含 subfolder） */
  image?: string
  seconds?: number
  ratio?: VideoRatio
  width?: number
  height?: number
  model?: VideoModelId
  steps?: number
  seed?: number
  /** 覆盖模型文件名 */
  files?: Partial<VideoModelPreset['files']>
  prefix?: string
}

/** Wan 的帧数必须是 4k+1；秒数 × fps 取最近的合法值，最多约 10 秒 */
export function wanFrames(seconds: number, fps: number) {
  const k = Math.max(1, Math.round((Math.max(0.5, seconds) * fps - 1) / 4))
  return Math.min(k, 60) * 4 + 1
}

const rndSeed = () => Math.floor(Math.random() * 2 ** 48)

export function resolveVideoParams(i: VideoWorkflowInput) {
  const preset = VIDEO_MODELS[i.model ?? 'wan2.2-5b']
  if (!preset) throw new Error(`未知视频模型：${i.model}`)
  const mode = i.image ? 'i2v' : 't2v'
  if (!preset.modes.includes(mode)) throw new Error(`${preset.name} 不支持${mode === 'i2v' ? '图生视频' : '文生视频'}`)
  const [w, h] = i.width && i.height ? [i.width, i.height] : preset.sizes[i.ratio ?? '16:9']
  const r16 = (x: number) => Math.max(16, Math.round(x / 16) * 16)
  return {
    preset, mode,
    width: r16(w), height: r16(h),
    frames: wanFrames(i.seconds ?? 5, preset.fps),
    steps: i.steps ?? preset.steps,
    seed: i.seed ?? rndSeed(),
    files: { ...preset.files, ...i.files },
  }
}

/** 构建 Wan 视频工作流（API 格式） */
export function buildWanWorkflow(i: VideoWorkflowInput): Record<string, any> {
  const p = resolveVideoParams(i)
  const { preset, width, height, frames, steps, seed, files } = p
  const i2v = p.mode === 'i2v'
  const wf: Record<string, any> = {
    '38': { class_type: 'CLIPLoader', inputs: { clip_name: files.clip, type: 'wan', device: 'default' } },
    '39': { class_type: 'VAELoader', inputs: { vae_name: files.vae } },
    '6': { class_type: 'CLIPTextEncode', inputs: { text: i.prompt, clip: ['38', 0] } },
    '7': { class_type: 'CLIPTextEncode', inputs: { text: i.negative || WAN_NEGATIVE, clip: ['38', 0] } },
    '8': { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['39', 0] } },
    '47': { class_type: 'SaveWEBM', inputs: { images: ['8', 0], filename_prefix: i.prefix ?? 'toolbox/video', codec: 'vp9', fps: preset.fps, crf: 16 } },
  }
  if (i2v) wf['52'] = { class_type: 'LoadImage', inputs: { image: i.image } }

  if (preset.id === 'wan2.2-5b') {
    Object.assign(wf, {
      '37': { class_type: 'UNETLoader', inputs: { unet_name: files.unet, weight_dtype: 'default' } },
      '48': { class_type: 'ModelSamplingSD3', inputs: { model: ['37', 0], shift: 8 } },
      '55': { class_type: 'Wan22ImageToVideoLatent', inputs: { vae: ['39', 0], width, height, length: frames, batch_size: 1, ...(i2v ? { start_image: ['52', 0] } : {}) } },
      '3': { class_type: 'KSampler', inputs: { model: ['48', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['55', 0], seed, steps, cfg: preset.cfg, sampler_name: 'uni_pc', scheduler: 'simple', denoise: 1 } },
    })
  } else if (preset.id === 'wan2.1-1.3b') {
    Object.assign(wf, {
      '37': { class_type: 'UNETLoader', inputs: { unet_name: files.unet, weight_dtype: 'default' } },
      '48': { class_type: 'ModelSamplingSD3', inputs: { model: ['37', 0], shift: 8 } },
      '40': { class_type: 'EmptyHunyuanLatentVideo', inputs: { width, height, length: frames, batch_size: 1 } },
      '3': { class_type: 'KSampler', inputs: { model: ['48', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['40', 0], seed, steps, cfg: preset.cfg, sampler_name: 'uni_pc', scheduler: 'simple', denoise: 1 } },
    })
  } else if (preset.id === 'wan2.1-14b-i2v') {
    Object.assign(wf, {
      '37': { class_type: 'UNETLoader', inputs: { unet_name: files.unet, weight_dtype: 'default' } },
      '54': { class_type: 'ModelSamplingSD3', inputs: { model: ['37', 0], shift: 8 } },
      '49': { class_type: 'CLIPVisionLoader', inputs: { clip_name: files.clipVision } },
      '51': { class_type: 'CLIPVisionEncode', inputs: { clip_vision: ['49', 0], image: ['52', 0], crop: 'none' } },
      '50': { class_type: 'WanImageToVideo', inputs: { positive: ['6', 0], negative: ['7', 0], vae: ['39', 0], clip_vision_output: ['51', 0], start_image: ['52', 0], width, height, length: frames, batch_size: 1 } },
      '3': { class_type: 'KSampler', inputs: { model: ['54', 0], positive: ['50', 0], negative: ['50', 1], latent_image: ['50', 2], seed, steps, cfg: preset.cfg, sampler_name: 'uni_pc', scheduler: 'simple', denoise: 1 } },
    })
  } else {
    // Wan2.2 14B：高噪模型跑前半程（保留残余噪声）→ 低噪模型跑后半程
    const half = Math.floor(steps / 2)
    const pos = i2v ? ['50', 0] : ['6', 0], neg = i2v ? ['50', 1] : ['7', 0], lat = i2v ? ['50', 2] : ['61', 0]
    Object.assign(wf, {
      '37': { class_type: 'UNETLoader', inputs: { unet_name: i2v ? files.unetI2v : files.unet, weight_dtype: 'default' } },
      '56': { class_type: 'UNETLoader', inputs: { unet_name: i2v ? files.unetLowI2v : files.unetLow, weight_dtype: 'default' } },
      '54': { class_type: 'ModelSamplingSD3', inputs: { model: ['37', 0], shift: 8 } },
      '55': { class_type: 'ModelSamplingSD3', inputs: { model: ['56', 0], shift: 8 } },
      '57': { class_type: 'KSamplerAdvanced', inputs: { model: ['54', 0], positive: pos, negative: neg, latent_image: lat, add_noise: 'enable', noise_seed: seed, steps, cfg: preset.cfg, sampler_name: 'euler', scheduler: 'simple', start_at_step: 0, end_at_step: half, return_with_leftover_noise: 'enable' } },
      '3': { class_type: 'KSamplerAdvanced', inputs: { model: ['55', 0], positive: pos, negative: neg, latent_image: ['57', 0], add_noise: 'disable', noise_seed: 0, steps, cfg: preset.cfg, sampler_name: 'euler', scheduler: 'simple', start_at_step: half, end_at_step: 10000, return_with_leftover_noise: 'disable' } },
    })
    if (i2v) wf['50'] = { class_type: 'WanImageToVideo', inputs: { positive: ['6', 0], negative: ['7', 0], vae: ['39', 0], start_image: ['52', 0], width, height, length: frames, batch_size: 1 } }
    else wf['61'] = { class_type: 'EmptyHunyuanLatentVideo', inputs: { width, height, length: frames, batch_size: 1 } }
  }
  return wf
}

/** 校验工作流引用完整（每个 [nodeId, slot] 都指向存在的节点），提交前兜底 */
export function checkWorkflowLinks(wf: Record<string, any>) {
  for (const [id, node] of Object.entries(wf)) {
    for (const [k, v] of Object.entries(node.inputs ?? {})) {
      if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && !(v[0] in wf)) throw new Error(`工作流节点 ${id}.${k} 引用了不存在的节点 ${v[0]}`)
      if (v === undefined) throw new Error(`工作流节点 ${id}.${k} 缺少参数`)
    }
  }
  return wf
}
