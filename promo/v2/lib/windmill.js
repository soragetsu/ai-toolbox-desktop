// 3D 风车：mark.svg → SVGLoader → 切成四块 → 各自 ExtrudeGeometry（PLAN-v2 §1.3）
// mark.svg 是 potrace 描出来的，只有两条轮廓：左下一块是独立的，另外三块在中心连在一起。
// 这里用三块「切分区域」把连在一起的那条轮廓沿白色缝隙切开，得到四个独立 Mesh，合拢后与原图标完全一致。
import * as THREE from 'three'
import { SVGLoader } from 'three/addons/loaders/SVGLoader.js'
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js'
import * as A from './assets.js'

// 切分区域（mark.svg 的 1024 坐标，y 向下）。边界都走在图形的白色缝隙里或横切中心连接处。
const REGION_TR = [[333, -34], [1195, -34], [1195, 188], [1092, 290], [956, 427], [862, 507], [717, 540], [575, 540], [575, 256], [521, 171], [447, 82], [367, 43]]
const REGION_BR = [[1195, 188], [1195, 1195], [410, 1195], [410, 540], [717, 540], [862, 507], [956, 427], [1092, 290]]

const area = (ring) => { let s = 0; for (let i = 0, n = ring.length; i < n; i++) { const [x1, y1] = ring[i], [x2, y2] = ring[(i + 1) % n]; s += x1 * y2 - x2 * y1 } return s / 2 }
const close = (r) => [...r, r[0]]
const open = (r) => (r.length > 1 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1] ? r.slice(0, -1) : r)
/** multipolygon 里只留面积最大的那块（切口处可能有 1px 的碎屑） */
const largest = (mp) => mp.reduce((a, p) => (Math.abs(area(p[0])) > Math.abs(area(a[0])) ? p : a), mp[0])

let blades = null   // [{ rings, name }]
let wholeRings = null   // 不切开的原始轮廓：合拢后换上它，中心没有切缝

async function loadBlades() {
  if (blades) return blades
  const svg = await A.text('mark.svg')
  if (!svg) return null
  const data = new SVGLoader().parse(svg.replace(/currentColor/g, '#000'))   // 颜色由材质决定
  const polys = []
  for (const path of data.paths) {
    for (const sh of SVGLoader.createShapes(path)) {
      const { shape, holes } = sh.extractPoints(10)
      polys.push([close(shape.map((p) => [p.x, p.y])), ...holes.map((h) => close(h.map((p) => [p.x, p.y])))])
    }
  }
  polys.sort((a, b) => Math.abs(area(b[0])) - Math.abs(area(a[0])))
  const [big, ...rest] = polys
  const pc = window.polygonClipping
  const tr = largest(pc.intersection(big, [close(REGION_TR)]))
  const br = largest(pc.intersection(big, [close(REGION_BR)]))
  const tl = largest(pc.difference(big, [close(REGION_TR)], [close(REGION_BR)]))
  wholeRings = [{ name: 'MAIN', rings: big }, ...rest.slice(0, 1).map((r) => ({ name: 'BL', rings: r }))]
  blades = [
    { name: 'TL', rings: tl }, { name: 'TR', rings: tr }, { name: 'BR', rings: br },
    ...rest.slice(0, 1).map((r) => ({ name: 'BL', rings: r })),
  ]
  return blades
}

/** 1024 坐标（y 向下）→ 场景坐标（以图标中心为原点，宽度 = size，y 向上） */
function toShape(rings, size) {
  const k = size / 1024
  const conv = (r) => {
    let pts = open(r).map(([x, y]) => new THREE.Vector2((x - 512) * k, (512 - y) * k))
    if (THREE.ShapeUtils.isClockWise(pts)) pts = pts.reverse()
    return pts
  }
  const shape = new THREE.Shape(conv(rings[0]))
  for (const h of rings.slice(1)) { let p = conv(h); if (!THREE.ShapeUtils.isClockWise(p)) p = p.reverse(); shape.holes.push(new THREE.Path(p)) }
  return shape
}

/**
 * 造一个风车 Group：四个独立 Mesh（children），每块的局部原点在自己的中心，
 * mesh.userData.home 记录合拢时的位置。whole=true 时只有两块（原图标的两条轮廓），没有中心切缝。
 *整体宽度 size，厚度 12%，倒角 1.6%（2% 会让尖角处的内缩倒角自交）、8 段。
 */
export async function makeWindmill(material, { size = 2, depthK = 0.12, bevelK = 0.016, whole = false } = {}) {
  let bs = await loadBlades()
  if (!bs) return null
  // whole=true：不切开（静止展示、合拢之后用），切口处没有倒角形成的细缝
  if (whole) bs = wholeRings
  const group = new THREE.Group()
  const bevel = size * bevelK
  const depth = size * depthK
  for (const b of bs) {
    const geo = new THREE.ExtrudeGeometry(toShape(b.rings, size), {
      depth: Math.max(0.001, depth - 2 * bevel), bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel,
      bevelOffset: -bevel, bevelSegments: 8, curveSegments: 4,
    })
    geo.computeBoundingBox()
    const c = new THREE.Vector3(); geo.boundingBox.getCenter(c)
    geo.translate(-c.x, -c.y, -c.z)
    const g2 = toCreasedNormals(geo, Math.PI / 5)   // 倒角平滑、正面与侧面保持硬边
    geo.dispose()
    const m = new THREE.Mesh(g2, material)
    m.name = b.name
    m.position.copy(c).setZ(0)
    m.userData.home = m.position.clone()
    m.castShadow = true; m.receiveShadow = true
    group.add(m)
  }
  group.userData.size = size
  return group
}
