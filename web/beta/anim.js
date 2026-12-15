// The soldier's animation core: loads the converted character and clips (web/soldier/, made by scripts/soldier-assets.mjs),
// samples and blends poses, and measures the clips once at load (how fast each locomotion clip travels, where its left foot
// lands, when a throw lets go, how far a turn turns). Written to move into the game as it is: it takes THREE as an argument
// and touches nothing else.

/* ------------------------------------------------------------------ loading */
// fetched once a page: every soldier (yours and, in a Beta match, each other player's) is built from the same bytes
const FILES = {};
const once = (url, how) => FILES[url] || (FILES[url] = fetch(url).then(r => { if (!r.ok) throw new Error(url + ' ' + r.status); return r[how](); }).catch(e => { delete FILES[url]; throw e; }));
const SHARED = {};
export async function loadSoldier(T, base) {
  const [meta, bin] = await Promise.all([once(base + 'soldier.json', 'json'), once(base + 'soldier.bin', 'arrayBuffer')]);
  const bones = meta.bones.map(b => { const o = new T.Bone(); o.name = b.name; o.position.fromArray(b.t); o.quaternion.fromArray(b.q); return o; });
  const model = new T.Group(); model.name = 'soldier-model';
  meta.bones.forEach((b, i) => (b.parent < 0 ? model : bones[b.parent]).add(bones[i]));
  model.updateMatrixWorld(true);
  const skeleton = new T.Skeleton(bones); skeleton.calculateInverses();
  // shared by every soldier of the page: the pictures (loaded once) and the shapes (decoded once); each soldier has its own
  // materials (the helmet's colour is its own) and its own skeleton
  const SH = SHARED[base] || (SHARED[base] = { tex: {}, geo: [] });
  const tl = new T.TextureLoader(), tex = (f, srgb) => SH.tex[f] || (SH.tex[f] = (() => { const t = tl.load(base + 'tex/' + f); if (srgb) t.colorSpace = T.SRGBColorSpace; t.anisotropy = 8; return t; })());
  const mats = {};
  for (const [name, m] of Object.entries(meta.materials)) {
    mats[name] = new T.MeshStandardMaterial({
      name, map: tex(m.color, true), normalMap: m.normal ? tex(m.normal) : null, roughnessMap: m.orm ? tex(m.orm) : null, roughness: 1, metalness: 0,
      alphaMap: m.alpha ? tex(m.alpha) : null, alphaTest: m.alphaMode === 'test' ? 0.5 : 0, transparent: m.alphaMode === 'blend', side: m.alpha ? T.DoubleSide : T.FrontSide,
    });
  }
  const meshes = [];
  for (const [mi, m] of meta.meshes.entries()) {
    const g = SH.geo[mi] || (SH.geo[mi] = (() => { const n = m.vertices, g = new T.BufferGeometry();
    const q = new Uint16Array(bin, m.pos.at, n * 3), pos = new Float32Array(n * 3);
    for (let i = 0; i < n * 3; i++) pos[i] = m.pos.min[i % 3] + q[i] * m.pos.scale[i % 3];
    const nq = new Int8Array(bin, m.nrm, n * 4), nrm = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) nrm[i * 3 + k] = nq[i * 4 + k] / 127;
    g.setAttribute('position', new T.BufferAttribute(pos, 3));
    g.setAttribute('normal', new T.BufferAttribute(nrm, 3));
    g.setAttribute('uv', new T.BufferAttribute(new Float32Array(bin, m.uv, n * 2), 2));
    g.setAttribute('skinIndex', new T.BufferAttribute(new Uint8Array(bin, m.joints, n * 4), 4));
    g.setAttribute('skinWeight', new T.BufferAttribute(new Uint8Array(bin, m.weights, n * 4), 4, true));
    g.setIndex(new T.BufferAttribute(m.index32 ? new Uint32Array(bin, m.idx, m.indices) : new Uint16Array(bin, m.idx, m.indices), 1));
    return g; })());
    const mesh = new T.SkinnedMesh(g, mats[m.material]); mesh.name = m.name; mesh.castShadow = mesh.receiveShadow = true; mesh.frustumCulled = false;
    mesh.bind(skeleton, new T.Matrix4());
    model.add(mesh); meshes.push(mesh);
  }
  const byName = Object.fromEntries(bones.map((b, i) => [b.name, i]));
  return { model, bones, byName, meshes, skeleton, meta, rest: meta.bones.map(b => b.q) };
}

/* ------------------------------------------------------------------ poses: a quaternion per moved bone and the hips' position */
export class Pose {
  constructor(n) { this.q = new Float32Array(n * 4); this.p = new Float32Array(3); }
  copy(o) { this.q.set(o.q); this.p.set(o.p); return this; }
}

