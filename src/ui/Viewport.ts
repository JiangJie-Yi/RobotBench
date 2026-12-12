import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { wireColor, splitPin } from '../core/circuit.ts';
import { riderOf, type Compiled } from '../core/compile.ts';
import { boundsOf, childrenOf, emptyDoc, frameOf, massOf, partById, placeAll, resolve, resolveAll, sameWire, subtree, TYPES, type Doc, type PartInst, type Placed, type ResolvedMap, type Wire } from '../core/doc.ts';
import { tops, type Chunk, type FacePick } from '../core/edit.ts';
import { magnet, type Box, type Other, type Snap } from '../core/magnet.ts';
import { apply, DEG, inv, mul, qmul, rotate, unit, zTo, type Pose, type Vec3 } from '../core/math.ts';
import type { Route } from '../core/routes.ts';
import { DOWN } from '../core/types.ts';
import { disposeView, partView, rounded, shapeGeometry, type PartView } from './meshes.ts';

export type Mode = 'design' | 'wire' | 'test';
export type Tool = 'move' | 'rotate' | 'joint' | 'mate';
export type Item = { kind: 'new'; type: string } | { kind: 'chunk'; chunk: Chunk } | { kind: 'move'; id: string };
export interface WireView { from: string | null; picked: Wire | null; flags: ReadonlyMap<string, boolean> }
export interface View {
  doc: Doc; R: ResolvedMap; P: Map<string, Placed>; compiled: Compiled; routes: readonly (Route | null)[];
  mode: Mode; tool: Tool; selected: readonly string[]; clash: ReadonlySet<string>; showWires: boolean; wire: WireView; snap: { mm: number; deg: number };
  /** 拖曳時靠近就吸住；mount：吸上去就裝在那顆上 */
  magnet?: { on: boolean; mount: boolean };
}
export interface ViewEvents {
  select(id: string | null, add: boolean): void;
  place(item: Item, parent: PartInst['parent'], world: Pose): void;
  cancel(): void;
  moved(id: string, world: Pose): void;
  /** 多選一起移動或旋轉：delta 是世界座標的變換，套在每個最上層選取零件上 */
  group(ids: string[], delta: Pose): void;
  /** 拖曳放開時吸在 target 上：先整組位移，再裝到 target 離 at 最近的接點 */
  drop(ids: string[], delta: Pose, target: string, at: Vec3): void;
  /** 框選 */
  selectMany(ids: string[], add: boolean): void;
  /** 貼合工具：先點要移動的零件的面，再點目標零件的面 */
  mate(a: FacePick, b: FacePick): void;
  /** 貼合工具點了第一個面 */
  mateFirst(a: FacePick | null): void;
  pose(id: string, q: number, drag: number): void;
  pin(t: string | null): void;
  pickWire(w: Wire | null): void;
  hover(h: { part?: string; pin?: string; wire?: Wire; note?: string } | null, x: number, y: number): void;
}
const V = (v: Vec3 | readonly number[]) => new THREE.Vector3(v[0], v[1], v[2]);
const Q = (q: readonly number[]) => new THREE.Quaternion(q[1], q[2], q[3], q[0]);
const A = (v: THREE.Vector3): Vec3 => [v.x, v.y, v.z];
const poseOf = (o: THREE.Object3D): Pose => ({ pos: A(o.position), rot: [o.quaternion.w, o.quaternion.x, o.quaternion.y, o.quaternion.z] });
const put = (o: THREE.Object3D, p: Pose) => { o.position.set(p.pos[0], p.pos[1], p.pos[2]); o.quaternion.copy(Q(p.rot)); };
const round = (v: number, s: number) => (s > 0 ? Math.round(v / s) * s : v);

interface Placing { item: Item; views: { group: THREE.Group; pose: Pose }[]; mates: Pose[]; mate: number; turn: number; skip: Set<string>; spot: { parent: PartInst['parent']; world: Pose; note: string } | null }

