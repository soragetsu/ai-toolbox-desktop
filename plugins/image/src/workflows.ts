/**
 * ComfyUI 工作流模板（API 格式）。
 * 在 ComfyUI 里调好的工作流用 “Save (API Format)” 导出 JSON 放进来，这里只做参数注入。
 */
export type WorkflowId = 'txt2img' | 'txt2video' | 'img2video'

export const randomSeed = () => Math.floor(Math.random() * 2 ** 32)

export const WORKFLOWS: Record<WorkflowId, (i: any) => Record<string, unknown>> = {
  txt2img: (i) => ({
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: i.ckpt ?? 'sd_xl_base_1.0.safetensors' } },
    '5': { class_type: 'EmptyLatentImage', inputs: { width: i.width ?? 1024, height: i.height ?? 1024, batch_size: i.count ?? 1 } },
    '6': { class_type: 'CLIPTextEncode', inputs: { text: i.prompt, clip: ['4', 1] } },
    '7': { class_type: 'CLIPTextEncode', inputs: { text: i.negative || 'lowres, blurry, watermark', clip: ['4', 1] } },
    '3': {
      class_type: 'KSampler',
      inputs: { seed: i.seed ?? randomSeed(), steps: i.steps ?? 28, cfg: 6.5, sampler_name: 'dpmpp_2m', scheduler: 'karras', denoise: 1,
        model: ['4', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['5', 0] },
    },
    '8': { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
    '9': { class_type: 'SaveImage', inputs: { filename_prefix: 'toolbox', images: ['8', 0] } },
  }),
  // TODO: 替换为导出的 Wan2.x / HunyuanVideo 工作流
  txt2video: (i) => ({ _todo: 'export txt2video workflow', prompt: i.prompt }),
  img2video: (i) => ({ _todo: 'export img2video workflow', prompt: i.prompt, image: i.image }),
}