export class Clip {
  constructor(lib, c) {
    Object.assign(this, { lib, name: c.name, frames: c.frames, dur: c.seconds, loop: c.loop });
    const nb = lib.n, stride = 3 + nb * 4;
    this.d = new Int16Array(lib.bin, c.at, c.frames * stride); this.stride = stride;
    this.p0 = [this.d[0] / 1000, this.d[2] / 1000];          // where the hips start, across the ground
  }
  // the pose at t seconds (wrapped for loops, held at the ends otherwise). root: the hips' travel across the ground is taken
  // out completely (the hips stay over the character's own position), because the controller moves the character by it
  // instead (rootAt). Leaving any of it in the pose moves the drawn body twice.
  sample(t, out, root = false) {
    const { frames, d, stride } = this, nb = this.lib.n, fps = this.lib.fps;
    let f = t * fps;
    if (this.loop) { f %= frames - 1; if (f < 0) f += frames - 1; } else f = Math.min(Math.max(f, 0), frames - 1);
    const i = Math.min(frames - 2, Math.floor(f)), u = f - i, a = i * stride, b = a + stride;
    for (let k = 0; k < 3; k++) out.p[k] = (d[a + k] * (1 - u) + d[b + k] * u) / 1000;
    if (root) { out.p[0] = this.p0[0]; out.p[2] = this.p0[1]; }   // where the hips stood at the clip's start, all along
    for (let j = 0; j < nb; j++) {
      const qa = a + 3 + j * 4, qb = b + 3 + j * 4;
      let x = d[qa] * (1 - u) + d[qb] * u, y = d[qa + 1] * (1 - u) + d[qb + 1] * u, z = d[qa + 2] * (1 - u) + d[qb + 2] * u, w = d[qa + 3] * (1 - u) + d[qb + 3] * u;
      const l = Math.hypot(x, y, z, w) || 1;
      out.q[j * 4] = x / l; out.q[j * 4 + 1] = y / l; out.q[j * 4 + 2] = z / l; out.q[j * 4 + 3] = w / l;
    }
    return out;
  }
  // the hips' travel across the ground between two times, in the model's space (for clips played with root = true)
  rootAt(t) { const f = Math.min(Math.max(t * this.lib.fps, 0), this.frames - 1), i = Math.min(this.frames - 2, Math.floor(f)), u = f - i, a = i * this.stride, b = a + this.stride, d = this.d;
    return [(d[a] * (1 - u) + d[b] * u) / 1000 - this.p0[0], (d[a + 2] * (1 - u) + d[b + 2] * u) / 1000 - this.p0[1]]; }
}

const LIBS = {};
export function loadClips(base) { return LIBS[base] || (LIBS[base] = loadClips0(base).catch(e => { delete LIBS[base]; throw e; })); }   // one library a page: the clips are only read
async function loadClips0(base) {
  const [meta, bin] = await Promise.all([once(base + 'clips.json', 'json'), once(base + 'clips.bin', 'arrayBuffer')]);
  const lib = { meta, bin, n: meta.bones.length, fps: meta.fps, bones: meta.bones, hips: meta.hips, clips: {} };
  for (const c of meta.clips) lib.clips[c.name] = new Clip(lib, c);
  lib.get = name => { const c = lib.clips[name]; if (!c) throw new Error('no clip ' + name); return c; };
  return lib;
}

