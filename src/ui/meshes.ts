import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Resolved } from '../core/doc.ts';
import { prismTris, type Meshes, type Shape } from '../core/shapes.ts';

const mat = (color: number, metalness = 0, roughness = 0.6, x: Partial<THREE.MeshStandardMaterialParameters> = {}) => new THREE.MeshStandardMaterial({ color, metalness, roughness, ...x });
const LOOKS: Record<string, THREE.MeshStandardMaterial> = {
  alu: mat(0xc3c9cb, 0.25, 0.45), steel: mat(0x8f979b, 0.35, 0.45), silver: mat(0xd0d4d4, 0.3, 0.35), brass: mat(0xb99a4b, 0.3, 0.45), plate: mat(0x2f6358, 0, 0.4), printed: mat(0xd9772f, 0, 0.75), tan: mat(0xb08a5c), black: mat(0x2b2f2e), chip: mat(0x3a3f3d),
  white: mat(0xe8e6df), red: mat(0xc8322b), orange: mat(0xd9622b), pcb: mat(0x12633a, 0, 0.5), pcbBlack: mat(0x191c1b, 0, 0.5), plug: mat(0x868d89), gold: mat(0xd8b04a, 0.5, 0.35),
};
export const lookMaterial = (look: string) => LOOKS[look] ?? LOOKS.alu;

const toZ = (g: THREE.BufferGeometry) => g.rotateX(Math.PI / 2);
const raw = (p: ArrayLike<number>, k = 1) => { const g = new THREE.BufferGeometry(), a = Float32Array.from(p as ArrayLike<number>, (v) => v * k); g.setAttribute('position', new THREE.BufferAttribute(a, 3)); g.computeVertexNormals(); return g; };
export function shapeGeometry(s: Shape, meshes: Meshes): THREE.BufferGeometry {
  let g: THREE.BufferGeometry;
  switch (s.kind) {
    case 'box': g = new THREE.BoxGeometry(...s.size); break;
    case 'sphere': g = new THREE.SphereGeometry(s.r, 28, 18); break;
    case 'capsule': g = toZ(new THREE.CapsuleGeometry(s.r, s.h, 10, 24)); break;
    case 'cyl':
      if (s.ri) { const o = new THREE.Shape().absarc(0, 0, s.r, 0, Math.PI * 2, false); o.holes.push(new THREE.Path().absarc(0, 0, s.ri, 0, Math.PI * 2, true)); g = new THREE.ExtrudeGeometry(o, { depth: s.h, bevelEnabled: false, curveSegments: 40 }).translate(0, 0, -s.h / 2); }
      else g = toZ(new THREE.CylinderGeometry(s.r, s.r, s.h, 36));
      break;
    case 'prism': g = raw(prismTris(s.poly, s.h)); break;
    case 'mesh': g = raw(meshes[s.mesh]?.tris ?? [], s.scale); break;
  }
  if (g.index) g = g.toNonIndexed();
  g.deleteAttribute('uv');
  return g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(...s.pos), new THREE.Quaternion(s.rot[1], s.rot[2], s.rot[3], s.rot[0]), new THREE.Vector3(1, 1, 1)));
}

