// 配色（PLAN-v3 §1）：宣色底、朱砂→琥珀→墨 渐变、墨色暗场
export const COLORS = {
  paper: '#F2EDE4', paperHi: '#FDFAF4',
  cinnabar: '#B8432B', coral: '#E0674B', amber: '#D98E2F', ink: '#18181B',
  dark: '#141316', gray: '#55555B',
}

// GLSL 片段：品牌渐变（循环，x 取 fract）。light=0 暗场（墨换成暖米白，否则在黑底上看不见），light=1 宣底
export const GLSL_PALETTE = /* glsl */ `
const vec3 C_CIN  = vec3(0.722, 0.263, 0.169);
const vec3 C_COR  = vec3(0.878, 0.404, 0.294);
const vec3 C_AMB  = vec3(0.851, 0.557, 0.184);
const vec3 C_INK  = vec3(0.094, 0.094, 0.106);
const vec3 C_CREAM= vec3(0.965, 0.905, 0.840);
const vec3 C_PAPER= vec3(0.949, 0.929, 0.894);
vec3 brandGrad(float x, float light) {
  x = fract(x);
  vec3 ink = mix(C_CREAM, mix(C_INK, C_CIN, 0.3), light);   // 墨带略带朱砂，避免拼字时出现死黑块
  vec3 cin = mix(vec3(0.86, 0.33, 0.24), C_CIN, light);   // 暗场里朱砂提亮一点
  if (x < 0.2) return mix(cin, C_COR, x / 0.2);
  if (x < 0.4) return mix(C_COR, C_AMB, (x - 0.2) / 0.2);
  if (x < 0.6) return mix(C_AMB, C_COR, (x - 0.4) / 0.2);
  if (x < 0.8) return mix(C_COR, ink, smoothstep(0.0, 1.0, (x - 0.6) / 0.2));
  return mix(ink, cin, smoothstep(0.0, 1.0, (x - 0.8) / 0.2));
}
// 字标 / 拼字粒子 / 风车用的暖色版：宣底时墨色段换成朱砂，渐变流动扫过字母时不会变暗
vec3 brandGradW(float x, float light) {
  x = fract(x);
  vec3 hi = mix(C_CREAM, C_CIN, light);
  vec3 cin = mix(vec3(0.86, 0.33, 0.24), C_CIN, light);
  if (x < 0.2) return mix(cin, C_COR, x / 0.2);
  if (x < 0.4) return mix(C_COR, C_AMB, (x - 0.2) / 0.2);
  if (x < 0.6) return mix(C_AMB, C_COR, (x - 0.4) / 0.2);
  if (x < 0.8) return mix(C_COR, hi, smoothstep(0.0, 1.0, (x - 0.6) / 0.2));
  return mix(hi, cin, smoothstep(0.0, 1.0, (x - 0.8) / 0.2));
}
`