/* ------------------------------------------------------------------ blending */
// out = weighted average of poses (weights need not sum to 1). Quaternions are lined up with the first before adding.
export function average(out, list) {
  out.q.fill(0); out.p.fill(0);
  let total = 0; for (const [, w] of list) total += w;
  if (total <= 0) return out;
  const n = out.q.length / 4, ref = list[0][0].q;
  for (const [pose, w0] of list) {
    const w = w0 / total, q = pose.q;
    for (let k = 0; k < 3; k++) out.p[k] += pose.p[k] * w;
    for (let j = 0; j < n; j++) {
      const o = j * 4, s = (q[o] * ref[o] + q[o + 1] * ref[o + 1] + q[o + 2] * ref[o + 2] + q[o + 3] * ref[o + 3]) < 0 ? -w : w;
      out.q[o] += q[o] * s; out.q[o + 1] += q[o + 1] * s; out.q[o + 2] += q[o + 2] * s; out.q[o + 3] += q[o + 3] * s;
    }
  }
  for (let j = 0; j < n; j++) { const o = j * 4, l = Math.hypot(out.q[o], out.q[o + 1], out.q[o + 2], out.q[o + 3]) || 1; out.q[o] /= l; out.q[o + 1] /= l; out.q[o + 2] /= l; out.q[o + 3] /= l; }
  return out;
}
// a toward b by w, per bone scaled by mask (an array of 0..1 per moved bone; none = all bones). hips: whether the hips'
// position follows too
export function mix(a, b, w, mask = null, hips = true) {
  if (w <= 0) return a;
  const n = a.q.length / 4;
  if (hips) for (let k = 0; k < 3; k++) a.p[k] += (b.p[k] - a.p[k]) * w;
  for (let j = 0; j < n; j++) {
    const t = mask ? w * mask[j] : w; if (t <= 0) continue;
    const o = j * 4, s = (a.q[o] * b.q[o] + a.q[o + 1] * b.q[o + 1] + a.q[o + 2] * b.q[o + 2] + a.q[o + 3] * b.q[o + 3]) < 0 ? -1 : 1;
    let x = a.q[o] + (b.q[o] * s - a.q[o]) * t, y = a.q[o + 1] + (b.q[o + 1] * s - a.q[o + 1]) * t, z = a.q[o + 2] + (b.q[o + 2] * s - a.q[o + 2]) * t, ww = a.q[o + 3] + (b.q[o + 3] * s - a.q[o + 3]) * t;
    const l = Math.hypot(x, y, z, ww) || 1; a.q[o] = x / l; a.q[o + 1] = y / l; a.q[o + 2] = z / l; a.q[o + 3] = ww / l;
  }
  return a;
}
// a per-bone mask from bone names: weight by the first pattern a name matches
export function mask(lib, soldier, rules) {
  return Float32Array.from(lib.bones, bi => { const name = soldier.meta.bones[bi].name; for (const [re, w] of rules) if (re.test(name)) return w; return 0; });
}
export function apply(soldier, lib, pose) {
  const B = soldier.bones;
  lib.bones.forEach((bi, j) => B[bi].quaternion.set(pose.q[j * 4], pose.q[j * 4 + 1], pose.q[j * 4 + 2], pose.q[j * 4 + 3]));
  B[lib.hips].position.set(pose.p[0], pose.p[1], pose.p[2]);
}

/* ------------------------------------------------------------------ measuring the clips (once, at load) */
// Runs each clip through the real skeleton: for a locomotion clip, how fast the planted foot slides back (= how fast the
// clip walks, since it is in place), which way, and the moment the left foot is furthest forward (so clips of different
// lengths can be kept in step); for a throw, when the right hand moves fastest (the release); for a turn, how far the
// hips turn.
export function measure(T, soldier, lib, names) {
  const pose = new Pose(lib.n), B = soldier.bones, bn = soldier.byName, out = {};
  const LF = B[bn.LeftFoot], RF = B[bn.RightFoot], RH = B[bn.RightHand], H = B[bn.Hips];
  const a = new T.Vector3(), b = new T.Vector3(), q = new T.Quaternion(), f = new T.Vector3();
  const save = soldier.model.matrixAutoUpdate, CONTACT = ['LeftForeArm', 'RightForeArm', 'LeftHand', 'RightHand', 'LeftToeBase', 'RightToeBase'];
  for (const name of names) {
    const c = lib.get(name), n = Math.max(8, Math.round(c.dur * 60)), lf = [], rf = [], rh = [], yaw = [], contacts = CONTACT.map(() => []);
    for (let i = 0; i <= n; i++) {
      c.sample(c.dur * i / n, pose); apply(soldier, lib, pose); soldier.model.updateMatrixWorld(true);
      lf.push(LF.getWorldPosition(a).toArray()); rf.push(RF.getWorldPosition(a).toArray()); rh.push(RH.getWorldPosition(a).toArray());
      CONTACT.forEach((k, ci) => contacts[ci].push(B[bn[k]].getWorldPosition(a).toArray()));
      H.getWorldQuaternion(q); f.set(0, 0, 1).applyQuaternion(q); yaw.push(Math.atan2(f.x, f.z));
    }
    const dt = c.dur / n, m = { name, dur: c.dur };
    // what grips the ground: of the two feet (crawling: of the elbows and hands, the contact points), the lowest, while it
    // is on the ground
    let vx = 0, vz = 0, cnt = 0;
    const pts = /prone|crawl/.test(name) ? contacts : [lf, rf];
    for (let i = 0; i < n; i++) {
      let P = pts[0]; for (const c of pts) if (c[i][1] < P[i][1]) P = c;
      const others = pts.filter(c => c !== P);
      if (Math.abs(P[i][1] - P[i + 1][1]) > 0.01 || others.every(c => P[i][1] > c[i][1] - 0.02)) continue;
      vx += (P[i + 1][0] - P[i][0]) / dt; vz += (P[i + 1][2] - P[i][2]) / dt; cnt++;
    }
    if (cnt) { vx /= cnt; vz /= cnt; }
    m.speed = Math.hypot(vx, vz);                          // metres a second the clip walks
    m.dir = Math.atan2(vx, -vz);                           // which way the body travels (the foot slides the other way): 0 forward (+Z), + to the model's -X
    // the left foot furthest along the travel: the phase the clips are lined up on
    let best = -1e9, at = 0; const tx = -vx, tz = -vz;
    for (let i = 0; i < n; i++) { const d = (lf[i][0] - rf[i][0]) * tx + (lf[i][2] - rf[i][2]) * tz; if (d > best) { best = d; at = i / n; } }
    m.phase = at;
    let hs = 0, hi = 0; for (let i = 1; i < n; i++) { const s = Math.hypot(rh[i][0] - rh[i - 1][0], rh[i][1] - rh[i - 1][1], rh[i][2] - rh[i - 1][2]); if (s > hs) { hs = s; hi = i; } }
    m.release = hi / n;                                    // a throw lets go here (share of the clip)
    let turn = yaw[n] - yaw[0]; while (turn > Math.PI) turn -= 2 * Math.PI; while (turn < -Math.PI) turn += 2 * Math.PI;
    m.turn = turn;                                         // radians the hips turn (+ to the left, seen from above)
    out[name] = m;
  }
  soldier.model.matrixAutoUpdate = save;
  return out;
}