/** 板面印字，位置照腳位 */
function silk(r: Resolved): THREE.Mesh | null {
  const pads = r.pins.filter((p) => p.hole), pcb = r.shapes.find((s) => !s.solid && s.look.startsWith('pcb') && s.kind === 'box');
  if (!pads.length || !pcb || pcb.kind !== 'box') return null;
  const [L, W] = pcb.size, s = 22000, c = document.createElement('canvas');
  c.width = Math.round(L * s); c.height = Math.round(W * s);
  const x = c.getContext('2d')!;
  x.fillStyle = pcb.look === 'pcbBlack' ? '#191c1b' : '#12633a';
  x.fillRect(0, 0, c.width, c.height);
  x.textBaseline = 'middle';
  const across = pads.every((p) => Math.abs(p.pos[0] - pads[0].pos[0]) < 1e-6);
  for (const p of pads) {
    const big = p.hole! > 0.002, used = p.role !== 'nc';
    x.fillStyle = used ? '#f2f4ee' : '#a9b8ac';
    x.save();
    x.translate((p.pos[0] + L / 2) * s, (W / 2 - p.pos[1]) * s);
    if (!across) x.rotate(Math.PI / 2);
    x.font = `600 ${(big ? 0.002 : used ? 0.00125 : 0.00085) * s}px Arial, sans-serif`;
    const right = !across && p.pos[1] < 0, gap = (big ? 0.002 : 0.00115) * s;
    x.textAlign = right ? 'right' : 'left';
    x.fillText(p.name.replace(/^IO/, '').replace(/^GND.*/, 'GND'), right ? -gap : gap, 0);
    x.restore();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(L, W), new THREE.MeshStandardMaterial({ map: t, roughness: 0.5 }));
  m.position.set(pcb.pos[0], pcb.pos[1], pcb.pos[2] + pcb.size[2] / 2 + 0.00004);
  m.receiveShadow = true;
  return m;
}

export interface PartView { id: string; key: string; /** 本體與會動端，各自的座標都是零件原點 */ fixed: THREE.Group; moving: THREE.Group }
export function partView(r: Resolved, meshes: Meshes, key: string): PartView {
  const v: PartView = { id: r.part.id, key, fixed: new THREE.Group(), moving: new THREE.Group() };
  const bins = new Map<string, Shape[]>();
  for (const s of r.shapes) if (s.visible) { const k = `${s.moving ? 1 : 0}${s.look}`; bins.set(k, [...(bins.get(k) ?? []), s]); }
  for (const [k, list] of bins) {
    const g = mergeGeometries(list.map((s) => shapeGeometry(s, meshes)));
    if (!g) continue;
    const m = new THREE.Mesh(g, lookMaterial(k.slice(1)));
    m.castShadow = m.receiveShadow = true;
    (k[0] === '1' ? v.moving : v.fixed).add(m);
  }
  const holes = r.pins.filter((p) => p.hole);
  if (holes.length) {
    const g = mergeGeometries(holes.map((p) => new THREE.RingGeometry(p.hole! / 2, p.hole! * 0.85, 14).translate(p.pos[0], p.pos[1], p.pos[2] + 0.00008)));
    v.fixed.add(new THREE.Mesh(g, LOOKS.gold));
    const t = silk(r);
    if (t) v.fixed.add(t);
  }
  for (const [g, moving] of [[v.fixed, false], [v.moving, true]] as const) g.traverse((o) => { o.userData.part = r.part.id; o.userData.moving = moving; });
  return v;
}
export function disposeView(v: PartView) {
  for (const g of [v.fixed, v.moving]) { g.removeFromParent(); g.traverse((o) => { if (o instanceof THREE.Mesh) { o.geometry.dispose(); const m = o.userData.own ?? o.material; if (m instanceof THREE.MeshStandardMaterial && m.map) { m.map.dispose(); m.dispose(); } } }); }
}

/** 折線轉成圓角曲線 */
export function rounded(points: readonly (readonly number[])[], r = 0.004) {
  const p = points.map((q) => new THREE.Vector3(q[0], q[1], q[2])).filter((q, i, a) => i === 0 || q.distanceTo(a[i - 1]) > 1e-5);
  const path = new THREE.CurvePath<THREE.Vector3>();
  let from = p[0];
  for (let i = 1; i < p.length - 1; i++) {
    const k = Math.min(r, p[i].distanceTo(p[i - 1]) / 2, p[i].distanceTo(p[i + 1]) / 2);
    const enter = p[i].clone().add(p[i - 1].clone().sub(p[i]).setLength(k)), leave = p[i].clone().add(p[i + 1].clone().sub(p[i]).setLength(k));
    if (from.distanceTo(enter) > 1e-7) path.add(new THREE.LineCurve3(from, enter));
    path.add(new THREE.QuadraticBezierCurve3(enter, p[i], leave));
    from = leave;
  }
  path.add(new THREE.LineCurve3(from, p[p.length - 1] ?? from.clone().addScalar(1e-5)));
  return path;
}