export class Viewport {
  private readonly renderer = new THREE.WebGLRenderer({ antialias: true });
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(35, 1, 0.005, 200);
  private readonly orbit: OrbitControls;
  private readonly gizmo: TransformControls;
  private readonly handle = new THREE.Object3D();
  private readonly sun = new THREE.DirectionalLight(0xffffff, 2.1);
  private readonly robot = new THREE.Group();
  private readonly wires = new THREE.Group();
  private readonly extras = new THREE.Group();
  private readonly ghost = new THREE.Group();
  private readonly ray = new THREE.Raycaster();
  private readonly views = new Map<string, PartView>();
  private readonly glow = new Map<string, THREE.Material>();
  private readonly ghostMat = new THREE.MeshBasicMaterial({ color: 0xd9622b, transparent: true, opacity: 0.45, depthWrite: false });
  private readonly wireMats = new Map<string, THREE.MeshStandardMaterial>();
  private readonly abort = new AbortController();
  private readonly observer: ResizeObserver;
  private grid: THREE.GridHelper | null = null;
  private cell = 0;
  private pads: THREE.InstancedMesh | null = null;
  private padList: { t: string; at: THREE.Vector3 }[] = [];
  private wireMeshes: { wire: Wire; route: Route; mesh: THREE.Mesh; loose: boolean }[] = [];
  private readonly rubber = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), new THREE.LineBasicMaterial({ color: 0xd9622b, depthTest: false }));
  private readonly arrow = new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), new THREE.Vector3(), 1, 0xd9622b);
  private arrowUntil = 0;
  private v: View | null = null;
  private live: Map<string, Pose> | null = null;
  private follow: THREE.Vector3 | null = null;
  private placing: Placing | null = null;
  private dragging = false;
  private gizmoStart: Pose | null = null;
  private press: { x: number; y: number; pin: string | null } | null = null;
  /** Shift + 拖曳空白處的框選 */
  private box: { x: number; y: number; add: boolean; el: HTMLDivElement } | null = null;
  private first: FacePick | null = null;
  /** 直接拖零件本體：按下後移動超過幾個像素才開始 */
  private pending: { x: number; y: number; id: string; point: THREE.Vector3 } | null = null;
  private grab: { ids: string[]; moving: Set<string>; start: THREE.Vector3; box: THREE.Box3; t: THREE.Vector3; tip: HTMLDivElement; others: Other[]; snap: Snap | null } | null = null;
  private readonly snapBox = (() => { const h = new THREE.Box3Helper(new THREE.Box3(), 0x16a34a); (h.material as THREE.LineBasicMaterial).depthTest = false; h.renderOrder = 5; h.visible = false; return h; })();
  /** 拖曳中的位移（世界座標，m） */
  private dragDelta(e: PointerEvent) {
    const g = this.grab!, v = this.v!, snap = v.snap.mm / 1000;
    let t: THREE.Vector3;
    this.cast(e);
    if (e.altKey) {
      // Alt：只上下。用面向鏡頭、通過抓點的直立平面
      const n = this.camera.getWorldDirection(new THREE.Vector3()).setZ(0);
      if (n.lengthSq() < 1e-9) n.set(1, 0, 0);
      const p = this.ray.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(n.normalize(), g.start), new THREE.Vector3());
      t = new THREE.Vector3(0, 0, p ? p.z - g.start.z : g.t.z);
      if (snap > 0) t.z = Math.round(t.z / snap) * snap;
      return this.attract(e, t);
    }
    const p = this.ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), -g.start.z), new THREE.Vector3());
    t = p ? p.sub(g.start).setZ(0) : g.t.clone();
    if (e.shiftKey) { if (Math.abs(t.x) >= Math.abs(t.y)) t.y = 0; else t.x = 0; }
    if (snap > 0) { t.x = Math.round(t.x / snap) * snap; t.y = Math.round(t.y / snap) * snap; }
    // 游標底下是別的零件朝上的面：坐到那個面上；原本在地上的不會被拖進地下
    const h = this.hit(e, g.moving);
    if (h && h.normal.z > 0.9) t.z = h.point.z - g.box.min.z;
    else if (g.box.min.z > -1e-6 && g.box.min.z + t.z < 0) t.z = -g.box.min.z;
    return this.attract(e, t);
  }
  /** 磁吸：靠近別顆就貼上並對齊；Ctrl 暫時不吸，拉遠超過門檻就脫開 */
  private attract(e: PointerEvent, t: THREE.Vector3) {
    const g = this.grab!, v = this.v!, mb: Box = { min: g.box.min.toArray() as unknown as Vec3, max: g.box.max.toArray() as unknown as Vec3 };
    if (v.magnet?.on === false || e.ctrlKey || e.metaKey) { g.snap = null; return t; }
    // 門檻：畫面上約 14 像素，夾在 4～15 mm
    const thr = Math.min(0.015, Math.max(0.004, 14 * this.pixel(g.start)));
    const s = magnet(mb, [t.x, t.y, t.z], g.others, thr);
    g.snap = s.target || s.overlap ? s : null;
    return new THREE.Vector3(s.t[0], s.t[1], s.t[2]);
  }
  /** 拖曳中最近的別的零件與距離（外框之間） */
  private nearest(box: THREE.Box3, skip: ReadonlySet<string>) {
    let best: { id: string; d: number } | null = null;
    const b = new THREE.Box3();
    for (const [id, o] of this.views) {
      if (skip.has(id) || !o.fixed.visible) continue;
      b.makeEmpty().expandByObject(o.fixed).expandByObject(o.moving);
      if (b.isEmpty()) continue;
      const d = Math.hypot(Math.max(0, b.min.x - box.max.x, box.min.x - b.max.x), Math.max(0, b.min.y - box.max.y, box.min.y - b.max.y), Math.max(0, b.min.z - box.max.z, box.min.z - b.max.z));
      if (!best || d < best.d) best = { id, d };
    }
    return best;
  }
  private showDrag(e: PointerEvent) {
    const g = this.grab!, v = this.v!, t = g.t, mm = (x: number) => `${x >= 0 ? '+' : '−'}${Math.abs(x * 1000).toFixed(1)}`;
    const d: Pose = { pos: [t.x, t.y, t.z], rot: [1, 0, 0, 0] };
    for (const x of g.moving) { const o = this.views.get(x), p = v.P.get(x); if (o && p) { put(o.fixed, mul(d, p.body)); put(o.moving, mul(d, p.out)); } }
    const n = this.nearest(g.box.clone().translate(t), g.moving), b = this.host.getBoundingClientRect();
    const name = n ? (partById(v.doc, n.id)?.name ?? n.id).replace(/[<>&]/g, '') : '';
    const s = g.snap, who = (id: string) => (partById(v.doc, id)?.name ?? id).replace(/[<>&]/g, ''), side = s?.face ? (s.face.axis === 2 ? (s.face.side > 0 ? '上面' : '下面') : s.face.axis === 0 ? (s.face.side > 0 ? '前面' : '後面') : s.face.side > 0 ? '左邊' : '右邊') : '';
    const al = s?.align.filter(Boolean).length ? `，${[...new Set(s.align.filter(Boolean))].map((a) => (a === 'center' ? '中心' : '邊')).join('、')}對齊` : '';
    const snapLine = s?.target ? `<br><span class="${s.overlap ? 'bad' : 'ok'}">吸在「${who(s.target)}」${side}${al}${s.overlap ? `，但會和「${who(s.overlap)}」重疊` : v.magnet?.mount !== false ? '，放開就裝在它上面' : ''}</span>` : s?.overlap ? `<br><span class="bad">會和「${who(s.overlap)}」重疊</span>` : '';
    this.snapBox.visible = !!s; if (s) { const o = g.others.find((x) => x.id === (s.overlap ?? s.target)); if (o) { this.snapBox.box.min.fromArray(o.box.min as unknown as number[]); this.snapBox.box.max.fromArray(o.box.max as unknown as number[]); (this.snapBox.material as THREE.LineBasicMaterial).color.set(s.overlap ? 0xd01c1c : 0x16a34a); } }
    g.tip.innerHTML = `前後 <b>${mm(t.x)}</b>　左右 <b>${mm(t.y)}</b>　上下 <b>${mm(t.z)}</b> mm${n ? `<br>離「${name}」${n.d < 0.0005 ? '貼著' : `${(n.d * 1000).toFixed(1)} mm`}` : ''}${snapLine}<br><small>Shift 只沿一個方向・Alt 改上下・Ctrl 暫時不吸・Esc 取消</small>`;
    g.tip.style.left = `${e.clientX - b.left + 16}px`; g.tip.style.top = `${e.clientY - b.top + 16}px`;
  }
  private endDrag(cancel: boolean) {
    const g = this.grab;
    if (!g) return;
    this.grab = null; g.tip.remove(); this.orbit.enabled = true; this.snapBox.visible = false;
    if (cancel || g.t.lengthSq() < 1e-14) { if (this.v) this.set(this.v); return; }
    const d: Pose = { pos: [g.t.x, g.t.y, g.t.z], rot: [1, 0, 0, 0] }, s = g.snap;
    if (s?.target && this.v!.magnet?.mount !== false) { const b = g.box.clone().translate(g.t), c = b.getCenter(new THREE.Vector3()); if (s.face) c.setComponent(s.face.axis, s.face.side > 0 ? b.min.getComponent(s.face.axis) : b.max.getComponent(s.face.axis)); this.on.drop(g.ids, d, s.target, c.toArray() as unknown as Vec3); return; }
    if (g.ids.length > 1) this.on.group(g.ids, d); else this.on.moved(g.ids[0], mul(d, this.v!.P.get(g.ids[0])!.body));
  }
  /** 結構樹的隱藏與隔離 */
  private hidden: ReadonlySet<string> = new Set();
  private isolated: ReadonlySet<string> | null = null;
  setHidden(hidden: ReadonlySet<string>, isolated: readonly string[] | null) { this.hidden = hidden; this.isolated = isolated ? new Set(isolated) : null; this.applyShown(); }
  private applyShown() {
    const skip = this.placing?.skip;
    for (const [id, o] of this.views) o.fixed.visible = o.moving.visible = !skip?.has(id) && !this.hidden.has(id) && (!this.isolated || this.isolated.has(id));
    // 只看幾顆時，線會懸在空中，先收起來
    this.wires.visible = !this.isolated;
  }
  /** 右下角的方向標：前（x）、左（y）、上（z），跟著鏡頭轉 */
  /** 移動把手旁的軸名 */
  private readonly tags: { axis: 'X' | 'Y' | 'Z'; el: HTMLDivElement }[] = [];
  private placeTags() {
    const g = this.gizmo, on = !!g.object && g.mode === 'translate' && !this.grab;
    if (!on) { for (const t of this.tags) t.el.hidden = true; return; }
    const at = this.handle.getWorldPosition(new THREE.Vector3()), f = at.distanceTo(this.camera.position) * Math.min(1.9 * Math.tan((this.camera.fov * DEG) / 2) / this.camera.zoom, 7) * g.size / 4;
    const w = this.host.clientWidth, h = this.host.clientHeight;
    for (const t of this.tags) {
      const p = at.clone().add(new THREE.Vector3(t.axis === 'X' ? 1 : 0, t.axis === 'Y' ? 1 : 0, t.axis === 'Z' ? 1 : 0).multiplyScalar(f * 0.78)).project(this.camera);
      t.el.hidden = p.z > 1;
      t.el.style.left = `${((p.x + 1) / 2) * w}px`; t.el.style.top = `${((1 - p.y) / 2) * h}px`;
      t.el.dataset.on = g.axis?.includes(t.axis) ? '1' : '';
    }
  }
  private readonly compass = (() => {
    const scene = new THREE.Scene(), cam = new THREE.OrthographicCamera(-1.7, 1.7, 1.7, -1.7, 0.1, 10);
    const label = (text: string, color: string, at: THREE.Vector3) => {
      const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d')!;
      g.fillStyle = color; g.beginPath(); g.arc(32, 32, 28, 0, Math.PI * 2); g.fill(); g.fillStyle = '#fff'; g.font = 'bold 34px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, 32, 34);
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false })); s.position.copy(at); s.scale.setScalar(0.8); return s;
    };
    for (const [dir, color, text] of [[[1, 0, 0], '#d9483b', '前'], [[0, 1, 0], '#2f9e44', '左'], [[0, 0, 1], '#2563eb', '上']] as const) {
      const v = new THREE.Vector3(...dir);
      scene.add(new THREE.ArrowHelper(v, new THREE.Vector3(), 0.9, new THREE.Color(color).getHex(), 0.25, 0.14), label(text, color, v.clone().multiplyScalar(1.2)));
    }
    return { scene, cam };
  })();
  private readonly mark = new THREE.Mesh(new THREE.ConeGeometry(0.004, 0.012, 16).translate(0, 0.006, 0), new THREE.MeshBasicMaterial({ color: 0x2563eb, depthTest: false }));
  /** 換工具或換文件時清掉第一個面 */
  clearMate() { this.first = null; this.mark.visible = false; }
  private moveSet(): string[] { const v = this.v; return v ? tops(v.doc, v.selected.filter((id) => v.P.has(id) && this.views.has(id))) : []; }
  private turning: { id: string; q: number; at: THREE.Vector3 | null; x: number; n: number } | null = null;
  private drags = 0;
  private last: PointerEvent | null = null;
  private radius = 0.3;
  private wireKey = '';
  private fitted = '';

  constructor(private readonly host: HTMLElement, private readonly on: ViewEvents) {
    const el = this.renderer.domElement;
    this.renderer.setPixelRatio(Math.min(2, devicePixelRatio));
    this.renderer.shadowMap.enabled = true;
    el.style.touchAction = 'none';
    host.append(el);
    this.scene.background = new THREE.Color(0xdfe4df);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(0.5, -0.7, 0.45);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const floor = this.floor;
    floor.receiveShadow = true;
    this.mark.visible = false; this.mark.renderOrder = 4;
    this.rubber.frustumCulled = false; this.rubber.renderOrder = 3; this.rubber.visible = this.arrow.visible = false;
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x9aa59c, 1.7), this.sun, this.sun.target, floor, this.robot, this.wires, this.extras, this.ghost, this.rubber, this.arrow, this.handle, this.mark);

    // 先註冊自己的事件：放零件、轉關節、接線時要擋住鏡頭
    const opt = { signal: this.abort.signal, capture: true };
    el.addEventListener('pointerdown', (e) => this.down(e), opt);
    el.addEventListener('pointermove', (e) => this.move(e), opt);
    el.addEventListener('pointerup', (e) => this.up(e), opt);
    el.addEventListener('pointerleave', () => this.on.hover(null, 0, 0), opt);
    addEventListener('keydown', (e) => this.key(e), { signal: this.abort.signal });

    this.gizmo = new TransformControls(this.camera, el);
    this.gizmo.setSize(1.15);
    this.scene.add(this.snapBox);
    for (const [axis, text, color] of [['X', '前後', '#d9483b'], ['Y', '左右', '#2f9e44'], ['Z', '上下', '#2563eb']] as const) {
      const t = document.createElement('div'); t.className = 'axistag'; t.textContent = text; t.style.setProperty('--c', color); t.hidden = true; host.appendChild(t); this.tags.push({ axis, el: t });
    }
    this.scene.add(this.gizmo.getHelper());
    this.orbit = new OrbitControls(this.camera, el);
    this.orbit.maxPolarAngle = Math.PI * 0.95;
    this.orbit.minDistance = 0.03; this.orbit.maxDistance = 60;
    this.gizmo.addEventListener('dragging-changed', (e) => {
      const on = e.value as boolean;
      this.orbit.enabled = !on; this.dragging = on;
      const ids = this.moveSet(), id = ids[0];
      if (!id) return;
      if (on) this.gizmoStart = poseOf(this.handle);
      else if (this.gizmoStart) { const p = poseOf(this.handle), s = this.gizmoStart; this.gizmoStart = null; if (Math.hypot(p.pos[0] - s.pos[0], p.pos[1] - s.pos[1], p.pos[2] - s.pos[2]) > 1e-7 || Math.abs(Math.abs(p.rot.reduce((a, x, i) => a + x * s.rot[i], 0)) - 1) > 1e-9) { if (ids.length > 1) this.on.group(ids, mul(p, inv(s))); else this.on.moved(id, p); } }
    });
    this.gizmo.addEventListener('objectChange', () => this.preview());
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(host);
    this.renderer.setAnimationLoop(() => this.frame());
  }

  // ── 更新
  set(v: View) {
    const before = this.v;
    this.v = v;
    const alive = new Set<string>();
    for (const [id, r] of v.R) {
      alive.add(id);
      const key = JSON.stringify([r.part.type, r.d, r.part.material, r.part.poly, r.part.mesh, r.part.over?.radius?.value, r.part.features]), old = this.views.get(id);
      if (old?.key === key) continue;
      if (old) disposeView(old);
      const n = partView(r, v.doc.meshes, key);
      this.views.set(id, n);
      this.robot.add(n.fixed, n.moving);
    }
    for (const [id, o] of this.views) if (!alive.has(id)) { disposeView(o); this.views.delete(id); }
    this.applyShown();
    const was = this.live;
    if (v.mode !== 'test') { this.live = null; this.follow = null; }
    this.arrange();
    this.paint();
    if (!before || before.doc.parts !== v.doc.parts) this.rescale();
    const wk = v.showWires ? 'on' : 'off';
    if (!before || before.routes !== v.routes || before.compiled !== v.compiled || this.wireKey !== wk) { this.wireKey = wk; this.buildWires(); } else if (was && !this.live) this.bendWires();
    this.buildPads();
    this.buildExtras();
    const set = v.mode === 'design' && !this.placing && !this.grab && (v.tool === 'move' || v.tool === 'rotate') ? this.moveSet() : [];
    if (set.length) {
      // 多選時把手放在中心、不帶旋轉
      if (!this.dragging) put(this.handle, set.length === 1 ? v.P.get(set[0])!.body : { pos: [0, 1, 2].map((i) => set.reduce((a, id) => a + v.P.get(id)!.body.pos[i], 0) / set.length) as unknown as Vec3, rot: [1, 0, 0, 0] });
      this.gizmo.setMode(v.tool === 'rotate' ? 'rotate' : 'translate'); this.gizmo.setSpace(v.tool === 'rotate' ? 'local' : 'world');
      this.gizmo.setTranslationSnap(v.snap.mm > 0 ? v.snap.mm / 1000 : null); this.gizmo.setRotationSnap(v.snap.deg > 0 ? v.snap.deg * DEG : null);
      this.gizmo.attach(this.handle);
    } else this.gizmo.detach();
  }
  /** 第一次顯示某份文件時把鏡頭對好 */
  fitOnce(key: string) { if (this.fitted !== key && this.v) { this.fitted = key; this.look('fit'); } }

  private bodyPose(name: string): Pose {
    if (this.live) return this.live.get(name) ?? { pos: [0, 0, 0], rot: [1, 0, 0, 0] };
    const id = name.slice(2), p = this.v!.P.get(id)!;
    return name[0] === 'o' ? p.out : p.body;
  }
  private arrange() {
    const v = this.v!;
    for (const [id, o] of this.views) {
      const w = v.compiled.where.get(id);
      if (this.live && w) { const b = mul(this.bodyPose(w.body), w.pose); put(o.fixed, b); put(o.moving, w.out ? this.bodyPose(w.out) : b); } else { const p = v.P.get(id); if (p) { put(o.fixed, p.body); put(o.moving, p.out); } }
    }
  }
  private paint() {
    const v = this.v!, sel = new Set(v.mode === 'design' || v.mode === 'wire' ? v.selected.flatMap((id) => (partById(v.doc, id) ? [id] : [])) : []), kids = new Set(v.mode === 'design' ? [...sel].flatMap((id) => subtree(v.doc, id)) : []);
    for (const [id, o] of this.views) {
      const tint = v.mode === 'design' && v.clash.has(id) ? 'clash' : sel.has(id) ? 'sel' : kids.has(id) ? 'kid' : null;
      for (const g of [o.fixed, o.moving]) g.traverse((m) => {
        if (!(m instanceof THREE.Mesh) || !(m.material instanceof THREE.MeshStandardMaterial)) return;
        const own = (m.userData.own ??= m.material) as THREE.MeshStandardMaterial;
        if (!tint || own.map) { m.material = own; return; }
        const k = `${tint}${own.uuid}`;
        if (!this.glow.has(k)) { const c = own.clone(); c.emissive.set(tint === 'clash' ? 0xb00000 : 0xd9622b); c.emissiveIntensity = tint === 'kid' ? 0.18 : 0.5; this.glow.set(k, c); }
        m.material = this.glow.get(k)!;
      });
    }
  }
  private rescale() {
    const v = this.v!;
    let r = 0.25;
    if (v.doc.parts.length) { const b = boundsOf(v.doc, v.R, v.P, v.doc.parts.map((p) => p.id)); r = Math.max(0.12, Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) / 2); }
    this.radius = r;
    const s = Math.min(8, r * 1.6);
    Object.assign(this.sun.shadow.camera, { left: -s, right: s, top: s, bottom: -s, near: 0.01, far: s * 8 });
    this.sun.shadow.camera.updateProjectionMatrix();
    this.sun.shadow.normalBias = s * 0.004;
    this.sun.position.copy(this.sun.target.position).add(new THREE.Vector3(0.5, -0.45, 1.3).multiplyScalar(s * 2));
    const cell = r < 1 ? 0.1 : 1;
    if (cell !== this.cell) {
      this.cell = cell;
      if (this.grid) { this.grid.geometry.dispose(); this.grid.removeFromParent(); }
      this.grid = this.dark ? new THREE.GridHelper(cell * 100, 100, 0x6f8078, 0x3a4641) : new THREE.GridHelper(cell * 100, 100, 0x6f8078, 0xbcc6be);
      this.grid.rotation.x = Math.PI / 2; this.grid.position.z = cell * 0.004;
      this.scene.add(this.grid);
    }
  }
  get gridSize() { return this.cell; }

  /** 判讀卡的「移過去看」：鏡頭對準這一點，標一顆紅點幾秒 */
  private readonly spot = (() => { const m = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), new THREE.MeshBasicMaterial({ color: 0xd01c1c, depthTest: false, transparent: true, opacity: 0.85 })); m.renderOrder = 6; m.visible = false; return m; })();
  private spotUntil = 0;
  lookAt(p: Vec3) {
    const c = V(p), back = this.camera.position.clone().sub(this.orbit.target), d = Math.min(back.length(), 0.35);
    this.orbit.target.copy(c); this.camera.position.copy(c).add(back.setLength(Math.max(0.08, d))); this.orbit.update();
    if (!this.spot.parent) this.scene.add(this.spot);
    this.spot.position.copy(c); this.spotUntil = performance.now() + 4000;
  }
  look(dir: 'fit' | 'front' | 'side' | 'top' | 'part', id?: string) {
    const v = this.v;
    if (!v) return;
    const ids = dir === 'part' && id ? [id] : v.doc.parts.filter((p) => !p.fixed || v.doc.parts.length === 1 || childrenOf(v.doc, p.id).length).map((p) => p.id);
    let c: Vec3 = [0, 0, 0.03], r = 0.13;
    if (ids.length) { const b = boundsOf(v.doc, v.R, v.P, ids); c = [0, 1, 2].map((i) => (b.min[i] + b.max[i]) / 2) as unknown as Vec3; r = Math.max(0.02, Math.hypot(...b.max.map((x, i) => x - b.min[i])) / 2); }
    const d = (r / Math.sin((this.camera.fov * DEG) / 2)) * (this.camera.aspect < 1 ? 1.1 / this.camera.aspect : 1.1);
    const way = dir === 'front' ? V([1, 0, 0.0001]) : dir === 'side' ? V([0, -1, 0.0001]) : dir === 'top' ? V([-0.0001, 0, 1]) : dir === 'part' ? this.camera.position.clone().sub(this.orbit.target) : V([0.55, -0.72, 0.42]);
    this.orbit.target.copy(V(c));
    this.camera.position.copy(V(c)).add(way.setLength(d));
    this.orbit.update();
  }

  // ── 模擬畫面
  setLive(names: readonly string[], data: Float32Array, main: string | null) {
    if (this.v?.mode !== 'test') return;
    this.live = new Map(names.map((n, i) => [n, { pos: [data[i * 7], data[i * 7 + 1], data[i * 7 + 2]], rot: [data[i * 7 + 3], data[i * 7 + 4], data[i * 7 + 5], data[i * 7 + 6]] }]));
    this.arrange();
    this.bendWires();
    if (!main) return;
    const p = V(this.live.get(main)!.pos);
    if (this.follow) { const d = p.clone().sub(this.follow); d.z = 0; for (const o of [this.orbit.target, this.camera.position, this.sun.position, this.sun.target.position]) o.add(d); }
    this.follow = p;
    if (this.grid) { const c = this.cell * 10; this.grid.position.x = Math.round(p.x / c) * c; this.grid.position.y = Math.round(p.y / c) * c; }
  }
  resetLive() {
    if (this.follow && this.v) { const c = boundsOf(this.v.doc, this.v.R, this.v.P, this.v.doc.parts.map((p) => p.id)), t = new THREE.Vector3((c.min[0] + c.max[0]) / 2, (c.min[1] + c.max[1]) / 2, 0), d = t.sub(this.orbit.target); d.z = 0; for (const o of [this.orbit.target, this.camera.position, this.sun.position, this.sun.target.position]) o.add(d); this.grid?.position.setX(0).setY(0); }
    this.live = null; this.follow = null;
    if (this.v) { this.arrange(); this.bendWires(); }
  }
  /** 推一下的箭頭：尖端在受力點（那顆零件或整台的中心），長度跟力成比例（力 ÷ 整台重量），推的那一下才出現 */
  showPush(dir: number, part: string | null, ratio: number) {
    const box = new THREE.Box3();
    if (part) { const o = this.views.get(part); if (o) box.expandByObject(o.fixed); }
    else for (const o of this.views.values()) if (o.fixed.visible) box.expandByObject(o.fixed).expandByObject(o.moving);
    if (box.isEmpty()) return;
    const at = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3()).length();
    const d = dir === 1000 ? new THREE.Vector3(0, 0, 1) : dir === -1000 ? new THREE.Vector3(0, 0, -1) : new THREE.Vector3(Math.cos(dir * DEG), Math.sin(dir * DEG), 0);
    const len = Math.max(0.01, Math.min(this.radius * 1.5, this.radius * 0.6 * Math.sqrt(ratio))), from = at.clone().addScaledVector(d, -(len + size * 0.05));
    this.arrow.position.copy(from); this.arrow.setDirection(d); this.arrow.setLength(len, len * 0.3, len * 0.18);
    this.arrowUntil = performance.now() + 500;
  }

  // ── 線
  private wireMat(c: string) { if (!this.wireMats.has(c)) this.wireMats.set(c, new THREE.MeshStandardMaterial({ color: c, roughness: 0.55 })); return this.wireMats.get(c)!; }
  private thick(w: Wire) {
    const power = w.some((t) => { const [d, n] = splitPin(t), r = this.v!.R.get(d), k = r?.type.device; return k === 'battery' || n.startsWith('OUT') || n === 'M1' || n === 'M2' || n === 'V+' || n === 'SV'; });
    return (power ? 0.0009 : 0.0006) * Math.max(1, Math.min(5, this.radius / 0.5));
  }
  private buildWires() {
    for (const w of this.wireMeshes) w.mesh.geometry.dispose();
    this.wires.clear(); this.wireMeshes = [];
    const v = this.v!;
    if (!v.showWires) return;
    v.doc.wires.forEach((wire, i) => {
      const route = v.routes[i];
      if (!route) return;
      const loose = !route.points, g = loose ? new THREE.BufferGeometry() : new THREE.TubeGeometry(rounded(route.points!, Math.max(0.004, this.radius * 0.008)), Math.max(24, Math.min(160, route.points!.length * 10)), this.thick(wire), 6);
      const mesh = new THREE.Mesh(g, this.wireMat(wireColor(v.R, wire)));
      mesh.castShadow = true; mesh.frustumCulled = !loose;
      mesh.userData.wire = wire;
      this.wires.add(mesh);
      this.wireMeshes.push({ wire, route, mesh, loose });
    });
    this.bendWires();
    this.paintWires();
  }
  private bendWires() {
    for (const w of this.wireMeshes) {
      if (!w.loose) { put(w.mesh, this.bodyPose(w.route.a.body)); continue; }
      const A0 = this.bodyPose(w.route.a.body), B0 = this.bodyPose(w.route.b.body), a = V(apply(A0, w.route.a.p)), b = V(apply(B0, w.route.b.p)), k = Math.min(0.5, Math.max(0.012, a.distanceTo(b) * 0.35));
      const c = new THREE.CubicBezierCurve3(a, a.clone().addScaledVector(V(rotate(A0.rot, w.route.a.dir)), k), b.clone().addScaledVector(V(rotate(B0.rot, w.route.b.dir)), k), b);
      w.mesh.geometry.dispose();
      w.mesh.geometry = new THREE.TubeGeometry(c, 18, this.thick(w.wire), 5);
    }
  }
  private paintWires() {
    const v = this.v!, p = v.wire.picked;
    for (const w of this.wireMeshes) w.mesh.material = p && sameWire(p, w.wire) ? this.ghostSolid : this.wireMat(wireColor(v.R, w.wire));
  }
  private readonly ghostSolid = new THREE.MeshBasicMaterial({ color: 0xff6a1f });
  // ── 主題：背景、地板、格線跟著淺色／深色；零件本身的顏色是真實材料色，不跟主題變
  private readonly floor = new THREE.Mesh(new THREE.PlaneGeometry(1000, 1000), new THREE.MeshStandardMaterial({ color: 0xdfe4df, roughness: 1 }));
  private dark = false;
  setTheme(dark: boolean) {
    if (dark === this.dark) return;
    this.dark = dark;
    const bg = dark ? 0x1a201d : 0xdfe4df;
    (this.scene.background as THREE.Color).set(bg); (this.floor.material as THREE.MeshStandardMaterial).color.set(dark ? 0x232b27 : 0xdfe4df);
    if (this.grid) { const old = this.grid, cell = this.cell; old.geometry.dispose(); old.removeFromParent(); this.grid = new THREE.GridHelper(cell * 100, 100, 0x6f8078, dark ? 0x3a4641 : 0xbcc6be); this.grid.rotation.x = Math.PI / 2; this.grid.position.z = cell * 0.004; this.scene.add(this.grid); }
  }

  private buildPads() {
    const v = this.v!;
    this.paintWires();
    const list = v.mode === 'wire' ? [...v.R].flatMap(([id, r]) => r.pins.filter((p) => p.role !== 'nc').map((p) => ({ t: `${id}.${p.name}`, at: V(apply(v.P.get(id)!.body, p.pos)) }))) : [];
    if (this.pads && this.pads.count !== list.length) { this.pads.removeFromParent(); this.pads.geometry.dispose(); this.pads.dispose(); this.pads = null; }
    this.padList = list;
    if (!list.length) return;
    if (!this.pads) { this.pads = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 12, 8), new THREE.MeshBasicMaterial(), list.length); this.pads.frustumCulled = false; this.scene.add(this.pads); }
    const wired = new Set(v.doc.wires.flat()), c = new THREE.Color();
    list.forEach((p, i) => { const f = v.wire.flags.get(p.t); this.pads!.setColorAt(i, c.set(v.wire.from === p.t ? 0xd9622b : f === true ? 0xd01c1c : f === false ? 0xd7a400 : wired.has(p.t) ? 0x2f9e62 : 0xf6f8f5)); });
    this.pads.instanceColor!.needsUpdate = true;
  }
  private sizePads() {
    if (!this.pads || !this.padList.length) return;
    const m = new THREE.Matrix4(), k = (2 * Math.tan((this.camera.fov * DEG) / 2)) / Math.max(1, this.host.clientHeight);
    this.padList.forEach((p, i) => { const r = Math.max(0.0007, this.camera.position.distanceTo(p.at) * k * 3.2); this.pads!.setMatrixAt(i, m.makeScale(r, r, r).setPosition(p.at)); });
    this.pads.instanceMatrix.needsUpdate = true;
  }

  /** 關節軸、重心 */
  private buildExtras() {
    this.extras.traverse((o) => { if (o instanceof THREE.Line || o instanceof THREE.Mesh) o.geometry.dispose(); });
    this.extras.clear();
    const v = this.v!;
    if (v.mode !== 'design') return;
    const line = (a: Vec3, b: Vec3, color: number) => { const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints([V(a), V(b)]), new THREE.LineBasicMaterial({ color, depthTest: false })); l.renderOrder = 2; this.extras.add(l); };
    const joints = v.tool === 'joint' ? v.doc.parts.map((p) => p.id) : v.selected;
    for (const id of joints) {
      const r = v.R.get(id), p = v.P.get(id);
      if (!r?.joint || !p || r.joint.type === 'ball') continue;
      const l = Math.max(0.03, this.radius * 0.25), o = apply(p.body, r.joint.pos), a = rotate(p.body.rot, r.joint.axis);
      line([o[0] - a[0] * l, o[1] - a[1] * l, o[2] - a[2] * l], [o[0] + a[0] * l, o[1] + a[1] * l, o[2] + a[2] * l], r.joint.type === 'slide' ? 0x1d6fd0 : 0xd9622b);
    }
    for (const l of v.doc.links) if (l.kind === 'pin' || l.kind === 'spring') { const f = (x: typeof l.a) => { const r = v.R.get(x.part)!, p = v.P.get(x.part)!, fr = frameOf(r, x.frame); return apply(fr.moving ? p.out : p.body, fr.pos); }; line(f(l.a), f(l.b), l.kind === 'spring' ? 0x2f9e62 : 0xd01c1c); }
    if (!v.selected.length && v.doc.parts.length) {
      for (const root of v.doc.parts.filter((p) => !p.parent && !p.fixed)) {
        const m = massOf(v.doc, v.R, v.P, subtree(v.doc, root.id)), s = new THREE.Mesh(new THREE.SphereGeometry(Math.max(0.002, this.radius * 0.02), 16, 12), new THREE.MeshBasicMaterial({ color: 0xd9622b, depthTest: false, transparent: true, opacity: 0.85 }));
        s.position.copy(V(m.com)); s.renderOrder = 2;
        this.extras.add(s);
        line(m.com, [m.com[0], m.com[1], 0], 0xd9622b);
      }
    }
  }

  // ── 放零件
  start(item: Item) {
    this.stop();
    const v = this.v!, views: Placing['views'] = [];
    let first: PartInst, skip = new Set<string>(), R = v.R;
    const addGhost = (doc: Doc, rs: ResolvedMap, P: Map<string, Placed>, base: Pose, ids: readonly string[]) => {
      for (const id of ids) { const r = rs.get(id)!, p = P.get(id)!; for (const moving of [false, true]) { const g = new THREE.Group(); for (const s of r.shapes) if (s.visible && s.moving === moving) g.add(new THREE.Mesh(shapeGeometry(s, doc.meshes), this.ghostMat)); if (g.children.length) { this.ghost.add(g); views.push({ group: g, pose: mul(inv(base), moving ? p.out : p.body) }); } } }
    };
    if (item.kind === 'move') {
      first = partById(v.doc, item.id)!;
      const ids = subtree(v.doc, item.id);
      skip = new Set(ids);
      addGhost(v.doc, v.R, v.P, v.P.get(item.id)!.body, ids);
    } else {
      const parts: PartInst[] = item.kind === 'new' ? [{ id: 'new', type: item.type, name: TYPES[item.type].name, parent: null, pos: [0, 0, 0], rot: [1, 0, 0, 0] }] : item.chunk.parts;
      const doc = { ...emptyDoc(), parts, meshes: item.kind === 'chunk' ? item.chunk.meshes : {}, pose: item.kind === 'chunk' ? item.chunk.pose : {} };
      R = resolveAll(doc);
      first = parts[0];
      const P = placeAll(doc, R);
      addGhost(doc, R, P, P.get(first.id)!.body, parts.map((p) => p.id));
    }
    const r = R.get(first.id) ?? resolve(first, v.doc.meshes);
    const mates = [r.mate, ...Object.values(r.frames).filter((f) => !f.moving).map((f) => ({ pos: f.pos, rot: qmul(f.rot, DOWN) }))].filter((m, i, a) => a.findIndex((o) => Math.hypot(o.pos[0] - m.pos[0], o.pos[1] - m.pos[1], o.pos[2] - m.pos[2]) < 1e-6 && rotate(o.rot, [0, 0, 1]).every((x, k) => Math.abs(x - rotate(m.rot, [0, 0, 1])[k]) < 1e-6)) === i);
    this.placing = { item, views, mates, mate: 0, turn: 0, skip, spot: null };
    for (const id of skip) { const o = this.views.get(id); if (o) o.fixed.visible = o.moving.visible = false; }
    this.ghost.visible = false;
    this.gizmo.detach();
    if (this.last) this.aim(this.last);
  }
  stop() {
    if (!this.placing) return;
    for (const x of this.placing.views) for (const m of x.group.children) (m as THREE.Mesh).geometry.dispose();
    this.ghost.clear();
    this.placing = null;
    this.applyShown();
    if (this.v) this.set(this.v);
  }
  get active() { return this.placing !== null; }
  /** 給觸控或不想用鍵盤的人：換面、轉 90 度 */
  flip() { if (this.placing) { this.placing.mate = (this.placing.mate + 1) % this.placing.mates.length; if (this.last) this.aim(this.last); } }
  spin(deg = 90) { if (this.placing) { this.placing.turn += deg * DEG; if (this.last) this.aim(this.last); } }

  /** 外框中心落在螢幕矩形裡的零件 */
  private inside(x0: number, y0: number, x1: number, y1: number): string[] {
    const b = this.renderer.domElement.getBoundingClientRect(), lo = [Math.min(x0, x1), Math.min(y0, y1)], hi = [Math.max(x0, x1), Math.max(y0, y1)], box = new THREE.Box3(), c = new THREE.Vector3(), out: string[] = [];
    for (const [id, o] of this.views) {
      box.makeEmpty().expandByObject(o.fixed).expandByObject(o.moving);
      if (box.isEmpty()) continue;
      box.getCenter(c).project(this.camera);
      const sx = b.left + ((c.x + 1) / 2) * b.width, sy = b.top + ((1 - c.y) / 2) * b.height;
      if (c.z < 1 && sx >= lo[0] && sx <= hi[0] && sy >= lo[1] && sy <= hi[1]) out.push(id);
    }
    return out;
  }
  private cast(e: PointerEvent) { const b = this.renderer.domElement.getBoundingClientRect(); this.ray.setFromCamera(new THREE.Vector2(((e.clientX - b.left) / b.width) * 2 - 1, -((e.clientY - b.top) / b.height) * 2 + 1), this.camera); }
  private hit(e: PointerEvent, skip?: ReadonlySet<string>) {
    this.cast(e);
    for (const h of this.ray.intersectObject(this.robot, true)) { const id = h.object.userData.part as string; if (!id || skip?.has(id) || !h.face || !h.object.parent?.visible) continue; return { id, moving: h.object.userData.moving as boolean, point: h.point, distance: h.distance, normal: h.face.normal.clone().transformDirection(h.object.matrixWorld) }; }
    return null;
  }
  private pixel(at: THREE.Vector3) { return (this.camera.position.distanceTo(at) * 2 * Math.tan((this.camera.fov * DEG) / 2)) / Math.max(1, this.host.clientHeight); }

  private aim(e: PointerEvent) {
    const s = this.placing!, v = this.v!, h = this.hit(e, s.skip), grid = v.snap.mm / 1000;
    let parent: PartInst['parent'] = null, target: Pose | null = null, note = '';
    if (h) {
      const r = v.R.get(h.id)!, p = v.P.get(h.id)!, moving = h.moving && !!r.joint, n = A(h.normal), hp = A(h.point), px = this.pixel(h.point);
      const list = Object.entries(r.frames).filter(([, f]) => !!f.moving === moving).map(([k, f]) => ({ k, f, w: mul(moving ? p.out : p.body, f) }));
      const shaft = list.find((x) => x.f.shaft);
      const flat = list.map((x) => ({ ...x, l: apply(inv(x.w), hp), z: rotate(x.w.rot, [0, 0, 1]) })).filter((x) => x.z[0] * n[0] + x.z[1] * n[1] + x.z[2] * n[2] > 0.98 && Math.abs(x.l[2]) < 0.001).sort((a, b) => Math.hypot(a.l[0], a.l[1]) - Math.hypot(b.l[0], b.l[1]))[0];
      if (shaft) { parent = { part: h.id, frame: shaft.k }; target = shaft.w; note = `${r.part.name}・${shaft.f.label}`; }
      else if (flat) {
        // 靠近中心線就吸過去，其餘照格線
        const near = (x: number) => (Math.abs(x) < px * 9 ? 0 : round(x, grid)), c: Vec3 = [near(flat.l[0]), near(flat.l[1]), 0];
        parent = { part: h.id, frame: flat.k }; target = mul(flat.w, { pos: c, rot: [1, 0, 0, 0] });
        note = `${r.part.name}・${flat.f.label}${c[0] === 0 && c[1] === 0 ? '中心' : ` (${(c[0] * 1000).toFixed(0)}, ${(c[1] * 1000).toFixed(0)}) mm`}`;
      } else {
        const k = list.sort((a, b) => Math.hypot(...a.w.pos.map((x, i) => x - hp[i])) - Math.hypot(...b.w.pos.map((x, i) => x - hp[i])))[0]?.k ?? '';
        parent = { part: h.id, frame: k }; target = { pos: hp, rot: zTo(unit(n)) }; note = `${r.part.name}・表面`;
      }
    } else {
      const at = this.ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), 0), new THREE.Vector3());
      if (at && at.length() < 200) { const g = Math.max(grid, 0.001); target = { pos: [round(at.x, g), round(at.y, g), 0], rot: [1, 0, 0, 0] }; note = '地面（獨立的一組）'; }
    }
    if (!target) { s.spot = null; this.ghost.visible = false; return; }
    const world = mul(mul(target, { pos: [0, 0, 0], rot: [Math.cos(s.turn / 2), 0, 0, Math.sin(s.turn / 2)] }), inv(s.mates[s.mate]));
    s.spot = { parent, world, note };
    for (const x of s.views) put(x.group, mul(world, x.pose));
    this.ghost.visible = true;
    const b = this.host.getBoundingClientRect();
    this.on.hover({ note }, e.clientX - b.left, e.clientY - b.top);
  }

  // ── 滑鼠
  private pinAt(e: PointerEvent): string | null {
    const b = this.renderer.domElement.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top, p = new THREE.Vector3();
    const near = this.padList.map((q) => { p.copy(q.at).project(this.camera); return { t: q.t, at: q.at, d: p.z < 1 ? Math.hypot(((p.x + 1) / 2) * b.width - x, ((1 - p.y) / 2) * b.height - y) : Infinity }; }).filter((q) => q.d < 13).sort((a, c) => a.d - c.d).slice(0, 6);
    for (const q of near) {
      const dir = q.at.clone().sub(this.camera.position), l = dir.length();
      this.ray.set(this.camera.position, dir.normalize());
      const h = this.ray.intersectObject(this.robot, true)[0];
      if (!h || h.distance > l - Math.max(0.002, l * 0.01)) return q.t;
    }
    return null;
  }
  private wireAt(e: PointerEvent): { wire: Wire; distance: number } | null { this.cast(e); const h = this.ray.intersectObject(this.wires, true)[0]; return h ? { wire: h.object.userData.wire as Wire, distance: h.distance } : null; }

  private down(e: PointerEvent) {
    this.last = e;
    if (e.button !== 0 || !this.v) return;
    this.press = { x: e.clientX, y: e.clientY, pin: null };
    const v = this.v;
    if (v.mode === 'wire') { const t = this.pinAt(e); if (t) { this.press.pin = t; e.stopImmediatePropagation(); this.on.pin(t); } return; }
    if (v.mode === 'design' && e.shiftKey && v.tool !== 'joint' && !this.placing && !this.hit(e)) {
      const el = document.createElement('div'), b = this.host.getBoundingClientRect();
      el.className = 'boxsel'; el.style.cssText = `position:absolute;left:${e.clientX - b.left}px;top:${e.clientY - b.top}px;width:0;height:0;border:1px dashed #2563eb;background:rgba(37,99,235,.08);pointer-events:none;z-index:5`;
      this.host.appendChild(el); this.box = { x: e.clientX, y: e.clientY, add: e.ctrlKey || e.metaKey, el };
      this.orbit.enabled = false; this.renderer.domElement.setPointerCapture(e.pointerId); e.stopImmediatePropagation(); return;
    }
    if (v.mode === 'design' && v.tool === 'move' && !this.placing && !this.gizmo.axis) {
      const h = this.hit(e);
      if (h) { this.pending = { x: e.clientX, y: e.clientY, id: h.id, point: h.point.clone() }; this.renderer.domElement.setPointerCapture(e.pointerId); e.stopImmediatePropagation(); return; }
    }
    if (v.mode === 'design' && v.tool === 'joint' && !this.placing) {
      const h = this.hit(e), id = h && (h.moving && v.R.get(h.id)!.joint ? h.id : riderOf(v.doc, v.R, h.id)), r = id ? v.R.get(id) : null;
      if (id && r?.joint && r.joint.type !== 'ball') { this.orbit.enabled = false; this.renderer.domElement.setPointerCapture(e.pointerId); this.turning = { id, q: v.doc.pose[id] ?? 0, at: this.onJoint(e, id), x: e.clientX, n: ++this.drags }; this.on.select(id, false); e.stopImmediatePropagation(); }
    }
  }
  /** 滑鼠落在關節轉動平面上的位置（零件座標）；平面幾乎側對鏡頭時回 null */
  private onJoint(e: PointerEvent, id: string) {
    const v = this.v!, j = v.R.get(id)!.joint!, w = v.P.get(id)!.body, axis = V(rotate(w.rot, j.axis)), o = V(apply(w, j.pos));
    this.cast(e);
    const look = this.ray.ray.direction;
    if (j.type === 'slide') { const n = look.clone().cross(axis).cross(axis).normalize(), p = this.ray.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(n, o), new THREE.Vector3()); return p ? V(apply(inv(w), A(p))) : null; }
    if (Math.abs(look.dot(axis)) < 0.2) return null;
    const p = this.ray.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(axis, o), new THREE.Vector3());
    return p ? V(apply(inv(w), A(p))).sub(V(j.pos)) : null;
  }
  private move(e: PointerEvent) {
    this.last = e;
    const v = this.v;
    if (!v) return;
    if (this.placing) { this.aim(e); return; }
    if (this.pending && !this.grab && Math.hypot(e.clientX - this.pending.x, e.clientY - this.pending.y) > 4) {
      const p = this.pending, chosen = v.selected.includes(p.id) ? this.moveSet() : tops(v.doc, [p.id]);
      if (!v.selected.includes(p.id)) this.on.select(p.id, false);
      const moving = new Set(chosen.flatMap((id) => subtree(v.doc, id))), box = new THREE.Box3();
      for (const x of moving) { const o = this.views.get(x); if (o) box.expandByObject(o.fixed).expandByObject(o.moving); }
      const tip = document.createElement('div'); tip.className = 'dragtip';
      this.host.appendChild(tip);
      this.orbit.enabled = false;
      const others: Other[] = [], b3 = new THREE.Box3(), may = new Set<string>();
      for (const id of chosen) { const par = partById(v.doc, id)?.parent?.part; if (par) may.add(par); }
      for (const [a, b] of v.doc.allow) { if (moving.has(a)) may.add(b); if (moving.has(b)) may.add(a); }
      for (const [id, o] of this.views) { if (moving.has(id) || !o.fixed.visible) continue; b3.makeEmpty().expandByObject(o.fixed).expandByObject(o.moving); if (!b3.isEmpty()) others.push({ id, box: { min: b3.min.toArray() as unknown as Vec3, max: b3.max.toArray() as unknown as Vec3 }, may: may.has(id) }); }
      this.grab = { ids: chosen, moving, start: p.point, box, t: new THREE.Vector3(), tip, others, snap: null };
      this.gizmo.detach();
    }
    if (this.grab) { this.grab.t = this.dragDelta(e); this.showDrag(e); e.stopImmediatePropagation(); return; }
    if (this.box) { const b = this.host.getBoundingClientRect(), s = this.box.el.style; s.left = `${Math.min(e.clientX, this.box.x) - b.left}px`; s.top = `${Math.min(e.clientY, this.box.y) - b.top}px`; s.width = `${Math.abs(e.clientX - this.box.x)}px`; s.height = `${Math.abs(e.clientY - this.box.y)}px`; e.stopImmediatePropagation(); return; }
    if (this.turning) {
      const t = this.turning, j = v.R.get(t.id)!.joint!, p = this.onJoint(e, t.id), a = V(j.axis);
      let d: number;
      if (p && t.at) d = j.type === 'slide' ? p.dot(a) - t.at.dot(a) : Math.atan2(t.at.clone().cross(p).dot(a), t.at.dot(p)); else d = (e.clientX - t.x) * (j.type === 'slide' ? this.pixel(this.orbit.target) : 0.01);
      t.q += d; t.x = e.clientX;
      // 零件座標固定在關節的本體側，所以直接累加
      if (p) t.at = p;
      this.on.pose(t.id, Math.max(j.range?.[0] ?? -Infinity, Math.min(j.range?.[1] ?? Infinity, t.q)), t.n);
      e.stopImmediatePropagation();
      return;
    }
    if (this.dragging || e.buttons) { if (v.mode === 'wire' && this.press?.pin) e.stopImmediatePropagation(); this.stretch(e); return; }
    const b = this.host.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top;
    this.stretch(e);
    if (v.mode === 'wire') { const t = this.pinAt(e); if (t) { this.on.hover({ pin: t }, x, y); return; } }
    const h = this.hit(e), w = v.showWires ? this.wireAt(e) : null;
    this.on.hover(w && (!h || w.distance <= h.distance + 0.001) ? { wire: w.wire } : h ? { part: h.id } : null, x, y);
  }
  private stretch(e: PointerEvent) {
    const v = this.v!, from = v.mode === 'wire' ? v.wire.from : null, p = from && this.padList.find((q) => q.t === from);
    this.rubber.visible = !!p;
    if (!p) return;
    this.cast(e);
    const n = this.camera.getWorldDirection(new THREE.Vector3()), q = this.ray.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(n, p.at), new THREE.Vector3());
    if (q) this.rubber.geometry.setFromPoints([p.at, q]);
  }
  private up(e: PointerEvent) {
    const p = this.press, v = this.v;
    this.press = null;
    if (this.grab) { this.pending = null; this.endDrag(false); return; }
    this.pending = null;
    if (this.box) { const x = this.box; this.box = null; x.el.remove(); this.orbit.enabled = true; this.on.selectMany(this.inside(x.x, x.y, e.clientX, e.clientY), x.add); return; }
    if (this.turning) { this.turning = null; this.orbit.enabled = true; return; }
    if (!p || !v || e.button !== 0) return;
    const still = Math.hypot(e.clientX - p.x, e.clientY - p.y) < 5;
    if (p.pin) { if (!still) { const t = this.pinAt(e); if (t && t !== p.pin) this.on.pin(t); } return; }
    if (!still || this.dragging) return;
    if (this.placing) { this.aim(e); const s = this.placing.spot, item = this.placing.item; if (s) { this.stop(); this.on.hover(null, 0, 0); this.on.place(item, s.parent, s.world); } return; }
    if (this.gizmo.axis && this.gizmo.object) return;
    const h = this.hit(e);
    if (v.mode === 'design' && v.tool === 'mate') {
      if (!h) { this.clearMate(); this.on.mateFirst(null); return; }
      const f: FacePick = { id: h.id, point: [h.point.x, h.point.y, h.point.z], normal: [h.normal.x, h.normal.y, h.normal.z] };
      if (!this.first || this.first.id === h.id) { this.first = f; this.mark.position.copy(h.point); this.mark.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), h.normal); this.mark.visible = true; this.on.mateFirst(f); }
      else { const a = this.first; this.clearMate(); this.on.mate(a, f); }
      return;
    }
    if (v.mode === 'wire') { const w = this.wireAt(e); if (w && (!h || w.distance <= h.distance + 0.001)) { this.on.pickWire(w.wire); return; } this.on.pickWire(null); this.on.pin(null); }
    // 測試時點零件是選「推一下」要推的那顆
    this.on.select(h?.id ?? null, v.mode !== 'test' && (e.shiftKey || e.ctrlKey));
  }
  private key(e: KeyboardEvent) {
    if (this.grab && e.key === 'Escape') { this.pending = null; this.endDrag(true); e.preventDefault(); e.stopImmediatePropagation(); return; }
    if (!this.placing || (e.target as HTMLElement).closest?.('input, textarea, select, .cm-editor')) return;
    if (e.key === 'Escape') { this.stop(); this.on.hover(null, 0, 0); this.on.cancel(); } else if (e.key === 'r' || e.key === 'R') this.spin(e.shiftKey ? 15 : 90); else if (e.key === 'f' || e.key === 'F') this.flip(); else return;
    e.preventDefault(); e.stopImmediatePropagation();
  }
  /** 拖曳把手時，整組一起預覽 */
  private preview() {
    const v = this.v, ids = this.moveSet();
    if (!v || !ids.length || !this.gizmoStart) return;
    const d = mul(poseOf(this.handle), inv(this.gizmoStart));
    for (const x of ids.flatMap((id) => subtree(v.doc, id))) { const o = this.views.get(x), p = v.P.get(x); if (o && p) { put(o.fixed, mul(d, p.body)); put(o.moving, mul(d, p.out)); } }
  }

  private frame() {
    if (!this.host.clientWidth) return;
    this.orbit.update();
    const d = this.camera.position.distanceTo(this.orbit.target), near = Math.max(0.002, d / 100);
    if (Math.abs(near / this.camera.near - 1) > 0.1) { this.camera.near = near; this.camera.far = Math.max(50, d * 40); this.camera.updateProjectionMatrix(); }
    this.arrow.visible = performance.now() < this.arrowUntil;
    this.spot.visible = performance.now() < this.spotUntil; if (this.spot.visible) this.spot.scale.setScalar(6 * this.pixel(this.spot.position));
    this.sizePads();
    this.renderer.render(this.scene, this.camera);
    this.placeTags();
    // 方向標畫在右下角
    const k = 120, { cam, scene } = this.compass, dir = this.camera.getWorldDirection(new THREE.Vector3());
    cam.position.copy(dir).multiplyScalar(-4); cam.up.copy(this.camera.up); cam.lookAt(0, 0, 0);
    this.renderer.autoClear = false; this.renderer.clearDepth();
    this.renderer.setScissorTest(true); const x = this.host.clientWidth - k - 6; this.renderer.setScissor(x, 6, k, k); this.renderer.setViewport(x, 6, k, k);
    this.renderer.render(scene, cam);
    this.renderer.setScissorTest(false); this.renderer.setViewport(0, 0, this.host.clientWidth, this.host.clientHeight); this.renderer.autoClear = true;
  }
  private resize() {
    const { clientWidth: w, clientHeight: h } = this.host;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }
  dispose() {
    this.renderer.setAnimationLoop(null);
    this.abort.abort(); this.observer.disconnect(); this.gizmo.dispose(); this.orbit.dispose();
    for (const t of this.tags) t.el.remove();
    for (const v of this.views.values()) disposeView(v);
    this.renderer.dispose(); this.renderer.domElement.remove();
  }
}