/* ------------------------------------------------------------------ two-bone IK (an arm: upper, lower, end) */
// Moves the end bone's position to target by turning the upper and lower bones, keeping the elbow on the side of pole.
// Works in world space and writes local rotations; w blends from the current pose (0) to the solved one (1).
export function twoBoneIK(T, upper, lower, end, target, pole, w = 1) {
  if (w <= 0) return;
  const pa = upper.getWorldPosition(new T.Vector3()), pb = lower.getWorldPosition(new T.Vector3()), pc = end.getWorldPosition(new T.Vector3());
  const lab = pa.distanceTo(pb), lcb = pb.distanceTo(pc), tgt = pa.clone().lerp(target, 1).sub(pa);
  const dist = Math.min(Math.max(tgt.length(), 1e-4), (lab + lcb) * 0.999);
  const dir = tgt.normalize();
  // the plane of the arm: from the shoulder toward the target, and toward the pole
  const toPole = pole.clone().sub(pa), side = toPole.sub(dir.clone().multiplyScalar(toPole.dot(dir))).normalize();
  const cosA = (lab * lab + dist * dist - lcb * lcb) / (2 * lab * dist), A = Math.acos(Math.min(1, Math.max(-1, cosA)));
  const elbow = pa.clone().add(dir.clone().multiplyScalar(Math.cos(A) * lab)).add(side.clone().multiplyScalar(Math.sin(A) * lab));
  const hand = pa.clone().add(dir.clone().multiplyScalar(dist));
  const handQ = end.getWorldQuaternion(new T.Quaternion());
  aimBone(T, upper, pb, elbow, w);
  upper.updateMatrixWorld(true);
  aimBone(T, lower, lower.getWorldPosition(new T.Vector3()).add(end.getWorldPosition(new T.Vector3()).sub(lower.getWorldPosition(new T.Vector3()))), hand, w);
  lower.updateMatrixWorld(true);
  // the hand keeps the turn it had
  const pq = end.parent.getWorldQuaternion(new T.Quaternion()).invert();
  end.quaternion.slerp(pq.multiply(handQ), w);
  end.updateMatrixWorld(true);
}
// turns bone so the point `from` (world, a point it carries) moves toward `to`, about the bone's own position
function aimBone(T, bone, from, to, w) {
  const o = bone.getWorldPosition(new T.Vector3()), a = from.clone().sub(o).normalize(), b = to.clone().sub(o).normalize();
  const r = new T.Quaternion().setFromUnitVectors(a, b);
  if (w < 1) r.slerp(new T.Quaternion(), 1 - w);
  rotateWorld(T, bone, r);
}
// applies a world-space rotation r to a bone (about its own position)
export function rotateWorld(T, bone, r) {
  const pw = bone.parent.getWorldQuaternion(new T.Quaternion()), bw = bone.getWorldQuaternion(new T.Quaternion());
  bone.quaternion.copy(pw.clone().invert().multiply(r).multiply(bw));
}
