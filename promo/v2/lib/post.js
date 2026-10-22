// 后期（PLAN-v2 §1.2）：MSAA 渲染目标 → Bokeh 浅景深 → Unreal Bloom（高阈值、低强度）
// → OutputPass（ACES + sRGB）→ 自定义收尾：颗粒 2.5%、暗角 0.35、边缘色差 ≤0.6px。
import * as THREE from 'three'
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js'
import { BokehPass } from 'three/addons/postprocessing/BokehPass.js'
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js'
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js'
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js'

const FinishShader = {
  uniforms: {
    tDiffuse: { value: null },
    uRes: { value: new THREE.Vector2(1920, 1080) },
    uSeed: { value: 0 },
    uGrain: { value: 0.025 },
    uVignette: { value: 0.35 },
    uCA: { value: 0.6 },          // 色差：画面最边缘的偏移（输出像素）
    uFade: { value: 0 },           // 0..1 压黑（收尾用）
  },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform vec2 uRes; uniform float uSeed, uGrain, uVignette, uCA, uFade;
    varying vec2 vUv;
    float hash(vec2 p){ p = fract(p * vec2(443.897, 441.423) + uSeed); p += dot(p, p.yx + 19.19); return fract((p.x + p.y) * p.x); }
    void main(){
      vec2 c = vUv - 0.5;
      float r = length(c * vec2(uRes.x / uRes.y, 1.0)) / length(vec2(uRes.x / uRes.y, 1.0) * 0.5);
      // 色差只在边缘：偏移量随半径平方增长，最外圈 uCA 像素
      vec2 off = normalize(c + 1e-6) * (uCA * r * r) / uRes;
      vec3 col;
      col.r = texture2D(tDiffuse, vUv + off).r;
      col.g = texture2D(tDiffuse, vUv).g;
      col.b = texture2D(tDiffuse, vUv - off).b;
      // 暗角
      float v = smoothstep(0.35, 1.15, r);
      col *= 1.0 - uVignette * v;
      // 胶片颗粒（按亮度加权，暗部少一点，避免抬灰）
      float n = hash(floor(vUv * uRes)) - 0.5;
      float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col += n * uGrain * (0.35 + 0.65 * sqrt(clamp(lum, 0.0, 1.0)));
      col *= 1.0 - uFade;
      gl_FragColor = vec4(max(col, 0.0), 1.0);
    }`,
}

export function makePost(renderer, w, h, ss = 1) {
  const rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: 4 })
  const composer = new EffectComposer(renderer, rt)
  composer.setPixelRatio(1)
  composer.setSize(w, h)

  const dummyScene = new THREE.Scene(), dummyCam = new THREE.PerspectiveCamera()
  const renderPass = new RenderPass(dummyScene, dummyCam)
  const bokeh = new BokehPass(dummyScene, dummyCam, { focus: 5, aperture: 0.002, maxblur: 0.008 })
  const bloom = new UnrealBloomPass(new THREE.Vector2(w, h), 0.18, 0.4, 0.92)
  const output = new OutputPass()
  const finish = new ShaderPass(FinishShader)
  finish.uniforms.uRes.value.set(w, h)
  composer.addPass(renderPass)
  composer.addPass(bokeh)
  composer.addPass(bloom)
  composer.addPass(output)
  composer.addPass(finish)

  return {
    composer, bokeh, bloom, finish,
    /**
     * p: { focus, aperture, maxblur, bloom, bloomThreshold, bloomRadius, exposure, grain, vignette, fade, seed }
     */
    render(scene, camera, p = {}) {
      renderPass.scene = scene; renderPass.camera = camera
      bokeh.scene = scene; bokeh.camera = camera
      const bu = bokeh.uniforms
      bokeh.enabled = (p.aperture ?? 0.0015) > 0
      bu.focus.value = p.focus ?? 5
      bu.aperture.value = p.aperture ?? 0.0015
      bu.maxblur.value = p.maxblur ?? 0.008
      bu.nearClip.value = camera.near; bu.farClip.value = camera.far
      bu.aspect.value = camera.aspect
      bloom.strength = p.bloom ?? 0.18
      bloom.threshold = p.bloomThreshold ?? 0.92
      bloom.radius = p.bloomRadius ?? 0.4
      renderer.toneMappingExposure = p.exposure ?? 1.0
      const f = finish.uniforms
      f.uGrain.value = p.grain ?? 0.025
      f.uVignette.value = p.vignette ?? 0.35
      f.uFade.value = p.fade ?? 0
      f.uCA.value = (p.ca ?? 0.6) * ss            // 输出像素 ≤0.6px；超采样时按倍率放大
      f.uSeed.value = p.seed ?? 0
      composer.render()
    },
  }
}
