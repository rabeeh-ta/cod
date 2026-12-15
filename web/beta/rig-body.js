// The third-person soldier's body: the playground's own pose code (COD-tools/playground/alpine.html, 11 Dec), copied
// line for line. Only what the playground did for itself is replaced: its input, movement, physics, camera and test floor.
// Here the game moves the player; drive() (rig.js) copies the game's state into `st` every frame and fires the clips from the
// game's events, and tick() runs the playground's animate() and solve() as its frame() did.
// Marked "TPP:" where a line differs from the playground.
import { loadSoldier, loadClips, Pose, average, mix, mask, apply, measure, twoBoneIK, rotateWorld } from '/beta/anim.js';

export async function makeBody(THREE, G, OPT = {}) {
const scene = G.scene;   // TPP: the game's scene


/* ============================================================ helpers (alpine.html 56-59, 63-70, 103) */
const T = THREE, V3 = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z), clamp = (v, a, b) => Math.min(b, Math.max(a, v)), lerp = (a, b, t) => a + (b - a) * t;
const DEG = Math.PI / 180, wrap = a => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };
// eased approach: leaves briskly, settles with a long deceleration, never overshoots
const approach = (v, to, rate, dt) => to + (v - to) * Math.exp(-rate * dt);
const GAME = { walk: 3.8, sprint: 6.4, crouch: 1.9, ads: 2.4, prone: 0.8, accel: 34, decel: 26, accelAir: 14, gravity: 21, fallMul: 1.22, jumpApex: 1.27, eye: 1.68, crouchEye: 1.05, proneEye: 0.42, height: 1.8, crouchHeight: 1.15, radius: 0.32, coyote: 0.12, jumpBuffer: 0.13, eyeRate: 11 };   // the game's Nt and zi (crouchHeight, coyote, jumpBuffer and eyeRate added 10 Dec: crouchHeight was missing, so the crouched head-room test read undefined)
const FRAG = { speed: 19, lift: 5, gravity: 20, bounce: 0.28, fuse: 3.6 };   // the game's frag (net.js FRAG): from the eye 0.55 m ahead and 0.12 down, look x 19 + 5 up + half the run, 1/120 s steps
const JUMP_V = Math.sqrt(2 * GAME.gravity * GAME.jumpApex);   // the game's Pz: rises 1.27 m (and falls at 1.22 times gravity)
const TURN_DEAD = 20 * DEG;   // how far the upper body twists before the feet step round (was 35: he stood twisted too long, 10 Dec)
const WINDOW_MIN = 0.9;   // the smallest window opening (sill to top) a vault goes through
const HOLD_PRONE = 0.35;   // seconds C is held before it means prone
// going down to prone and back up: Mixamo's rifle clips, played faster than recorded (a gameplay choice: 1 = as recorded)
const DOWN = { clip: 'rifle_kneeling_to_prone', speed: 2.2 }, UP = { clip: 'rifle_prone_to_kneeling', speed: 2.2, end: 0.85 };   // end: share of the clip played (the rest is the blend into the next stance)
const by0 = b => b[5] || 0, btop = b => (b[5] || 0) + b[4];

/* ============================================================ TPP: the map is the game's: its boxes (G.physics.boxes) in the playground's [x, z, width, depth, height, y0] shape */
const oldBox = b => b._o || (b._o = [(b.min.x + b.max.x) / 2, (b.min.z + b.max.z) / 2, b.max.x - b.min.x, b.max.z - b.min.z, b.max.y - b.min.y, b.min.y]);
let nearKey = '', nearList = [];
function NEAR(x, z) {   // TPP: the boxes within 4.5 m (not the ones that stop shots only: the roofs)
  if (x == null) { x = st.pos.x; z = st.pos.z; }
  const key = Math.round(x * 2) + ',' + Math.round(z * 2); if (key === nearKey) return nearList;
  nearKey = key; nearList = [];
  for (const b of G.physics.boxes) { if (b.bulletOnly || b.max.x < x - 4.5 || b.min.x > x + 4.5 || b.max.z < z - 4.5 || b.min.z > z + 4.5) continue; nearList.push(oldBox(b)); }
  return nearList;
}
const groundAt = (x, z) => 0;   // TPP: unused (onBox asks the game)


/* ============================================================ the soldier (alpine.html 131-171) */
const SOLDIER = OPT.soldier || '/soldier/';   // TPP: the game's folder
const [S, lib] = await Promise.all([loadSoldier(T, SOLDIER), loadClips(SOLDIER)]);
const body = new T.Group(); body.rotation.order = 'YXZ'; scene.add(body);   // position and body yaw; forward is -Z (the game's)
S.model.rotation.y = Math.PI; body.add(S.model);                              // the model faces +Z
const B = S.bones, J = n => B[S.byName[n]];

/* ---- clip sets */
const DIRS = ['forward', 'forward_right', 'right', 'backward_right', 'backward', 'backward_left', 'left', 'forward_left'];
const ANG = [0, 45, 90, 135, 180, -135, -90, -45].map(a => a * DEG);   // + to the body's right
const tier = (pre) => DIRS.map(d => pre + d);
const SETS = {
  stand: { idle: 'rifle_idle_plain', aim: 'rifle_idle_aiming',   // standing about: Mixamo's relaxed 'Rifle Idle' (feet a shoulder apart); the Pro pack's idle is a bladed firing stance, kept for aiming (his call, 10 Dec)
    tiers: [tier('rifle_walk_'), tier('rifle_run_'), tier('rifle_sprint_')] },
  crouch: { idle: 'rifle_idle_crouching', aim: 'rifle_idle_crouching_aiming', tiers: [tier('rifle_walk_crouching_')] },
};
const PRONE = { idle: 'lying_down_prone_with_rifle', fwd: 'moving_forward_while_in_prone_position', back: 'moving_backward_in_prone_position_with_rifle' };
const LOCO = [...SETS.stand.tiers.flat(), ...SETS.crouch.tiers.flat(), PRONE.fwd, PRONE.back];
const THROWS = ['throwing_something_holding_rifle_aimed', 'throwing_a_grenade_while_walking', 'throw_grenade_while_running', 'throwing_grenade_while_crouched', 'throw_grenade_while_in_prone_position'];
const TURNS = ['rifle_turn_90_left', 'rifle_turn_90_right', 'rifle_crouching_turn_90_left', 'rifle_crouching_turn_90_right', 'turning_left_while_prone', 'turning_right_while_prone'];
// the knife's arms when moving: Mixamo's unarmed walk, run and sprint (exported on X Bot, re-aimed onto green swat), lined up
// on the same phase as the legs
const KNIFE_TIP = new THREE.Vector3();   // the blade's point in the knife's own space (set where the knife is built)
const KNIFE_LOCO = { fwd: ['unarmed_walk_forward', 'unarmed_run_forward', 'unarmed_sprint'], back: ['unarmed_walk_back', 'unarmed_run_back'] };
const M = lib.__M || (lib.__M = measure(T, S, lib, [...LOCO, ...THROWS, ...TURNS, ...KNIFE_LOCO.fwd, ...KNIFE_LOCO.back]));   // (measured once a page: every body is the same soldier)
// tier speeds: the average of its clips
const tierSpeed = t => t.reduce((s, n) => s + M[n].speed, 0) / t.length;
for (const k of ['stand', 'crouch']) SETS[k].speeds = SETS[k].tiers.map(tierSpeed);
console.log('[playground] clip speeds (m/s):', Object.fromEntries(Object.entries(SETS).map(([k, s]) => [k, s.speeds.map(v => v.toFixed(2))])), 'prone', M[PRONE.fwd].speed.toFixed(2), M[PRONE.back].speed.toFixed(2));
console.log('[playground] turns (deg):', Object.fromEntries(TURNS.map(n => [n, Math.round(M[n].turn / DEG)])));

/* ---- masks */
const UPPER = mask(lib, S, [[/^Hips$|UpLeg|Leg$|Foot|Toe/, 0], [/^Spine$/, 0.35], [/^Spine1$/, 0.7], [/.*/, 1]]);
const KNIFE_M = mask(lib, S, [[/^(Left|Right)(Shoulder|Arm|ForeArm|Hand)/, 1], [/^Spine2$/, 0.25], [/.*/, 0]]);   // the knife's stab: the arms, a little of the chest
const KNIFE_PRONE_M = mask(lib, S, [[/^Right(Shoulder|Arm|ForeArm|Hand)/, 1], [/.*/, 0]]);   // prone: the stabbing arm only (the clip's left-hand guard went 6 cm into the floor, 10 Dec)
const ARMS = mask(lib, S, [[/Shoulder|Arm|Hand/, 1]]);
// a throw: the right arm and the body throw; the left arm stays mostly in its ready place in front of the chest (the clips
// swing it high for balance, which looks like a flying arm, worst while the grenade is held)
// he found the whole upper body swinging too much (10 Dec): the spine and head keep little of the clip and the aim holds the torso
// to the target; the right arm alone does the throw
const THROW = mask(lib, S, [[/^Hips$|UpLeg|Leg$|Foot|Toe/, 0], [/^Spine$/, 0.08], [/^Spine1$/, 0.12], [/^Spine2$/, 0.2], [/^(Neck|Head)/, 0.15], [/^Left/, 0.15], [/^RightShoulder$/, 0.7], [/.*/, 1]]);

/* ============================================================ the guns (alpine.html 174-244) */
const RIFLE_GRIP = [0, -0.1, 0.073], RIFLE_FORE = [0, 0, -0.255];
const SPEC = { shotgun: { grip: [0, -0.014, 0.068], support: [0, 0.026, -0.3] }, sniper: { grip: [0, -0.04, 0.055], support: [0, 0.039, -0.27] } };
const SHARED = window.__BETA_GEO || (window.__BETA_GEO = {}), shared = (k, make) => SHARED[k] || (SHARED[k] = make());   // (a gun's shape is built once a page; each body has its own meshes over it)
const b64 = (s, Ty) => { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return new Ty(u.buffer); };
const GUNS = {};
async function loadGuns() {
  const game = await (window.__BETA_GUNS || (window.__BETA_GUNS = fetch('/beta/game-guns.json').then(r => r.json())));   // (once a page: every body draws the same guns)
  { // the rifle (the game's own PAC-9, its vertex colours and finishes; the game's surface-detail shader is not carried)
    const g = new T.Group(), parts = {};
    for (const [pi, p] of game.rifle.parts.entries()) {
      const geo = shared('rifle:' + pi, () => { const geo = new T.BufferGeometry();
      geo.setAttribute('position', new T.BufferAttribute(b64(p.pos, Float32Array), 3)); geo.setAttribute('normal', new T.BufferAttribute(b64(p.nrm, Float32Array), 3));
      if (p.col) geo.setAttribute('color', new T.BufferAttribute(b64(p.col, Float32Array), p.colSize));
      if (p.idx) geo.setIndex(new T.BufferAttribute(b64(p.idx, Uint32Array), 1));
      return geo; });
      const m = new T.Mesh(geo, new T.MeshStandardMaterial({ color: p.color, roughness: p.roughness, metalness: p.metalness, vertexColors: !!p.col })); m.castShadow = true;
      const pn = p.part || 'body';
      if (pn === 'body') g.add(m); else { if (!parts[pn]) { parts[pn] = { group: new T.Group(), rest: V3() }; g.add(parts[pn].group); } parts[pn].group.add(m); }
    }
    // the game's own points (wn): muzzle, sight (sightY, lensF), the magazine, the charging handle; the butt from the model
    GUNS.rifle = { group: g, parts, grip: V3(...RIFLE_GRIP), support: V3(...RIFLE_FORE), muzzle: V3(0, 0, -0.531), rate: 60 / 720, auto: true, zoom: 50,
      pts: { sight: V3(0, 0.069, -0.0285), butt: V3(0, -0.02, 0.34), mag: V3(0, -0.2, -0.085), port: V3(0, -0.06, -0.07), handle: V3(-0.026, 0.007, -0.078), eject: V3(0.023, 0.004, -0.028) } };
  }
  for (const id of ['shotgun', 'sniper']) {
    const [man, bin] = await shared('file:' + id, () => Promise.all([fetch(`/guns/${id}.json`).then(r => r.json()), fetch(`/guns/${id}.bin`).then(r => r.arrayBuffer())]));
    const shift = RIFLE_GRIP.map((v, a) => v - SPEC[id].grip[a]), tl = new T.TextureLoader();
    const tex = (f, srgb) => { if (!f) return null; const t = tl.load(`/guns/${f}`); t.flipY = false; t.anisotropy = 8; if (srgb) t.colorSpace = T.SRGBColorSpace; return t; };
    const mats = shared('mats:' + id, () => man.materials.map(m => m.glass ? new T.MeshStandardMaterial({ color: 0x05070a, roughness: 0.08, metalness: 0.9 }) : (() => { const orm = tex(m.orm); return new T.MeshStandardMaterial({ color: new T.Color(...m.color), map: tex(m.map, true), normalMap: tex(m.normal), roughnessMap: orm, metalnessMap: orm, roughness: m.orm ? 1 : m.roughness, metalness: m.orm ? 1 : m.metalness }); })()));   // (and its materials: their pictures load once)
    const g = new T.Group(), pad = n => (n + 3) & ~3, parts = {}, at3 = v => [v[0] + shift[0], v[1] + shift[1], v[2] + shift[2]];
    for (const [pi, p] of man.parts.entries()) {
      const geo = shared(id + ':' + pi, () => { let at = p.at; const geo = new T.BufferGeometry();
      const pos = new Float32Array(bin.slice(at, at + p.vertices * 12)); at += pad(p.vertices * 12);
      const nrm = new Int8Array(bin.slice(at, at + p.vertices * 3)); at += pad(p.vertices * 3);
      const uv = new Float32Array(bin.slice(at, at + p.vertices * 8)); at += pad(p.vertices * 8);
      const idx = p.wide ? new Uint32Array(bin.slice(at, at + p.indices * 4)) : new Uint16Array(bin.slice(at, at + p.indices * 2));
      for (let i = 0; i < pos.length; i += 3) { pos[i] += shift[0]; pos[i + 1] += shift[1]; pos[i + 2] += shift[2]; }
      geo.setAttribute('position', new T.BufferAttribute(pos, 3)); geo.setAttribute('normal', new T.BufferAttribute(nrm, 3, true)); geo.setAttribute('uv', new T.BufferAttribute(uv, 2)); geo.setIndex(new T.BufferAttribute(idx, 1));
      if (p.name === 'bolt' && man.points.boltAxis) { const ax = at3(man.points.boltAxis); geo.translate(-ax[0], -ax[1], -ax[2]); }
      return geo; });
      const m = new T.Mesh(geo, mats[p.material]); m.castShadow = true;
      // the moving parts (pump, bolt, magazine) in groups of their own; the bolt turns about the bore, so it sits on that line
      if (p.name === 'body' || p.name === 'stock') g.add(m);
      else {
        if (!parts[p.name]) { parts[p.name] = { group: new T.Group(), rest: V3() }; g.add(parts[p.name].group); }
        if (p.name === 'bolt' && man.points.boltAxis) { const ax = at3(man.points.boltAxis); parts.bolt.rest.set(...ax); parts.bolt.group.position.set(...ax); }   // (the shape itself was moved onto the bore once, where it was built)
        parts[p.name].group.add(m);
      }
    }
    const at = v => V3(v[0] + shift[0], v[1] + shift[1], v[2] + shift[2]), P = man.points;
    GUNS[id] = { group: g, parts, grip: V3(...RIFLE_GRIP), support: at(SPEC[id].support), muzzle: at(P.muzzle), rate: id === 'shotgun' ? 60 / 300 : 0.9, auto: false, zoom: id === 'sniper' ? 22 : 50, pellets: id === 'shotgun' ? 9 : 1,
      pts: { sight: at(P.sight), butt: at(P.butt), port: at(P.port), eject: at(P.eject), mag: at(P.port).add(V3(0, -0.03, 0.02)), boltAxis: P.boltAxis ? at(P.boltAxis) : null } };
  }
  { // the knife (the game's model, centred on its grip, blade along -Z, about 19 cm)
    const K = game.knife, geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.BufferAttribute(b64(K.pos, Float32Array), 3)); geo.setAttribute('normal', new T.BufferAttribute(b64(K.nrm, Float32Array), 3));
    geo.setAttribute('uv', new T.BufferAttribute(b64(K.uv, Float32Array), 2)); geo.setIndex(new T.BufferAttribute(b64(K.idx, Uint16Array), 1));
    const b = K.bbox, len = b[1][0] - b[0][0], ks = 0.25 / len;
    geo.translate(-(b[0][0] + len * 0.72), -(b[0][1] + b[1][1]) / 2, -(b[0][2] + b[1][2]) / 2); geo.scale(ks, ks, ks); geo.rotateY(-Math.PI / 2);
    // the whole knife in front of the palm along the gun's forward line (-Z), the handle's end at the grip, as the rifle's barrel
    // runs forward from the same grip
    geo.computeBoundingBox(); const kb = geo.boundingBox;
    geo.translate(RIFLE_GRIP[0] - (kb.min.x + kb.max.x) / 2, RIFLE_GRIP[1] - (kb.min.y + kb.max.y) / 2, RIFLE_GRIP[2] - kb.max.z + 0.04);
    const t = new T.TextureLoader().load(K.tex); t.colorSpace = T.SRGBColorSpace;
    const m = new T.Mesh(geo, new T.MeshStandardMaterial({ map: t, roughness: 0.45, metalness: 0.2, side: T.DoubleSide })); m.castShadow = true;
    const g = new T.Group(); g.add(m);
    GUNS.knife = { group: g, grip: V3(...RIFLE_GRIP), support: null, muzzle: V3(0, -0.1, -0.15), rate: 0.55, auto: false, zoom: 60, knife: true };
    KNIFE_TIP.set((kb.min.x + kb.max.x) / 2, (kb.min.y + kb.max.y) / 2, kb.min.z);
  }
}
await loadGuns();
const gunRoot = new T.Group(); scene.add(gunRoot);
for (const g of Object.values(GUNS)) { g.group.visible = false; gunRoot.add(g.group); }
const grenadeMesh = new T.Mesh(new T.SphereGeometry(0.045, 12, 8), new T.MeshStandardMaterial({ color: 0x3c4a32, roughness: 0.6 })); grenadeMesh.castShadow = true; grenadeMesh.visible = false; scene.add(grenadeMesh);
const flash = new T.Mesh(new T.SphereGeometry(0.07, 8, 6), new T.MeshBasicMaterial({ color: 0xffd9a0 })); flash.visible = false; scene.add(flash);

/* ============================================================ the grip (alpine.html 249-290) */
const palm = side => J(side + 'HandIndex2').getWorldPosition(V3()).lerp(J(side + 'HandThumb3').getWorldPosition(V3()), 0.5);
const pose = new Pose(lib.n), tmp = new Pose(lib.n), base = new Pose(lib.n), crouchPose = new Pose(lib.n);
lib.get('rifle_idle_aiming').sample(0, pose); apply(S, lib, pose); body.updateMatrixWorld(true);
const gunInHand = new T.Matrix4(), gunInLeft = new T.Matrix4(), leftPalmInHand = new T.Vector3(), rHandInGun = new T.Matrix4(), lHandInGun = new T.Matrix4(), lPalmInGun = new T.Vector3(), EYE_LOCAL = new T.Vector3(), POCKET_LOCAL = new T.Vector3(), GRIP_FINGERS = [];   // the gun as the right hand holds it; as the left holds it (while the right throws)
{
  const pr = palm('Right'), pl = palm('Left'), fwd = pl.clone().sub(pr).normalize();
  const up = V3(0, 1, 0).sub(fwd.clone().multiplyScalar(fwd.y)).normalize(), right = up.clone().cross(fwd).negate();   // gun +X right, +Y up, -Z forward
  const rot = new T.Matrix4().makeBasis(right, up, fwd.clone().negate());
  const gunW = rot.clone().setPosition(pr.clone().sub(V3(...RIFLE_GRIP).applyMatrix4(rot)));
  gunInHand.copy(J('RightHand').matrixWorld).invert().multiply(gunW);
  leftPalmInHand.copy(pl).applyMatrix4(J('LeftHand').matrixWorld.clone().invert());
  gunInLeft.copy(J('LeftHand').matrixWorld).invert().multiply(gunW);
  // the grip itself: every finger joint of both hands as the aiming pose holds the rifle (a clip's own fingers loosen and
  // re-grip; while a gun is held the hands keep this grip)
  for (const b of S.bones) if (/^(Right|Left)Hand(Thumb|Index|Middle|Ring|Pinky)\d$/.test(b.name)) GRIP_FINGERS.push([b, b.quaternion.clone()]);
  // for the handling below: each hand's bone, and the left palm, in the gun's own frame (all guns share the grip point)
  const inv = gunW.clone().invert();
  rHandInGun.copy(inv).multiply(J('RightHand').matrixWorld); lHandInGun.copy(inv).multiply(J('LeftHand').matrixWorld); lPalmInGun.copy(pl).applyMatrix4(inv);
  // the eyes: 7 cm above the head bone and 10 cm in front of it, kept in the head bone's own frame
  const fw = V3(-Math.sin(body.rotation.y), 0, -Math.cos(body.rotation.y));   // the way the body faces (the game's forward is -Z)
  // the shoulder pocket, where a butt meets the vest: the front-most point of the torso's own skin (vertices carried by the
  // spine, neck or collarbones) 0-8 cm in from the shoulder joint and 2-10 cm above it, kept in the upper chest bone's frame
  {
    const sh = J('RightArm').getWorldPosition(V3()), rgt = V3(-fw.z, 0, fw.x).negate().multiplyScalar(-1), up = V3(0, 1, 0), v = V3(), torso = new Set(['Spine', 'Spine1', 'Spine2', 'Neck', 'RightShoulder', 'LeftShoulder']);
    const right = V3(Math.cos(body.rotation.y), 0, -Math.sin(body.rotation.y));
    let best = -9;
    S.model.traverse(m => {
      if (!m.isSkinnedMesh || !m.geometry.attributes.skinIndex) return;
      const si = m.geometry.attributes.skinIndex, sw = m.geometry.attributes.skinWeight, n = m.geometry.attributes.position.count;
      for (let i = 0; i < n; i++) {
        let bw = 0, bi = -1; for (let k = 0; k < 4; k++) { const w = sw.getComponent(i, k); if (w > bw) { bw = w; bi = si.getComponent(i, k); } }
        if (!torso.has(m.skeleton.bones[bi] && m.skeleton.bones[bi].name)) continue;
        m.getVertexPosition(i, v); v.applyMatrix4(m.matrixWorld); const d = v.clone().sub(sh), R = d.dot(right), U = d.dot(up), F = d.dot(fw);
        if (R > -0.08 && R < 0 && U > 0.02 && U < 0.1) best = Math.max(best, F);
      }
    });
    const pk = sh.clone().addScaledVector(right, -0.04).addScaledVector(up, 0.06).addScaledVector(fw, best);
    POCKET_LOCAL.copy(pk).applyMatrix4(J('Spine2').matrixWorld.clone().invert());
    console.log('[playground] shoulder pocket: the vest front ' + (best * 100).toFixed(1) + ' cm in front of the shoulder joint');
  }
  EYE_LOCAL.set(0, 0.07, 0).addScaledVector(fw, 0.1).applyQuaternion(J('Head').getWorldQuaternion(new T.Quaternion()).invert());
}

/* ============================================================ state and overlays (alpine.html 293-311) */
const st = {
  pos: V3(0, 0, 0), vel: V3(), yaw: 0, bodyYaw: 0, pitch: 0, grounded: true,
  stance: 'stand', crouchT: 0, gun: 'rifle', ads: false, adsT: 0, sprint: false, sprintT: 0,
  phase: 0, idleT: 0, overlays: [], busy: null, dead: false, shoulder: 1, timeScale: 1, paused: false,
  cooldown: 0, recoil: 0, slash: 0, reload: 0, mag: 0, ammo: { rifle: 30, shotgun: 6, sniper: 5 }, back: null, sw: null, act: null, adsE: 0, fireW: 0, aimW: 1, leftW: 1, camPos: V3(), weights: [], rate: 1, hitbox: false,
  ct: { on: false, s: 0, base: 0, cur: 0, rate: 0, prevYaw: 0, moving: 0, slid: 0, outS: 0, outW: 0, aimW: 0 },   // TPP: the kneeling turn (crouchTurn)
};
const input = { keys: new Set(), mouse: { l: false, r: false }, cDown: -1, cUsed: false, test: null };

/* ---- overlays: a clip over the base pose. full: the whole body (with its travel turned into movement) or upper: the
   spine, arms and head only. They fade in and out with the eased curve. */
function play(name, opts = {}) {
  const c = lib.get(name);
  const o = { clip: c, name, t: opts.from || 0, w: 0, target: 1, full: !!opts.full, hold: !!opts.hold, fadeIn: opts.fadeIn ?? 0.12, fadeOut: opts.fadeOut ?? 0.2, speed: opts.speed || 1,
    end: opts.end ?? c.dur, onEnd: opts.onEnd, events: opts.events || [], root: opts.full && !c.loop, lastRoot: [0, 0], tag: opts.tag || name, done: false };
  if (o.root) { const r = c.rootAt(o.t); o.lastRoot = r; }
  st.overlays.push(o); return o;
}
const stop = (tag, fade) => { for (const o of st.overlays) if (o.tag === tag && !o.done) { o.target = 0; if (fade != null) o.fadeOut = fade; o.done = true; } };
const has = tag => st.overlays.some(o => o.tag === tag && !o.done);

/* ============================================================ weapons (alpine.html 384, 395-403, 411-442) */
function stopActions() { stop('reload', 0.15); stop('throw', 0.15); st.reload = 0; grenadeMesh.visible = false; }
function switchTick(dt) {
  const S0 = st.sw; if (!S0) return;
  S0.t += dt; st.cooldown = Math.max(st.cooldown, 0.05);
  if (S0.phase === 'holster' && (S0.t >= SWITCH.holster || GUNS[S0.from].knife)) {
    const fromGun = !GUNS[S0.from].knife;
    if (S0.to === st.back) st.back = fromGun ? S0.from : null; else if (fromGun) st.back = S0.from;
    restParts(GUNS[S0.from]); st.gun = S0.to; S0.phase = 'draw'; S0.t = 0; S0.fromKnife = !fromGun;
  } else if (S0.phase === 'draw' && S0.t >= SWITCH.draw) st.sw = null;
}
function grenade() {
  if (st.dead || st.busy || has('throw')) return;
  stop('reload', 0.1); st.reload = 0; st.sprint = false;
  const moving = Math.hypot(st.vel.x, st.vel.z) > 0.6;
  const name = st.stance === 'prone' ? 'throw_grenade_while_in_prone_position' : st.stance === 'crouch' ? 'throwing_grenade_while_crouched' : Math.hypot(st.vel.x, st.vel.z) > 3 ? 'throw_grenade_while_running' : 'throwing_a_grenade_while_walking';   // standing too: its upper body over the standing legs (the 'holding rifle aimed' clip bends the whole body oddly)
  const full = st.stance === 'prone' || (st.stance === 'crouch' && !moving);
  // only the throw: from the wind-up (the clip's pin pull before it is cut), held drawn back while G is held (cooking),
  // and a short follow-through after the release
  const c = lib.get(name), rel = M[name].release * c.dur, from = Math.max(0, rel - 0.6), hold = Math.max(from, rel - 0.18);
  st.throwing = true; grenadeMesh.visible = true;
  const o = play(name, { tag: 'throw', full, from, end: Math.min(c.dur, rel + 0.45), fadeIn: 0.15, fadeOut: 0.25, events: [[rel, () => { grenadeMesh.visible = false; }]]   /* TPP: the game throws the grenade itself */, onEnd: () => { st.throwing = false; } });
  o.holdAt = hold; st.cooking = true; st.pinT = st.idleT;   // the fuse runs from here (the game's cook)
}
// kind 'sniperHead': killed by a sniper's headshot. Mixamo's "Death From Front Headshot" (his file, 10 Dec) is kept for that
// alone, standing; every other death takes one of the rest
function die(kind) {
  if (st.dead) { // get up: back to standing where the body lies
    for (const o of st.overlays) { o.done = true; o.target = 0; o.fadeOut = 0.35; }
    st.dead = false; st.stance = 'stand'; st.crouchT = 0; st.busy = null; return;
  }
  stopActions(); st.dead = true; st.sprint = false;
  const list = st.stance === 'prone' ? ['dying_from_a_prone_position'] : st.stance === 'crouch' ? ['rifle_death_crouching_headshot_front'] :
    kind === 'sniperHead' ? ['death_from_front_headshot'] : ['rifle_death_from_the_front', 'rifle_death_from_the_back', 'rifle_death_from_back_headshot', 'rifle_death_from_right'];
  const name = list[Math.floor(Math.random() * list.length)];
  play(name, { full: true, hold: true, tag: 'death', fadeIn: 0.1 });
  st.deathName = name;
}
function hit() {
  if (st.dead) return;
  if (st.stance === 'prone') play('rifle_prone_hit_reaction', { tag: 'hit', fadeIn: 0.05, fadeOut: 0.2 });
  else play('getting_shot_while_running_with_an_aimed_rifle', { tag: 'hit', fadeIn: 0.04, fadeOut: 0.25, end: 0.55 });
}

/* ============================================================ aim (alpine.html 446-455) */
const ray = new T.Raycaster();
const aimCam = new T.PerspectiveCamera();
// how much of looking up and down the back takes when not aiming down the sights: half up, two thirds down; the gun follows
// the look by itself (readyM) and the arms and head do the rest. With all of it in the back, looking 60 degrees up arched him
// 70 degrees backward (10 Dec). Aiming down the sights it is all of it (the stock stays at the cheek).
// the back's share of a look up or down when not aiming down the sights: a third up, a fifth down. It had half (up) and two thirds (down), and
// looking 30 degrees down bent his back 20 forward, which on a chest turned 25 degrees off the aim also dropped the left
// shoulder 8 cm: his picture of 10 Dec, hunched forward and to one side. The head, the arms and the gun take the rest
const LOOK = { up: 0.35, down: 0.2, gunDown: 0.6 };   // gunDown: how much of a look down the low-ready gun follows. It already points down: following all of it, a look 30 down put it 45 down and folded the right forearm across the chest
const lookShare = () => lerp(st.pitch > 0 ? LOOK.up : LOOK.down, 1, easeS(st.adsE || 0));

/* ============================================================ the pose, each frame (alpine.html 521-831) */
const poses = Array.from({ length: 8 }, () => new Pose(lib.n)), idleP = new Pose(lib.n), idleQ = new Pose(lib.n), oP = new Pose(lib.n);
// the locomotion blend for a stance: idle, and the two nearest directions of the two tiers around the speed
function locomotion(out, set, speedNow, angle, aimed, dt, idleFix) {
  const list = []; st.weightsTmp = st.weightsTmp || [];
  // TPP (14 Dec): aimed is a weight, 0 to 1. The relaxed idle and the aiming one were swapped in one frame (a shot from the
  // hip, the sights up or down, a gun switch): the head jumped 4 to 7 cm and the hands 11 on every one of them
  const aw = aimed === true ? 1 : aimed ? +aimed : 0, idleName = aw > 0.5 ? set.aim : set.idle;
  if (aw >= 0.999) lib.get(set.aim).sample(st.idleT, idleP);
  else { lib.get(set.idle).sample(st.idleT, idleP); if (aw > 0.001) { lib.get(set.aim).sample(st.idleT, idleQ); mix(idleP, idleQ, easeS(aw)); } }
  if (idleFix) idleFix(idleP);   // TPP: the kneeling turn stands in for the crouch idle, so it blends with the walk exactly as the idle does
  if (speedNow < 0.004) { out.copy(idleP); return [[idleName, 1]]; }   // (TPP, 12 Dec: 0.05 until now. Slowing to a stop, the last 4 % of the walk was dropped in one frame: crouched, where the walk and the kneel are 60 cm apart at the back foot, that foot jumped 2 to 5 cm)
  // the tier pair
  const sp = set.speeds; let lo = -1, hi = 0, u;
  if (speedNow <= sp[0]) { lo = -1; hi = 0; u = speedNow / sp[0]; }
  else { hi = sp.findIndex(v => v >= speedNow); if (hi < 0) { hi = lo = sp.length - 1; u = 1; } else { lo = hi - 1; u = (speedNow - sp[lo]) / (sp[hi] - sp[lo]); } }
  // the direction pair
  let a = ((angle % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI), seg = a / (Math.PI / 4), d0 = Math.floor(seg) % 8, d1 = (d0 + 1) % 8, du = seg - Math.floor(seg);
  const names = [], ws = [];
  const addTier = (ti, w) => { if (w <= 0) return; if (ti < 0) { names.push(idleName); ws.push(w); return; } names.push(set.tiers[ti][d0], set.tiers[ti][d1]); ws.push(w * (1 - du), w * du); };
  if (lo === hi) addTier(hi, 1); else { addTier(lo, 1 - u); addTier(hi, u); }
  // keep them in step: one phase, moved on by the ground speed over the blended stride
  let stride = 0, wm = 0;
  names.forEach((n, i) => { if (n === idleName || ws[i] <= 0) return; stride += M[n].speed * lib.get(n).dur * ws[i]; wm += ws[i]; });
  stride = wm ? stride / wm : 1;
  st.phase = (st.phase + (st.grounded ? 1 : 0.12) * dt * speedNow / Math.max(stride, 0.2)) % 1;   // in the air the stride holds (a leap, one leg ahead)
  let natural = 0; names.forEach((n, i) => { if (n !== idleName) natural += M[n].speed * ws[i] / (wm || 1); });
  st.rate = natural > 0.05 ? speedNow / natural : 1;
  names.forEach((n, i) => {
    if (ws[i] <= 0) return;
    if (n === idleName) { list.push([idleP, ws[i]]); return; }
    const c = lib.get(n), ph = (st.phase + M[n].phase) % 1, p = poses[list.length] || new Pose(lib.n);
    c.sample(ph * c.dur, p); list.push([p, ws[i]]);
  });
  average(out, list);
  return names.map((n, i) => [n, ws[i]]).filter(x => x[1] > 0.01);
}
// sideways while prone (A/D): Mixamo has no side crawl, so it is made from his Prone Left / Right Turn with their turn taken out.
// A turn swings the arms one way and the legs the other, so a shuffle to the left takes its arms from the left turn and its legs
// from the right turn (each reaching left), and the whole body slides that way in step with them
const SIDE_UPPER = mask(lib, S, [[/^Hips$|UpLeg|Leg$|Foot|Toe/, 0], [/^Spine$/, 0.5], [/.*/, 1]]);
const SIDE_STRIDE = 0.3;   // metres slid in one cycle of the shuffle
const sideP = new Pose(lib.n), sideA = new Pose(lib.n), stillP = new Pose(lib.n);
function sidePose(out, left) {
  const arms = PT[left ? 'left' : 'right'], legs = PT[left ? 'right' : 'left'], j = lib.bones.indexOf(lib.hips);
  for (const [P0, o] of [[legs, out], [arms, sideA]]) {
    const t = st.sidePh * P0.clip.dur; P0.clip.sample(t, o);
    const q = new T.Quaternion().fromArray(o.q, j * 4).premultiply(new T.Quaternion().setFromAxisAngle(V3(0, 1, 0), -headingAt(P0, t)));
    q.toArray(o.q, j * 4); o.p[0] = idleP.p[0]; o.p[2] = idleP.p[2];
  }
  mix(out, sideA, 1, SIDE_UPPER, false);
  // reloading, the arms keep lying still (the turn clip's arms swung the left shoulder 8-14 cm out of reach of the belt, 10 Dec)
  if (st.sideRW > 0.01) mix(out, idleP, st.sideRW, SIDE_UPPER, false);
  return out;
}
const CRAWL = { rate: 2.4, lift: 0.04, elbow: 0.045, yawF: 0, yawB: 0, noAim: 1, carry: 1, gunYaw: 18, gunPitch: 4 };   // gunYaw: the carried gun's muzzle this far left of the body's line; gunPitch: up   // rate: the most the crawl clips are sped up; lift: the body raised when prone (m); elbow: an elbow's centre this far over the ground
function prone(out, fwdSpeed, dt, sideSpeed = 0) {
  lib.get(PRONE.idle).sample(st.idleT, idleP);
  st.sideRW = approach(st.sideRW || 0, st.reload ? 1 : 0, 8, dt);
  // TPP (14 Dec): the crawl comes in and goes out over about a fifth of a second, on speeds eased as the walk's are. It
  // followed the game's own speed, which is at full crawl two frames after the key: lying still to the whole crawl pose (or
  // the whole side shuffle, full at 0.1 m/s) in one or two frames, the head 9 to 17 cm and the hands 15 to 20 in a frame
  const pv = st.proneVel || (st.proneVel = [0, 0]), sT = Math.hypot(fwdSpeed, sideSpeed), rate = sT > Math.hypot(pv[0], pv[1]) ? 8 : 10;
  pv[0] = approach(pv[0], fwdSpeed, rate, dt); pv[1] = approach(pv[1], sideSpeed, rate, dt);
  const fE = pv[0], sE = pv[1], s = Math.hypot(fE, sE);
  // lying still: past 12 degrees off the aim, the real prone turn plays and its rotation turns the body
  // (TPP, 14 Dec: the turn is part of "lying still", which the crawl is blended over; the turn clip and the crawl were two
  // branches, swapped in one frame when a key was pressed in the middle of a turn)
  let stillW = [[PRONE.idle, 1]];
  {
    const diff = wrap(st.yaw - st.bodyYaw), want = sT < 0.05 && Math.abs(diff) > 12 * DEG && !st.busy && !st.dead;
    const T0 = PT[diff > 0 ? 'left' : 'right'];
    if (want && st.ptSide !== T0) { st.ptSide = T0; st.ptT = 0; }
    st.ptW = approach(st.ptW || 0, want ? 1 : 0, 10, dt);
    if (st.ptW < 0.02 || !st.ptSide) stillP.copy(idleP);
    else {
      const P0 = st.ptSide, speed = want ? clamp(Math.abs(diff) * 3 / Math.abs(P0.rate), 0.7, 2.0) : 1;
      const t0 = st.ptT, t1 = t0 + dt * speed * (want ? 1 : 0.5);
      // the body turns by the clip's own turn between the two moments (across the loop's end too), if there is room for it
      let dh = t1 < P0.clip.dur ? headingAt(P0, t1) - headingAt(P0, t0) : (P0.total - headingAt(P0, t0)) + headingAt(P0, t1 - P0.clip.dur);
      if (want && Math.sign(dh) === Math.sign(diff)) dh = Math.sign(dh) * Math.min(Math.abs(dh), Math.abs(diff));
      if (proneRoom(st.pos, st.bodyYaw + dh * st.ptW) < 0.02) { st.bodyYaw += dh * st.ptW; st.ptT = t1 % P0.clip.dur; }
      P0.clip.sample(st.ptT, poses[0]);
      // and the turn is taken out of the pose: the hips turned back by the clip's heading so far
      const hq = new T.Quaternion().setFromAxisAngle(V3(0, 1, 0), -headingAt(P0, st.ptT)), j = lib.bones.indexOf(lib.hips), q = new T.Quaternion().fromArray(poses[0].q, j * 4);
      q.premultiply(hq).toArray(poses[0].q, j * 4);
      average(stillP, [[idleP, 1 - st.ptW], [poses[0], st.ptW]]); stillW = [[PRONE.idle, 1 - st.ptW], [P0.name, st.ptW]];
    }
  }
  const n = fE >= 0 ? PRONE.fwd : PRONE.back, c = lib.get(n), fs = Math.abs(fE), ls = Math.abs(sE);
  const sw = ls / Math.max(fs + ls, 1e-6);   // how much of it is sideways; a slow shuffle still shows
  st.crawlMix = approach(st.crawlMix || 0, sT < 0.05 ? 0 : clamp(s / lerp(0.4, 0.1, sw), 0, 1), 9, dt);
  const w = easeS(st.crawlMix);
  if (w < 0.002) { out.copy(stillP); return stillW; }
  // the crawl clips carry him 0.21 m/s (forward) and 0.28 (back); at the game's 0.8 m/s that played the forward one 3.8 times
  // too fast, a whole crawl cycle every 0.6 s (10 Dec). No faster than CRAWL.rate: past it the elbows slip a little instead
  const cps = Math.min(fs / Math.max(M[n].speed * c.dur, 0.2), CRAWL.rate / c.dur);
  st.phase = (st.phase + dt * cps) % 1;
  st.sidePh = ((st.sidePh || 0) + dt * ls / SIDE_STRIDE) % 1;
  st.rate = sw > 0.5 ? ls / (SIDE_STRIDE / ((PT.left.clip.dur + PT.right.clip.dur) / 2)) : cps * c.dur;
  c.sample(st.phase * c.dur, poses[0]);
  if (sw > 0.01) { sidePose(sideP, sE < 0); mix(poses[0], sideP, sw); }
  average(out, [[stillP, 1 - w], [poses[0], w]]);
  const side = sE < 0 ? 'side left (turn clips)' : 'side right (turn clips)';
  return [...stillW.map(x => [x[0], x[1] * (1 - w)]), [n, w * (1 - sw)], [side, w * sw]].filter(x => x[1] > 0.01);
}

function animate(dt) {
  const vx = st.vel.x, vz = st.vel.z, speed = Math.hypot(vx, vz);
  // the move in the body's own frame: angle 0 forward, + to its right
  const f = V3(-Math.sin(st.bodyYaw), 0, -Math.cos(st.bodyYaw)), r = V3(Math.cos(st.bodyYaw), 0, -Math.sin(st.bodyYaw));
  const angle = Math.atan2(vx * r.x + vz * r.z, vx * f.x + vz * f.z), aimed = st.ads || (st.cooldown > 0 && !GUNS[st.gun].knife);
  st.idleT += dt;
  let w;
  // turning on the spot: the legs step as if walking sideways at the speed the feet travel round (about 35 cm out)
  // the clips' blend follows the speed eased (about a fifth of a second from standing to walking), not the body's own speed,
  // which the game's acceleration takes from 0 to 3.8 m/s in a tenth of a second: idle to run in two frames looked like a pop
  // TPP (12 Dec): crouched, slowing takes about twice as long (7.5 against 14): the crouch walk and the kneel are far apart
  // (the hips 21 cm, the back foot 60 cm), and at 14 the back leg went to its knee in under a tenth of a second, its foot at 10 m/s
  // TPP (14 Dec): the velocity the clips follow is eased whole, its direction with its speed (in the body's frame). Only the
  // speed was: the direction was the game's own, which swings from forward to sideways in a tenth of a second (15 to 20
  // degrees a frame: crouched and aiming, a foot went 13 cm in one frame on W to A), and at a stop it was the direction
  // of a speed of nothing
  { const av = st.animVel || (st.animVel = [0, 0]), rate = speed > Math.hypot(av[0], av[1]) ? 9 : lerp(14, 7.5, clamp(st.crouchT, 0, 1));
    av[0] = approach(av[0], vx * f.x + vz * f.z, rate, dt); av[1] = approach(av[1], vx * r.x + vz * r.z, rate, dt);
    st.animSpeed = Math.hypot(av[0], av[1]); if (st.animSpeed > 0.02) st.animAngle = Math.atan2(av[1], av[0]); }
  const mAngle = st.animAngle ?? angle;
  let lspeed = st.animSpeed, langle = mAngle;
  const tr = st.turnRate || 0;
  // TPP (14 Dec): the turn's side steps and the walk are blended as one velocity. They were switched in one frame: stopping
  // with the mouse still moving, the blend went from 80 % walking forward to 85 % idle and 15 % side step at once (the feet
  // 20 to 48 cm in a frame), and a turn that changed side swapped the left step for the right one
  const turning = st.stance !== 'prone' && speed < 0.3 && Math.abs(tr) > 0.25 && !st.busy && !st.dead;
  st.turnStepW = approach(st.turnStepW || 0, turning ? 1 : 0, 10, dt);
  if (st.turnStepW > 0.001) {
    const k = easeS(st.turnStepW), side = -clamp(tr * 0.35, -2.2, 2.2) * k, wk = st.animSpeed * (1 - k);   // (to his right: a turn to the left steps left)
    const vf = wk * Math.cos(mAngle), vr = wk * Math.sin(mAngle) + side;
    lspeed = Math.hypot(vf, vr); if (lspeed > 1e-4) langle = Math.atan2(vr, vf);
  }
  st.idleAimW = approach(st.idleAimW ?? (aimed ? 1 : 0), aimed ? 1 : 0, 12, dt);
  if (st.stance === 'prone') w = prone(base, vx * f.x + vz * f.z, dt, vx * r.x + vz * r.z);
  else {
    const ws = locomotion(base, SETS.stand, lspeed, langle, st.idleAimW, dt);
    w = ws;
    if (st.crouchT > 0.001) {
      // TPP (12 Dec): crouched, a turn on the spot is the kneeling turn (crouchTurnPose), not the crouch walk's side steps
      let wt = null; const wc = locomotion(crouchPose, SETS.crouch, st.animSpeed, mAngle, st.idleAimW, 0, p => { wt = crouchTurnPose(p, aimed, dt); });
      mix(base, crouchPose, st.crouchT); w = st.crouchT > 0.5 ? (wt ? [...wc, wt] : wc) : ws;
    }
  }
  st.weights = w;
  // overlays: full-body clips (turns, jumps, landings, stance changes) first, upper-body actions (reload, throw, hit) over
  // them, so a turn or a jump never wipes out a reload's arms
  let rootMove = [0, 0];
  const layered = [...st.overlays.filter(o => o.full), ...st.overlays.filter(o => !o.full)];
  for (const o of layered) {
    const prevT = o.t; o.t += dt * o.speed;
    if (o.holdAt != null && st.cooking && o.t > o.holdAt) o.t = o.holdAt;   // drawn back, waiting for G to be let go
    for (const ev of o.events) if (!ev.fired && o.t >= ev[0]) { ev.fired = true; ev[1](); }
    if (!o.done && !o.hold && o.t >= o.end - (o.full ? 0 : o.fadeOut * 0.6)) { o.done = true; o.target = 0; if (o.onEnd) o.onEnd(); }
    const rate = o.target > o.w ? 1 / Math.max(o.fadeIn, 0.01) : 1 / Math.max(o.fadeOut, 0.01);
    o.w = o.target > o.w ? Math.min(o.target, o.w + dt * rate) : Math.max(o.target, o.w - dt * rate);
    const t = Math.min(o.t, o.end);
    o.clip.sample(t, oP, o.root);
    if (o.tag === 'vault' && st.vault && st.vault.onto) oP.p[1] -= st.vault.rise;   // climbing: the character rises instead
    else if (o.tag === 'vault' && !st.vault && st.climbFade) oP.p[1] -= st.climbFade;
    if (o.root && o.tag === 'vault') { o.lastRoot = o.clip.rootAt(t); }
    else if (o.root) { const rr = o.clip.rootAt(t); rootMove[0] += (rr[0] - o.lastRoot[0]) * o.w; rootMove[1] += (rr[1] - o.lastRoot[1]) * o.w; o.lastRoot = rr; if (!o.done || o.w > 0) { /* hips stay over the body, the body travels */ } }
    const eased = o.w * o.w * (3 - 2 * o.w);
    if (o.full) mix(base, oP, eased); else mix(base, oP, eased, o.tag === 'throw' ? THROW : o.tag === 'slash' ? (st.stance === 'prone' ? KNIFE_PRONE_M : KNIFE_M) : UPPER, false);
  }
  st.overlays = st.overlays.filter(o => !(o.done && o.w <= 0));
  if (!st.vault && !has('vault') && !st.overlays.some(o => o.tag === 'vault')) st.climbFade = 0;
  // a full-body clip's travel moves the character (the model faces +Z, turned by the body's yaw)
  if (rootMove[0] || rootMove[1]) { const c = Math.cos(st.bodyYaw + Math.PI), s = Math.sin(st.bodyYaw + Math.PI); st.pos.x += rootMove[0] * c + rootMove[1] * s; st.pos.z += -rootMove[0] * s + rootMove[1] * c; }
  apply(S, lib, base);
}

/* ---- after the clips: aim the gun where the crosshair is, put the gun in the right hand, the left hand on the gun */
function solve(dt) {
  frameDt = dt; frameN++;
  // (TPP, 14 Dec: what is left of a vault's lift when the game ends it goes out over a tenth of a second; it went in one
  // frame, and landing from a window the hips dropped 13 cm on it. Lying or changing stance, st.gLift: see the end of solve)
  if (!st.vault) st.vaultYOut = approach(st.vaultYOut || 0, 0, 12, dt);
  body.position.copy(st.pos); body.position.y += (st.vault ? st.vaultY || 0 : st.vaultYOut) + (st.gLift || 0); body.rotation.y = st.bodyYaw;
  // lying down he is raised 4 cm: Mixamo's prone clips lie a slimmer body on the ground, and with his vest and belt the hips and
  // belly were 5 to 8 cm under the floor (10 Dec)
  // TPP (14 Dec): the lift follows the two stance clips (up as the chest comes down onto the ground, back down as he pushes
  // off it); it came only once he was down, so the clip's last moments lay 4 cm in the ground and then rose
  { const so = st.busy === 'down' || st.busy === 'up' ? st.overlays.find(o => o.tag === 'stance' && !o.done) : null;
    const want = so ? (st.busy === 'down' ? easeS(span(so.t, 1.0, 1.6)) : 1 - easeS(span(so.t, 0.3, 0.9))) : st.stance === 'prone' ? 1 : 0;
    st.proneW = approach(st.proneW || 0, want, so ? 16 : 8, dt); }
  body.position.y += CRAWL.lift * easeS(st.proneW);
  // through a window the one-hand vault leans its chest and planted arm toward the left side: the body passes 5 cm to its right
  if (st.vault && st.vault.win) {
    const [bx, bz, w, d] = st.vault.win, dep = Math.abs(w >= d ? st.pos.z - bz : st.pos.x - bx), u = clamp(1 - (dep - 0.15) / 0.6, 0, 1);
    body.position.addScaledVector(V3(Math.cos(st.bodyYaw), 0, -Math.sin(st.bodyYaw)), 0.05 * u * u * (3 - 2 * u));
  }
  body.updateMatrixWorld(true);
  const g = GUNS[st.gun];
  // both hands keep a firm grip while the gun is held (not throwing, vaulting or dead)
  knifeArms(dt);   // the knife out: arms down, the knife low in the right hand (no invisible rifle held up)
  // TPP (14 Dec): the left hand's fingers only while that hand is on the gun (st.leftW): lying down and getting up it is
  // flat on the ground, and curled round a rifle that was not in it its fingertips went 6 cm into the ground
  if (!st.dead && !st.throwing && !st.vault) { const kn = GUNS[st.gun].knife, lw = clamp(st.leftW ?? 1, 0, 1); if (!kn) for (const [b, q] of GRIP_FINGERS) { if (lw > 0.999 || b.name[0] === 'R') b.quaternion.copy(q); else if (lw > 0.001) b.quaternion.slerp(q, lw); } body.updateMatrixWorld(true); }
  restStance(dt);   // the legs and hips standing about (over the clip's twisted stance)
  crawlAlign(dt);   // the crawl clips lie along his line, not 20-30 degrees off it
  for (const [id, G] of Object.entries(GUNS)) G.group.visible = (id === st.gun && !(st.throwing && GUNS[st.gun].knife)) || id === st.back;
  // how much the spine aims: none sprinting, dead or in a stance change; some while reloading or throwing
  // crawling, the spine does not aim (unless he aims down the sights): the crawl's chest swings against its hips as he pulls,
  // and turning it to the crosshair as well twisted the chest 45 degrees against the hips, 84 at most (his "broken hip snake")
  const crawlOff = st.stance === 'prone' && !st.ads && !(st.fireW > 0.05) ? 1 - CRAWL.noAim * easeS(st.crawlW || 0) : 1;   // (firing brings the aim back)
  const want = (st.dead || st.busy ? 0 : st.sprintT > 0.5 ? 0 : st.throwing ? 0.85 : st.reload ? 0.4 : 1) * crawlOff;
  st.aimW = approach(st.aimW, want, 12, dt);
  const spine = ['Spine', 'Spine1', 'Spine2'].map(J), target = aimPoint();
  // what is aimed: the gun; but while throwing the right hand is the throwing arm, so the chest is aimed (bent toward the target
  // much less) and the spine stops chasing the throwing hand
  // TPP (14 Dec): and through a switch (the gun is on its way to or from the back, not in the hands) and while the knife's
  // arms are still on their way out. The two are eased into each other (st.chestAimW). They were swapped in one frame: the
  // frame the knife gave way to the rifle, "the gun" was two hands still hanging at his sides, pointing at the ground, and
  // the spine threw the chest back to aim it (the head 118 degrees off the chest and 10 cm down, for that frame)
  const chestAim = st.throwing || st.lowW > 0.5 || !!GUNS[st.gun].knife || !!st.sw || (st.knifeW || 0) > 0.15;   // the knife: the chest faces the target, not the blade
  st.chestAimW = approach(st.chestAimW ?? (chestAim ? 1 : 0), chestAim ? 1 : 0, 10, dt);
  const cw = g.knife ? 1 : easeS(st.chestAimW);
  const refGun = () => { const gm = gunMatrix(g, st.twoW ?? 1); return [V3().setFromMatrixPosition(gm), V3(0, 0, -1).transformDirection(gm)]; };
  const refChest = () => { const m = J('Spine2').matrixWorld; return [V3().setFromMatrixPosition(m), V3(0, 0, 1).transformDirection(m)]; };
  // the yaw (about up) and the pitch that bring a reference onto the target
  const turnFor = (ref, chest) => {
    const [gp, gf] = ref(), want = target.clone().sub(gp).normalize();
    let dy = wrap(Math.atan2(-want.x, -want.z) - Math.atan2(-gf.x, -gf.z));
    // how far the spine may aim: 45 degrees of twist (past it the feet turn), 70 up and 50 down (25 and 15 lying down)
    const lim = st.stance === 'prone' ? 0.5 : 45 * DEG; dy = clamp(dy, -lim, lim) * st.aimW;
    const pitchNow = Math.asin(clamp(gf.y, -1, 1)), pitchWant = st.stance === 'prone' ? clamp(Math.asin(clamp(want.y, -1, 1)), -15 * DEG, 25 * DEG) : clamp(Math.asin(clamp(want.y, -1, 1)), -50 * DEG, 70 * DEG);
    let dp = (pitchWant - pitchNow) * st.aimW * (chest || st.stance === 'prone' ? 1 : lookShare()); if (st.stance === 'prone') dp = clamp(dp, -0.25, 0.45);
    if (chest) dp = clamp(dp * 0.4, -12 * DEG, 12 * DEG);
    return [dy, dp];
  };
  for (let pass = 0; pass < 2; pass++) {
    const a = cw < 0.999 ? turnFor(refGun, false) : [0, 0], c = cw > 0.001 ? turnFor(refChest, true) : [0, 0];
    const dy = lerp(a[0], c[0], cw), dp = lerp(a[1], c[1], cw);
    for (const b of spine) {
      rotateWorld(T, b, new T.Quaternion().setFromAxisAngle(V3(0, 1, 0), dy / 3));
      b.updateMatrixWorld(true);
    }
    for (const b of spine) {
      const fG = cw < 0.999 ? refGun()[1] : null, fC = cw > 0.001 ? refChest()[1] : null;
      const gf2 = fG && fC ? fG.lerp(fC, cw) : fG || fC, ax = gf2.clone().cross(V3(0, 1, 0)).normalize();
      rotateWorld(T, b, new T.Quaternion().setFromAxisAngle(ax, dp / 3));
      b.updateMatrixWorld(true);
    }
  }
  squareChest(dt);   // the shoulders nearer square to the aim than the rifle clips' side-on chest
  backCurve(dt);   // less of the walk clips' hunch (after the aim, which would otherwise pitch it back in)
  peek(dt);   // TPP: Q / E, the game's eye to the side: the lean from the hips and spine (after the back is straightened, before the crouch drop, the foot locks and the gun)
  spineTwistLimit();   // TPP (14 Dec): the chest no further round on the hips than a back turns
  knifeHand();   // the knife's fist and, prone, the forearms on the ground (after the aim moved the arms)
  crouchDrop(dt);   // crouched, down to the game's crouch height (last of the body: measured where the head really ends up)
  // recoil and the knife's slash on the right arm
  // the shot's push through the body: the chest rocks back by the gun's kick, the head keeps level (less crouched, least prone)
  {
    const sc = (st.stance === 'prone' ? 0.3 : st.crouchT > 0.5 ? 0.75 : 1) * (1 - 0.3 * easeS(st.adsE || 0)), back = (kick.z.x * 2.4 + kick.p.x * 0.35) * sc;
    if (Math.abs(back) > 1e-4) {
      const ax = bodyR();
      rotateWorld(T, J('Spine1'), new T.Quaternion().setFromAxisAngle(ax, back * 0.4)); J('Spine1').updateMatrixWorld(true);
      rotateWorld(T, J('Spine2'), new T.Quaternion().setFromAxisAngle(ax, back * 0.6)); J('Spine2').updateMatrixWorld(true);
      rotateWorld(T, J('RightShoulder'), new T.Quaternion().setFromAxisAngle(V3(0, 1, 0), -kick.z.x * 2.5 * sc)); J('RightShoulder').updateMatrixWorld(true);
      rotateWorld(T, J('Head'), new T.Quaternion().setFromAxisAngle(ax, -back * 0.5)); J('Head').updateMatrixWorld(true);
    }
  }
  // the knife's stab straight ahead: the clip strikes from a chest turned side-on, so on his squared chest its arm went out to
  // his right (10 Dec). The right arm is turned about the vertical until the hand's line from the shoulder runs along the aim,
  // as far as the stab is in and the arm is out (a hand near the body is not swung round)
  { let slw = 0; for (const o of st.overlays) if (o.tag === 'slash') slw = Math.max(slw, o.w);
    if (slw > 0.01 && GUNS[st.gun].knife) {
      const sh = J('RightArm').getWorldPosition(V3()), v = J('RightHand').getWorldPosition(V3()).sub(sh); v.y = 0;
      const out = clamp((v.length() - 0.15) / 0.35, 0, 1), aimF = V3(-Math.sin(st.yaw), 0, -Math.cos(st.yaw));
      if (out > 0.01) { const q = new T.Quaternion().setFromUnitVectors(v.normalize(), aimF).slerp(new T.Quaternion(), 1 - slw * out); rotateWorld(T, J('RightArm'), q); J('RightArm').updateMatrixWorld(true); }
    }
  }
  // foot locks: a foot the pose puts on the ground, while the character is not travelling on its own, stays where it was set
  // down (the leg bends to it), so blending between clips (landing into idle, turns, stance changes) never drags a planted
  // foot. A lock lets go when the clip lifts that foot, when the character moves, and in the air, prone, dead or vaulting.
  windowSqueeze();
  if (st.vault && st.vault.win) { armOutOfTorso('Right'); if (!st.vault.handL) armOutOfTorso('Left'); }
  plantHand();   // TPP: through a window the planted hand goes where the game plants it (on the sill)
  holdTop();   // TPP (14 Dec): over anything else the clip's planted hands are held on this thing's top
  handsOnTop();   // TPP (14 Dec): and in every vault a hand that is at the top is on it, not over it, beside it or in it
  legsOverTop();   // TPP (14 Dec): the legs folded over the top where the clip's own swing would go through it
  solesOnFloor();   // TPP: between two poses, no foot under the ground (before the locks, so none is held down there)
  footLocks(dt);
  feetOnFloor();   // last of the legs: no toe under the ground
  legLimits();   // TPP (14 Dec): and nothing a knee or an ankle cannot do
  // the gun, carried by the right hand; while the right hand throws, by the left (each throw clip keeps the rifle in it),
  // blended across as the throw comes in and goes out
  // the gun: rifle, shotgun and sniper by their own handling (handleGun); the knife and a gun let go of by the clip's right hand
  const H = handleGun(dt, g, target);
  // a throw counts until its clip has mostly faded: marked over at once, the prone throw's rolled-up chest carried the rifle's
  // prone hold 60 cm up over his head (10 Dec)
  let throwW = 0; for (const o of st.overlays) if (o.tag === 'throw') throwW = Math.max(throwW, o.w);
  const throwing = st.throwing || throwW > 0.2;
  // the gun comes back to the hands over the last 0.2 s of a climb, as he finishes standing up
  const vaultHold = !!st.vault && st.vault.kind !== 'hop' && !(st.vault.onto && st.vault.t > st.vault.end - 0.2);   // (TPP, 14 Dec: not in a hop: the rifle stays in his hands)
  const free = !H || st.dead || vaultHold || throwing;
  // (TPP, 14 Dec: after a vault the hands come back to the gun at half the speed: from the sill to the rifle in three
  // frames, the left hand went 25 cm in one of them)
  st.vaultOutT = Math.max(0, (st.vaultOutT || 0) - dt); const vs = st.vaultOutT > 0 && !st.vault ? 0.5 : 1;
  st.heldW = approach(st.heldW ?? 1, free ? 0 : 1, 14 * vs, dt);
  st.twoW = approach(st.twoW ?? 1, g.knife || throwing || st.dead || vaultHold ? 0 : 1, 14 * vs, dt);
  // slung across the back while both arms are busy without it (vaulting)
  st.slingW = approach(st.slingW || 0, vaultHold ? 1 : 0, 12 * vs, dt);
  // while the right hand throws, the left hand holds the rifle low by its grip, muzzle forward and down
  st.lowW = approach(st.lowW || 0, throwing && !g.knife && !st.vault ? 1 : 0, 12, dt);
  // into and out of the low hold the gun goes straight between the low hold and its own hold: carried by the right hand it
  // followed the throwing arm up over his head as a prone throw ended (10 Dec); the hand reaches for the gun instead
  let gm = H ? blendM(J('RightHand').matrixWorld.clone().multiply(gunInHand), H.G, st.lowW > 0.001 ? 1 : st.heldW) : g.knife ? knifeM(g) : gunMatrix(g, st.twoW);
  if (!H && st.twoW > 0.98) { gunInHand.copy(J('RightHand').matrixWorld).invert().multiply(gm); }
  if (st.slingW > 0.001) gm = blendM(gm, slingMatrix(g), easeS(st.slingW));
  // TPP (14 Dec): dead, the rifle comes to rest on the ground. It stayed rigid in the falling hand, however that hand ended:
  // the muzzle 14 cm through the ground. As the hand comes down (under 45 cm) the gun lies over onto its side, flat, at the
  // hand, and nothing of it is under the ground on the way
  if (st.dead && g.pts) {
    const grip = g.grip.clone().applyMatrix4(gm);
    st.deadGunW = approach(st.deadGunW || 0, grip.y - st.pos.y < 0.45 ? 1 : 0, 5, dt);
    const d = V3(0, 0, -1).transformDirection(gm); d.y = 0; if (d.lengthSq() < 1e-4) d.copy(bodyF()); d.normalize();
    const X = V3(0, 1, 0), Z = d.clone().negate(), flat = new T.Matrix4().makeBasis(X, Z.clone().cross(X).normalize(), Z); flat.setPosition(grip.clone().setY(st.pos.y + 0.03).sub(g.grip.clone().applyMatrix4(flat)));   // (on the ground: its middle line 3 cm up, lying on its side)
    gm = blendM(gm, flat, easeS(st.deadGunW));
    const low = Math.min(...[g.muzzle, g.pts.butt, g.pts.mag.clone().add(V3(0, -0.05, 0)), g.pts.sight].map(p => p.clone().applyMatrix4(gm).y)) - (st.pos.y + 0.015);
    if (low < 0) gm.premultiply(new T.Matrix4().makeTranslation(0, -low, 0));
  } else st.deadGunW = 0;
  if (st.lowW > 0.001 && g.pts) gm = blendM(gm, lowMatrix(g), easeS(st.lowW));   // TPP: not the knife (no magazine or butt: a throw that ended with the knife out threw here)
  // switching: the old gun up in front of the right shoulder and over onto the back; the new one off the back the same way
  let rightW = H ? st.heldW : 0, swLeft = 1;
  if (st.sw) {
    const S0 = st.sw, k = S0.phase === 'holster' ? S0.t / SWITCH.holster : S0.t / SWITCH.draw;
    if (g.pts) {
      // TPP (14 Dec): lying down the gun goes by his right side (level, beside the shoulder, clear of the ground), not up in
      // front of a chest that is on the ground, and the hand lets go of it there
      const lying = (st.proneW || 0) > 0.5, pres = lying ? besideM(g) : presentM(g);
      if (S0.phase === 'holster') { gm = k < 0.45 ? blendM(gm, pres, easeS(k / 0.45)) : blendM(pres, stowM(g), easeS((k - 0.45) / 0.55)); rightW = lying ? 1 - easeS(span(k, 0.3, 0.6)) : 1 - easeS(span(k, 0.7, 1)); }
      else { gm = k < 0.55 ? blendM(stowM(g), pres, easeS(k / 0.55)) : blendM(pres, gm, easeS((k - 0.55) / 0.45)); rightW = lying ? easeS(span(k, 0.45, 0.8)) : easeS(span(k, 0, 0.3)); }
    }
    swLeft = S0.phase === 'draw' && g.pts ? easeS(span(k, 0.45, 0.85)) : 0;   // the left hand meets the new gun as the draw ends   // (TPP, 14 Dec: there a little before the end, 0.6 to 1 until now: still a fifth short of the gun when the switch's own arm let go, the hand jumped 9 cm on that frame)
  }
  const setGunM = (G0, M) => { M.decompose(G0.group.position, G0.group.quaternion, G0.group.scale); G0.group.updateMatrixWorld(true); };
  setGunM(g, gm);
  if (st.back && st.back !== st.gun && GUNS[st.back]) { const B0 = GUNS[st.back]; restParts(B0); setGunM(B0, st.dead ? backDrop(B0, dt) : (st.backDrop = null, stowM(B0))); }
  // the right hand on the grip (or on the sniper's bolt knob while it works the bolt)
  if (rightW > 0.001 && !g.knife) {
    let RH = gm.clone().multiply(rHandInGun);
    const boltHand = H && st.gun === 'sniper' ? Math.max(H.act ? H.act.hand : 0, H.rp && st.reload.bolt ? st.reload.bolt.hand : 0) : 0;
    st.boltHand = boltHand;
    if (boltHand > 0.001 && g.parts.bolt) {
      const bg = g.parts.bolt.group, knob = V3(0.041, -0.0335, 0.002).applyEuler(new T.Euler(0, 0, bg.rotation.z)).add(bg.position).add(V3(-0.02, -0.035, 0.07)).sub(g.grip);
      RH = blendM(RH, gm.clone().multiply(new T.Matrix4().makeTranslation(knob.x, knob.y, knob.z)).multiply(rHandInGun), boltHand);
    }
    const pole = J('RightForeArm').getWorldPosition(V3()).add(V3(0, -0.3, 0)).addScaledVector(bodyR(), 0.12);
    switchArm('Right', 1);   // between the guns the right arm moves as the switch clips do (the IK below takes it onto a gun)
    armTo('Right', RH, rightW, pole);
  } else switchArm('Right', 1);
  // TPP (14 Dec): a hand on its way to or from the gun does not go through the body (a switch, the end of a vault: the
  // wrist passed 4 to 12 cm inside the chest on the straight line between the two)
  const armsFree = !st.dead && !st.busy && st.stance !== 'prone' && !st.proneMode && !(st.vault && st.vault.win);
  if (armsFree && rightW < 0.999) armOutOfTorso('Right');
  if (H && st.heldW > 0.98 && !st.sw) gunInHand.copy(J('RightHand').matrixWorld).invert().multiply(gm);
  // the left hand on the gun's support (the pump, where the pump is), or where the reload takes it
  const leftWant = g.knife || throwing || st.dead || (st.busy && !(st.busy === 'vault' && !vaultHold)) || vaultHold ? 0 : swLeft;
  st.leftW = approach(st.leftW, leftWant, 14 * vs, dt);
  switchArm('Left', 1);   // off the gun while switching: the switch clips' left arm (the IK below blends back onto the gun)
  if (armsFree && st.sw && st.leftW <= 0.01) armOutOfTorso('Left');
  shellMesh.visible = false;
  if (st.leftW > 0.01 && g.support) {
    let pt = g.support.clone(), turn = 0;
    if (g.parts && g.parts.pump) pt.z += g.parts.pump.group.position.z - g.parts.pump.rest.z;
    if (H && H.rp) { pt = H.rp.left; turn = H.rp.turn || 0; }
    const handM = q => gm.clone().multiply(new T.Matrix4().makeTranslation(q.x, q.y, q.z)).multiply(new T.Matrix4().makeRotationX(turn * DEG)).multiply(new T.Matrix4().makeTranslation(-lPalmInGun.x, -lPalmInGun.y, -lPalmInGun.z)).multiply(lHandInGun);
    let LM = handM(pt);
    // out of reach (aiming the long guns at full stretch, or a reload's first and last moments on the pump): the hand slides back
    // along the gun, never stops short of it in the air
    {
      const sh = J('LeftArm').getWorldPosition(V3()), reach = (sh.distanceTo(J('LeftForeArm').getWorldPosition(V3())) + J('LeftForeArm').getWorldPosition(V3()).distanceTo(J('LeftHand').getWorldPosition(V3()))) * 0.995;
      const over = sh.distanceTo(V3().setFromMatrixPosition(LM)) - reach;
      if (over > 0) { pt = pt.clone(); pt.z += Math.min(st.gun === 'shotgun' ? 0.09 : 0.13, over * 1.1); LM = handM(pt); }   // the shotgun's pump is 15 cm long: the hand stays on it   // (TPP, 14 Dec: 13 cm for the rifle and the sniper, 8 until now: leaning right on the kneel the arm was out straight and the palm still 3 to 5 cm short of the gun)
      // still out of reach after the slide (the shotgun fired from the hip looking up, once the back stood upright sideways:
      // 3 to 5 cm short, 10 Dec): the shoulder comes forward for the rest, as a real one does, at most 25 degrees at the collar bone
      const tg = V3().setFromMatrixPosition(LM), left = sh.distanceTo(tg) - reach;
      if (left > 0 && !window.__noShoulderReach) {
        const cl = J('LeftShoulder'), cp = cl.getWorldPosition(V3()), a = sh.clone().sub(cp), len = a.length(), b = tg.clone().sub(cp).normalize();
        const full = new T.Quaternion().setFromUnitVectors(a.normalize(), b), ang = 2 * Math.acos(Math.min(1, Math.abs(full.w)));
        if (ang > 1e-4) { rotateWorld(T, cl, new T.Quaternion().slerp(full, Math.min(1, Math.min(25 * DEG, left * 1.5 / len) / ang) * st.leftW)); cl.updateMatrixWorld(true); }
      }
    }
    st.leftWant = pt.clone().applyMatrix4(gm);   // for the checks: where the left palm should be
    const pole = J('LeftForeArm').getWorldPosition(V3()).add(V3(0, -0.3, 0)).addScaledVector(bodyR(), -0.15);
    armTo('Left', LM, st.leftW, pole, H && H.rp ? H.rp.free || 0 : 0);
    if (armsFree && st.leftW < 0.999) armOutOfTorso('Left');
    if (H && H.rp && H.rp.shell) { shellMesh.visible = true; shellMesh.position.copy(palm('Left')); shellMesh.quaternion.setFromRotationMatrix(gm).multiply(new T.Quaternion().setFromAxisAngle(V3(1, 0, 0), Math.PI / 2)); }
  }
  // looking at the hands while reloading
  if (H && H.rp && H.rp.look && H.rp.lookW > 0.01) {
    const head = J('Head'), hp = head.getWorldPosition(V3()), want = H.rp.look.clone().applyMatrix4(gm).sub(hp).normalize(), now = eyeWorld().sub(hp).normalize();
    rotateWorld(T, head, new T.Quaternion().setFromUnitVectors(now, want).slerp(new T.Quaternion(), 1 - 0.45 * H.rp.lookW)); head.updateMatrixWorld(true);
  }
  if (st.throwing && grenadeMesh.visible) grenadeMesh.position.copy(palm('Right'));
  // TPP (14 Dec): lying, or getting down or up: no knee, elbow, wrist or fingertip under the ground. Half-way between two
  // clips (a sprint into the lie-down, the crawl into the shuffle) and at a reload's reach a joint was 1 to 3 cm under it
  // for a moment. The whole body is raised by what is missing (st.gLift, from the next frame, 6 cm at most) and let
  // down again slowly once nothing is under
  { const lying = !st.dead && (st.stance === 'prone' || st.busy === 'down' || st.busy === 'up'); let need = 0;
    if (lying) { let low = 9; for (const n of GROUND_JOINTS) low = Math.min(low, J(n).getWorldPosition(V3()).y); need = Math.max(0, st.pos.y + 0.005 - low); }
    st.gLift = need > 0 ? Math.min(0.06, (st.gLift || 0) + need * (1 - Math.exp(-25 * dt))) : approach(st.gLift || 0, 0, lying ? 1.2 : 8, dt); }
}
const GROUND_JOINTS = ['LeftLeg', 'RightLeg', 'LeftForeArm', 'RightForeArm', 'LeftHand', 'RightHand', 'LeftHandIndex4', 'RightHandIndex4', 'LeftHandThumb4', 'RightHandThumb4'];

/* ============================================================ clip moments, knife, prone turns, vault clips and what is ahead (alpine.html 836-975) */
const JM = (() => {
  const save = [body.position.clone(), body.rotation.y]; body.position.set(0, 0, 0); body.rotation.y = 0;
  const feet = (name, t) => { lib.get(name).sample(t, pose); apply(S, lib, pose); body.updateMatrixWorld(true); return Math.min(...['LeftToeBase', 'RightToeBase', 'LeftFoot', 'RightFoot'].map(n => J(n).getWorldPosition(V3()).y)); };
  const up = lib.get('rifle_jump_up'), down = lib.get('rifle_jump_down');
  let off = up.dur * 0.75; for (let t = up.dur * 0.3; t < up.dur; t += 1 / 60) if (feet('rifle_jump_up', t) > 0.04) { off = t; break; }
  let touch = down.dur * 0.4; for (let t = 0; t < down.dur; t += 1 / 60) if (feet('rifle_jump_down', t) < 0.03) { touch = t; break; }
  // the running jump (Mixamo's rifle 'Jump Forward'): where its feet leave and come back down
  const run = {};
  for (const n of ['rifle_jump_forward']) {
    const c = lib.get(n); let o = null, d = null;
    for (let t = 0; t < c.dur; t += 1 / 60) { const h = feet(n, t); if (o == null && h > 0.05) o = t; else if (o != null && t > o + 0.2 && h < 0.03) { d = t; break; } }
    run[n] = { off: o ?? 0.1, touch: d ?? c.dur * 0.8 };
  }
  // the knife's stab ('Stab With The Rear Hand And Fore Grip'): the moment the right hand is furthest out in front
  let peak = 0, reach = -9; { const c = lib.get('knife_stab_rear_fore');
    for (let t = 0; t < c.dur; t += 1 / 60) { c.sample(t, pose); apply(S, lib, pose); body.updateMatrixWorld(true); const d = J('Spine2').getWorldPosition(V3()).z - J('RightHand').getWorldPosition(V3()).z; if (d > reach) { reach = d; peak = t; } } }
  body.position.copy(save[0]); body.rotation.y = save[1];
  console.log('[playground] jump: feet leave at', off.toFixed(2), 's of jump_up; touch down at', touch.toFixed(2), 's of jump_down; running', JSON.stringify(run), '; stab reach', reach.toFixed(2), 'm at', peak.toFixed(2), 's');
  return { off, touch, run, stab: peak };
})();

/* ---- the knife in the hand (10 Dec, he: "the knife holding wrist is so bad"): it sat as a rifle's pistol grip does, under an
   open hand and pointing at the floor. Now the hand holds it as Mixamo's knife stab does at full reach: that clip's wrist and
   fist, and the knife across the fist with the blade along the strike (shoulder to hand there) and its back toward the thumb. */
const KH = (() => {
  const save = [body.position.clone(), body.rotation.y]; body.position.set(0, 0, 0); body.rotation.y = 0;
  lib.get('knife_stab_rear_fore').sample(JM.stab, pose); apply(S, lib, pose); body.updateMatrixWorld(true);
  const H = J('RightHand').matrixWorld, inv = H.clone().invert(), hp = J('RightHand').getWorldPosition(V3());
  // across the palm toward the thumb (the handle's line in a fist), tipped 10 degrees toward the fingers: the blade comes out of
  // the thumb side, square to the forearm; along the strike it pointed at the floor with the arm down (10 Dec)
  const fing = J('RightHandIndex1').getWorldPosition(V3()).sub(hp).normalize(), th = J('RightHandThumb1').getWorldPosition(V3()).sub(hp);
  const across = th.sub(fing.clone().multiplyScalar(th.dot(fing))).normalize();
  const blade = across.clone().multiplyScalar(Math.cos(10 * DEG)).addScaledVector(fing, Math.sin(10 * DEG)).normalize();
  const strike = hp.clone().sub(J('RightArm').getWorldPosition(V3())).normalize();
  const up = fing.clone().negate().sub(blade.clone().multiplyScalar(-fing.dot(blade))).normalize();   // the back of the blade toward the wrist side
  const out = { bL: blade.clone().transformDirection(inv), uL: up.transformDirection(inv), aL: palm('Right').applyMatrix4(inv), q: [], strikeDeg: Math.acos(clamp(blade.dot(strike), -1, 1)) / DEG };
  for (const b of S.bones) if (/^RightHand./.test(b.name)) out.q.push([b, b.quaternion.clone()]);   // the fingers' fist (the wrist is the arm's own)
  body.position.copy(save[0]); body.rotation.y = save[1];
  console.log('[playground] knife: blade', out.strikeDeg.toFixed(0), 'degrees off the strike line at full reach');
  return out;
})();
function knifeM(g) {
  const H = J('RightHand').matrixWorld, z = KH.bL.clone().transformDirection(H).negate(), u = KH.uL.clone().transformDirection(H);
  const x = u.clone().cross(z).normalize(), y = z.clone().cross(x);
  const rot = new T.Matrix4().makeBasis(x, y, z);
  return rot.setPosition(KH.aL.clone().applyMatrix4(H).sub(g.grip.clone().applyMatrix4(rot)));
}

/* ------------------------------------------------------------------ prone turning: Mixamo's Prone Left / Right Turn really turn the
   body (about 41 and 44 degrees a cycle). The turn is taken out of the pose and given to the character instead, so arms and
   legs crawl round exactly as fast as the body turns; the clip plays faster the further the aim is from the body. */
const PT = (() => {
  const save = [body.position.clone(), body.rotation.y]; body.position.set(0, 0, 0); body.rotation.y = 0;
  const out = {};
  for (const [k, name] of [['left', 'prone_turn_left'], ['right', 'prone_turn_right']]) {
    const c = lib.get(name), N = c.frames - 1, h = [];
    for (let i = 0; i <= N; i++) {
      c.sample(c.dur * i / N, pose); apply(S, lib, pose); body.updateMatrixWorld(true);
      const a = J('Hips').getWorldPosition(V3()), b = J('Neck').getWorldPosition(V3());
      h.push(Math.atan2(b.x - a.x, b.z - a.z));
    }
    for (let i = 1; i <= N; i++) { while (h[i] - h[i - 1] > Math.PI) h[i] -= 2 * Math.PI; while (h[i] - h[i - 1] < -Math.PI) h[i] += 2 * Math.PI; }
    const h0 = h[0]; for (let i = 0; i <= N; i++) h[i] -= h0;
    out[k] = { name, clip: c, h, total: h[N], rate: h[N] / c.dur };
  }
  body.position.copy(save[0]); body.rotation.y = save[1];
  console.log('[playground] prone turns (deg a cycle):', Math.round(out.left.total / DEG), Math.round(out.right.total / DEG));
  return out;
})();
const headingAt = (T0, t) => { const f = clamp(t / T0.clip.dur, 0, 1) * (T0.h.length - 1), i = Math.min(T0.h.length - 2, Math.floor(f)), u = f - i; return T0.h[i] * (1 - u) + T0.h[i + 1] * u; };

/* ------------------------------------------------------------------ TPP (12 Dec): turning on the spot while crouched.
   Crouched and standing still he kneels (Mixamo's crouch idle: the right knee on the ground). Until 12 Dec a turn on the spot
   mixed that kneel with the crouch walk's sideways steps by how fast the mouse went: two unlike poses (hips at 46 cm and at
   70 cm) half and half, so the back leg hung between kneeling and walking, the knee slid and a foot went under the ground
   (his "the crouching leg is still a problem"; measured: a foot 9 cm under the floor, 22 cm jumps in a frame).
   Now the legs are Mixamo's own Rifle Crouching Turn 90 Left / Right: each starts in the kneel and ends in the same kneel a
   quarter turn round, the feet planted as the actor planted them. The clip is not played by the clock: its time follows the
   aim, forward or backward, so the legs step exactly as fast as he turns; and the clip's own turn is taken out of the pose
   and given to the body instead (as the prone turn does), so in the world the feet stay where the clip put them.
   He rests only where the actor's feet were both down: the kneel itself (the pelvis free to turn with the aim while both
   feet stay planted, as far as each clip goes before a foot lifts: 23 degrees to the left, 3 to the right), the half-way
   stances of each clip, and the kneel a quarter turn on. Between those the spine takes the aim.
   A clip's time is signed here: + along the left turn, - along the right turn; 0 is the kneel.
   twist: the last frame before a foot lifts; rests: frames with both feet down (measured frame by frame, 12 Dec).   */
const CT = (() => {
  const save = [body.position.clone(), body.rotation.y]; body.position.set(0, 0, 0); body.rotation.y = 0;
  const f = V3(), q = new T.Quaternion();
  const out = { step: 1.5, max: 3.4, lag: 38 * DEG, hyst: 4 * DEG, fade: 0.18 };   // step, max: the slowest and the fastest the clip is played toward a rest (1 = as recorded, 71 degrees a second); lag: how far the aim may lead the legs before the kneel is turned bodily (a flick); fade: seconds the turn's pose takes to let go when he moves off
  for (const [k, name, twist, rests] of [['left', 'rifle_crouching_turn_90_left', 4, [19]], ['right', 'rifle_crouching_turn_90_right', 3, [11, 26]]]) {
    const c = lib.get(name), N = c.frames - 1, h = [];
    for (let i = 0; i <= N; i++) { c.sample(c.dur * i / N, pose); apply(S, lib, pose); body.updateMatrixWorld(true); J('Hips').getWorldQuaternion(q); f.set(0, 0, 1).applyQuaternion(q); h.push(Math.atan2(f.x, f.z)); }
    for (let i = 1; i <= N; i++) { while (h[i] - h[i - 1] > Math.PI) h[i] -= 2 * Math.PI; while (h[i] - h[i - 1] < -Math.PI) h[i] += 2 * Math.PI; }
    const h0 = h[0]; for (let i = 0; i <= N; i++) h[i] -= h0;
    out[k] = { name, clip: c, h, N, twistN: twist, twist: c.dur * twist / N, rests: rests.map(i => c.dur * i / N) };
  }
  body.position.copy(save[0]); body.rotation.y = save[1];
  const L = out.left, R = out.right;
  // the hips' turn at a (signed) time of the turn, radians, + to the left
  out.hAt = s => { const side = s >= 0 ? L : R, x = clamp(Math.abs(s) / side.clip.dur, 0, 1) * side.N, i = Math.min(side.N - 1, Math.floor(x)), u = x - i; return side.h[i] * (1 - u) + side.h[i + 1] * u; };
  // the time at which the pelvis has turned by a, inside the kneel's own reach (both feet still planted)
  out.homeTime = a => {
    const side = a >= 0 ? L : R, sg = a >= 0 ? 1 : -1;
    for (let i = 0; i < side.twistN; i++) { const a0 = side.h[i], a1 = side.h[i + 1]; if (a1 !== a0 && (a - a0) * (a - a1) <= 0) return sg * side.clip.dur * (i + (a - a0) / (a1 - a0)) / side.N; }
    return Math.abs(a) < 1e-6 ? 0 : sg * side.twist;
  };
  // where he may rest, in order round from right to left: [time from, time to] and the pelvis's turn at each end
  const spot = (s0, s1) => ({ s0, s1, h0: out.hAt(s0), h1: out.hAt(s1) });
  out.spots = [spot(-R.clip.dur, -R.clip.dur), ...R.rests.slice().reverse().map(t => spot(-t, -t)), spot(-R.twist, L.twist), ...L.rests.map(t => spot(t, t)), spot(L.clip.dur, L.clip.dur)];
  out.home = R.rests.length + 1;
  out.nat = (Math.PI / 2) / L.clip.dur;
  const ends = [out.hAt(L.clip.dur) / DEG, out.hAt(-R.clip.dur) / DEG];
  console.log('[tpp] crouch turns (deg): ' + ends.map(v => v.toFixed(1)).join(', ') + '; rests at ' + out.spots.map(p => (p.h0 / DEG).toFixed(0) + (p.h1 !== p.h0 ? '..' + (p.h1 / DEG).toFixed(0) : '')).join(', '));
  if (Math.abs(ends[0] - 90) > 4 || Math.abs(ends[1] + 90) > 4 || !out.spots.every((p, i, a) => !i || p.h0 > a[i - 1].h1)) console.warn('[tpp] the crouch turn clips are not the quarter turns the kneeling turn was measured on: check CT in rig-body.js');
  return out;
})();
const ctP = new Pose(lib.n), CT_HIPS = lib.bones.indexOf(lib.hips);
/* ---- TPP (12 Dec): no foot under the ground between two poses. Every clip keeps its feet on the ground, but half-way
   between two of them a foot can be anywhere: stopping a crouch walk, the hips are already on their way down to the kneel
   while the leg is still the walking one, and the ankle went 7 to 11 cm under the ground for a few frames (3 stops in 10).
   The point of the sole under the ankle (taken from the standing idle, feet flat) is kept no lower than SOLE_UNDER below
   the ground: the ankle is raised by what is missing and the leg bent to it in its own plane. Measured over the 70 clips the
   legs are taken from: that point is never under the ground in any of them, so no recorded pose is touched. */
const SOLE_UNDER = 0.02;
const HEEL = (() => {
  const save = [body.position.clone(), body.rotation.y]; body.position.set(0, 0, 0); body.rotation.y = 0;
  lib.get(SETS.stand.idle).sample(0, pose); apply(S, lib, pose); body.updateMatrixWorld(true);
  const out = {}; for (const [k, n] of [['L', 'LeftFoot'], ['R', 'RightFoot']]) { const f = J(n), a = f.getWorldPosition(V3()); out[k] = f.worldToLocal(V3(a.x, 0, a.z)); }
  body.position.copy(save[0]); body.rotation.y = save[1];
  return out;
})();
/* ---- TPP (14 Dec): what a leg cannot do. Half-way between two unlike clips (the crouch walk into the jump, the jump into
   the run on landing) the blend of their joints is no clip's pose: for one to three frames in the air a knee was folded
   backwards and a foot stood 61 to 141 degrees round on its shin. After everything else: a knee bent the wrong way (past
   8 degrees) is solved again to the same ankle with the knee on its own side; a foot more than 60 degrees round on its
   shin is turned back to 60 about the shin (the clips themselves reach 55, sprinting to the left). Not lying down, in a
   stance change, a vault or dead: those are whole clips of their own. */
const KNEE_SIDE = (() => {   // which way a knee folds, by the thigh's own axis: read off the kneel
  const save = [body.position.clone(), body.rotation.y]; body.position.set(0, 0, 0); body.rotation.y = 0;
  lib.get(SETS.crouch.idle).sample(0, pose); apply(S, lib, pose); body.updateMatrixWorld(true);
  const out = {};
  for (const [k, s] of [['L', 'Left'], ['R', 'Right']]) { const h = J(s + 'UpLeg').getWorldPosition(V3()), kn = J(s + 'Leg').getWorldPosition(V3()), a = J(s + 'Foot').getWorldPosition(V3());
    out[k] = Math.sign(kn.clone().sub(h).cross(a.clone().sub(kn)).dot(V3(1, 0, 0).applyQuaternion(J(s + 'UpLeg').getWorldQuaternion(new T.Quaternion())))) || 1; }
  body.position.copy(save[0]); body.rotation.y = save[1];
  return out;
})();
const FOOT_TWIST_MAX = 55 * DEG;   // (the most in any of the clips the legs come from: sprinting to the left)
function legLimits() {
  if (st.dead || st.vault || st.busy || st.stance === 'prone' || st.proneMode || window.__noLegLimits) return false;
  let changed = false;
  for (const k of ['L', 'R']) {
    const L = LOCK[k], up = J(L.up), foot = J(L.end);
    let h = up.getWorldPosition(V3()), kn = J(L.mid).getWorldPosition(V3()), a = foot.getWorldPosition(V3());
    let th = kn.clone().sub(h), sh = a.clone().sub(kn), ax = th.clone().cross(sh);
    const xW = V3(1, 0, 0).applyQuaternion(up.getWorldQuaternion(new T.Quaternion())), bend = Math.atan2(ax.length(), th.dot(sh));
    if (bend > 8 * DEG && ax.dot(xW) * KNEE_SIDE[k] < 0) {
      const ln = a.clone().sub(h), d = ln.clone().cross(xW); if (d.lengthSq() > 1e-8) { legIK(L, a, h.clone().lerp(a, 0.5).addScaledVector(d.normalize(), 0.5 * KNEE_SIDE[k])); st.legFix = (st.legFix || 0) + 1; changed = true;
        kn = J(L.mid).getWorldPosition(V3()); th = kn.clone().sub(h); sh = a.clone().sub(kn); ax = th.clone().cross(sh); }
    }
    // the foot on its shin, measured against the knee's hinge (as the checks do)
    if (ax.length() < 0.25 * th.length() * sh.length()) continue;
    const shn = sh.clone().normalize(), hinge = ax.clone().normalize(), fwd = hinge.clone().cross(shn).normalize();
    const twistOf = () => { const fp = J(L.toe).getWorldPosition(V3()).sub(foot.getWorldPosition(V3())).normalize(); fp.addScaledVector(shn, -fp.dot(shn)); return fp.lengthSq() < 0.0625 ? 0 : Math.atan2(fp.dot(hinge), -fp.dot(fwd)); };
    const tw = twistOf(), over = Math.abs(tw) - FOOT_TWIST_MAX; if (!(over > 1e-3)) continue;
    const keep = foot.quaternion.clone();
    rotateWorld(T, foot, new T.Quaternion().setFromAxisAngle(shn, -Math.sign(tw) * over)); foot.updateMatrixWorld(true);
    if (Math.abs(twistOf()) > Math.abs(tw)) { foot.quaternion.copy(keep); rotateWorld(T, foot, new T.Quaternion().setFromAxisAngle(shn, Math.sign(tw) * over)); foot.updateMatrixWorld(true); }
    // (a foot turned back on its shin can dip its toes: the ankle is raised by what is under the ground)
    if (st.grounded) { const miss = st.pos.y + 0.01 - Math.min(J(L.toe).getWorldPosition(V3()).y, J(L.toe).children[0] ? J(L.toe).children[0].getWorldPosition(V3()).y : 9); if (miss > 0.002) legIK(L, foot.getWorldPosition(V3()).add(V3(0, Math.min(miss, 0.1), 0)), J(L.mid).getWorldPosition(V3())); }
    st.legFix = (st.legFix || 0) + 1; changed = true;
  }
  return changed;
}
function solesOnFloor() {
  if (st.dead || st.vault || !st.grounded || st.busy || st.stance === 'prone' || st.proneMode || window.__noSoles) return;
  for (const k of ['L', 'R']) {
    const L = LOCK[k], foot = J(L.end), low = st.pos.y - SOLE_UNDER - foot.localToWorld(HEEL[k].clone()).y; L.sole = Math.max(0, low); if (low <= 0.001) continue;   // (L.sole: for the checks)
    legIK(L, foot.getWorldPosition(V3()).add(V3(0, low, 0)), J(L.mid).getWorldPosition(V3()));   // (twoBoneIK keeps the foot's own turn)
  }
}
const CT_LOWER = mask(lib, S, [[/^Hips$|UpLeg|Leg$|Foot|Toe/, 1], [/^Spine$/, 0.65], [/^Spine1$/, 0.3], [/.*/, 0]]);   // the legs' share of a pose: what UPPER leaves
const CT_UPPER = CT_LOWER.map(v => 1 - v);
// the body's yaw while he kneels (drive): the legs go to the rest nearest the aim
function crouchTurn(dt) {
  const C = st.ct;
  if (!C.on) {
    C.on = true; C.rate = 0; C.prevYaw = st.yaw; C.moving = 0; C.cur = CT.home;
    if (C.outW > 0.3) C.s = C.outS; else C.s = 0;   // back before the last turn's pose had let go: carried on from it
    C.outW = 0; C.base = st.bodyYaw - CT.hAt(C.s);
  } else C.base += wrap(st.bodyYaw - (C.base + CT.hAt(C.s)));   // (the body turned by something else meanwhile)
  C.rate = approach(C.rate, dt > 0 ? wrap(st.yaw - C.prevYaw) / dt : 0, 14, dt); C.prevYaw = st.yaw;
  // a flick: the aim further round than the spine reaches from where the legs are: the kneel is turned by the rest (it slides)
  const lag = wrap(st.yaw - (C.base + CT.hAt(C.s)));
  C.slid = Math.abs(lag) > CT.lag ? lag - Math.sign(lag) * CT.lag : 0; C.base += C.slid;
  // the rest nearest the aim (the one he is at, or going to, is kept until another is nearer by a few degrees)
  const a = wrap(st.yaw - C.base);
  let best = C.cur, bd = 1e9;
  CT.spots.forEach((p, i) => { const d = Math.abs(a - clamp(a, p.h0, p.h1)) - (i === C.cur ? CT.hyst : 0); if (d < bd) { bd = d; best = i; } });
  C.cur = best;
  const p = CT.spots[best], to = p.s0 === p.s1 ? p.s0 : CT.homeTime(clamp(a, p.h0, p.h1));
  // toward it at the aim's own speed, no slower than a brisk step, no faster than legs go
  const v = clamp(Math.abs(C.rate) / CT.nat, CT.step, CT.max), s0 = C.s;
  C.s += clamp(to - C.s, -v * dt, v * dt);
  C.moving = Math.abs(C.s - s0) > 1e-6 || C.slid ? 0.12 : Math.max(0, C.moving - dt);
  // a quarter turn done: the next one starts from this kneel
  const dl = CT.left.clip.dur, dr = CT.right.clip.dur;
  if (C.s >= dl - 1e-5) { C.base += CT.hAt(dl); C.s = 0; C.cur = CT.home; }
  else if (C.s <= -dr + 1e-5) { C.base += CT.hAt(-dr); C.s = 0; C.cur = CT.home; }
  C.base = wrap(C.base);
  st.bodyYaw = wrap(C.base + CT.hAt(C.s));
}
function crouchTurnOff() { const C = st.ct; if (!C.on) return; C.on = false; C.outS = C.s; C.outW = Math.abs(C.s) > 1e-4 ? 1 : 0; C.moving = 0; C.slid = 0; }
// the kneeling turn's pose over the crouch pose (animate): the clip at the legs' time, its own turn taken out of the hips
// (their turn and their place), since the body carries it. Aiming or firing, only the legs: the upper body keeps the aim.
function crouchTurnPose(out, aimed, dt) {
  const C = st.ct; let s, w;
  if (C.on) { s = C.s; w = 1; }
  else if (C.outW > 0.01) { s = C.outS; w = easeS(C.outW); C.outW = Math.max(0, C.outW - dt / CT.fade); }
  else return null;
  C.aimW = approach(C.aimW, aimed ? 1 : 0, 12, dt);
  const side = s >= 0 ? CT.left : CT.right, t = Math.abs(s), k = w * easeS(t / 0.05);   // at the kneel itself it is the crouch idle (it breathes)
  if (k < 0.002) return null;
  side.clip.sample(t, ctP);
  const h = -CT.hAt(s), c = Math.cos(h), sn = Math.sin(h), x = ctP.p[0], z = ctP.p[2];
  ctP.p[0] = x * c + z * sn; ctP.p[2] = -x * sn + z * c;
  new T.Quaternion().fromArray(ctP.q, CT_HIPS * 4).premultiply(new T.Quaternion().setFromAxisAngle(V3(0, 1, 0), h)).toArray(ctP.q, CT_HIPS * 4);
  mix(out, ctP, k, CT_LOWER, true);
  if (C.aimW < 0.99) mix(out, ctP, k * (1 - C.aimW), CT_UPPER, false);
  return [side.name, k];
}

/* ------------------------------------------------------------------ vaulting: the game's rules (vault.js), Mixamo's clips
   Space facing an obstacle whose top is 0.45 to 1.65 m up: over it when it is 1.2 m or lower and under half a metre deep,
   else onto it. The clip starts at the moment that puts its hand plant on the obstacle's near edge; its travel moves the
   character; the body is lifted or lowered by the obstacle's height minus the height the clip was made for. */
const VAULTS = {
  // the user's pick: a run-up, both hands (trimmed: from 0.45 s before take-off to 0.25 s after landing, before its fighting guard)
  combat: { clip: 'vault_jumping_over_into_combat', pre: 0.45, post: 0.25 },   // cut 0.25 s after landing: from 0.3 s the clip raises both fists into a hand-to-hand guard (he asked it gone, 10 Dec)
  oneHand: { clip: 'vault_one_hand', pre: 0.3, post: 0.3 },
  twoHands: { clip: 'vault_two_hands', pre: 0.15, post: 0.3 },
  // TPP (14 Dec): over a top too low for a vault's hands (see vaultBegin): the running jump, the rifle kept in the hands
  hop: { clip: 'rifle_jump_forward', pre: 0.1, post: 0.2, noHands: true },
  // climbing onto a top: Mixamo's run and jump up onto a higher level (both hands on the edge, ends standing on top)
  climb: { clip: 'climb_run_jump_up', pre: 0.3, post: 0 },
};
// each clip's moments, measured from the clip itself: take-off, hand plant (or highest foot), landing, and the height there
const VM = {};
{
  const save = [body.position.clone(), body.rotation.y]; body.position.set(0, 0, 0); body.rotation.y = 0;
  for (const [k, v] of Object.entries(VAULTS)) {
    const c = lib.get(v.clip), N = Math.round(c.dur * 60), R = [];
    for (let i = 0; i <= N; i++) {
      c.sample(c.dur * i / N, pose); apply(S, lib, pose); body.updateMatrixWorld(true);
      const g = n => J(n).getWorldPosition(V3());
      R.push({ t: c.dur * i / N, footHi: Math.max(g('LeftToeBase').y, g('RightToeBase').y, g('LeftFoot').y, g('RightFoot').y) - 0.07, legs: ['LeftFoot', 'RightFoot', 'LeftToeBase', 'RightToeBase', 'LeftLeg', 'RightLeg'].map(n => { const q = g(n); return [-q.z, q.y]; }), hip: -g('Hips').z, hipY: g('Hips').y, feet: Math.min(g('LeftToeBase').y, g('RightToeBase').y, g('LeftFoot').y, g('RightFoot').y), lh: g('LeftHand'), rh: g('RightHand'), lp: palm('Left'), rp: palm('Right') });
    }
    const peak = R.reduce((a, b) => b.feet > a.feet ? b : a);
    let to = R.indexOf(peak); while (to > 0 && R[to].feet > 0.06) to--;
    let la = R.indexOf(peak); while (la < R.length - 1 && R[la].feet > 0.06) la++;
    // the plant: a hand that stops above 45 cm between take-off and the peak; with none (stepping over), the highest foot
    let plant = null;
    if (!v.noHands) for (let i = Math.max(1, to); i <= R.indexOf(peak) + 6 && i < R.length; i++) for (const h of ['lh', 'rh']) {
      const sp = R[i][h].distanceTo(R[i - 1][h]) * 60; if (!plant && sp < 1.0 && R[i][h].y > 0.45) plant = { i, y: R[i][h].y - 0.05, z: -R[i][h].z, hand: true };
    }
    if (!plant) plant = { i: R.indexOf(peak), y: peak.feet, z: peak.hip };
    // climbing: how high the leading foot has got so far (never down again), up to the top it ends standing on
    { let hi = 0; const top = R[R.length - 1].feet; for (const r of R) { hi = Math.max(hi, Math.min(r.footHi, top)); r.footSoFar = hi; } }
    // TPP (14 Dec): each hand's hold, from the clip itself: round the plant, the stretch in which that hand's palm is still
    // (under 2 m/s, within 6 cm of the height it has when it is stillest), and that height. The slow "into combat" vault
    // holds with both hands (the left 0.4 s, the right 0.8 s, behind him as he goes over), the two-hand one with the left
    // for 0.2 s and the right for 0.1, the one-hand one with the left for 0.2 s; a clip with no planted hand has none
    const hold = {};
    if (plant.hand) for (const [pk, side] of [['lp', 'Left'], ['rp', 'Right']]) {
      const sp = i => R[i][pk].distanceTo(R[i - 1][pk]) * 60;
      let c = -1, best = 1.6;
      for (let i = Math.max(1, plant.i - 15); i <= Math.min(R.length - 1, plant.i + 15); i++) { const v = sp(i); if (v < best && Math.abs(R[i][pk].y - plant.y) < 0.25) { best = v; c = i; } }
      if (c < 0) continue;
      const y0 = R[c][pk].y, ok = i => sp(i) < 2 && Math.abs(R[i][pk].y - y0) < 0.06;
      let a = c, b = c; while (a > 1 && ok(a - 1)) a--; while (b < R.length - 1 && ok(b + 1)) b++;
      if (R[b].t - R[a].t >= 0.08) hold[side] = { a: R[a].t, b: R[b].t, y: y0 };
    }
    VM[k] = { R, takeoff: R[to].t, land: R[la].t, peak: peak.t, plantT: R[plant.i].t, plantY: plant.y, plantZ: plant.z, feetTop: peak.feet, hold, feet0: Math.min(...R.map(r => r.feet)) };
  }
  body.position.copy(save[0]); body.rotation.y = save[1];
  console.log('[playground] vault clips', Object.fromEntries(Object.entries(VM).map(([k, v]) => [k, { takeoff: +v.takeoff.toFixed(2), plant: +v.plantT.toFixed(2), land: +v.land.toFixed(2), top: +v.plantY.toFixed(2), at: +v.plantZ.toFixed(2), hold: Object.entries(v.hold).map(([s, h]) => `${s} ${h.a.toFixed(2)}-${h.b.toFixed(2)} palm ${h.y.toFixed(2)}`).join(', ') }])));
}
// what is in front: the nearest box face within reach along the body's forward, its top and depth
function ahead(maxD = 2.2) {
  const f = V3(-Math.sin(st.bodyYaw), 0, -Math.cos(st.bodyYaw)), o = st.pos;
  let best = null;
  for (const b of NEAR()) {
    const [bx, bz, w, d] = b, h = btop(b);
    if (h <= st.pos.y + 0.3 || by0(b) > st.pos.y + 0.3) continue;   // too low to matter, or overhead (a window's top)
    // a ray across the box's footprint (slab test)
    let t0 = 0, t1 = maxD; const lo = [bx - w / 2, bz - d / 2], hi = [bx + w / 2, bz + d / 2], oo = [o.x, o.z], ff = [f.x, f.z];
    let ok = true;
    for (let a = 0; a < 2; a++) {
      if (Math.abs(ff[a]) < 1e-6) { if (oo[a] < lo[a] - GAME.radius || oo[a] > hi[a] + GAME.radius) ok = false; continue; }
      let ta = (lo[a] - oo[a]) / ff[a], tb = (hi[a] - oo[a]) / ff[a]; if (ta > tb) [ta, tb] = [tb, ta];
      t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
    }
    if (!ok || t0 > t1 || t0 > maxD) continue;
    if (!best || t0 < best.dist) best = { dist: t0, depth: t1 - t0, top: h - st.pos.y, box: b };
  }
  // a window: something above this top, over the same footprint, with a gap a body fits through
  if (best) {
    // only what is over the line the body goes through (where the ray crosses the sill), not the frame's side posts beside it (11 Dec)
    const topAbs = btop(best.box), cx = o.x + f.x * (best.dist + best.depth / 2), cz = o.z + f.z * (best.dist + best.depth / 2);
    const over = b => b !== best.box && Math.abs(b[0] - cx) < b[2] / 2 + 0.02 && Math.abs(b[1] - cz) < b[3] / 2 + 0.02;
    let sill = topAbs;   // a frame's bottom rail lying on the sill raises it (Alpine's windows: a 6 cm rail on the wall)
    for (let k = 0; k < 3; k++) for (const b of NEAR()) if (over(b) && by0(b) <= sill + 0.02 && btop(b) > sill && btop(b) < sill + 0.3) sill = btop(b);
    for (const b of NEAR()) if (over(b) && by0(b) >= sill - 0.01 && by0(b) < sill + 2.5) best.opening = Math.min(best.opening ?? 9, by0(b) - sill);
    if (best.opening != null) best.top = sill - st.pos.y;
  }
  return best;
}

/* ============================================================ legs, back, chest, feet, guns, switching, death, knife, window, low and sling (alpine.html 1063-2001) */
const LOCK = { L: { up: 'LeftUpLeg', mid: 'LeftLeg', end: 'LeftFoot', toe: 'LeftToeBase' }, R: { up: 'RightUpLeg', mid: 'RightLeg', end: 'RightFoot', toe: 'RightToeBase' } };

/* ---- the legs when standing about. Every Mixamo rifle idle turns the hips 40-55 degrees to the right while the left foot points
   ahead and the right foot out (120 degrees crouched): legs twisted 50-80 degrees at the hip, feet in a T, which he saw as soon
   as the camera was off his back (10 Dec). So the hips and feet are set here, over the clip: the hips turned only a little
   right, the spine taking the rest so the chest, arms and gun stay where the clip has them, the feet a shoulder apart and
   each pointing within about 20 degrees of the hips, the knee over the toes. Only while standing still (not moving, turning,
   in a full-body clip, prone, vaulting or dead); faded in and out.
   per stance: the hips' yaw, then each foot [side cm (+ right), forward cm, toe yaw]; degrees + to the body's right.
   lean: the body tipped forward at the hips (degrees; the spine's aim keeps the chest and gun on target, so the shoulders come
   forward over the knees); lift: the hips raised (cm), which straightens the knees. Standing, he leaned 13 degrees back on
   knees bent 30 (the aim levels the chest by tipping the whole back), and looked to sit back on his heels (10 Dec).      */
const REST = {
  stand:     { pelvis: 15, lean: 12, lift: 2, L: [-14, 5, 0],   R: [16, -5, 28] },
  standAim:  { pelvis: 35, lean: 12, lift: 2, L: [-11, 17, 15], R: [14, -15, 52] },
  crouch:    { pelvis: 20, lean: 0,  lift: 0, L: [-14, 22, 4],  R: [12, -15, 28] },   // (R was [16, -26, 38]: that far back the folded leg could only put its knee out sideways, the shin twisted 67 degrees against the foot; tucked under the hip it kneels, knee down and forward, 10 Dec)
  crouchAim: { pelvis: 26, lean: 0,  lift: 0, L: [-13, 24, 8],  R: [13, -16, 34] },
};
const yawIn = (x, z) => { const f = bodyF(), r = bodyR(); return Math.atan2(x * r.x + z * r.z, x * f.x + z * f.z); };   // + to the body's right
/* ---- crouched, as low as the game's crouch: Mixamo's crouch clips kneel higher than the game's crouch body (1.15 m, eye 1.05 m):
   his eye was at 1.11 and his helmet at 1.25, so his head showed over cover his body was behind (10 Dec). The hips go down by
   as much as the eye is over 1.05 (at most 18 cm), the legs bending more to keep each foot where the clip put it. */
// a leg solved to its foot with the knee kept off the floor (6 cm: the knee's own thickness): a knee the pole would put lower
// is raised round its circle until it clears
const KNEE_FLOOR = 0.08, CROUCH_SINK = { v: 0.03 };   // the hips sink at most 3 cm to reach the game's crouch height; a lean forward does the rest
function legIK(L, target, pole, kneeMin) {
  const was = J(L.mid).getWorldPosition(V3()).y, floorY = kneeMin ?? Math.min(st.pos.y + KNEE_FLOOR, was);   // TPP (12 Dec): a knee the clip already has lower than that (kneeling) is not raised past where it was (kneeMin: where it was, when something has moved the leg since)
  twoBoneIK(T, J(L.up), J(L.mid), J(L.end), target, pole, 1);
  for (let i = 0; i < 8; i++) {   // (4 until 12 Dec: a kneeling knee pushed down by a lean was still 3 cm short after four)
    const kn = J(L.mid).getWorldPosition(V3()), low = floorY - kn.y; if (low <= 0.002 || window.__oldKneel) break;
    pole = kn.add(V3(0, low * 2.5 + 0.02, 0)); twoBoneIK(T, J(L.up), J(L.mid), J(L.end), target, pole, 1);
  }
}
// where a kneeling leg's knee goes: of every place the folded leg allows (a circle about the line from hip to ankle), the one
// below the hip and off the floor that points most nearly the way the toes do
function kneelKnee(L, target, toeDir) {
  const hip = J(L.up).getWorldPosition(V3()), kn = J(L.mid).getWorldPosition(V3()), an = J(L.end).getWorldPosition(V3());
  const la = hip.distanceTo(kn), lb = kn.distanceTo(an), tg = target.clone().sub(hip), dist = Math.min(Math.max(tg.length(), 1e-4), (la + lb) * 0.999), dir = tg.normalize();
  const A = Math.acos(clamp((la * la + dist * dist - lb * lb) / (2 * la * dist), -1, 1)), c = hip.clone().addScaledVector(dir, Math.cos(A) * la), rad = Math.sin(A) * la;
  const u = V3(0, 1, 0).cross(dir); if (u.lengthSq() < 1e-6) u.set(1, 0, 0); u.normalize(); const v = dir.clone().cross(u);
  let best = null, bs = 1e9;
  for (let i = 0; i < 72; i++) { const th = i / 72 * Math.PI * 2, e = c.clone().addScaledVector(u, Math.cos(th) * rad).addScaledVector(v, Math.sin(th) * rad);
    if (e.y < st.pos.y + KNEE_FLOOR || e.y > hip.y) continue;
    const h = e.clone().sub(hip); h.y = 0; const hl = h.length(); if (hl < 0.05) continue;
    const sc = Math.acos(clamp(h.dot(toeDir) / hl, -1, 1)); if (sc < bs) { bs = sc; best = e; } }
  return best || kn.addScaledVector(toeDir, 0.3).add(V3(0, -0.3, 0));
}
function crouchDrop(dt) {
  // how much lower he needs to be, steered by where his eye really ended last frame (after aiming brought the head onto the
  // stock, leaning, everything): the hips take up to 18 cm, a lean forward from the hips the rest
  const on = st.stance === 'crouch' && !st.busy && !st.dead && !st.vault && st.grounded && st.crouchT > 0.9;
  // (TPP: through a step of the kneeling turn it holds: the actor rises 6 to 15 cm to step round, and chasing that bowed him forward and back at every step)
  // (TPP, 14 Dec: lying down or getting up it goes in a fifth of a second, not two: what was left of it sank the hips 3 cm
  // and bowed him 3 degrees all through the lie-down, the knee 3 cm and the planted hand 6 cm lower than the recording)
  if (!(on && st.ct.on && st.ct.moving > 0)) st.cdNeed = on && st.eyeLast != null ? clamp((st.cdNeed || 0) + (st.eyeLast - GAME.crouchEye) * Math.min(1, dt * 12), 0, 0.32) : approach(st.cdNeed || 0, 0, st.busy === 'down' || st.busy === 'up' ? 9 : 0.6, dt);
  if (window.__noCrouchDrop) st.cdNeed = 0;
  // TPP (12 Dec): kneeling (crouched and standing still) the hips do not sink: the sink solves both legs again, and through
  // the kneeling turn that threw the knees 30 cm off the recorded pose. The lean below does it all there. The kneeling knee
  // stays where Mixamo has it: its joint 1 to 2 cm up, its skin 2.5 cm in the ground at most (the soles of every clip are
  // 1.6 cm in). Raised to 8 cm, as legIK raises a knee it solves, it floated 3.5 cm over the ground and swung up to 23 cm sideways
  st.sinkW = approach(st.sinkW ?? 1, st.ct.on || st.ct.outW > 0.01 ? 0 : 1, 10, dt);
  const d = Math.min(st.cdNeed, CROUCH_SINK.v) * (st.sinkW < 0.02 ? 0 : st.sinkW); st.crouchDrop = d;   // (18 cm until 10 Dec: that sat him on his heel)
  if (d > 0.002) {
    const keep = ['L', 'R'].map(k => { const L = LOCK[k], f = J(L.end); return [L, f.getWorldPosition(V3()), f.getWorldQuaternion(new T.Quaternion()), J(L.mid).getWorldPosition(V3())]; });
    const H0 = J('Hips'), hp = H0.getWorldPosition(V3()).add(V3(0, -d, 0));
    H0.position.copy(H0.parent.worldToLocal(hp)); H0.updateMatrixWorld(true);
    for (const [L, at, q, knee] of keep) {
      // the knee goes further the way it already points; a kneeling one (well under the hips) stays where it points
      const pole = knee.y < hp.y - 0.1 && !window.__oldKneel ? knee.clone() : knee.clone().add(knee.clone().sub(hp).setY(0).normalize().multiplyScalar(0.3));
      legIK(L, at, pole);
      const f = J(L.end), pq = f.parent.getWorldQuaternion(new T.Quaternion()); f.quaternion.copy(pq.invert().multiply(q)); f.updateMatrixWorld(true);
    }
  }
  // the rest by leaning forward from the hips (the crouch walk's upper body is upright), at most 35 degrees, the neck turned back
  // so the face stays level; the gun keeps its own aim
  const rest = st.cdNeed - d; let th = 0;
  if (rest > 0.003) {
    const sp = J('Spine').getWorldPosition(V3()), e = eyeWorld().sub(sp), up = e.y, fw = e.dot(bodyF()), want = up - rest;
    for (; th < 35 * DEG; th += 0.5 * DEG) if (up * Math.cos(th) - fw * Math.sin(th) <= want) break;
  }
  st.crouchLean = th;
  if (th > 1e-3) {
    rotateWorld(T, J('Spine'), new T.Quaternion().setFromAxisAngle(bodyR(), -th)); J('Spine').updateMatrixWorld(true);
    rotateWorld(T, J('Neck'), new T.Quaternion().setFromAxisAngle(bodyR(), th * 0.8)); J('Neck').updateMatrixWorld(true);
  }
}
function restStance(dt) {
  const still = Math.hypot(st.vel.x, st.vel.z) < 0.3 && Math.abs(st.turnRate || 0) < 0.25;
  const fullClip = st.overlays.some(o => o.full && o.w > 0.02);
  const on = still && st.grounded && !fullClip && !st.dead && !st.busy && !st.vault && st.stance !== 'prone';
  st.restW = approach(st.restW || 0, on ? 1 : 0, 10, dt);
  // TPP (14 Dec): the hips' own part of it (their turn, the lean, the lift) stays through a turn on the spot; only the feet
  // are let go, to step. All of it went: the moment he began to turn, the hips swung from 15 degrees right of the aim to
  // the raw idle's 45 (away from a turn to the left), and with the aim leading the body the chest stood 48 to 89 degrees
  // round on the hips
  const onHips = Math.hypot(st.vel.x, st.vel.z) < 0.3 && st.grounded && !fullClip && !st.dead && !st.busy && !st.vault && st.stance !== 'prone';
  st.restHipW = approach(st.restHipW || 0, onHips ? 1 : 0, 10, dt);
  const aimedNow = st.ads || (st.cooldown > 0 && !GUNS[st.gun].knife);
  st.restAim = approach(st.restAim || 0, aimedNow ? 1 : 0, 12, dt);
  // Crouched, the legs are the recorded kneel, untouched: Mixamo's crouch idle is a clean kneel (back knee on the ground, front
  // shin upright, eye at 1.06 m, the game's own crouch height). Setting its feet from a table and sinking its hips to the
  // game's height (both mine) folded both legs under him and twisted the back ankle (his pictures, 10 Dec)
  const c = st.crouchT, a = st.restAim, w = easeS(st.restW) * (window.__crouchRest ? 1 : 1 - easeS(c)), wh = Math.max(w, easeS(st.restHipW) * (1 - easeS(c))); if (wh < 0.01) return;
  const pick = (k, i) => { const v = s => i == null ? REST[s][k] : REST[s][k][i]; return lerp(lerp(v('stand'), v('standAim'), a), lerp(v('crouch'), v('crouchAim'), a), c); };
  const up = V3(0, 1, 0), f = bodyF(), r = bodyR(), wp = n => J(n).getWorldPosition(V3());
  const ankY = { L: wp('LeftFoot').y, R: wp('RightFoot').y };   // the clip's ankle heights are kept
  const hipAt = { L: wp('LeftUpLeg'), R: wp('RightUpLeg') }, kneeAt = { L: wp('LeftLeg'), R: wp('RightLeg') };
  const footAt = { L: wp('LeftFoot'), R: wp('RightFoot') }, toeAt = { L: wp('LeftToeBase'), R: wp('RightToeBase') }, footQ = { L: J('LeftFoot').getWorldQuaternion(new T.Quaternion()), R: J('RightFoot').getWorldQuaternion(new T.Quaternion()) };   // (where the clip has the feet, before the hips are moved)
  // 1. the hips turned to the wanted yaw; the spine turned back by as much, shared up its three bones, so the chest stays
  const lh = wp('LeftUpLeg'), rh = wp('RightUpLeg'), pelvis = yawIn(rh.z - lh.z, -(rh.x - lh.x));
  const d = wrap(pick('pelvis') * DEG - pelvis) * wh;
  if (Math.abs(d) > 1e-4) {
    rotateWorld(T, J('Hips'), new T.Quaternion().setFromAxisAngle(up, -d)); J('Hips').updateMatrixWorld(true);
    for (const [n, k] of [['Spine', 0.5], ['Spine1', 0.3], ['Spine2', 0.2]]) { rotateWorld(T, J(n), new T.Quaternion().setFromAxisAngle(up, d * k)); J(n).updateMatrixWorld(true); }
  }
  // 1b. the body tipped forward at the hips and the hips lifted (the legs are solved to the feet below)
  const lean = pick('lean') * DEG * wh, lift = pick('lift') / 100 * wh;
  if (lean > 1e-4 || lift > 1e-4) {
    const H0 = J('Hips'), hp = wp('Hips').add(V3(0, lift, 0));
    rotateWorld(T, H0, new T.Quaternion().setFromAxisAngle(r, -lean));
    H0.position.copy(H0.parent.worldToLocal(hp)); H0.updateMatrixWorld(true);
  }
  // 2. each foot to its place, the knee bent toward where its toes point, then the foot turned to that yaw
  // (TPP, 14 Dec: first the legs are solved back to the clip's own feet, under the hips as they now are: turning on the
  // spot, that is where they stay, to step; standing still they go on from there to the table's places)
  for (const k of ['L', 'R']) { const L = LOCK[k], f = J(L.end), q = footQ[k], at = footAt[k], toe = toeAt[k].clone().sub(at).setY(0);
    if (toe.lengthSq() < 1e-6) continue; toe.normalize();
    // the knee keeps the way it bends (its own plane); a leg too straight to say (under 4 cm of bend) bends over its toes:
    // solved toward its own knee, a straight leg folded backwards
    // (the way the clip's own leg bent, before the hips were moved)
    const ln = at.clone().sub(hipAt[k]), bd = kneeAt[k].clone().sub(hipAt[k]); bd.addScaledVector(ln, -bd.dot(ln) / Math.max(ln.lengthSq(), 1e-8));
    const own = clamp(bd.length() / 0.04, 0, 1), dir = (own > 0 ? bd.normalize().multiplyScalar(own) : V3()).addScaledVector(toe, 1 - own).normalize();
    legIK(L, at, wp(L.up).lerp(at, 0.5).addScaledVector(dir, 0.5));
    f.quaternion.copy(f.parent.getWorldQuaternion(new T.Quaternion()).invert().multiply(q)); f.updateMatrixWorld(true); }
  if (w < 0.01) return;
  for (const k of ['L', 'R']) {
    const L = LOCK[k], foot = J(L.end), sd = pick(k, 0) / 100, fw = pick(k, 1) / 100, toeYaw = pick(k, 2) * DEG;
    const want = V3(st.pos.x, ankY[k], st.pos.z).addScaledVector(r, sd).addScaledVector(f, fw);
    const toeDir = f.clone().multiplyScalar(Math.cos(toeYaw)).addScaledVector(r, Math.sin(toeYaw));
    let pole = wp(L.mid).addScaledVector(toeDir, 0.5).addScaledVector(r, k === 'L' ? -0.15 : 0.15);   // knees out over the toes, never in
    // crouched, the knee is aimed from the hip, not from where the clip had it: Mixamo's kneel splays the back knee 100 degrees
    // out, and with the foot turned to face forward the shin was twisted 67 degrees against it
    // The back leg (its foot behind the hips) kneels: knee down and forward, near the ground, as a knee does when the foot is
    // tucked under; sideways was the only other place a leg folded that tight could put it
    if (c > 0.01 && !window.__oldKneel) pole.lerp(fw < 0 ? kneelKnee(L, wp(L.end).lerp(want, w), toeDir) : wp(L.up).addScaledVector(toeDir, 0.6).addScaledVector(up, -0.1), c);
    legIK(L, wp(L.end).lerp(want, w), pole);
    // the kneeling foot heads where its own knee does (its leg's plane), not where the table says: the knee cannot always
    // reach that heading, and while the stance fades in the two were up to 70 degrees apart for a few frames
    let footYaw = toeYaw;
    if (c > 0.01 && fw < 0 && !window.__oldKneel) { const th = wp(L.mid).sub(wp(L.up)).normalize(), sh = wp(L.end).sub(wp(L.mid)).normalize(), ka = th.clone().cross(sh);
      if (ka.lengthSq() > 0.04) { const kf = sh.clone().cross(ka.normalize()); kf.y = 0; if (kf.lengthSq() > 0.01) footYaw = toeYaw + wrap(yawIn(kf.x, kf.z) - toeYaw) * c; } }
    const ft = wp(L.end), tt = wp(L.toe), turn = wrap(footYaw - yawIn(tt.x - ft.x, tt.z - ft.z)) * w;
    rotateWorld(T, foot, new T.Quaternion().setFromAxisAngle(up, -turn)); foot.updateMatrixWorld(true);
    // crouched, the foot stood square on its sole or its toes: Mixamo's kneel lays the back foot on its side, turned 120 degrees
    // out, and turned to face forward it stayed on its side, 60 to 90 degrees rolled against its own shin (his picture of a
    // broken ankle, 10 Dec). The foot is rolled about its own length until its hinge (the bone's X, to its right) lies level
    if (c > 0.01 && !window.__oldKneel) {
      const fd = wp(L.toe).sub(wp(L.end)).normalize(), sq = v => v.addScaledVector(fd, -v.dot(fd)).normalize();
      const heading = f.clone().multiplyScalar(Math.cos(footYaw)).addScaledVector(r, Math.sin(footYaw)), now = sq(V3(1, 0, 0).transformDirection(foot.matrixWorld)), lvl = sq(heading.cross(up));
      const ang = Math.atan2(fd.dot(now.clone().cross(lvl)), now.dot(lvl));
      rotateWorld(T, foot, new T.Quaternion().setFromAxisAngle(fd, ang * w * c)); foot.updateMatrixWorld(true);
    }
  }
}

/* ---- crawling: Mixamo's prone crawl lies 29 degrees (backward 24) off the line it travels, against 7 lying still (measured over
   whole cycles, 10 Dec), so he swung 20 degrees on every start and stop and crawled crabwise. The whole body is turned about
   the hips by the difference while crawling forward or back (the clip's own sway kept), not for the sideways shuffle.       */
const CRAWL_YAW = { fwd: 22 * DEG, back: 23 * DEG };
function crawlAlign(dt) {
  const f = bodyF(), r = bodyR(), fs = st.vel.x * f.x + st.vel.z * f.z, ls = Math.abs(st.vel.x * r.x + st.vel.z * r.z);
  const on = st.stance === 'prone' && !st.busy && !st.dead && Math.abs(fs) > 0.05;
  st.crawlW = approach(st.crawlW || 0, on ? Math.abs(fs) / (Math.abs(fs) + ls + 1e-6) : 0, 6, dt);
  if (on) st.crawlDir = fs > 0 ? 'fwd' : 'back';
  const a = (st.crawlDir === 'back' ? CRAWL.yawB : CRAWL.yawF) * DEG * easeS(st.crawlW); if (Math.abs(a) < 1e-4) return;
  rotateWorld(T, J('Hips'), new T.Quaternion().setFromAxisAngle(V3(0, 1, 0), a)); J('Hips').updateMatrixWorld(true);
}

/* ---- the chest: Mixamo's rifle clips hold the shoulders 50-60 degrees side-on to where the gun points, and the spine's aim
   keeps that (it turns the chest until the clip's gun points at the crosshair), so looking straight ahead the upper body faced
   off to the right (his picture, 10 Dec). After the aim the chest is turned to CHEST degrees right of the aim (10 now), the neck and
   head turned back by as much so the face still looks ahead; the gun is then mounted from the new shoulder (handleGun) and
   pointed at the crosshair. Aiming down the sights blades him in again (the ADS mount's own twist), so this fades out with it. */
const CHEST = { stand: 10, crouch: 10 };   // (25 until 10 Dec: with the gun turned another 10 inward the grip sat in front of his breastbone and the right elbow had nowhere to go but through the ribs or out like a wing; at 10, with the guns 5 to 6 inward, the elbow sits about 30 degrees out)
/* ---- TPP (14 Dec): the chest turns no more than 45 degrees on the hips. The rifle clips carry the hips 40 to 60 degrees to
   the right of the way he faces, the chest is squared to the aim (squareChest), and the aim can lead the body: together
   the shoulders stood 60 to 62 degrees round on the hips in a strafe, 71 in a throw, 89 in a fast turn on the spot.
   What is over 45 is given to the hips: they turn toward the chest (about the vertical, the legs with them) and the spine
   is turned back by as much, so the chest and the gun stay where the aim put them. Not lying down (the prone turn has its own). */
const TWIST_MAX = 45 * DEG;
function spineTwistLimit() {
  if (st.stance === 'prone' || st.proneMode || st.dead || st.vault || st.busy || window.__noTwistLimit) return;
  // not on the kneel: its legs are the recorded kneeling turn, exactly (turning the hips took the feet 6 to 19 cm off it),
  // and there the aim leads the legs by 38 degrees at the most (crouchTurn)
  if (st.ct.on || st.ct.outW > 0.01) return;
  const lh = J('LeftUpLeg').getWorldPosition(V3()), rh = J('RightUpLeg').getWorldPosition(V3()), ls = J('LeftArm').getWorldPosition(V3()), rs = J('RightArm').getWorldPosition(V3());
  const tw = wrap(Math.atan2(rs.x - ls.x, rs.z - ls.z) - Math.atan2(rh.x - lh.x, rh.z - lh.z)), over = Math.abs(tw) - TWIST_MAX;
  if (!(over > 1e-4)) return;
  const e = Math.sign(tw) * Math.min(over, 50 * DEG), up = V3(0, 1, 0);
  rotateWorld(T, J('Hips'), new T.Quaternion().setFromAxisAngle(up, e)); J('Hips').updateMatrixWorld(true);
  rotateWorld(T, J('Spine'), new T.Quaternion().setFromAxisAngle(up, -e)); J('Spine').updateMatrixWorld(true);
}
function squareChest(dt) {
  const on = !st.dead && !st.vault && !st.busy && !st.throwing && st.stance !== 'prone';
  st.chestW = approach(st.chestW ?? 0, on ? 1 : 0, 8, dt);
  const w = easeS(st.chestW) * (1 - easeS(st.adsE || 0)) * (1 - st.sprintT); if (w < 0.01 || CHEST.off) return;
  const wp = n => J(n).getWorldPosition(V3()), la = wp('LeftArm'), ra = wp('RightArm'), up = V3(0, 1, 0);
  const chest = yawIn(ra.z - la.z, -(ra.x - la.x)), aim = -wrap(st.yaw - st.bodyYaw);   // both + to the body's right
  const d = wrap(aim + lerp(CHEST.stand, CHEST.crouch, st.crouchT) * DEG - chest) * w;
  if (Math.abs(d) < 1e-4) return;
  for (const [n, k] of [['Spine', 0.3], ['Spine1', 0.35], ['Spine2', 0.35]]) { rotateWorld(T, J(n), new T.Quaternion().setFromAxisAngle(up, -d * k)); J(n).updateMatrixWorld(true); }
  for (const [n, k] of [['Neck', 0.5], ['Head', 0.5]]) { rotateWorld(T, J(n), new T.Quaternion().setFromAxisAngle(up, d * k)); J(n).updateMatrixWorld(true); }
}

/* ---- the back while moving: Mixamo's rifle walk and run hunch him (the upper back bent forward, the head dropped; he asked for
   less of it, not a straight back, 10 Dec). Whatever the clip leans forward past a standing back is halved (a third less
   sprinting, where a lean is natural), the upper back on Spine1 and Spine2, then the neck. Degrees + forward.               */
const HEAD_TILT = 13 * DEG;   // the standing idle's head: its top this far ahead of upright, the face level
const BACK = { stand: { upper: -8, neck: 0 }, crouch: { upper: 0, neck: 30 }, keep: 0.4, still: 4 };   // still: standing about, the upper back (Spine1 to neck) this far forward of upright; the aim had it 16 back (10 Dec)   // keep: the share of the clip's forward lean past a standing back that is kept
function backCurve(dt) {
  const moving = Math.hypot(st.vel.x, st.vel.z) > 0.3 || (st.animSpeed || 0) > 0.3;
  const on = moving && !st.dead && !st.vault && !st.busy && st.stance !== 'prone';
  st.backW = approach(st.backW || 0, on ? 1 : 0, 8, dt);
  const f = bodyF(), r = bodyR(), wp = n => J(n).getWorldPosition(V3());
  // the lean measured from the look, not from upright: the spine has already turned up or down with it, and measured from
  // upright these corrections took that back out (looking up 40 degrees the chest stayed level, 10 Dec)
  const knifeOrThrow = st.throwing || st.lowW > 0.5 || !!GUNS[st.gun].knife;
  const lookP = (knifeOrThrow ? clamp(st.pitch * 0.4, -12 * DEG, 12 * DEG) : clamp(st.pitch, -50 * DEG, 70 * DEG) * lookShare()) * st.aimW;
  const lean = (a, b) => { const d = wp(b).sub(wp(a)); return Math.atan2(d.dot(f), d.y) + lookP; };
  // standing about: the upper back brought a little forward (it leaned back over bent knees); not aiming down the sights
  const ws = easeS(st.restW || 0) * (1 - st.crouchT) * (1 - easeS(st.adsE || 0)) * (1 - easeS(st.backW));
  if (ws > 0.01) {
    const d = (lean('Spine1', 'Neck') - BACK.still * DEG) * ws;
    for (const [n, k] of [['Spine1', 0.5], ['Spine2', 0.5]]) { rotateWorld(T, J(n), new T.Quaternion().setFromAxisAngle(r, d * k)); J(n).updateMatrixWorld(true); }
  }
  const w = Math.max(easeS(st.backW), ws); if (w < 0.01) return;
  const ref = k => lerp(BACK.stand[k], BACK.crouch[k], st.crouchT) * DEG, cut = (1 - BACK.keep) * (1 - 0.35 * st.sprintT) * (1 - st.crouchT) * w;   // (crouched the hunch stays: straightened, his head rose 15 cm over the game's crouch, 10 Dec)
  const upExcess = Math.max(0, lean('Spine1', 'Neck') - ref('upper')) * (easeS(st.backW) / w);
  for (const [n, k] of [['Spine1', 0.5], ['Spine2', 0.5]]) { rotateWorld(T, J(n), new T.Quaternion().setFromAxisAngle(r, upExcess * cut * k * 1.33)); J(n).updateMatrixWorld(true); }
  // and sideways: the rifle walk clips curl the upper back toward the chest's side-on facing, which reads as a bend to his right
  // (lower back 9 degrees left, upper back 22 right, 10 Dec): each spine segment, bottom up, is stood upright sideways (only
  // the sideways part: the forward lean set above is kept). One line for the whole back left the S in it (upper back 14 right)
  // (standing about too, where the idle leaned it 8 right: one back standing and walking, so starting and stopping does not sway it)
  // Not crouched: there the lean is the crouch walk's forward hunch in a chest turned to the right, the shoulders already level,
  // and standing it up sideways tilted them 21 degrees
  { const wl = w * (1 - easeS(st.adsE || 0)) * (1 - st.crouchT) * 0.9;
    if (wl > 0.01 && !BACK.noSide) for (const [a, b] of [['Spine', 'Spine1'], ['Spine1', 'Spine2'], ['Spine2', 'Neck']]) {
      const d = wp(b).sub(wp(a)), side = Math.atan2(d.dot(r), Math.hypot(d.y, d.dot(f)));
      rotateWorld(T, J(a), new T.Quaternion().setFromAxisAngle(f, -side * wl)); J(a).updateMatrixWorld(true);
    }
  }
  // the head: carried as it is standing (its top tipped HEAD_TILT forward with the face level), turned up and down with the aim
  // as far as the spine's aim does; the clips' own head (dropped, or thrown back by the walk's bob) is not kept
  const tilt = lean('Head', 'HeadTop_End') - lookP, wantTilt = HEAD_TILT - clamp(st.pitch, -50 * DEG, 70 * DEG) * st.aimW;
  const dh = (tilt - wantTilt) * w * (1 - easeS(st.adsE || 0));
  for (const [n, k] of [['Neck', 0.5], ['Head', 0.5]]) { rotateWorld(T, J(n), new T.Quaternion().setFromAxisAngle(r, dh * k)); J(n).updateMatrixWorld(true); }
  // the head level ear to ear (the walk clips tip it toward the rifle, 37 degrees walking); aiming down the sights keeps its
  // cheek on the stock
  // (measured about the head's own facing, not the body's: with the aim 20 degrees off the body and the look 40 up, the head's
  // tilt back read as 11 degrees of roll in the body's frame, and taking that off rolled the head 16 to 21 degrees)
  { const hu = wp('HeadTop_End').sub(wp('Head')), fh = eyeWorld().sub(wp('Head')); fh.y = 0;
    if (fh.lengthSq() > 1e-6 && !BACK.noSide) { fh.normalize(); const roll = Math.atan2(hu.dot(V3(-fh.z, 0, fh.x)), hu.y), wr = w * (1 - easeS(st.adsE || 0)) * (1 - st.crouchT) * 0.9;   // (crouched it stays: crouched still was never levelled, and one that came and went with walking would roll the head 30 degrees at every step off)
      // (a turn of +a about the look axis carries the top toward the right: the roll is taken off with -roll)
      for (const [n, k] of [['Neck', 0.4], ['Head', 0.6]]) { rotateWorld(T, J(n), new T.Quaternion().setFromAxisAngle(fh, -roll * k * wr)); J(n).updateMatrixWorld(true); } } }
}

/* ---- no toe under the floor. A foot the pose leaves with its toes below the ground (a kneeling foot set on its toes, a clip's
   toe-off, getting up from prone: 5 to 20 cm under, found by test-broken.js, 10 Dec) is tipped up at the ankle until the
   ball of the foot is on the ground, and then the toes bend up at their joint, as toes do.                             */
function feetOnFloor() {
  if (st.dead || st.vault || !st.grounded || window.__noFeetFloor) return;
  const floor = st.pos.y; let tipped = 0;
  // a bone turned about its own hinge (its X, to the foot's right, so the foot keeps its heading: a new heading taken from a
  // foot pointing nearly straight down turned it 99 degrees on the shin) until its tip is up to `min`, by the smallest turn
  // that does it and no more than `most`
  const lift = (bone, tipName, min, most) => {
    const o = bone.getWorldPosition(V3()), tip = J(tipName).getWorldPosition(V3()); if (tip.y >= min) return;
    const d = tip.sub(o), len = d.length(); if (len < 1e-4) return; const hinge = V3(1, 0, 0).transformDirection(bone.matrixWorld);
    if (Math.abs(hinge.y) > 0.8) return;   // lying on its side: tipping it would not raise it
    const y = a => d.clone().applyAxisAngle(hinge, a).y;
    // TPP (12 Dec): the way that raises the tip at once, in small steps up to the first that clears. It had taken the way whose
    // far end (69 degrees on) was higher and halved toward it: a foot on its toes, pointing down (the kneeling foot of the
    // crouch turn, its toe 0.8 cm up), went the long way round through the floor and came out 15 cm off, turned 70 degrees
    const sg = y(0.05) >= y(-0.05) ? 1 : -1, STEP = 0.02; let a = 0, best = 0, bestY = y(0), found = false;
    for (a = STEP; a <= most + 1e-9; a += STEP) { const ya = y(sg * a); if (o.y + ya >= min) { found = true; break; } if (ya > bestY) { bestY = ya; best = a; } else break; }   // (past its highest it only comes down again)
    if (found) { let lo = a - STEP, hi = a; for (let i = 0; i < 8; i++) { const m = (lo + hi) / 2; if (o.y + y(sg * m) < min) lo = m; else hi = m; } best = hi; }
    if (best < 1e-4) return;
    tipped += best;   // (for the checks)
    rotateWorld(T, bone, new T.Quaternion().setFromAxisAngle(hinge, sg * best)); bone.updateMatrixWorld(true);
  };
  // TPP (12 Dec): the foot is tipped 30 degrees at most; what that leaves under the ground is taken up by raising the ankle
  // (the leg bent to it in its own plane). With no limit, getting up from the kneel (its back foot still toes down while
  // the ankle comes down to standing) swung that foot 60 to 113 degrees for a few frames to save the toes: an ankle bent
  // double one frame and stretched straight the next. Not lying down or getting up or down: those feet lie on the ground
  const raise = st.stance !== 'prone' && !st.busy && !st.proneMode;
  for (const [k, s] of [['L', 'Left'], ['R', 'Right']]) {
    const L = LOCK[k], foot = J(s + 'Foot'); tipped = 0;
    lift(foot, s + 'ToeBase', floor + 0.015, raise ? 30 * DEG : 1.2);
    if (raise) { const miss = floor + 0.015 - J(s + 'ToeBase').getWorldPosition(V3()).y; if (miss > 0.002) legIK(L, foot.getWorldPosition(V3()).add(V3(0, miss, 0)), J(L.mid).getWorldPosition(V3())); }
    lift(J(s + 'ToeBase'), s + 'Toe_End', floor + 0.005, 1.2);
    // TPP (14 Dec): lying down, or getting down or up: what is still more than 2 cm under the ground after the tipping (a
    // foot lying on its side cannot be tipped up) is taken by raising the ankle. The clips themselves keep every toe on the
    // ground; half-way between two of them (the crawl and the side shuffle, a sprint and the lie-down) a toe went 6 to
    // 10 cm under
    // (lying flat, the whole leg is raised from the hip: bent to a raised ankle, its knee went into the ground instead)
    if (!raise) { const low = Math.min(foot.getWorldPosition(V3()).y, J(s + 'ToeBase').getWorldPosition(V3()).y, J(s + 'Toe_End').getWorldPosition(V3()).y), miss = Math.min(floor - 0.008 - low, 0.15);
      if (miss > 0.002 && st.stance === 'prone') {
        const up = J(L.up), hp = up.getWorldPosition(V3()), lg = foot.getWorldPosition(V3()).sub(hp), flat = Math.hypot(lg.x, lg.z);
        if (flat > 0.2) { const ax = V3(lg.x, 0, lg.z).normalize().cross(V3(0, 1, 0)), th = Math.min(0.35, miss / flat), keep = up.quaternion.clone(), y0 = foot.getWorldPosition(V3()).y;
          rotateWorld(T, up, new T.Quaternion().setFromAxisAngle(ax, th)); up.updateMatrixWorld(true);
          if (foot.getWorldPosition(V3()).y < y0) { up.quaternion.copy(keep); rotateWorld(T, up, new T.Quaternion().setFromAxisAngle(ax, -th)); up.updateMatrixWorld(true); } }
      } else if (miss > 0.002) legIK(L, foot.getWorldPosition(V3()).add(V3(0, miss, 0)), J(L.mid).getWorldPosition(V3())); }
    L.tip = tipped;
  }
}
function footLocks(dt) {
  // (while the standing stance fades in, the feet are on their way to it: they lock once it is in)
  const travelling = Math.hypot(st.vel.x, st.vel.z) > 0.35 || Math.abs(st.turnRate || 0) > 0.25 || (st.restW > 0.02 && st.restW < 0.97), off = !st.grounded || st.dead || st.vault || st.stance === 'prone' || st.busy || travelling || st.ct.outW > 0.01 || (st.ct.on && (Math.abs(st.ct.s) > 1e-3 || st.ct.moving > 0));   // (TPP: through a kneeling turn, and resting part-way round it, the turn clips plant the feet themselves)
  const stepping = ['L', 'R'].some(k => LOCK[k].step);
  for (const k of ['L', 'R']) {
    const L = LOCK[k], foot = J(L.end), toe = J(L.toe), fp = foot.getWorldPosition(V3()), tp = toe.getWorldPosition(V3()), fq = foot.getWorldQuaternion(new T.Quaternion());
    const h = Math.min(fp.y, tp.y) - st.pos.y, down = h < 0.035;
    // TPP (12 Dec): a hold that is too far to keep (35 cm) is let go over the same fifth of a second as any other, not in one
    // frame. Stopping a crouch walk, the walking foot was held while the pose went on to the kneel, then dropped all at once:
    // the foot snapped up to 25 cm in a frame (3 stops in 10, by where the stride was)
    if (L.at && !L.step && L.at.distanceTo(fp) > 0.35) L.drop = true;
    if (off || !down || L.drop) {
      // (a step cut short lets go from where the foot has got to, not from where the step began: crouching from standing, the
      // back foot's step to the kneel was cut when the kneel lifted its heel, and the foot went 33 cm back in one frame)
      if (L.step && L.at) { const e = easeS(L.step.t); L.at = L.step.from.clone().lerp(fp, e).add(V3(0, 0.07 * Math.sin(Math.PI * Math.min(1, L.step.t)), 0)); L.q = L.step.fromQ.clone().slerp(fq, e); }
      L.step = null; L.w = approach(L.w || 0, 0, 18, dt); if (L.w < 0.02) { L.at = null; L.w = 0; L.drop = false; }
    }
    else if (!L.at) { L.at = fp.clone(); L.q = fq.clone(); L.w = 1; }   // set down: held at once
    // a planted foot left behind by a slow turn on the spot (the hips turned, the foot did not): it steps to where the stance
    // wants it, lifted, in a quarter of a second, one foot at a time; the legs never stay crossed or twisted
    if (L.at && !L.step && !stepping && L.w > 0.9 && (L.at.distanceTo(fp) > 0.06 || L.q.angleTo(fq) > 12 * DEG)) L.step = { from: L.at.clone(), fromQ: L.q.clone(), t: 0 };
    let at = L.at, q = L.q;
    if (L.step) {
      const S0 = L.step; S0.t += dt / 0.26; const e = easeS(S0.t);
      at = S0.from.clone().lerp(fp, e).add(V3(0, 0.07 * Math.sin(Math.PI * Math.min(1, S0.t)), 0)); q = S0.fromQ.clone().slerp(fq, e);
      if (S0.t >= 1) { L.at = fp.clone(); L.q = fq.clone(); L.step = null; at = L.at; q = L.q; }
    }
    if (at && L.w > 0.01) {
      // TPP (12 Dec): a hold on its way out takes the foot part of the way back to where it was held (the leg solved whole to
      // that place, the knee's plane eased with it), instead of the leg solved to the held place at part strength: thigh and
      // shin each turned part-way put the ankle where neither pose had it, up to 11 cm under the ground
      const part = L.w <= 0.99, pole = J(L.mid).getWorldPosition(V3()).add(V3(-Math.sin(st.bodyYaw), 0, -Math.cos(st.bodyYaw)).multiplyScalar(0.4 * (part ? L.w : 1)));
      legIK(L, part ? fp.clone().lerp(at, L.w) : at, pole);
      // and its turn: a planted foot does not swivel, so its toes stay put too
      const now = foot.getWorldQuaternion(new T.Quaternion()), want = now.clone().slerp(q, L.w);
      foot.quaternion.copy(foot.parent.getWorldQuaternion(new T.Quaternion()).invert().multiply(want)); foot.updateMatrixWorld(true);
    }
  }
}

/* ================================================================== gun handling: each gun its own way
   Every time below is the game's own (web/guns.js SPEC for the shotgun and sniper, the game's ft / oa / bh for the rifle and the
   switch), so a reload, a pump or a bolt seen on another player happens when it happens for them.
   The gun is placed in three steps and the arms follow it (two-bone IK, each hand turned as it holds the rifle when aiming):
     1. the clip's own hold (the gun between the palms), turned per gun and stance (STYLE.hold), faded out when aiming or firing
     2. aiming: the sight on the line from the eye to the target, the head down on the stock (STYLE.ads)
     3. what the gun is doing: recoil (springs, the game's kick numbers), the pump or bolt after a shot, the reload, the switch
   and then kept out of the body, the legs and the ground.                                                                  */
const STYLE = {
  rifle: {
    // hold: per stance [dx, dy, dz (metres, the gun's frame: +X right, +Y up, +Z back), pitch, yaw, roll (degrees)]
    hold: { stand: [0, 0, 0, -4, 0, 0], move: [0, 0, 0, -6, 0, 0], sprint: [0, 0, 0, 0, 0, 0], crouch: [0, 0, 0, -4, 0, 0], prone: [0, 0, 0, 0, 0, 0], crawl: [0, 0, 0, 0, 0, 0] },
    ready: { down: 18, inward: 5, drop: 0.02, move: 4 },   // the low ready when not aiming: butt in the shoulder, muzzle this far down and in (move: more down while walking)
    ads: { time: 0.18, eye: 0.06, cheek: 7, pocket: [0.03, 0, 0.01], lean: 0.12, twist: 0.08 },   // eye: how far in front of the butt plate the eye sits (cheek on the comb); pocket: the butt's place from the shoulder joint (in, up, forward; metres)
    kick: { back: 0.82, rise: 1.5, yaw: 0.95, roll: 1.7, first: 1.4, body: 1 },
    reload: { tac: 2.24, empty: 2.72, atMag: 0.36, out: 0.4, away: 0.74, back: 0.86, insert: 1.15, seat: 1.44, done: 1.75, handle: 1.84, pull: 1.96, release: 2.12, home: 2.155 },
    cant: [-0.04, -0.03, 0.06, 12, 0, -22],      // the gun during a reload: in toward the chest, muzzle up, rolled so the magazine well faces the left hand
  },
  shotgun: {
    // carried low and tucked: muzzle down, the stock under the arm
    hold: { stand: [0, -0.02, 0.02, -9, 0, 0], move: [0, -0.02, 0.02, -11, 0, 0], sprint: [0, 0, 0, 0, 0, 0], crouch: [0, -0.01, 0.01, -7, 0, 0], prone: [0, 0, 0, 0, 0, 0], crawl: [0, 0, 0, 0, 0, 0] },
    ready: { down: 20, inward: 5, drop: 0.02, move: 1 },
    ads: { time: 0.2, eye: 0.07, cheek: 5, pocket: [0.03, 0.01, 0.01], lean: 0.2, twist: 0.22 },   // more upright behind a shotgun
    kick: { back: 2.3, rise: 3.3, yaw: 1.6, roll: 2.4, first: 1, body: 1 },
    reload: { start: 0.46, each: 0.5, insert: 0.3, end: 0.4, rack: 0.62 },
    cycle: { from: 0.02, back: 0.08, fwd: 0.17, travel: 0.085 },
    cant: [-0.03, -0.02, 0.05, 10, 0, 28],       // rolled the other way: the loading port under the receiver turned toward the left hand
  },
  sniper: {
    // heavy: carried with the muzzle well down, brought up only to shoot
    hold: { stand: [0, -0.01, 0, -12, 0, 0], move: [0, -0.01, 0, -15, 0, 0], sprint: [0, 0, 0, 0, 0, 0], crouch: [0, 0, 0, -10, 0, 0], prone: [0, 0, 0, 0, 0, 0], crawl: [0, 0, 0, 0, 0, 0] },
    ready: { down: 30, inward: 6, drop: 0.02, move: 5 },   // the heavy gun hangs lowest
    ads: { time: 0.22, eye: 0.06, cheek: 10, pocket: [0.03, -0.01, 0.01], lean: 0.08, twist: 0.16 },  // the head well down behind the scope
    kick: { back: 3.1, rise: 4.2, yaw: 2, roll: 2.6, first: 1, body: 1 },
    reload: { tac: 2.5, empty: 3.4, atMag: 0.42, out: 0.6, away: 0.95, back: 1.35, insert: 1.72, seat: 1.86, done: 2.3, bolt: 2.3 },
    cycle: { from: 0.05, lift: 0.11, back: 0.2, fwd: 0.3, down: 0.36, done: 0.46, travel: 0.085, turn: 1.05 },
    cant: [-0.03, -0.03, 0.05, 10, 0, -14],
  },
};
const MAG = { rifle: 30, shotgun: 6, sniper: 5 };
const SWITCH = { holster: 0.28, draw: 0.32 };   // the game's oa
const KICK_SPR = { z: [44, 0.55], p: [36, 0.5], y: [30, 0.45], r: [31, 0.42] };   // the game's rifle recoil springs (bh.rifle.recoil.spr)
const easeS = t => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); }, span = (v, a, b) => b > a ? clamp((v - a) / (b - a), 0, 1) : v >= b ? 1 : 0;   // (two moments at the same instant are a step: 0 / 0 was not a number, and the sniper's bolt, 0.2 s after a shot, threw the whole frame back to the clip's pose, the one-frame blip of 10 Dec)

// a change in the gun's own frame, turned about a point of the gun: [dx, dy, dz, pitch, yaw, roll] (degrees)
function offsetM(d, pivot, k = 1) {
  const R = new T.Matrix4().makeRotationFromEuler(new T.Euler(d[3] * DEG * k, d[4] * DEG * k, d[5] * DEG * k, 'YXZ'));
  return new T.Matrix4().makeTranslation(d[0] * k + pivot.x, d[1] * k + pivot.y, d[2] * k + pivot.z).multiply(R).multiply(new T.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
}
function blendM(a, b, w) {
  if (w <= 0) return a.clone(); if (w >= 1) return b.clone();
  const pa = V3(), qa = new T.Quaternion(), pb = V3(), qb = new T.Quaternion(), sc = V3();
  a.decompose(pa, qa, sc); b.decompose(pb, qb, sc);
  return new T.Matrix4().compose(pa.lerp(pb, w), qa.slerp(qb, w), V3(1, 1, 1));
}
const lerpA = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const kick = { z: { x: 0, v: 0 }, p: { x: 0, v: 0 }, y: { x: 0, v: 0 }, r: { x: 0, v: 0 } };
function stepKick(dt) {
  const n = Math.max(1, Math.ceil(dt * 240)), h = dt / n;
  for (const [k, s] of Object.entries(kick)) { const [w, z] = KICK_SPR[k]; for (let i = 0; i < n; i++) { s.v += (-w * w * s.x - 2 * z * w * s.v) * h; s.x += s.v * h; } }
}
const eyeWorld = () => { const h = J('Head'); return h.getWorldPosition(V3()).add(EYE_LOCAL.clone().applyQuaternion(h.getWorldQuaternion(new T.Quaternion()))); };
const bodyF = () => V3(-Math.sin(st.bodyYaw), 0, -Math.cos(st.bodyYaw)), bodyR = () => V3(Math.cos(st.bodyYaw), 0, -Math.sin(st.bodyYaw));

// a hand to a matrix (position and turn), through its two arm bones; if it is out of reach, the shoulder rolls forward first
// (the collarbone turns about the vertical) by as much as the arm is short, as a real shoulder does
/* ---- the elbow keeps out of the ribs. With the gun across his chest the right hand is in front of the breastbone, and an elbow
   dropped straight down from there sat 3 to 7 cm inside the ribs and the vest in every standing pose (his picture from the
   front, 10 Dec). The torso is taken as an oval tube from the lower back to the neck (measured from the skin, vest and
   pouches included: 20.5 cm to each side, 13 back and 21 forward of the spine's line); the elbow is swung outward about
   the line from shoulder to hand, as little as clears it and at most ELBOW.max (45: past that it is a raised wing), eased over a few frames.              */
const ELBOW = { half: 0.205, depth: 0.17, fwd: 0.04, margin: 0.025, armpit: 0.055, max: 45, rate: 14, sw: { Left: 0, Right: 0 } };
let frameDt = 1 / 60, frameN = 0;
// lying down: an elbow the pole would put in the ground (the right one, 7 cm under while crawling) is swung round the line from
// shoulder to hand, the shorter way, until it is over it
function elbowFloor(side, target, pole) {
  const min = st.pos.y + CRAWL.elbow, sh = J(side + 'Arm').getWorldPosition(V3()), el = J(side + 'ForeArm').getWorldPosition(V3()), wr = J(side + 'Hand').getWorldPosition(V3());
  const la = sh.distanceTo(el), lb = el.distanceTo(wr), tg = target.clone().sub(sh), dist = Math.min(Math.max(tg.length(), 1e-4), (la + lb) * 0.999), dir = tg.normalize();
  const A = Math.acos(clamp((la * la + dist * dist - lb * lb) / (2 * la * dist), -1, 1)), c = sh.clone().addScaledVector(dir, Math.cos(A) * la), rad = Math.sin(A) * la;
  const tp = pole.clone().sub(sh), s0 = tp.sub(dir.clone().multiplyScalar(tp.dot(dir))); if (rad < 0.02 || s0.lengthSq() < 1e-8) return pole; s0.normalize();
  const n = dir.clone().cross(s0).normalize(), at = th => c.clone().addScaledVector(s0, Math.cos(th) * rad).addScaledVector(n, Math.sin(th) * rad);
  if (at(0).y >= min) return pole;
  for (let d = 3; d <= 150; d += 3) for (const sg of [1, -1]) { const e = at(sg * d * DEG); if (e.y >= min) return e; }
  return pole;
}
function elbowClear(side, target, pole) {
  if (st.stance === 'prone' && !st.dead && !ELBOW.off) { ELBOW.sw[side] = 0; return elbowFloor(side, target, pole); }
  if (ELBOW.off || st.stance === 'prone' || st.dead) { ELBOW.sw[side] = 0; return pole; }
  const sh = J(side + 'Arm').getWorldPosition(V3()), el = J(side + 'ForeArm').getWorldPosition(V3()), wr = J(side + 'Hand').getWorldPosition(V3());
  const la = sh.distanceTo(el), lb = el.distanceTo(wr), tg = target.clone().sub(sh), dist = Math.min(Math.max(tg.length(), 1e-4), (la + lb) * 0.999), dir = tg.normalize();
  const A = Math.acos(clamp((la * la + dist * dist - lb * lb) / (2 * la * dist), -1, 1)), c = sh.clone().addScaledVector(dir, Math.cos(A) * la), rad = Math.sin(A) * la;
  const tp = pole.clone().sub(sh), s0 = tp.sub(dir.clone().multiplyScalar(tp.dot(dir))); if (rad < 0.02 || s0.lengthSq() < 1e-8) return pole; s0.normalize();
  // the torso's frame: the line from the lower back to the neck, the shoulders' line square to it, forward
  const a = J('Spine').getWorldPosition(V3()), ax = J('Neck').getWorldPosition(V3()).sub(a), len = ax.length(); ax.normalize();
  const r = J('RightArm').getWorldPosition(V3()).sub(J('LeftArm').getWorldPosition(V3())); r.addScaledVector(ax, -r.dot(ax)).normalize(); const f = ax.clone().cross(r).normalize();   // (forward is -Z)
  const n = dir.clone().cross(s0).normalize(); if (n.dot(r) * (side === 'Right' ? 1 : -1) < 0) n.negate();   // a positive swing takes the elbow outward
  const hw = ELBOW.half + ELBOW.margin, hd = ELBOW.depth + ELBOW.margin;
  const out = (p, less = 0) => { const d = p.clone().sub(a), t = d.dot(ax) / len; if (t < -0.35 || t > 0.8) return 1; const x = d.dot(r) / (hw - less), z = (d.dot(f) - ELBOW.fwd) / (hd - less); return Math.sqrt(x * x + z * z) - 1; };   // > 0 outside the oval (less: a smaller oval, for the upper arm by the armpit, which starts on the oval's edge)
  const at = th => c.clone().addScaledVector(s0, Math.cos(th) * rad).addScaledVector(n, Math.sin(th) * rad);
  const clear = th => { const e = at(th); return Math.min(out(e), out(sh.clone().lerp(e, 0.5), ELBOW.armpit), out(sh.clone().lerp(e, 0.75), ELBOW.armpit * 0.5), out(e.clone().lerp(target, 0.3)), out(e.clone().lerp(target, 0.55))); };
  let want = 0;
  if (clear(0) < 0) { let best = 0, bv = clear(0); want = -1; for (let d = 4; d <= ELBOW.max; d += 4) { const v = clear(d * DEG); if (v >= 0) { want = d * DEG; break; } if (v > bv) { bv = v; best = d * DEG; } } if (want < 0) want = best; }
  ELBOW.sw[side] = approach(ELBOW.sw[side], want, ELBOW.rate, frameDt);
  return ELBOW.sw[side] > 1e-3 ? at(ELBOW.sw[side]) : pole;
}
// TPP (14 Dec): a wrist bends no further than a right angle. A hand put on a gun keeps the gun's turn wherever the arm
// has to come from: reaching for the rifle on his back, at the belt pouch in a reload, on the crawl's carried gun, the hand
// was folded 100 to 160 degrees back on its forearm. Past 90 the hand is turned back toward the forearm's line (the holds
// themselves are 57 to 77 degrees: untouched). The hand stays where it was put; only its turn gives
const WRIST_MAX = 90 * DEG, PALM_MARK = { Left: new T.Object3D(), Right: new T.Object3D() };
function wristLimit(hand) {
  const a = hand.position.clone().normalize(), h = V3(0, 1, 0).applyQuaternion(hand.quaternion), ang = Math.acos(clamp(a.dot(h), -1, 1));
  if (!(ang > WRIST_MAX)) return false;
  const ax = h.clone().cross(a); if (ax.lengthSq() < 1e-10) return false;
  hand.quaternion.premultiply(new T.Quaternion().setFromAxisAngle(ax.normalize(), ang - WRIST_MAX));
  return true;
}
// relax (TPP, 14 Dec): how far the hand is from the gun on a reload's trip to the belt (0 on the gun, 1 at the pouch). On the
// gun the hand has the gun's turn; at the pouch it had it still, a hand set for the fore-end held down at his hip, the wrist
// folded 105 degrees crouched and 133 lying down. There the wrist is straight (the hand's own roll kept) and the palm is
// still brought to the pouch
function armTo(side, M, w, pole, relax = 0) {
  if (w <= 0.001) return;
  {
    const tp0 = V3().setFromMatrixPosition(M), sh = J(side + 'Arm'), el = J(side + 'ForeArm'), hd = J(side + 'Hand');
    const reach = (sh.getWorldPosition(V3()).distanceTo(el.getWorldPosition(V3())) + el.getWorldPosition(V3()).distanceTo(hd.getWorldPosition(V3()))) * 0.995;
    for (let i = 0; i < 2; i++) {
      const over = sh.getWorldPosition(V3()).distanceTo(tp0) - reach; if (over <= 0.003) break;
      const cl = J(side + 'Shoulder'), ang = Math.min(0.4, over / 0.16) * w * (side === 'Right' ? 1 : -1);
      rotateWorld(T, cl, new T.Quaternion().setFromAxisAngle(V3(0, 1, 0), ang)); cl.updateMatrixWorld(true);
    }
  }
  const hand = J(side + 'Hand'), tp = V3().setFromMatrixPosition(M), tq = new T.Quaternion().setFromRotationMatrix(M);
  const bones = [J(side + 'Arm'), J(side + 'ForeArm'), hand], keep = bones.map(b => b.quaternion.clone());
  pole = elbowClear(side, tp, pole);
  twoBoneIK(T, bones[0], bones[1], hand, tp, pole, w);
  // the hand's turn on its forearm: the gun's; relaxed, its roll about the forearm only (a straight wrist)
  const handTurn = () => { const want = hand.parent.getWorldQuaternion(new T.Quaternion()).invert().multiply(tq);
    if (relax > 0.001) { const tw = new T.Quaternion(0, want.y, 0, want.w); if (tw.lengthSq() > 1e-8) want.slerp(tw.normalize(), relax); }
    return want; };
  hand.quaternion.slerp(handTurn(), w);
  const bad = () => bones.some(b => !Number.isFinite(b.quaternion.x + b.quaternion.y + b.quaternion.z + b.quaternion.w));
  // a degenerate frame (the pole on the arm's own line): keep the arm as the clip had it rather than lose it
  if (bad()) bones.forEach((b, i) => b.quaternion.copy(keep[i]));
  else if (relax > 0.001 || Math.acos(clamp(hand.position.clone().normalize().dot(V3(0, 1, 0).applyQuaternion(hand.quaternion)), -1, 1)) > WRIST_MAX) {
    // the wrist limited or relaxed: the palm is what has a place to be (the grip, the magazine, the pouch), so the arm is
    // solved for the palm with the hand as it will be turned, and the turn set again for where the forearm ended (three
    // rounds at most). Turned about a wrist left where it was, the palm ended 4 to 13 cm off a reload's marks
    const mk = PALM_MARK[side]; if (mk.parent !== hand) hand.add(mk);
    bones.forEach((b, i) => b.quaternion.copy(keep[i])); bones[0].updateMatrixWorld(true);
    twoBoneIK(T, bones[0], bones[1], hand, tp, pole, 1); hand.quaternion.copy(handTurn()); wristLimit(hand); bones[0].updateMatrixWorld(true);
    if (st.stance === 'prone' && !st.dead && !ELBOW.off) pole = elbowFloor(side, hand.getWorldPosition(V3()), pole);   // (lying down: the elbow off the ground, for where the wrist now is)
    const pl = hand.worldToLocal(palm(side)), palmWant = pl.clone().applyQuaternion(tq).add(tp); mk.position.copy(pl);
    for (let i = 0; i < 3; i++) {
      if (mk.getWorldPosition(V3()).distanceToSquared(palmWant) < 4e-6) break;
      twoBoneIK(T, bones[0], bones[1], mk, palmWant, pole, 1);
      hand.quaternion.copy(handTurn()); wristLimit(hand); bones[0].updateMatrixWorld(true);
    }
    if (bad()) bones.forEach((b, i) => b.quaternion.copy(keep[i]));
    else if (w < 0.999) bones.forEach((b, i) => b.quaternion.copy(keep[i].clone().slerp(b.quaternion, w)));
  }
  bones[0].updateMatrixWorld(true);
}

/* ---- the moving parts: the shotgun's pump, the sniper's bolt (back and turned), the magazines; set from the gun's state */
function setPart(g, name, x, y, z, rz = 0, visible = true) {
  const p = g.parts && g.parts[name]; if (!p) return;
  p.group.position.set(p.rest.x + x, p.rest.y + y, p.rest.z + z); p.group.rotation.set(0, 0, rz); p.group.visible = visible;
}
function restParts(g) { for (const n of ['pump', 'bolt', 'mag']) setPart(g, n, 0, 0, 0); }
// the action after a shot, t seconds after it (the game's cycle()): how far back, and how much the right hand is on the bolt
function cycleAt(id, t) {
  const c = STYLE[id].cycle; if (!c) return { k: 0, hand: 0 };
  if (id === 'shotgun') { const k = t < c.from ? 0 : t < c.back ? easeS(span(t, c.from, c.back)) : 1 - easeS(span(t, c.back + 0.04, c.fwd)); return { k, hand: 0 }; }
  const lift = easeS(span(t, c.lift, c.lift + 0.1)) * (1 - easeS(span(t, c.down, c.down + 0.1)));
  const back = easeS(span(t, c.lift + 0.09, c.back)) * (1 - easeS(span(t, c.fwd - 0.12, c.fwd)));
  return { k: back, lift, hand: easeS(span(t, c.from, c.lift)) * (1 - easeS(span(t, c.down + 0.06, c.done))) };
}

/* ---- the reload, t seconds in: where the left palm goes (in the gun's frame), the gun's tilt, the parts, the rounds */
function reloadTime(id, empty) {
  const r = STYLE[id].reload;
  if (id === 'shotgun') { const n = Math.max(1, MAG.shotgun - st.ammo.shotgun); return r.start + n * r.each + r.end + (empty ? r.rack : 0); }
  return empty ? r.empty : r.tac;
}
// the belt pouch, front left (shells and magazines come from it and go back to it): in the body, as the gun moves about
const pouchW = () => st.stance === 'prone'
  ? J('Hips').getWorldPosition(V3()).addScaledVector(bodyF(), 0.25).addScaledVector(bodyR(), -0.24).setY(st.pos.y + 0.12)   // lying down: the belt is under him, so the hand goes to the left hip's side, off the ground
  : J('Hips').getWorldPosition(V3()).addScaledVector(bodyF(), 0.15).addScaledVector(bodyR(), -0.13).add(V3(0, 0.02, 0));
function reloadPose(g, R, G) {
  const inv = G.clone().invert(), pouch = pouchW().applyMatrix4(inv);
  const id = R.gun, r = STYLE[id].reload, t = R.t, out = { left: g.support.clone(), turn: null, cant: Math.min(easeS(t / 0.3), 1 - easeS((t - (R.T - 0.42)) / 0.36)), right: null, look: null, shell: false };
  const P = g.pts;
  if (id === 'shotgun') {
    const n = R.n, k = Math.floor((t - r.start) / r.each), u = (t - r.start) - k * r.each, loading = t >= r.start && k < n;
    if (k >= 0 && k < n && u >= r.insert && R.in <= k && st.ammo.shotgun < MAG.shotgun) { R.in = k + 1; st.ammo.shotgun++; }
    const portP = P.port.clone().add(V3(-0.01, -0.012, 0.03)), belt = pouch;
    const a = t < r.start ? easeS(span(t, 0.05, r.start)) : loading ? 1 : 1 - easeS(span(t, r.start + n * r.each, r.start + n * r.each + r.end * 0.8));
    const fetch = loading ? (u < r.insert ? 1 - easeS(span(u, 0.02, r.insert)) : easeS(span(u, r.insert + 0.03, r.each))) : 0;
    out.left = g.support.clone().lerp(portP, a).lerp(belt, fetch * a);
    out.free = fetch * a;
    out.turn = -50 * a;                                  // the palm turned up under the receiver, thumb pushing the shell in
    out.shell = loading && u < r.insert + 0.02;           // a shell in the fingers from the belt to the port
    out.look = portP; out.lookW = a;
    if (R.empty) {
      const t0 = R.T - r.rack + 0.08, kk = easeS(span(t, t0, t0 + 0.16)) * (1 - easeS(span(t, t0 + 0.22, t0 + 0.4)));
      setPart(g, 'pump', 0, 0, STYLE.shotgun.cycle.travel * kk);
      if (t >= t0 - 0.05) out.left.z += STYLE.shotgun.cycle.travel * kk;
    }
    return out;
  }
  // the rifle and the sniper: the magazine out, away, a fresh one up and in, seated; then the bolt if it ran dry
  const magP = P.mag, away = pouch;
  const toMag = easeS(span(t, 0.06, r.atMag)), off = t < r.out ? 0 : t < r.back ? easeS(span(t, r.out, r.away)) : 1 - easeS(span(t, r.back, r.insert));
  const home = easeS(span(t, r.seat + 0.08, r.done));
  out.left = g.support.clone().lerp(magP, toMag * (1 - home)).lerp(away, off * (1 - home));
  out.turn = -35 * toMag * (1 - home);
  // the magazine rides in the hand from the well to the pouch and back (hidden at the pouch: swapped for a full one)
  const md = magP.clone().lerp(away, off).sub(magP); setPart(g, 'mag', md.x, md.y - (t >= r.out && t < r.seat ? 0.012 * (1 - off) : 0), md.z, 0, !(t > r.away + 0.03 && t < r.back - 0.03));
  if (t >= r.seat && !R.seated) { R.seated = true; st.ammo[id] = MAG[id]; }
  out.look = magP; out.lookW = toMag * (1 - home);
  out.free = off;   // at the pouch the hand is the arm's own (armTo's relax)
  if (R.empty && id === 'sniper') {   // the bolt, worked by the right hand, from r.bolt
    const c = STYLE.sniper.cycle, ct = cycleAt('sniper', Math.max(0, t - r.bolt + c.from));
    R.bolt = ct;
  }
  if (R.empty && id === 'rifle') {    // the left hand to the charging handle, pulls it back, lets it go
    const h = P.handle, a = easeS(span(t, r.done, r.handle)) * (1 - easeS(span(t, r.release + 0.04, R.T - 0.12)));
    const pull = easeS(span(t, r.handle, r.pull)) * (1 - easeS(span(t, r.release, r.home)));
    out.left = out.left.lerp(h.clone().add(V3(-0.02, 0.01, 0.06 * pull)), a);
    setPart(g, 'bolt', 0, 0, t < r.release ? 0.062 : 0.062 * (1 - easeS(span(t, r.release, r.home))));   // locked back on the empty magazine until the hand lets it go
  }
  return out;
}

/* ---- the gun on the back (switching, and the gun not in the hands): muzzle up over the left shoulder, the butt at the right
   hip, its top facing out; and the moment between, upright in front of the right shoulder. In the upper chest bone's frame
   (the model faces +Z there, +X is its left) */
const STOW = { butt: V3(-0.14, -0.5, -0.25), dir: V3(0.36, 0.93, 0.2).normalize(), top: V3(1, 0, 0) };   // lying on its side (top to his left): top facing out, the rifle's magazine went 21 cm into his back (10 Dec)   // dir leans in with the upper back's curve: straight up in the chest's frame, a slung sniper stood 13 cm off the vest (10 Dec)
const PRESENT = { grip: V3(-0.2, -0.12, 0.22), dir: V3(0.08, 0.97, 0.2).normalize(), top: V3(0.6, 0, -0.8).normalize() };
function frameM(g, ref, dir, top, at, point) {   // the gun turned so its muzzle runs along dir and its top along top, point at at
  const d = dir.clone(), up = top.clone().sub(d.clone().multiplyScalar(top.dot(d))).normalize(), side = up.clone().cross(d.clone().negate());
  const rot = new T.Matrix4().makeBasis(side, up, d.clone().negate());
  const local = rot.clone().setPosition(at.clone().sub(point.clone().applyMatrix4(rot)));
  return J(ref).matrixWorld.clone().multiply(local);
}
// the gun on the back rests on two places: its butt on the lower back (kept in the lowest spine bone's frame) and its upper part
// on the shoulder blades (the upper chest's frame), so it lies along the back as the back bends. Held by the upper chest
// alone, its butt stood up to 13 cm off the back crawling and getting up (10 Dec). The two anchors are taken once from the
// relaxed standing idle, where STOW was fitted to the vest.
let STOW_A = null;
const stowP = new Pose(lib.n);
function stowAnchors() {
  const keepQ = S.bones.map(b => b.quaternion.clone()), keepP = S.bones[lib.hips].position.clone();
  lib.get('rifle_idle_plain').sample(0, stowP); apply(S, lib, stowP); body.updateMatrixWorld(true);
  const s2 = J('Spine2').matrixWorld, buttW = STOW.butt.clone().applyMatrix4(s2), topW = STOW.butt.clone().addScaledVector(STOW.dir, 0.7).applyMatrix4(s2);
  STOW_A = { butt: buttW.applyMatrix4(J('Spine').matrixWorld.clone().invert()), top: topW.applyMatrix4(s2.clone().invert()) };
  S.bones.forEach((b, i) => b.quaternion.copy(keepQ[i])); S.bones[lib.hips].position.copy(keepP); body.updateMatrixWorld(true);
}
function stowM(g) {
  if (!g.pts) return frameM(g, 'Spine2', STOW.dir, STOW.top, STOW.butt, g.grip);
  if (!STOW_A) stowAnchors();
  const buttW = STOW_A.butt.clone().applyMatrix4(J('Spine').matrixWorld), topW = STOW_A.top.clone().applyMatrix4(J('Spine2').matrixWorld);
  const d = topW.sub(buttW).normalize(), ref = STOW.top.clone().transformDirection(J('Spine2').matrixWorld);
  const up = ref.sub(d.clone().multiplyScalar(ref.dot(d))).normalize(), side = up.clone().cross(d.clone().negate());
  const rot = new T.Matrix4().makeBasis(side, up, d.clone().negate());
  return rot.setPosition(buttW.sub(g.pts.butt.clone().applyMatrix4(rot)));
}
/* ---- going down: the slung gun comes off his back and drops to the floor beside him, lying on its side (the game drops every
   gun a player carries when they go down). Held on the back it went through the floor when he fell on his back, or stood up
   in the air when he folded forward (10 Dec). Back on the back when he gets up.                                            */
const restP = new Pose(lib.n);
// his body as bone lines and how far the gun's line keeps from each (the torso in its vest is thickest)
const DEATH_LIMBS = [['Hips', 'Spine2', 0.26], ['Spine2', 'Head', 0.24], ['LeftArm', 'LeftForeArm', 0.15], ['LeftForeArm', 'LeftHand', 0.15], ['RightArm', 'RightForeArm', 0.15], ['RightForeArm', 'RightHand', 0.15], ['LeftHand', 'LeftHandIndex4', 0.12], ['RightHand', 'RightHandIndex4', 0.12],
  ['LeftUpLeg', 'LeftLeg', 0.18], ['LeftLeg', 'LeftFoot', 0.15], ['LeftFoot', 'LeftToeBase', 0.15], ['RightUpLeg', 'RightLeg', 0.18], ['RightLeg', 'RightFoot', 0.15], ['RightFoot', 'RightToeBase', 0.15]];
const segSeg = (p1, q1, p2, q2) => { let best = 9; for (let i = 0; i <= 8; i++) { const p = p1.clone().lerp(q1, i / 8); best = Math.min(best, p.distanceTo(seg(p, p2, q2))); } for (let i = 0; i <= 8; i++) { const p = p2.clone().lerp(q2, i / 8); best = Math.min(best, p.distanceTo(seg(p, p1, q1))); } return best; };
function deathRest() {   // hips and head where the death clip ends, in the world
  const o = st.overlays.find(x => x.tag === 'death');
  if (!o) { const r = [J('Hips').getWorldPosition(V3()), J('Head').getWorldPosition(V3())]; r.limbs = DEATH_LIMBS.map(([a, b, rad]) => [J(a).getWorldPosition(V3()), J(b).getWorldPosition(V3()), rad]); return r; }
  const keepQ = S.bones.map(b => b.quaternion.clone()), keepP = S.bones[lib.hips].position.clone();
  o.clip.sample(o.end, restP, o.root); apply(S, lib, restP); body.updateMatrixWorld(true);
  const out = [J('Hips').getWorldPosition(V3()), J('Head').getWorldPosition(V3())];
  out.limbs = DEATH_LIMBS.map(([a, b, rad]) => [J(a).getWorldPosition(V3()), J(b).getWorldPosition(V3()), rad]);
  if (o.root) {   // the ground still to travel, turned as animate turns it
    const r0 = o.clip.rootAt(Math.min(o.t, o.end)), r1 = o.clip.rootAt(o.end), dx = r1[0] - r0[0], dz = r1[1] - r0[1];
    const c = Math.cos(st.bodyYaw + Math.PI), sn = Math.sin(st.bodyYaw + Math.PI), mv = V3(dx * c + dz * sn, 0, -dx * sn + dz * c);
    out.forEach(v => v.add(mv)); out.limbs.forEach(([a, b]) => { a.add(mv); b.add(mv); });
  }
  S.bones.forEach((b, i) => b.quaternion.copy(keepQ[i])); S.bones[lib.hips].position.copy(keepP); body.updateMatrixWorld(true);
  return out;
}
function backDrop(g, dt) {
  const D = st.backDrop || (st.backDrop = { t: 0, from: null });
  D.t += dt;
  const now = stowM(g);
  // on his back until he is down (hips near the floor, or 1.6 s at most), so where he lies is known
  const tilt = V3(0, 1, 0).transformDirection(J('Spine2').matrixWorld).y;   // the upper back's up axis: below 0.5 it is bent 60 degrees and the gun slides off
  const hipsUp = J('Hips').getWorldPosition(V3()).y - st.pos.y;
  if (D.go == null && (hipsUp < 0.45 || (D.t > 0.5 && tilt < 0.5 && hipsUp < 0.8) || D.t > 1.6)) D.go = D.t;   // (bent over on his feet is not a fall: it slid off a man still standing, 10 Dec)
  if (D.go == null || !D.from) { D.from = now; return now; }
  if (!D.to) {
    const mid = g.pts.butt.clone().lerp(g.muzzle, 0.5), m0 = D.from, at = mid.clone().applyMatrix4(m0);
    let d;
    // beside him, never under him: pushed off the line of his body (hips to head) to 40 cm out, on the side it was already on;
    // the line where the death clip will leave him (its last frame and the ground it still travels), since some roll over
    const R = deathRest(), [hp, hd] = R;
    let ln = V3(hd.x - hp.x, 0, hd.z - hp.z); ln = ln.lengthSq() < 1e-4 ? bodyF() : ln.normalize();
    const perp = V3(-ln.z, 0, ln.x), off = (at.x - hp.x) * perp.x + (at.z - hp.z) * perp.z, sgn = off < 0 ? -1 : 1;
    d = V3().copy(ln);   // lying along him
    // the nearest spot, out from his line on its side first, where the gun clears every limb of his last pose by 14 cm
    const half = g.muzzle.distanceTo(g.pts.butt) / 2, base = at.clone();
    const clear = c => { const a = c.clone().addScaledVector(d, -half), b = c.clone().addScaledVector(d, half); a.y = b.y = st.pos.y + 0.04; return Math.min(...R.limbs.map(([p, q, rad]) => segSeg(a, b, p, q) - rad)); };
    let pick = null;
    for (const out of [0.4, 0.55, 0.7, 0.85, 1.0, 1.2]) for (const side of [sgn, -sgn]) for (const along of [0, 0.3, -0.3]) {
      if (pick) break;
      const c = base.clone().addScaledVector(perp, side * out - off).addScaledVector(d, along);
      if (clear(c) > 0) pick = c;
    }
    at.copy(pick || base.clone().addScaledVector(perp, sgn * 1.2 - off));
    const floor = onBox(at.x, at.z, st.pos.y + 0.5) || 0;
    const up = V3(0, 1, 0).cross(d).normalize();   // lying on its side: its top faces sideways
    const side = up.clone().cross(d.clone().negate()), rot = new T.Matrix4().makeBasis(side, up, d.clone().negate());
    D.to = rot.setPosition(V3(at.x, floor + 0.035, at.z).sub(mid.applyMatrix4(rot)));
  }
  const k = clamp((D.t - D.go) / 0.35, 0, 1);
  return blendM(D.from, D.to, k * k);   // falls, quickening
}

/* ---- the knife: the rifle clips held an invisible rifle up with both hands (10 Dec). With the knife out both arms take the
   relaxed end of 'Rifle Put Back' (hanging at his sides), the knife in the right hand; moving, they swing as Mixamo's unarmed
   walk, run and sprint; the slash is Mixamo's knife stab (rear hand, fore grip), played over the arms. */
const knifeP = new Pose(lib.n);
const knifeA = new Pose(lib.n), knifeB = new Pose(lib.n);
// each unarmed cycle's phase, matched to the rifle cycle the legs play (their legs' swing lined up): by the measured phases
// alone the knife's arms ran a fifth of a stride ahead of the legs (10 Dec)
const KPH = (() => {
  // as drawn: the rifle cycle's body with the unarmed cycle's arms only (its shoulders' twist is not taken, so lining up its
  // legs left the hands a fifth of a stride early); the right hand furthest forward as the left foot is (10 Dec)
  const save = [body.position.clone(), body.rotation.y]; body.position.set(0, 0, 0); body.rotation.y = 0;
  const RP = new Pose(lib.n), UP = new Pose(lib.n), N = 40, out = {};
  const z = n => J(n).getWorldPosition(V3()).z;
  const armBones = []; lib.bones.forEach((bi, j) => { if (/^(Left|Right)(Shoulder|Arm|ForeArm|Hand.*)$/.test(S.bones[bi].name)) armBones.push(j); });
  for (const [n, ref] of [['unarmed_walk_forward', 'rifle_walk_forward'], ['unarmed_run_forward', 'rifle_run_forward'], ['unarmed_sprint', 'rifle_sprint_forward'], ['unarmed_walk_back', 'rifle_walk_backward'], ['unarmed_run_back', 'rifle_run_backward']]) {
    const rc = lib.get(ref), uc = lib.get(n); let best = -1e9, bk = 0;
    for (let k = 0; k < N; k++) {
      let c = 0;
      for (let i = 0; i < N; i++) {
        rc.sample(((i / N + M[ref].phase) % 1) * rc.dur, RP); uc.sample(((i / N + k / N) % 1) * uc.dur, UP);
        for (const j of armBones) for (let m = 0; m < 4; m++) RP.q[j * 4 + m] = UP.q[j * 4 + m];
        apply(S, lib, RP); body.updateMatrixWorld(true);
        c += (z('RightFoot') - z('LeftFoot')) * (z('LeftHand') - z('RightHand'));   // forward is -Z: left foot ahead with right hand ahead
      }
      if (c > best) { best = c; bk = k; }
    }
    out[n] = bk / N;
  }
  body.position.copy(save[0]); body.rotation.y = save[1];
  window.__KPH = out;
  return out;
})();
function knifeArms(dt) {
  // (not prone: the arms hanging at his sides went down through the floor lying on his front; prone lying still he rests on his
  // elbows as Mixamo's 'On Stomach, Elbows Supporting' (the rifle's prone arms held an invisible rifle, 10 Dec); crawling keeps
  // the crawl's own pull)
  const kn = GUNS[st.gun].knife && !(st.sw && st.sw.phase === 'holster') && !st.throwing && !st.dead && !st.vault;   // (TPP, 14 Dec: from the frame it is out, under the switch's arms, so the two agree when the switch ends)
  const on = kn && st.stance !== 'prone' && st.busy !== 'down';
  st.knifeW = approach(st.knifeW || 0, on ? 1 : 0, 10, dt);
  st.knifeHW = approach(st.knifeHW || 0, kn ? 1 : 0, 12, dt);
  st.knifePW = approach(st.knifePW || 0, kn && ((st.stance === 'prone' && !st.busy && Math.hypot(st.vel.x, st.vel.z) < 0.15) || st.busy === 'down') ? 1 : 0, 6, dt);   // (going down too: the kneel-to-prone clip held an invisible rifle at the chest)
  let sw = 0; for (const o of st.overlays) if (o.tag === 'slash') sw = Math.max(sw, o.w);
  const swE = sw * sw * (3 - 2 * sw), q = new T.Quaternion();
  if (st.knifeW > 0.01) {
    const c = lib.get('rifle_put_back'); c.sample(c.dur, knifeP);
    // moving (standing or crouched): the arms swing as Mixamo's unarmed walk, run and sprint do, in step with the legs, as much
    // as he moves forward or back (a sidestep keeps them still); they hang still at a standstill
    // (TPP, 14 Dec: by the eased velocity the legs follow, and eased itself. From the game's own velocity the swing came
    // in over three frames at a start and its share was noise at a stop: the hands 15 to 22 cm in a frame)
    const sp = st.animSpeed || 0, fs = Math.cos(st.animAngle || 0), fsh = Math.abs(fs);
    st.knifeSwing = approach(st.knifeSwing || 0, clamp((sp - 0.3) / 0.8, 0, 1) * fsh, 10, dt);
    const swing = st.knifeSwing;
    if (swing > 0.01) {
      // (TPP, 14 Dec: the speeds of the legs' own walk, run and sprint. The unarmed clips' measured ones are 0.9, 1.0 and
      // 5.3 m/s, the run's wrong, so the arms went from the run's pumping to the walk's swing between 1.0 and 0.9 m/s:
      // at a stop the left hand dropped 25 cm in one frame)
      const list = fs < 0 ? KNIFE_LOCO.back : KNIFE_LOCO.fwd, v = fs < 0 ? [M.rifle_walk_backward.speed, M.rifle_run_backward.speed] : SETS.stand.speeds.slice(0, list.length);
      let i = v.findIndex(x => x >= sp); if (i < 0) i = list.length - 1;
      const lo = Math.max(0, i - 1), u = i === lo ? 1 : clamp((sp - v[lo]) / (v[i] - v[lo]), 0, 1);
      const at = (n, P0) => { const k = lib.get(n); k.sample(((st.phase + KPH[n]) % 1) * k.dur, P0); };
      at(list[lo], knifeA); at(list[i], knifeB); mix(knifeA, knifeB, u); mix(knifeP, knifeA, swing);
    }
    const w = st.knifeW * (1 - swE);   // the stab's own arms take over while it plays
    for (const side of ['Left', 'Right']) { for (const [bi, j] of SW_ARM[side]) { q.fromArray(knifeP.q, j * 4); S.bones[bi].quaternion.slerp(q, w); } }
  }
  if (st.knifePW > 0.01) {
    lib.get('prone_elbows_pose').sample(0, knifeA);
    for (const side of ['Left', 'Right']) { const w = st.knifePW * (side === 'Right' ? 1 - swE : 1); for (const [bi, j] of SW_ARM[side]) { q.fromArray(knifeA.q, j * 4); S.bones[bi].quaternion.slerp(q, w); } }
  }
  // the hand round the knife: the stab's fist (KH)
  if (st.knifeHW > 0.01) for (const [b, hq] of KH.q) b.quaternion.slerp(hq, st.knifeHW);
  body.updateMatrixWorld(true);
}
// after the spine's aim (which lifts the arms with the chest): prone, the forearms forward along the ground; then the fist
// turned on the forearm (as a wrist turns) so the blade points ahead, or up and ahead lying down; hanging it pointed in across
// his leg, and prone it pointed back at his face (10 Dec). The stab keeps its own wrist.
function knifeHand() {
  if (!(st.knifeHW > 0.01)) return;
  let sw = 0; for (const o of st.overlays) if (o.tag === 'slash') sw = Math.max(sw, o.w);
  const swE = sw * sw * (3 - 2 * sw), f = bodyF(), r = bodyR();
  if (st.knifePW > 0.01) {
    // the elbows pose's fists are under the chin (the blade would face him)
    for (const side of ['Left', 'Right']) {
      const s0 = side === 'Left' ? -1 : 1, w = st.knifePW * (side === 'Right' ? 1 - swE : 1); if (w < 0.01) continue;
      const sh = J(side + 'Arm').getWorldPosition(V3()), want = sh.clone().addScaledVector(f, 0.5).addScaledVector(r, s0 * 0.02); want.y = st.pos.y + 0.08;
      const pole = J(side + 'ForeArm').getWorldPosition(V3()).add(V3(0, -0.3, 0)).addScaledVector(r, s0 * 0.25);
      twoBoneIK(T, J(side + 'Arm'), J(side + 'ForeArm'), J(side + 'Hand'), J(side + 'Hand').getWorldPosition(V3()).lerp(want, w), pole, 1);
      wristLimit(J(side + 'Hand'));
    }
    body.updateMatrixWorld(true);
  }
  const wT = st.knifeHW * (1 - swE);
  if (wT > 0.01) {
    const hand = J('RightHand'), fa = hand.getWorldPosition(V3()).sub(J('RightForeArm').getWorldPosition(V3())).normalize();
    const bl = KH.bL.clone().transformDirection(hand.matrixWorld), lying = st.stance === 'prone' || st.busy === 'down';
    // crawling the fist passes his face: the blade then points ahead and out to his right, a little down (up, it cut the head in
    // a third of the crawl's frames); lying still, forearms out in front, it stands up and ahead
    const crawlDir = f.clone().addScaledVector(r, 0.7).add(V3(0, 0.15, 0)).normalize(), stillDir = V3(0, 1, 0).addScaledVector(f, 0.6).normalize();
    const want = (lying ? crawlDir.lerp(stillDir, st.knifePW || 0) : f.clone().addScaledVector(r, 0.45).add(V3(0, 0.1, 0))).normalize();   // standing: ahead and a little out (straight ahead, the swing brought it across his chest)
    const pr = v => v.clone().sub(fa.clone().multiplyScalar(v.dot(fa))).normalize(), a0 = pr(bl), b0 = pr(want);
    const ideal = clamp(Math.atan2(a0.clone().cross(b0).dot(fa), a0.dot(b0)), -100 * DEG, 100 * DEG) * wT;
    // the nearest turn to that which keeps the blade out of his legs, body and head and above the floor (the clips bring the fist
    // to the thigh walking back and to the floor crawling and getting up, 10 Dec)
    const g = GUNS.knife, KMx = knifeM(g), hp = hand.getWorldPosition(V3());
    const root = V3(0, 0, -0.06).add(g.grip).applyMatrix4(KMx), tip = KNIFE_TIP.clone().applyMatrix4(KMx);
    const caps = [['RightUpLeg', 'RightLeg', 0.11], ['LeftUpLeg', 'LeftLeg', 0.11], ['RightLeg', 'RightFoot', 0.075], ['LeftLeg', 'LeftFoot', 0.075], ['Hips', 'Spine2', 0.17], ['Spine2', 'Neck', 0.15], ['Neck', 'HeadTop_End', 0.13]]
      .map(([a, b, rr]) => [J(a).getWorldPosition(V3()), J(b).getWorldPosition(V3()), rr]);
    // how far into the body or the floor a turn puts the blade (0: clear); the least of it wins, then the nearest to the wanted turn
    const into = th => {
      const q = new T.Quaternion().setFromAxisAngle(fa, th), r0 = root.clone().sub(hp).applyQuaternion(q).add(hp), t0 = tip.clone().sub(hp).applyQuaternion(q).add(hp);
      let p = Math.max(0, st.pos.y + 0.025 - Math.min(t0.y, r0.y));
      for (const [a, b, rr] of caps) p += Math.max(0, rr + 0.015 - segSeg(r0, t0, a, b));
      return p;
    };
    let ang = ideal, best = into(ideal) + 0;
    if (best > 0) for (let k = 1; k <= 8; k++) for (const sg of [1, -1]) { const th = ideal + sg * k * 20 * DEG, p = into(th) + k * 0.002; if (p < best) { best = p; ang = th; } }
    st.knifeTurn = approach(st.knifeTurn ?? ang, ang, 30, 1 / 60);   // eased, so it never flicks from one side to the other
    rotateWorld(T, hand, new T.Quaternion().setFromAxisAngle(fa, st.knifeTurn)); hand.updateMatrixWorld(true);
    // TPP (14 Dec): and where no turn of the fist clears the ground (crawling, the fist goes down to it with each pull:
    // the blade up to 14 cm in), the hand is tipped at the wrist until the point is 2 cm over it
    { const K2 = knifeM(g), hp2 = hand.getWorldPosition(V3()), tp2 = KNIFE_TIP.clone().applyMatrix4(K2), under = st.pos.y + 0.02 - tp2.y;
      if (under > 0.002) { const v = tp2.clone().sub(hp2), flatLen = Math.hypot(v.x, v.z), L2 = v.length();
        if (L2 > 0.03) { const want = Math.asin(clamp((v.y + under) / L2, -1, 1)), now = Math.asin(clamp(v.y / L2, -1, 1)), axq = V3(v.x, 0, v.z); if (flatLen > 1e-4) { axq.normalize(); const hinge = V3(0, 1, 0).cross(axq).normalize();
          rotateWorld(T, hand, new T.Quaternion().setFromAxisAngle(hinge, -(want - now))); hand.updateMatrixWorld(true);
          if (KNIFE_TIP.clone().applyMatrix4(knifeM(g)).y < tp2.y) { rotateWorld(T, hand, new T.Quaternion().setFromAxisAngle(hinge, 2 * (want - now))); hand.updateMatrixWorld(true); }
          if (wristLimit(hand)) hand.updateMatrixWorld(true); } } } }
  }
}

/* ---- the arms while switching: a hand that is not on a gun (the left all the switch, the right between the two guns) moves
   as in Mixamo's 'Rifle Put Back' (holstering: down to his side) and 'Rifle Grab From Back' (drawing: back up to the gun),
   time-mapped onto the game's holster and draw. Left alone it kept the clip's empty hold, up in the air (10 Dec).         */
// TPP (14 Dec): the clips are joined where their hands are in the same place. The draw began 1.3 s into the grab, the right
// hand out at his side, while the holster ends with it behind the shoulder: both arms jumped 25 to 32 cm on the frame the
// guns changed. The grab has the hand behind the shoulder at 0.9 s, exactly where the put-back leaves it at 1.5 s (1 cm).
// After the knife (arms at his sides, which is how the grab begins) the grab plays from 0.2 s; and the knife itself comes
// out by the put-back's own ending, the arm coming down to his side (it played the grab: both arms up to hold a rifle that
// was not there, then down)
const SW_CLIPS = { holster: ['rifle_put_back', 0.3, 1.5], draw: ['rifle_grab_from_back', 0.9, 2.7], drawAfterKnife: ['rifle_grab_from_back', 0.2, 2.7], drawKnife: ['rifle_put_back', 1.5, 2.83] };
const swP = new Pose(lib.n), SW_ARM = { Left: [], Right: [] };
lib.bones.forEach((bi, j) => { const m = /^(Left|Right)(Shoulder|Arm|ForeArm|Hand.*)$/.exec(S.bones[bi].name); if (m) SW_ARM[m[1]].push([bi, j]); });
function switchArm(side, w) {
  if (!st.sw || w < 0.001) return;
  // TPP (14 Dec): not lying down. Both clips are a standing man's arms (down to his sides, up behind his shoulder): on a
  // body lying on its front they went 30 cm through the ground and came back 80 cm in one frame when the switch ended
  if ((st.proneW || 0) > 0.5) return;
  const key = st.sw.phase === 'holster' ? 'holster' : GUNS[st.gun].knife ? 'drawKnife' : st.sw.fromKnife ? 'drawAfterKnife' : 'draw';
  const [name, t0, t1] = SW_CLIPS[key], k = clamp(st.sw.t / (st.sw.phase === 'holster' ? SWITCH.holster : SWITCH.draw), 0, 1);
  lib.get(name).sample(lerp(t0, t1, k), swP);
  const q = new T.Quaternion();
  for (const [bi, j] of SW_ARM[side]) { q.fromArray(swP.q, j * 4); S.bones[bi].quaternion.slerp(q, w); }
  J(side + 'Shoulder').updateMatrixWorld(true);
}
const presentM = g => frameM(g, 'Spine2', PRESENT.dir, PRESENT.top, PRESENT.grip, g.grip);
// lying down: level along his right side, its grip 30 cm out from the right shoulder and 14 cm over the ground
function besideM(g) {
  const d = bodyF(), up = V3(0, 1, 0), rot = new T.Matrix4().makeBasis(up.clone().cross(d.clone().negate()), up, d.clone().negate());
  const at = J('RightArm').getWorldPosition(V3()).addScaledVector(bodyR(), 0.3).addScaledVector(d, 0.1); at.y = st.pos.y + 0.14;
  return rot.setPosition(at.sub(g.grip.clone().applyMatrix4(rot)));
}

/* ---- the gun mounted: its butt in the shoulder pocket (measured from the vest, kept in the upper chest's frame), its bore along
   dir, kept upright */
function mountM(g, sty, dir, drop = 0, out = 0) {
  const f = bodyF(), r = bodyR(), pk = sty.ads.pocket, at = POCKET_LOCAL.clone().applyMatrix4(J('Spine2').matrixWorld).addScaledVector(r, -pk[0]).addScaledVector(V3(0, 1, 0), pk[1] - drop).addScaledVector(f, pk[2]);
  if (out) { const h = V3(dir.x, 0, dir.z); if (h.lengthSq() > 1e-6) at.addScaledVector(h.normalize(), out); }   // held out from the shoulder, along the gun's heading
  const d = dir.clone().normalize(), up = V3(0, 1, 0).sub(d.clone().multiplyScalar(d.y)).normalize(), right = up.clone().cross(d.clone().negate());
  const rot = new T.Matrix4().makeBasis(right, up, d.clone().negate());
  return rot.setPosition(at.sub(g.pts.butt.clone().applyMatrix4(rot)));
}
// at rest the gun is carried a little out from the shoulder, not hard in the pocket: in the pocket the grip was 8 cm off the
// vest and both forearms lay against his chest (his picture, 10 Dec). Firing or aiming brings it back into the shoulder
const READY_OUT = { v: 0.05 };   // (8 took the shotgun's pump 3 cm out of the left hand's reach)
// the low ready: forward along the aim's heading, turned in toward the body's middle and down; firing from it brings it onto the target
function readyM(g, sty, target, up) {
  const yaw = st.yaw, mv = clamp(Math.hypot(st.vel.x, st.vel.z) / 2, 0, 1), rd = sty.ready;
  const down = (rd.down + rd.move * mv) * DEG * (1 - up), inward = rd.inward * DEG * (1 - up);
  // pointed that far below where he looks, not below the horizon: held to the horizon, the gun and arms stayed put while he
  // looked up and down and the body turned round them (10 Dec)
  const at = POCKET_LOCAL.clone().applyMatrix4(J('Spine2').matrixWorld), toT = target.clone().sub(at).normalize();
  const look = clamp(Math.asin(clamp(toT.y, -1, 1)), -50 * DEG, 70 * DEG), gp = clamp(look * (look < 0 ? LOOK.gunDown : 1) * st.aimW - down, -55 * DEG, 60 * DEG);   // (no steeper than 55 down: looking 60 down crouched, the muzzle sat on the floor)
  const h = V3(-Math.sin(yaw + inward), 0, -Math.cos(yaw + inward)), low = h.multiplyScalar(Math.cos(gp)).add(V3(0, Math.sin(gp), 0));
  return mountM(g, sty, low.lerp(toT, up), rd.drop * (1 - up), READY_OUT.v * (st.gun === 'shotgun' ? 0.5 : 1) * (1 - up));   // (the shotgun half as far: its pump is already at the left arm's reach)
}
/* ---- aiming: the sight on the line from the eye to the target, the given distance in front of the eye */
function adsM(g, sty, target) {
  const f = bodyF(), r = bodyR(), pk = sty.ads.pocket, eye = POCKET_LOCAL.clone().applyMatrix4(J('Spine2').matrixWorld).addScaledVector(r, -pk[0]).addScaledVector(V3(0, 1, 0), pk[1]).addScaledVector(f, pk[2]);   // (named eye for the code below: here it is the shoulder pocket)
  // the sight line, not the bore, meets the target: aim from the eye's place on the gun
  const dir = target.clone().sub(eye.clone().add(V3(0, g.pts.sight.y - g.pts.butt.y, 0))).normalize();
  const up = V3(0, 1, 0).sub(dir.clone().multiplyScalar(dir.y)).normalize(), right = up.clone().cross(dir.clone().negate());
  const rot = new T.Matrix4().makeBasis(right, up, dir.clone().negate());
  // the butt plate in the pocket
  return rot.setPosition(eye.sub(g.pts.butt.clone().applyMatrix4(rot)));
}

/* ---- keep the gun out of the body, the legs and the ground: the stock slides forward out of the chest; the barrel turns up
   about the grip off the thighs and the floor */
function seg(p, a, b) { const ab = b.clone().sub(a), t = clamp(p.clone().sub(a).dot(ab) / ab.lengthSq(), 0, 1); return a.clone().addScaledVector(ab, t); }
function clearBody(G, g) {
  const fix = { slide: 0, lift: 0 };
  if (!g.pts) return fix;
  const axis = V3(0, 0, -1).transformDirection(G);
  // the chest: wider than deep, round the line from the lower spine to the neck (half 17 cm across, 11 cm to the vest's front)
  const c0 = J('Spine').getWorldPosition(V3()), c1 = J('Neck').getWorldPosition(V3()), cf = bodyF(), cR = bodyR();
  const inChest = w => { const d = w.clone().sub(seg(w, c0, c1)), x = d.dot(cR) / 0.17, z = d.dot(cf); if (Math.abs(x) >= 1) return 0; return Math.max(0, 0.11 * Math.sqrt(1 - x * x) - Math.abs(z)) * (z < 0 ? 1 : 0.6); };
  const stock = [g.pts.butt, g.pts.butt.clone().add(V3(0, -0.06, -0.02)), g.pts.butt.clone().add(V3(0, 0.03, 0))];
  for (let i = 0; i < 3 && (st.adsE || 0) < 0.5; i++) {
    let worst = 0;
    for (const p of stock) worst = Math.max(worst, inChest(p.clone().applyMatrix4(G)));
    if (worst <= 0.002) break;
    const s = Math.min(0.12 - fix.slide, worst * 1.2); fix.slide += s; G.premultiply(new T.Matrix4().makeTranslation(axis.x * s, axis.y * s, axis.z * s));
  }
  // the legs and the ground, for the barrel and the magazine
  const legs = [['LeftUpLeg', 'LeftLeg', 0.1], ['RightUpLeg', 'RightLeg', 0.1], ['LeftLeg', 'LeftFoot', 0.07], ['RightLeg', 'RightFoot', 0.07]].map(([a, b, r]) => [J(a).getWorldPosition(V3()), J(b).getWorldPosition(V3()), r]);
  const pts = [g.muzzle, g.muzzle.clone().lerp(g.grip, 0.5), g.support, g.pts.mag.clone().add(V3(0, -0.04, 0))], floor = st.pos.y + (st.vault ? st.vaultY || 0 : 0) + 0.02;
  // the ground: the whole gun lifted clear (the stock too), the hands follow it
  let low = 0;
  for (const p of [...pts, g.pts.butt.clone().add(V3(0, -0.05, 0))]) low = Math.max(low, floor - p.clone().applyMatrix4(G).y);
  if (low > 0) { G.premultiply(new T.Matrix4().makeTranslation(0, low, 0)); fix.up = low; }
  for (let i = 0; i < 4; i++) {
    let worst = 0, at = null;
    for (const p of pts) {
      const w = p.clone().applyMatrix4(G); let pen = 0;
      for (const [a, b, r] of legs) pen = Math.max(pen, r - w.distanceTo(seg(w, a, b)));
      if (pen > worst) { worst = pen; at = p; }
    }
    if (worst <= 0.003 || fix.lift > 0.6) break;
    const arm = Math.max(0.15, Math.abs(at.z - g.grip.z)), ang = Math.min(0.6 - fix.lift, worst / arm * 1.1); fix.lift += ang;
    G.multiply(offsetM([0, 0, 0, ang / DEG, 0, 0], g.grip));
  }
  return fix;
}

/* ---- the whole thing, each frame (after the clips, the aim and the foot locks) */
const shellMesh = new T.Mesh(new T.CylinderGeometry(0.0105, 0.0105, 0.07, 10), new T.MeshStandardMaterial({ color: 0x9a1f1a, roughness: 0.5 })); shellMesh.castShadow = true; shellMesh.visible = false; scene.add(shellMesh);
function holdOf(sty) {   // this stance's hold, blended: standing still, moving, sprinting, crouched, prone, crawling
  const sp = Math.hypot(st.vel.x, st.vel.z), mv = clamp(sp / 2, 0, 1);
  if (st.stance === 'prone') return lerpA(sty.hold.prone, sty.hold.crawl, clamp(sp / 0.3, 0, 1));
  const up = lerpA(sty.hold.stand, sty.hold.move, mv), low = lerpA(sty.hold.crouch, sty.hold.move, mv * 0.5);
  return lerpA(lerpA(up, low, st.crouchT), sty.hold.sprint, st.sprintT);
}
function handleGun(dt, g, target) {
  const id = st.gun, sty = STYLE[id];
  // aiming and having just fired bring the gun up from its carry
  // in and out over the gun's own aiming time; not while reloading (the left hand cannot reach the belt with the gun shouldered:
  // the shotgun's hand stopped 9 cm short of its shells, 10 Dec), back up as the reload ends or a shot cuts it short
  const reloading = st.reload && st.reload.gun === st.gun;
  st.adsE = clamp((st.adsE || 0) + (st.ads && sty && !reloading ? 1 : -1) * dt / ((sty && sty.ads.time) || 0.2), 0, 1);
  st.fireW = Math.max(0, (st.fireW || 0) - dt / 0.6);
  stepKick(dt);
  if (!sty) return null;
  // (TPP, 14 Dec: a shot brings the gun up over about three frames, not in one: the first shot from the hip jumped the gun
  // and both hands 10 to 19 cm in a single frame, most walking backward)
  { const up = easeS(st.fireW * 1.6); st.fireUp = up < (st.fireUp || 0) ? up : approach(st.fireUp || 0, up, 26, dt); }
  const ready = Math.max(easeS(st.adsE), st.fireUp);
  // 1. the clip's hold, this gun's carry
  let G = gunMatrix(g, 1);
  G.multiply(offsetM(holdOf(sty), g.grip, 1 - ready));
  // crawling: a steady carry. The gun taken from the clip's two palms swung from level to muzzle-down and back with every
  // pull of the elbows (the spine's aim used to twist the chest to hide it: the "broken hip snake", 10 Dec). Now it is held
  // level, its muzzle ahead and a little to the left, at the right hand, clear of the ground; both hands go to it
  { const cw = st.stance === 'prone' && !st.dead ? easeS(st.crawlW || 0) * (1 - ready) * CRAWL.carry : 0;
    if (cw > 0.001) { const yaw = st.bodyYaw + CRAWL.gunYaw * DEG, pt = CRAWL.gunPitch * DEG;
      const d = V3(-Math.sin(yaw) * Math.cos(pt), Math.sin(pt), -Math.cos(yaw) * Math.cos(pt)), up = V3(0, 1, 0).sub(d.clone().multiplyScalar(d.y)).normalize(), right = up.clone().cross(d.clone().negate());
      const rot = new T.Matrix4().makeBasis(right, up, d.clone().negate()), at = palm('Right');
      const C = rot.clone().setPosition(at.clone().sub(g.grip.clone().applyMatrix4(rot)));
      // lifted until its lowest point (magazine, butt, muzzle) is 3 cm over the ground
      const low = Math.min(...[g.muzzle, g.pts.butt, g.pts.mag.clone().add(V3(0, -0.05, 0))].map(q => q.clone().applyMatrix4(C).y)) - st.pos.y;
      if (low < 0.03) C.elements[13] += 0.03 - low;
      // and drawn back along its own line until the left hand reaches its place on it (the shotgun's pump was 6 cm too far)
      if (g.support) { const ls = J('LeftArm').getWorldPosition(V3()), reach = ls.distanceTo(J('LeftForeArm').getWorldPosition(V3())) + J('LeftForeArm').getWorldPosition(V3()).distanceTo(J('LeftHand').getWorldPosition(V3()));
        const over = ls.distanceTo(g.support.clone().applyMatrix4(C)) - reach + 0.03; if (over > 0) { const b = Math.min(over * 1.3, 0.2); C.elements[12] -= d.x * b; C.elements[13] -= d.y * b; C.elements[14] -= d.z * b; } }
      G = blendM(G, C, cw); } }
  // standing, walking and crouched: the gun's own low ready (butt in the shoulder) instead of the clip's rifle carry; sprinting,
  // prone and crawling keep the clip's carry
  st.readyW = approach(st.readyW ?? 1, st.stance === 'prone' || st.busy || st.dead ? 0 : 1, 10, dt);
  const rw = st.readyW * (1 - easeS(st.sprintT));
  if (rw > 0.001) G = blendM(G, readyM(g, sty, target, st.fireUp), easeS(rw));
  // 2. aiming: the head down on the stock, the sight under the eye
  if (st.adsE > 0.001) {
    const e = easeS(st.adsE), f = bodyF();
    // leaning into the gun (the shotgun most), then the right shoulder up into the stock, the butt in its pocket at the target
    const lean = st.stance === 'prone' ? 0 : sty.ads.lean * e;   // lying down, the ground holds the body
    rotateWorld(T, J('Spine1'), new T.Quaternion().setFromAxisAngle(bodyR(), -lean * 0.5)); J('Spine1').updateMatrixWorld(true);
    rotateWorld(T, J('Spine2'), new T.Quaternion().setFromAxisAngle(bodyR(), -lean * 0.5)); J('Spine2').updateMatrixWorld(true);
    // and turned toward the gun side, the left shoulder forward, so the left hand reaches the fore-end (the long guns most)
    rotateWorld(T, J('Spine1'), new T.Quaternion().setFromAxisAngle(V3(0, 1, 0), -sty.ads.twist * e * 0.5)); J('Spine1').updateMatrixWorld(true);
    rotateWorld(T, J('Spine2'), new T.Quaternion().setFromAxisAngle(V3(0, 1, 0), -sty.ads.twist * e * 0.5)); J('Spine2').updateMatrixWorld(true);
    rotateWorld(T, J('RightShoulder'), new T.Quaternion().setFromAxisAngle(f, -0.1 * e)); J('RightShoulder').updateMatrixWorld(true);
    const A = adsM(g, sty, target);
    // the head comes down onto the comb: the neck turns the eye onto the sight line, the head turns back to face the target and
    // tilts its cheek onto the stock
    const eyeG = V3(0, g.pts.sight.y, g.pts.butt.z - sty.ads.eye).applyMatrix4(A), dir = V3(0, 0, -1).transformDirection(A);
    // TPP (14 Dec): the head stays a head. The eye was brought to the gun by the neck alone, and the head turned to the target
    // about the vertical only: on top of the aiming clip's own tilt it lay 50 to 60 degrees over onto the stock, and with a
    // lean (the shoulder and the gun gone 40 cm sideways) it hung past level, 105 degrees off the chest. Now the neck goes
    // toward the gun by 18 degrees at the most; the head is set level along the sight line, chin down 10 degrees, its cheek
    // tipped to the stock by the gun's own cheek angle and a third of the trunk's lean; and the gun comes up to the eye for
    // what is left (across the bore: the butt rides higher on the shoulder)
    const nk0 = J('Neck').quaternion.clone();
    for (let i = 0; i < 3; i++) {
      const nk = J('Neck'), o = nk.getWorldPosition(V3()), cur = eyeWorld().sub(o).normalize(), want = eyeG.clone().sub(o).normalize();
      rotateWorld(T, nk, new T.Quaternion().setFromUnitVectors(cur, want).slerp(new T.Quaternion(), 1 - e)); nk.updateMatrixWorld(true);
    }
    { const nk = J('Neck'), ang = 2 * Math.acos(Math.min(1, Math.abs(nk0.dot(nk.quaternion)))); if (ang > 18 * DEG) nk.quaternion.copy(nk0.clone().slerp(nk.quaternion, 18 * DEG / ang)); nk.updateMatrixWorld(true); }
    { const hd = J('Head'), upW = V3(0, 1, 0), rgt = dir.clone().cross(upW).normalize(), tr = J('Neck').getWorldPosition(V3()).sub(J('Hips').getWorldPosition(V3()));
      const roll = sty.ads.cheek * DEG + 0.35 * Math.atan2(tr.dot(rgt), Math.max(tr.y, 1e-3));
      const f1 = dir.clone().applyAxisAngle(rgt, -10 * DEG).normalize(), u0 = rgt.clone().cross(f1).normalize(), u1 = u0.clone().applyAxisAngle(f1, roll).normalize();
      const qT = new T.Quaternion().setFromRotationMatrix(new T.Matrix4().makeBasis(u1.clone().cross(f1).normalize(), u1, f1));
      hd.quaternion.slerp(hd.parent.getWorldQuaternion(new T.Quaternion()).invert().multiply(qT), 0.9 * e); hd.updateMatrixWorld(true); }
    { const d = eyeWorld().sub(eyeG); d.addScaledVector(dir, -d.dot(dir)); const l = d.length(); st.adsRaise = l; if (l > 0.18) d.multiplyScalar(0.18 / l); A.premultiply(new T.Matrix4().makeTranslation(d.x, d.y, d.z)); eyeG.add(d); }
    st.adsEyeErr = eyeWorld().distanceTo(eyeG);
    G = blendM(G, A, e);
  }
  // 3. recoil: back, up, a little sideways and rolled, about the butt
  const st2 = st.stance === 'prone' ? 0.45 : st.crouchT > 0.5 ? 0.8 : 1;
  G.multiply(offsetM([0, 0, kick.z.x, kick.p.x / DEG, kick.y.x / DEG, kick.r.x / DEG], g.pts.butt, st2));
  // the action after a shot, and the reload
  const R = st.reload && st.reload.gun === id ? st.reload : null;
  let rp = null;
  restParts(g);
  if (R) G.multiply(offsetM(sty.cant, g.grip, Math.min(easeS(R.t / 0.3), 1 - easeS((R.t - (R.T - 0.42)) / 0.36))));
  const act = st.act && st.act.gun === id ? cycleAt(id, st.act.t) : null;
  if (act && id === 'shotgun') setPart(g, 'pump', 0, 0, sty.cycle.travel * act.k);
  if (act && id === 'sniper') setPart(g, 'bolt', 0, 0, sty.cycle.travel * act.k, sty.cycle.turn * act.lift);
  if (R && R.bolt) setPart(g, 'bolt', 0, 0, sty.cycle.travel * R.bolt.k, sty.cycle.turn * R.bolt.lift);
  if (id === 'rifle' && st.act && st.act.gun === 'rifle' && st.act.t < 0.06) setPart(g, 'bolt', 0, 0, 0.062 * Math.sin(st.act.t / 0.06 * Math.PI));
  if (id === 'rifle' && st.ammo.rifle === 0 && !(R && R.t > STYLE.rifle.reload.release)) setPart(g, 'bolt', 0, 0, 0.062);   // locked back on an empty magazine
  // 4. out of the body, legs and ground; then the reload's hands, from where the gun ended up
  st.clear = clearBody(G, g);
  if (R) rp = reloadPose(g, R, G);
  return { G, rp, act };
}

/* ---- where the gun is, each frame. Both hands on it (most of the time): the grip in the right palm, and the gun turned so its
   grip-to-handguard line runs toward the left palm, kept upright. One hand (reload, throw, knife, vault): carried rigidly by the
   right hand as it was last held. The two are blended so a switch never jumps. */
const _m = new T.Matrix4();
function gunMatrix(g, twoW) {
  const right = J('RightHand').matrixWorld.clone().multiply(gunInHand);
  if (twoW < 0.001 || !g.support) return right;
  const pr = palm('Right'), pl = palm('Left'), d = pl.clone().sub(pr);
  if (d.length() < 0.12) return right;
  // TPP (14 Dec): only while the left hand is at the gun. Where a clip takes it off (lying down and getting up, the hand
  // goes to the ground) the rifle stays as the right hand carries it. Turned toward the left palm it stood on its muzzle
  // beside the planted hand, was lifted 20 to 30 cm to clear the ground, and bent the right wrist 140 degrees. Measured on
  // the raw clips: carried in the right hand, the hand rest of the gun is 1 to 15 cm from the left palm in every hold (the
  // sprint most), 25 to 61 cm through the lie-down and the get-up
  { const off = g.support.clone().applyMatrix4(right).distanceTo(pl); twoW *= 1 - easeS(span(off, 0.17, 0.27)); if (twoW < 0.001) return right; }
  const fwdW = d.normalize(), uL = g.support.clone().sub(g.grip).normalize();
  const upRef = Math.abs(fwdW.y) > 0.85 ? V3(-Math.sin(st.bodyYaw), 0, -Math.cos(st.bodyYaw)) : V3(0, 1, 0);
  const upW = upRef.sub(fwdW.clone().multiplyScalar(upRef.dot(fwdW))).normalize(), sideW = fwdW.clone().cross(upW);
  const upL = V3(0, 1, 0).sub(uL.clone().multiplyScalar(uL.y)).normalize(), sideL = uL.clone().cross(upL);
  const Rw = new T.Matrix4().makeBasis(fwdW, upW, sideW), Rl = new T.Matrix4().makeBasis(uL, upL, sideL);
  const rot = Rw.multiply(Rl.transpose());
  const two = rot.clone().setPosition(pr.clone().sub(g.grip.clone().applyMatrix4(rot)));
  if (twoW >= 0.999) return two;
  const pa = V3(), qa = new T.Quaternion(), pb = V3(), qb = new T.Quaternion(), sc = V3();
  right.decompose(pa, qa, sc); two.decompose(pb, qb, sc);
  return new T.Matrix4().compose(pa.lerp(pb, twoW), qa.slerp(qb, twoW), V3(1, 1, 1));
}

/* ---- through a window the side-on vault swings the legs out to one side and the planted arm to the other, wider than an
   opening (he saw legs going through the frame, 10 Dec). While a limb is in the window (and 20 cm either side of it), its root
   (thigh or upper arm) turns it in toward the middle by just as much as it would cut into the frame, with its thickness counted */
const SQUEEZE = [['LeftUpLeg', 'LeftLeg', 'LeftFoot', 'LeftToeBase', 'LeftToe_End', 0.085], ['RightUpLeg', 'RightLeg', 'RightFoot', 'RightToeBase', 'RightToe_End', 0.085],
  ['LeftArm', 'LeftForeArm', 'LeftHand', 'LeftHandMiddle1', 0.055], ['RightArm', 'RightForeArm', 'RightHand', 'RightHandMiddle1', 0.055]];
function windowSqueeze() {
  const W = st.vault && st.vault.win;
  if (!W || window.__noSqueeze) {
    // (TPP, 14 Dec: after the vault each limb's turn is let go over about a tenth of a second; it stopped on the game's
    // last frame of the vault, an elbow 25 cm and a foot 15 in that frame)
    const a = 1 - Math.exp(-14 * Math.max(frameDt, 1e-4)), id = new T.Quaternion();
    for (const n of Object.keys(SQ_PREV.d)) { const d = SQ_PREV.d[n].slerp(id, a); if (2 * Math.acos(Math.min(1, Math.abs(d.w))) < 0.01 || st.dead) { delete SQ_PREV.d[n]; continue; } const b = J(n); b.quaternion.multiply(d); b.updateMatrixWorld(true); }
    return;
  }
  const [bx, bz, w, d] = W, alongX = w >= d, half = (alongX ? w : d) / 2, depth = (alongX ? d : w) / 2;
  // (TPP, 14 Dec: eased in over the vault's first 0.15 s: from its first frame at full strength, a leg already by the wall
  // went 1 m on that frame)
  const kV = easeS(clamp((st.vault.tau || 0) / 0.15, 0, 1)), part = q => kV >= 0.999 ? q : q.slerp(new T.Quaternion(), 1 - kV);
  // (and each limb's turn follows what is wanted over about three frames: which joint is furthest in the frame changes
  // from one frame to the next, and the turn with it, 25 to 70 cm at a hand or foot)
  if ((st.vault.tau || 0) < 0.03 || SQ_PREV.seq !== st.vaultSeq) { SQ_PREV.seq = st.vaultSeq; SQ_PREV.d = {}; }
  const sqA = 1 - Math.exp(-26 * Math.max(frameDt, 1e-4));
  for (const ch of SQUEEZE) {
    const r = ch[ch.length - 1], names = ch.slice(0, -1).filter(n => S.byName[n] != null), sqRoot = J(names[0]), sq0 = sqRoot.quaternion.clone();
    for (let pass = 0; pass < 3; pass++) {
      let worst = 0, wp = null;
      for (const n of names.slice(1)) {
        const p = J(n).getWorldPosition(V3()), lat = alongX ? p.x - bx : p.z - bz, dep = Math.abs(alongX ? p.z - bz : p.x - bx);
        const near = clamp(1 - (dep - depth - r) / 0.2, 0, 1); if (near <= 0) continue;
        const ex = (Math.abs(lat) - (half - r - 0.02)) * near; if (ex > worst) { worst = ex; wp = p; }
      }
      if (!wp || worst < 0.002) break;
      const root = J(names[0]), rp = root.getWorldPosition(V3()), side = Math.sign(alongX ? wp.x - bx : wp.z - bz);
      // in toward the middle at the same height (the lift already clears the sill): the limb's length goes into its depth
      // (TPP, 14 Dec: the nearest way in: what is taken from across goes into the limb's height and depth together, as
      // they stand. It all went into the depth, on the side the limb was on: a leg swinging past straight across had its
      // foot thrown from 80 cm in front to 80 cm behind in one frame, 1.5 m, in the middle of every window vault)
      const v = wp.clone().sub(rp), len = v.length(), L = (alongX ? v.x : v.z) - side * worst, D0 = alongX ? v.z : v.x;
      // (a limb straight across has no height or depth to say which way: it leans down, by 15 cm's worth, so the way does
      // not flip about as it passes through level: that threw a foot 87 cm in a frame)
      const rest = Math.sqrt(Math.max(0, len * len - L * L)), py = v.y - 0.15, cur = Math.hypot(py, D0), k = rest / Math.max(cur, 1e-4);
      const want = alongX ? V3(L, py * k, D0 * k) : V3(D0 * k, py * k, L);
      rotateWorld(T, root, part(new T.Quaternion().setFromUnitVectors(v.normalize(), want.normalize()))); root.updateMatrixWorld(true);
    }
    // and over the sill, a leg (or arm) dipping into it is raised from its root by as much
    const top = btop(W);
    for (let pass = 0; pass < 3; pass++) {
      let worst = 0, wp = null;
      for (const n of names.slice(1)) {
        const p = J(n).getWorldPosition(V3());
        // (TPP, 14 Dec: by how near the wall it is, from 30 cm out: all at once on the frame a foot came over the wall's
        // edge, it went from the ground to the sill's height in that frame, 1 m, at the start of every window vault)
        const lat2 = alongX ? Math.abs(p.x - bx) : Math.abs(p.z - bz), dep2 = alongX ? Math.abs(p.z - bz) : Math.abs(p.x - bx);
        if (lat2 > half + r) continue;
        const near2 = clamp(1 - (dep2 - depth - r) / 0.3, 0, 1); if (near2 <= 0) continue;
        const ex = (top + r + 0.01 - p.y) * near2 * near2 * (3 - 2 * near2); if (ex > worst) { worst = ex; wp = p; }
      }
      if (!wp || worst < 0.002 || ch[0].includes('Arm')) break;   // the planted hand is meant to be on the sill
      const root = J(names[0]), v = wp.clone().sub(J(names[0]).getWorldPosition(V3()));
      rotateWorld(T, root, part(new T.Quaternion().setFromUnitVectors(v.clone().normalize(), v.clone().add(V3(0, worst, 0)).normalize()))); root.updateMatrixWorld(true);
    }
    { const want = sq0.clone().invert().multiply(sqRoot.quaternion), d = (SQ_PREV.d[names[0]] || new T.Quaternion()).slerp(want, sqA); SQ_PREV.d[names[0]] = d.clone(); sqRoot.quaternion.copy(sq0).multiply(d); sqRoot.updateMatrixWorld(true); }
  }
}
const SQ_PREV = { seq: -1, d: {} };

/* ---- the gun held low in the left hand alone (during a throw): its grip in the left palm, the muzzle forward and down */
function lowMatrix(g) {
  const f = V3(-Math.sin(st.bodyYaw), 0, -Math.cos(st.bodyYaw)), r = V3(Math.cos(st.bodyYaw), 0, -Math.sin(st.bodyYaw));
  // standing or crouched it hangs muzzle down at his side; lying down it lies forward along his left side, nearly flat (hung
  // muzzle down there, it went 24 cm into the ground, 10 Dec)
  const lying = st.stance === 'prone' ? 1 : 0;
  const make = lift => {
    const fwdW = f.clone().multiplyScalar(lerp(0.55, 1, lying)).add(V3(0, lerp(-0.8, -0.05, lying) + lift, 0)).add(r.clone().multiplyScalar(lerp(0.2, -0.1, lying))).normalize();
    const upRef = lying ? r.clone().multiplyScalar(-0.4).add(V3(0, 1, 0)).normalize() : f.clone().multiplyScalar(-0.3).add(r.clone().multiplyScalar(-1)).normalize();   // the top of the gun faces out to his left (lying: up)
    const upW = upRef.sub(fwdW.clone().multiplyScalar(upRef.dot(fwdW))).normalize(), sideW = fwdW.clone().cross(upW);
    const uL = (g.support || V3(0, 0, -1)).clone().sub(g.grip).normalize();
    const upL = V3(0, 1, 0).sub(uL.clone().multiplyScalar(uL.y)).normalize(), sideL = uL.clone().cross(upL);
    const rot = new T.Matrix4().makeBasis(fwdW, upW, sideW).multiply(new T.Matrix4().makeBasis(uL, upL, sideL).transpose());
    return rot.setPosition(palm('Left').sub(g.grip.clone().applyMatrix4(rot)));
  };
  // and never into the floor: the muzzle lifted until the muzzle, the magazine and the stock are all above it
  const floor = st.pos.y + 0.02, low = m => Math.min(...[g.muzzle, g.pts.mag.clone().add(V3(0, -0.04, 0)), g.pts.butt].map(p => p.clone().applyMatrix4(m).y));
  let m = make(0);
  for (let lift = 0.1; lift <= 1.6 && low(m) < floor; lift += 0.1) m = make(lift);
  return m;
}

/* ---- the gun slung across the back: in the upper chest bone's own space (the model faces +Z there, +X is its left) */
const SLING = { at: V3(0.06, -0.02, -0.2), dir: V3(-0.62, -0.78, 0).normalize(), top: V3(-0.78, 0.62, 0) };   // lying flat on its side across the back (top facing out, its grip and magazine stood 26 cm off the vest, 10 Dec)   // across the back: grip behind the left shoulder blade, muzzle down to the right, the top of the gun facing out
function slingMatrix(g) {
  const d = SLING.dir, up = SLING.top.clone().sub(d.clone().multiplyScalar(SLING.top.dot(d))).normalize(), side = up.clone().cross(d.clone().negate());
  const rot = new T.Matrix4().makeBasis(side, up, d.clone().negate());          // gun +X, +Y, +Z (the muzzle is -Z)
  const local = rot.clone().setPosition(SLING.at.clone().sub(g.grip.clone().applyMatrix4(rot)));
  return J('Spine2').matrixWorld.clone().multiply(local);
}

/* ============================================================ room (alpine.html 2006-2027) */
function headRoom() {
  const G = GAME.radius * 0.9, lo = st.pos.y + GAME.crouchHeight - 0.05, hi = st.pos.y + GAME.height;
  for (const b of NEAR()) { const [bx, bz, w, d] = b; if (Math.abs(st.pos.x - bx) < w / 2 + G && Math.abs(st.pos.z - bz) < d / 2 + G && by0(b) < hi && btop(b) > lo) return false; }
  return true;
}
// lying down the body is about 1.8 m long: three circles along it (shoulders and head, hips, legs). proneRoom: how deep the
// deepest of them would sit inside a box at this place and turn
// TPP: five circles, fitted to the lying body measured in the game (11 Dec: every bone and gun corner in the body's own frame,
// lying still, crawling and aiming): the rifle reaches 1.44 m ahead of the hips and the hands 1.2, the crawling arms 0.45 m to
// either side, the feet 1.13 m back and splayed up to 0.62 m. The playground's three (head 0.7 / 0.26, hips 0 / 0.3, legs
// -0.75 / 0.24) kept the head out of a wall while the rifle went 48 cm into it and the hands 24.
const PRONE_BODY = [[1.1, 0.34], [0.55, 0.42], [0, 0.3], [-0.72, 0.42]];   // (a 0.5 m circle for the splayed feet reached 1.35 m back, 22 cm past the toes: lying with his back 1 m from a wall was refused)
// TPP: the circles push against boxes from 25 cm over the floor up to 0.5 m (the playground's: from 5 cm). Lower things are
// left to proneGround below, which allows 15 cm under any point the body lies on (box tops included), so in all: nothing
// higher than 15 cm under the muzzle, hands, shoulders, hips, knees or feet
const PRONE_STEP = 0.25;
// TPP: the game's ground under the lying body (G.physics.groundHeight: box tops and the map's heaps, which are not boxes: a
// foot went 50 cm into the rubble heap on the square, the muzzle 46): how far it rises past PRONE_RISE under any point the
// body lies on, or falls more than 0.35 m away under the shoulders, hips or knees (nothing to lie on).
// Heights cached on a 5 cm grid (a call costs about 11 microseconds; the map does not move)
// groundHeight(x, z, y) is the highest surface under y: from 1.2 m over the hips it also finds a table's top (0.82 m) that
// he lies under, so a surface over the body's 0.5 m that is the top of a box with its underside up there is looked under
// (the same rule the collision circles use). A heap is ground all the way down, so its top counts however high
const ghCache = new Map(); let ghBoxes = -1;
function gh(x, z, base) {
  if (G.physics.boxes.length !== ghBoxes) { ghBoxes = G.physics.boxes.length; ghCache.clear(); }   // a box added or taken away
  const qx = Math.round(x * 20), qz = Math.round(z * 20), qy = Math.round(base * 4), key = qx + ',' + qz + ',' + qy;
  let v = ghCache.get(key);
  if (v === undefined) {
    const X = qx / 20, Z = qz / 20, b0 = qy / 4;
    const at = y => { try { const h = G.physics.groundHeight(X, Z, y); return Number.isFinite(h) ? h : null; } catch { return null; } };
    v = at(b0 + 1.2);
    if (v != null && v > b0 + 0.5) for (const b of G.physics.boxes) {
      if (!b.bulletOnly && b.min.y >= b0 + 0.45 && Math.abs(b.max.y - v) < 0.02 && X >= b.min.x && X <= b.max.x && Z >= b.min.z && Z <= b.max.z) { v = at(b0 + 0.5); break; }
    }
    if (ghCache.size > 50000) ghCache.clear(); ghCache.set(key, v);
  }
  return v;
}
// where the lying body touches or nearly touches the ground, in its own frame (metres along it, + ahead; to its side), from the
// body measured lying still and crawling: the muzzle, hands, shoulders, hips, knees, the splayed feet and the toes
const PRONE_FEEL = [[1.42, 0], [1.1, 0], [0.95, -0.3], [0.95, 0.3], [0.55, 0], [0.55, -0.35], [0.55, 0.35], [0, 0], [0, -0.25], [0, 0.25],
  [-0.45, -0.35], [-0.45, 0.35], [-0.85, -0.55], [-0.85, 0.55], [-1.1, -0.35], [-1.1, 0.35], [-1.1, 0]];
const PRONE_RISE = 0.15;   // ground (a heap, a step) higher than this over the hips' floor under any of them: that part would be in it
function proneGround(pos, yaw) {
  const f = [-Math.sin(yaw), -Math.cos(yaw)], r = [Math.cos(yaw), -Math.sin(yaw)]; let worst = 0;
  for (const [a, sd] of PRONE_FEEL) {
    const g = gh(pos.x + f[0] * a + r[0] * sd, pos.z + f[1] * a + r[1] * sd, pos.y);
    if (g == null) continue;
    if (g > pos.y + PRONE_RISE) worst = Math.max(worst, g - pos.y - PRONE_RISE);
    if (Math.abs(a) < 0.9 && g < pos.y - 0.35) worst = Math.max(worst, pos.y - 0.35 - g);   // nothing under the shoulders, hips or knees
  }
  return worst;
}
function proneRoom(pos, yaw) {
  const f = [-Math.sin(yaw), -Math.cos(yaw)]; let worst = 0;
  for (const [o, r] of PRONE_BODY) {
    const cx = pos.x + f[0] * o, cz = pos.z + f[1] * o;
    for (const b of NEAR(pos.x, pos.z)) {
      const [bx, bz, w, d] = b, h = btop(b);
      if (h <= pos.y + PRONE_STEP || pos.y + 0.5 <= by0(b)) continue;
      const px = w / 2 + r - Math.abs(cx - bx), pz = d / 2 + r - Math.abs(cz - bz);
      if (px > 0 && pz > 0) worst = Math.max(worst, Math.min(px, pz));
    }
  }
  return Math.max(worst, proneGround(pos, yaw));
}
/* ================================================================== TPP: the game drives the body
   Everything below is new (11 Dec). The game moves the player, aims, fires, reloads, switches, throws, vaults and dies;
   drive() copies that into the playground's `st` each frame and starts the playground's own clips from it, and tick() is the
   playground's frame() without its movement. The playground's numbers and poses above are untouched.            */

// the game's ground under a point (its boxes and the map's heaps); the playground's onBox took a top within 45 cm over y
function onBox(x, z, y) { try { const h = G.physics.groundHeight(x, z, y + 0.45); return Number.isFinite(h) && h > -1e8 ? h : y; } catch { return y; } }

/* ---- where the game's shots go: the eye's ray (rig.js sets it each frame). The spine aims there, as the playground aimed at its
   crosshair, never closer than 6 m past the body (looking at the feet would otherwise fold the spine to point at them) */
const AIM = { eye: V3(), dir: V3(0, 0, -1), dist: 300 };
function setAim(eye, dir, dist) { AIM.eye.copy(eye); AIM.dir.copy(dir); AIM.dist = dist; }
function aimPoint() { return AIM.eye.clone().addScaledVector(AIM.dir, Math.max(AIM.dist, 6)); }

/* ---- the game fired: the body's share of the playground's fire() (the kick, the action, the flash at our own muzzle);
   the shot, the tracer, the ammunition and the view's climb are the game's */
function fireFx() {
  const g = GUNS[st.gun]; if (!g) return;
  if (g.knife) {   // Mixamo's stab, its strike only (alpine.html fire())
    stop('slash', 0.05); const a0 = Math.max(0, JM.stab - 0.3), a1 = JM.stab + 0.25;
    play('knife_stab_rear_fore', { from: a0, end: a1, speed: (a1 - a0) / 0.45, fadeIn: 0.06, fadeOut: 0.12, tag: 'slash' });
    st.cooldown = g.rate; return;
  }
  const sty = STYLE[st.gun]; if (!sty) return;
  g.group.updateMatrixWorld(true);
  flash.position.copy(g.muzzle.clone().applyMatrix4(g.group.matrixWorld)); flash.visible = true; st.flashT = 0.05;
  st.cooldown = g.rate;
  const k = sty.kick, first = st.idleT - (st.lastShot ?? -9) > 0.25 ? k.first : 1, ads = easeS(st.adsE || 0), j = 0.9 + Math.random() * 0.2;
  kick.z.v += k.back * 1.45 * first * j * lerp(1, 0.75, ads); kick.p.v += k.rise * 2.4 * first * j * lerp(1, 0.6, ads);
  kick.y.v += (Math.random() - 0.5) * k.yaw * 2.4; kick.r.v += (Math.random() - 0.5) * k.roll * 2.4;
  st.lastShot = st.idleT; st.fireW = 1; st.act = { gun: st.gun, t: 0 };
}

/* ---- going prone and getting up (alpine.html 369-383, the playground's own; tpp/rig-prone.js decides when, the game has no prone).
   TPP: st.proneMode marks the whole stay on the ground (down, prone, up) so drive() leaves the stance alone; the note is
   returned instead of shown */
function goProne() {
  if (proneRoom(st.pos, st.bodyYaw) > 0.15) return 'no room to lie down here';
  st.sprint = false; stopActions(); st.throwing = false; st.cooking = false;   // (TPP: stopActions leaves these set, and a pin pulled before Z left the body 'throwing' for good)
  st.busy = 'down'; st.proneMode = true;
  const start = () => play(DOWN.clip, { full: true, speed: DOWN.speed, fadeIn: 0.18, fadeOut: 0.25, tag: 'stance', onEnd: () => { st.stance = 'prone'; st.busy = null; } });
  if (st.stance === 'stand') { st.stance = 'crouch'; later(0.06, start); } else start();
  return '';
}
function proneTo(to) {
  stopActions(); st.throwing = false; st.cooking = false; st.busy = 'up';
  // up to kneeling with the rifle clip; to stand, the crouch then rises on its own blend as the clip lets go
  play(UP.clip, { full: true, speed: UP.speed, end: lib.get(UP.clip).dur * UP.end, fadeIn: 0.1, fadeOut: 0.22, tag: 'stance', onEnd: () => { st.busy = null; st.stance = to; st.proneMode = false; } });
  // the base switches under the clip once it has the body, so the clip fades out onto the crouch
  later(0.15, () => { st.stance = 'crouch'; st.crouchT = 1; });
}
// TPP (14 Dec): a step due a moment later, on the game's own clock (tick). These two were wall-clock timers: they went off
// in the middle of a pause, and with the game's clock slowed (the checks' films) the base stance changed under a clip
// that was only a third in (the body 60 cm in one frame)
function later(sec, fn) { (st.timers || (st.timers = [])).push({ t: sec, fn }); }

/* ---- a switch the game started: the playground's setGun() without its checks (the game has made them) */
function swapTo(id) {
  if (st.dead || !GUNS[id]) return;
  if (st.sw) { if (st.sw.phase === 'holster') st.sw.to = id; return; }
  stopActions(); st.sw = { from: st.gun, to: id, t: 0, phase: 'holster' };
}

/* ---- the game's vault (web/vault.js) decides when, which way, how high and how long; the playground's clip for it is fitted
   to that. The clip starts where tryVault() would start it for the distance the game found, its hand plant is put on the
   game's moment the hands go down (hA of the game's time T), its landing (or a climb's end) on the game's end; across the
   ground the body is where the game puts the player, its height lifted as vaultStep() lifted it for this top.     */
function vaultBegin(v) {
  // v: { T, hA, top (absolute), h (over the feet), mantle, yaw, dist (the face ahead of the start), speed, off, from }
  if (st.dead) return false;
  if (v.dist == null && v.handL && v.handR) {   // the face: the hands go 10 cm past it (vault.js plan())
    const fx = -Math.sin(v.yaw), fz = -Math.cos(v.yaw);
    v.dist = ((v.handL.x + v.handR.x) / 2 - v.from.x) * fx + ((v.handL.z + v.handR.z) / 2 - v.from.z) * fz - 0.1;
  }
  if (v.speed == null) v.speed = Math.hypot(st.vel.x, st.vel.z);
  if (v.h == null) v.h = v.top - v.from.y;
  if (v.top == null) v.top = v.from.y + v.h;
  st.bodyYaw = st.prevBodyYaw = v.yaw; st.turnRate = 0;
  const keep = st.pos.clone(); st.pos.copy(v.from); nearKey = '';
  const ob = ahead(2.2);   // the playground's look ahead, along the game's line: the box, its depth, a window over it
  st.pos.copy(keep); nearKey = '';
  const sillTop = ob && Math.abs(ob.top - v.h) < 0.25 ? v.from.y + ob.top : v.top;
  // TPP: the window's own opening. On the game's maps a sill is the whole base of a wall (5 m wide on Alpine), which the
  // playground's window box was not: the squeeze took the opening for 5 m wide and left the swung leg in the wall
  const gap = ob && ob.opening != null ? openingAt(v, ob.dist, ob.depth, sillTop) : null;
  const win = !!gap;
  const depth = ob && Math.abs(ob.top - v.h) < 0.25 ? ob.depth : v.depth != null ? v.depth : 0.3, dist = Math.max(0.05, v.dist), onto = v.mantle != null ? !!v.mantle : v.kind === 'onto';   // (gamestate.js says kind 'onto' | 'over')
  // (TPP, 14 Dec: the one-hand vault only over something at least 70 cm high: its hand comes down at 76 cm, and over a
  // knee-high block at a sprint it was planted on nothing, 68 cm over the block; there the two-hand clip is used)
  let kind = (!win && !onto && window.__TPP_KIND && VAULTS[window.__TPP_KIND] ? window.__TPP_KIND : null) || (win ? 'oneHand' : onto ? 'climb' : v.speed > 4.5 && v.h >= 0.7 ? 'oneHand' : v.speed > 1.2 ? 'twoHands' : 'combat');   // (__TPP_KIND: the checks ask for a clip)
  // TPP (14 Dec, his "the hand placement ... should be dynamic based on that specific object's height"): a top too low for
  // the clip's planted hands to be on it (they could only get there by crouching 26 cm or more: under 70 cm for the slow
  // vault, whose hands plant at 98, under 55 for the two-hand one) is hopped over, with the rifle's running jump and the
  // rifle in his hands. Each vault clip kept its hands planted at its own height, pushing on the air 30 to 50 cm over a
  // knee-high edge (looked at: the slow vault over the garden terrace's edge, 50 cm)
  if (!win && !onto && !window.__TPP_KIND && !window.__noHop) { const hs = Object.values(VM[kind].hold || {}); if (hs.length && v.h + PALM_UP - Math.min(...hs.map(h => h.y)) < -0.26) kind = 'hop'; }
  const V0 = VAULTS[kind], m = VM[kind], c = lib.get(V0.clip);
  const need = dist + 0.12, iTake = m.R.findIndex(r => r.t >= m.takeoff);
  let i0 = 0, bestD = 1e9;
  for (let i = 0; i <= iTake; i++) { const d = Math.abs(m.plantZ - m.R[i].hip - need); if (d < bestD) { bestD = d; i0 = i; } }
  // the game puts the hands down early (hA x T, 0.07-0.13 s from close by): the run-up before the plant plays at most 1.5 times
  // as fast as recorded (from further back it ran 3 to 5 times as fast and the first frame jumped)
  { const tp = Math.max(0.02, (v.hA || 0.2) * v.T), late = m.plantT - 1.5 * tp; if (m.R[i0].t < late) { const j = m.R.findIndex(r => r.t >= late); if (j > i0 && j <= Math.max(iTake, i0)) i0 = j; } }
  if (kind === 'hop') i0 = Math.max(0, m.R.findIndex(r => r.t >= m.takeoff - V0.pre));   // (the hop: from just before its feet leave the ground)
  const start = m.R[i0].t;
  const climbEnd = () => { const last = c.dur - 0.45, rows = m.R.filter(r => r.t > m.plantT && r.t <= last), fin = Math.max(...rows.map(r => r.hipY)), r = rows.find(r => r.hipY >= fin - 0.025); return r ? r.t : last; };
  const endT = onto ? climbEnd() : Math.min(c.dur, m.land + V0.post);
  const landT = onto ? endT : m.land;
  // the far side's floor (a window may drop to a lower floor): where the game's vault ends, under the top
  const f = V3(-Math.sin(v.yaw), 0, -Math.cos(v.yaw)), sd = V3(Math.cos(v.yaw), 0, -Math.sin(v.yaw));
  const ex = v.from.x + f.x * (dist + depth + 0.4) + sd.x * (v.off || 0), ez = v.from.z + f.z * (dist + depth + 0.4) + sd.z * (v.off || 0);
  let yFar = v.from.y; try { const h = G.physics.groundHeight(v.to ? v.to.x : ex, v.to ? v.to.z : ez, v.top - 0.05); if (Number.isFinite(h) && h > v.from.y - 6) yFar = h; } catch { /* the start's floor */ }
  // TPP (14 Dec): a far side that is itself up at the top's level (a terrace's edge: the garden step by the yard is 50 cm
  // up and its far side 47) is not found from under the top: that gave the ground inside the terrace, and he stayed 47 cm
  // in it through the vault and after, until the game's height was eased back in. Looked for from above too: a floor
  // there, and still there 35 cm further on (so it is not the top of a wall he is just leaving), is the far side
  try { const tx = v.to ? v.to.x : ex, tz = v.to ? v.to.z : ez, a1 = G.physics.groundHeight(tx, tz, v.top + 0.3), a2 = G.physics.groundHeight(tx + f.x * 0.35, tz + f.z * 0.35, v.top + 0.3);
    if (Number.isFinite(a1) && Number.isFinite(a2) && a1 > yFar + 0.1 && a1 <= v.top + 0.05 && Math.abs(a1 - a2) < 0.06) yFar = a1; } catch { /* as measured */ }
  stopActions(); st.busy = 'vault'; st.sprint = false; st.dropOff = null;
  st.vault = { kind, clip: c, m, k: 1, top: v.h, onto, start, end: endT, land: landT, y0: v.from.y, yFar: onto ? v.from.y + v.h : yFar, i0, rise: 0,
    t: start, obDist: dist, obDepth: depth, win: gap ? gap.box : null, gap, T: v.T, hA: v.hA, hB: v.hB != null ? v.hB : 0.85, tau: 0, seq: v.seq,
    handL: v.handL ? V3(v.handL.x, v.handL.y, v.handL.z) : (() => { const w = window.__SALTLINE_VAULT && window.__SALTLINE_VAULT.wire && window.__SALTLINE_VAULT.wire(); return w ? V3(w[1], w[2], w[3]) : null; })() };
  // TPP (14 Dec, his "the hand placement in some of the vault styles is not accurate, like its on the air"): over a wall (not
  // a window) with the two-hand or the one-hand clip, the clip's time follows where he is, not the game's clock. The clip's
  // hand plant was put on the game's own hands-down moment, which is when the game's first-person hands reach out to the
  // top from 40 cm back; these clips plant their hands under and behind the hips (the two-hand one 20 to 45 cm behind, as
  // the body swings over them), so the hands came down in the air 60 to 75 cm before the wall, at its height. Now the
  // clip is at its plant when he is where that puts the planted hand on the wall's top (sPlant along his way), and at its
  // landing when the game's vault ends (sEnd); between, it goes by the ground he has covered
  if (!onto && !gap && kind === 'hop') {   // (the hop: at its highest over the middle of the top, down where the game's vault ends)
    const fx = -Math.sin(v.yaw), fz = -Math.cos(v.yaw), sEnd = ((v.to ? v.to.x : ex) - v.from.x) * fx + ((v.to ? v.to.z : ez) - v.from.z) * fz;
    if (sEnd > 0.5) st.vault.sync = { fx, fz, x0: v.from.x, z0: v.from.z, sEnd, sPlant: clamp(dist + depth / 2, 0.2, sEnd - 0.2) };
  }
  if (!onto && !gap && (kind === 'twoHands' || kind === 'oneHand')) {
    const ip = clamp(Math.round(m.plantT / c.dur * (m.R.length - 1)), 0, m.R.length - 1), rel = m.plantZ - m.R[ip].hip, fx = -Math.sin(v.yaw), fz = -Math.cos(v.yaw);
    const sEnd = ((v.to ? v.to.x : ex) - v.from.x) * fx + ((v.to ? v.to.z : ez) - v.from.z) * fz;
    if (Number.isFinite(rel) && sEnd > 0.6) st.vault.sync = { fx, fz, x0: v.from.x, z0: v.from.z, sEnd, sPlant: clamp(dist + Math.min(0.14, depth / 2) - rel, 0.2, sEnd - 0.25) };
  }
  if (!onto) {   // (tryVault: the lift that has every foot, toe and knee clear the top by 10 cm over its footprint)
    const near = m.plantZ - 0.12, far = near + depth;
    let lift = v.h - m.plantY, from = m.plantT, to = m.peak, any = false;
    for (const r of m.R) {
      if (r.t < start) continue;
      for (const [z, y] of r.legs) if (z > near - 0.12 && z < far + 0.12) { lift = Math.max(lift, v.h + 0.1 - y); if (!any) { from = r.t; any = true; } to = r.t; }
    }
    st.vault.clear = { lift, from: Math.max(start + 0.08, Math.min(from, m.plantT)), to: Math.max(to, m.plantT) };
    // (the hop: the jump raised whole only until its feet, at their highest, are 12 cm over the top; legsOverTop folds the rest.
    // Its feet leave and reach the ground inside the top's length, and the rule above would lift him the top's whole height)
    if (kind === 'hop') st.vault.clear = { lift: Math.max(0, v.h + 0.12 - m.plantY), from: Math.max(start + 0.05, m.takeoff + 0.05), to: m.peak };
  }
  /* TPP (14 Dec, his "its jumping over into combat animation ... the hand placement during vaulting, jumping across, climbing
     over and all should be dynamic based on that specific object's height"). The body's height in a vault was set by the
     legs: lifted, whole, until every foot, toe and knee of the clip cleared the top. The slow "into combat" clip swings its
     legs through low, under its own hands (the other two swing theirs over high), so over a deep sill the whole body went
     up 32 cm more than the hands needed, and the hands, which that clip keeps planted for 0.4 s and longer, were held
     38 to 47 cm over the sill for all that time, pushing on air (and upstairs 60 cm and more, as the body also rises to the
     game's height before the drop). Now the height is set by the hands: the lift that puts the clip's planted palms on this
     thing's top, whatever its height (liftH). The hands are then held on it (holdTop) and the legs are folded over it where
     the clip's own swing would not clear (legsOverTop). Not through a window (plantHand has that hand, and the squeeze the
     legs), and not over a top so low that the hands could only be put on it by crouching 26 cm or more: there the vault
     is a hop, as before. */
  { const V = st.vault, hs = Object.values(m.hold || {});
    V.hold = !onto && hs.length ? m.hold : null;
    V.liftH = V.hold ? v.h + PALM_UP - Math.min(...hs.map(h => h.y)) : null;
    V.anchor = V.hold != null && !gap && V.liftH >= -0.26 && !window.__noAnchor;
    V.fx = -Math.sin(v.yaw); V.fz = -Math.cos(v.yaw); }
  for (const o of st.overlays) if (o.tag === 'vault') { o.done = true; o.target = 0; o.fadeOut = 0.1; }
  st.vaultO = play(V0.clip, { full: true, from: start, end: endT, fadeIn: 0.12, fadeOut: 0.25, tag: 'vault', speed: 0 });
  return true;
}
// the opening over the sill along the vault: the nearest solid thing to either side of the line, between 25 and 85 cm over
// the sill and anywhere through the wall's depth; with both found it is a window, returned as a box in the playground's
// [x, z, width, depth, height, y0] shape (width along the wall), for windowSqueeze and the 5 cm side step in solve()
function openingAt(v, faceDist, wallDepth, top) {
  const f = V3(-Math.sin(v.yaw), 0, -Math.cos(v.yaw)), r = V3(Math.cos(v.yaw), 0, -Math.sin(v.yaw)), off = v.off || 0;
  const c = v.from.clone().addScaledVector(f, faceDist + wallDepth / 2).addScaledVector(r, off);
  const near = G.physics.boxes.filter(b => !b.bulletOnly && !b.playerOnly && b.max.x > c.x - 1.6 && b.min.x < c.x + 1.6 && b.max.z > c.z - 1.6 && b.min.z < c.z + 1.6 && b.max.y > top + 0.2 && b.min.y < top + 0.9);
  const solidAt = (x, y, z) => near.some(b => x > b.min.x && x < b.max.x && y > b.min.y && y < b.max.y && z > b.min.z && z < b.max.z);
  const hit = sd => { for (const dd of [-0.4, -0.15, 0, 0.15, 0.4]) for (const y of [top + 0.25, top + 0.55, top + 0.85]) { const p = c.clone().addScaledVector(r, sd).addScaledVector(f, dd * wallDepth); if (solidAt(p.x, y, p.z)) return true; } return false; };
  let L = null, R = null;
  for (let sd = 0; sd <= 1.3 && (L == null || R == null); sd += 0.02) { if (R == null && hit(sd)) R = sd; if (L == null && hit(-sd)) L = -sd; }
  if (L == null || R == null) return null;
  const mid = (L + R) / 2, w = R - L, at = c.clone().addScaledVector(r, mid), along = Math.abs(f.z) >= Math.abs(f.x);   // walking along z: the wall runs along x
  const d = Math.max(0.05, Math.min(wallDepth, w - 0.01));
  return { L, R, width: w, box: along ? [at.x, at.z, w, d, top - v.from.y, v.from.y] : [at.x, at.z, d, w, top - v.from.y, v.from.y] };
}
// TPP: the game's windows are narrower than the playground's (88 cm between Alpine's frames against 1.1 m): the one-hand vault's
// head, leaning toward the planted hand, brushed the jamb. The squeeze (windowSqueeze) turns the back in from the lower spine too
SQUEEZE.push(['Spine', 'Spine2', 'Neck', 'Head', 'HeadTop_End', 0.1]);
// TPP: through a window the one-hand vault's planted (left) hand, spread for a wide obstacle, went into the jamb of the game's
// 88 cm openings (its forearm up to 20 cm into the wall). While the game has the hands down (vault.js hands(): from the start
// to hA, off from hB), the hand goes where the game plants it: on the sill, 28 cm to the left of the line (wire()'s hand),
// the elbow back toward the side he comes from
/* ---- TPP (14 Dec): in a vault the hands are on the thing (his "the hand placement in some of the vault styles is not
   accurate, like its on the air"). Each clip was recorded over one obstacle; the body is lifted to ours, but the hands were
   not fitted to it. Measured before this: the two-hand vault's palms at the top's height but not over the thing (in the
   air before or past a thin wall); the planted hand of the window and rail vault 10 to 18 cm over the sill; both hands of
   the climb 16 to 21 cm inside the crate's top. Now, through the vault:
     - a palm over the thing's top and inside it is brought up onto it;
     - a palm over the top and within reach of it (a hand's breadth away: all the way; up to 22 cm: partly) is brought
       down onto it; around the clip's own planting moment (0.15 s either side, fading over 0.15 s more) any hand within
       32 cm of the top is put on it;
     - around that moment, a hand at about the top's height but not over it (the top's edge up to 35 cm ahead of it or
       behind it along his way) is taken across onto it.
   The top is whatever the game's own ground test finds under the palm at the vault's top height. The arm is solved to
   the moved wrist, the elbow where it was; the wrist's limit holds. */
const PALM_UP = 0.025, HAND_TOP = { Left: 0, Right: 0 };
function handsOnTop() {
  const V = st.vault; if (!V || st.dead || window.__noHandsOnTop) { HAND_TOP.Left = HAND_TOP.Right = 0; return; }
  const topY = V.y0 + V.top, fw = bodyF(), hint0 = clamp(1 - (Math.abs((V.t || 0) - V.m.plantT) - 0.15) / 0.15, 0, 1);
  const surf = (x, z, y) => { try { const h = G.physics.groundHeight(x, z, y); return Number.isFinite(h) ? h : -99; } catch { return -99; } };
  for (const side of ['Left', 'Right']) {
    // (a hand that holdTop has: only ever brought up out of the thing here; a hand the clip does not plant, the one-hand
    // vault's right, is not put down on the top at the plant: it was pulled 34 cm down toward a sill in one frame, and let go)
    const held = !!(V.anchor && V.hold[side]), free = V.kind === 'hop' || (!V.onto && V.m.hold && Object.keys(V.m.hold).length > 0 && !V.m.hold[side]), hint = held || free ? 0 : hint0;
    const p = palm(side), rt = bodyR(), inS = side === 'Left' ? 1 : -1; let s = surf(p.x, p.z, Math.max(p.y, topY) + 0.45), fwd = 0, lat = 0;
    if (Math.abs(s - topY) > 0.15) {   // not over the top: is its edge just ahead or just behind, or just inside (toward his middle: a thing narrower than his shoulders)?
      if (hint < 0.05 || p.y < topY - 0.4 || p.y > topY + 0.3) { HAND_TOP[side] = approach(HAND_TOP[side], 0, 22, Math.max(frameDt, 1e-4)); continue; }
      for (let d = 0.05; d <= 0.36 && !fwd && !lat; d += 0.05) {
        for (const sg of [1, -1]) { const s2 = surf(p.x + fw.x * d * sg, p.z + fw.z * d * sg, topY + 0.45); if (Math.abs(s2 - topY) <= 0.15) { s = s2; fwd = (d + 0.04) * sg; break; } }
        if (!fwd && d <= 0.26) { const s3 = surf(p.x + rt.x * d * inS, p.z + rt.z * d * inS, topY + 0.45); if (Math.abs(s3 - topY) <= 0.15) { s = s3; lat = (d + 0.04) * inS; } }
      }
      if (!fwd && !lat) { HAND_TOP[side] = approach(HAND_TOP[side], 0, 22, Math.max(frameDt, 1e-4)); continue; }
    }
    const gap = p.y - (s + PALM_UP), planted = side === 'Left' && V.win ? Math.max(hint, PLANT.w) : hint;
    let w;
    if (fwd || lat) w = planted;
    else if (gap < 0) w = gap > -0.3 && (planted > 0.2 || V.onto || V.win || held) ? 1 : 0;
    else w = held ? 0 : Math.max(gap < 0.32 ? planted : 0, 1 - easeS(span(gap, 0.08, 0.22)));
    // (its pull comes in and goes out over two or three frames: on at once, a hand went 23 cm in one frame as a vault began)
    // (a hand inside the thing comes out at once)
    w = HAND_TOP[side] = gap < 0 && !fwd && !lat ? Math.max(w, HAND_TOP[side]) : approach(HAND_TOP[side], w, w > HAND_TOP[side] ? 48 : 22, Math.max(frameDt, 1e-4));   // (in over two frames, out over three)
    if (w < 0.02) continue;
    const hand = J(side + 'Hand'), target = hand.getWorldPosition(V3()).add(V3(fw.x * fwd + rt.x * lat, -gap, fw.z * fwd + rt.z * lat).multiplyScalar(w));
    twoBoneIK(T, J(side + 'Arm'), J(side + 'ForeArm'), hand, target, J(side + 'ForeArm').getWorldPosition(V3()).add(V3(0, 0.12, 0)), 1);
    if (wristLimit(hand)) hand.updateMatrixWorld(true);
    J(side + 'Arm').updateMatrixWorld(true);
    // (the wrist's limit tips the hand and lifts the palm again: once more for what that left, the palm straight down)
    if (!fwd && !lat) { const g2 = palm(side).y - (s + PALM_UP); if (Math.abs(g2) > 0.01 && Math.abs(g2) < 0.2) { twoBoneIK(T, J(side + 'Arm'), J(side + 'ForeArm'), hand, hand.getWorldPosition(V3()).add(V3(0, -g2 * w, 0)), J(side + 'ForeArm').getWorldPosition(V3()).add(V3(0, 0.12, 0)), 1); J(side + 'Arm').updateMatrixWorld(true); } }
  }
}
/* ---- TPP (14 Dec): the clip's planted hands, held on this thing's top (see vaultBegin). Each hand has its hold from the
   clip (VM.hold: from when to when it is planted). Coming in to it (from 0.12 s before) the palm is brought down onto
   the top that is under it (the game's own ground test, at the vault's top height; the top's edge up to 40 cm ahead
   or behind if the palm is not over it). From the hold's first moment that spot is kept, where it is in the world: the
   body goes over the planted hand. The hand lets go, over about a tenth of a second, when the clip's hold ends or when
   the shoulder is further from the spot than the arm reaches, whichever is first, and it does not take hold again in
   that vault. The arm is solved to the wrist, the elbow where the clip has it; the wrist's limit holds. */
const HOLD = { Left: { k: 0, at: null, lock: false, done: false, V: null }, Right: { k: 0, at: null, lock: false, done: false, V: null } };
function holdTop() {
  const V = st.vault, dtv = Math.max(frameDt, 1e-4);
  const surf = (x, z, y) => { try { const h = G.physics.groundHeight(x, z, y); return Number.isFinite(h) ? h : -99; } catch { return -99; } };
  let short = null;   // by how much the shoulder of a holding hand is too high for its arm (+), or how much room it has (-)
  for (const side of ['Left', 'Right']) {
    const H = HOLD[side], hand = J(side + 'Hand'), h = V && V.anchor && !st.dead && !window.__noHoldTop ? V.hold[side] : null;
    if (V && H.V !== V) { H.V = V; H.at = null; H.lock = H.done = false; }   // a new vault
    let want = 0;
    if (h && !H.done) {
      const topY = V.y0 + V.top, t = V.t, pm = palm(side), hp = hand.getWorldPosition(V3()), sh = J(side + 'Arm').getWorldPosition(V3()), el = J(side + 'ForeArm').getWorldPosition(V3());
      const len = sh.distanceTo(el) + el.distanceTo(hp);
      if (t >= h.a - 0.12 && t <= h.b) {
        if (!H.lock) {
          const s = surf(pm.x, pm.z, topY + 0.45); let c = null;
          if (Math.abs(s - topY) < 0.15) c = V3(pm.x, s, pm.z);
          else for (let d = 0.05; d <= 0.4 && !c; d += 0.05) for (const sg of [1, -1]) { const x = pm.x + V.fx * d * sg, z = pm.z + V.fz * d * sg, s2 = surf(x, z, topY + 0.45); if (Math.abs(s2 - topY) < 0.15) { c = V3(pm.x + V.fx * (d + 0.05) * sg, s2, pm.z + V.fz * (d + 0.05) * sg); break; } }
          H.at = c;
        }
        if (H.at) {   // within the arm's reach? (the wrist's place when the palm is on the spot)
          const wr = hp.clone().add(V3(H.at.x - pm.x, H.at.y + PALM_UP - pm.y, H.at.z - pm.z)), far = sh.distanceTo(wr);
          if (far <= len * 1.06) { want = 1; if (t >= h.a) H.lock = true; } else if (H.lock) H.done = true;
          // the body comes down onto its hands (vaultFollow, next frame): what the shoulder is too high by, the arm at 98 % of its length
          const hh = Math.hypot(sh.x - wr.x, sh.z - wr.z), L1 = len * 0.98;
          if (want && hh < L1) short = Math.max(short ?? -9, sh.y - wr.y - Math.sqrt(L1 * L1 - hh * hh));
        }
      } else if (t > h.b) H.done = true;
    }
    H.k = approach(H.k, want, want ? 32 : 11, dtv);
    if (H.k < 0.01 || !H.at) { H.k = H.at ? H.k : 0; if (H.k < 0.01) { H.k = 0; if (!want && !V) H.at = null; } continue; }
    const pm = palm(side), hp = hand.getWorldPosition(V3()), goalY = H.at.y + PALM_UP;
    const pole = () => J(side + 'ForeArm').getWorldPosition(V3()).add(V3(0, 0.12, 0));
    // (a palm that is under the top, inside the thing, comes all the way up at once: started from the middle of a jump, the
    // arms down, the palm was 11 cm in the wall's top for the three frames the hold took to come in)
    const ky = pm.y < goalY ? 1 : H.k;
    twoBoneIK(T, J(side + 'Arm'), J(side + 'ForeArm'), hand, hp.clone().add(V3((H.at.x - pm.x) * H.k, (goalY - pm.y) * ky, (H.at.z - pm.z) * H.k)), pole(), 1);
    if (wristLimit(hand)) hand.updateMatrixWorld(true);
    J(side + 'Arm').updateMatrixWorld(true);
    // (the wrist's limit tips the hand and lifts the palm again: once more for what that left, the palm straight down)
    const g2 = palm(side).y - lerp(pm.y, goalY, ky);
    if (Math.abs(g2) > 0.004 && Math.abs(g2) < 0.2) { twoBoneIK(T, J(side + 'Arm'), J(side + 'ForeArm'), hand, hand.getWorldPosition(V3()).add(V3(0, -g2, 0)), pole(), 1); J(side + 'Arm').updateMatrixWorld(true); }
    if (want && H.k > 0.7) { const left = palm(side).y - goalY; if (left > 0.004) short = Math.max(short ?? -9, left); }   // (what the arm at full stretch still leaves)
  }
  // The live arms are not the raw clip's to the centimetre (measured: the palms 7 to 10 cm over the top with the lift the raw
  // clip asks for), and an arm at full stretch cannot be made longer: the body is let down onto its planted hands, by up
  // to 16 cm, while one is held, and comes back up when none is
  if (V && V.win && PLANT.short != null) short = Math.max(short ?? -9, PLANT.short);
  if (V && !V.onto && (V.anchor || V.win)) { const adj = V.adj || 0; V.adj = approach(adj, short == null ? 0 : clamp(adj - short, -0.16, 0), short == null ? 9 : 18, dtv); }
}
/* ---- TPP (14 Dec): the legs over the top (see vaultBegin). With the body's height set by the hands, a clip whose legs
   swing through low would take them through the thing. A knee over the top (or coming up to it: counted from 40 cm
   before, so the leg starts to fold before it is there) and lower than 14 cm over it has its thigh turned up until it is
   14 cm over; an ankle lower than 13 cm over it, or a toe lower than 7, has the leg folded (the ankle straight up, the
   knee out the way it already points). Eased over two or three frames. A fold, not a lift: the hands stay where they
   are. */
const LEGUP = { Left: { k: 0, a: 0 }, Right: { k: 0, a: 0 } };
function legsOverTop() {
  const V = st.vault, dtv = Math.max(frameDt, 1e-4);
  if (!V || V.onto || st.dead || window.__noLegsOver) { for (const sd of ['Left', 'Right']) LEGUP[sd].k = LEGUP[sd].a = 0; return; }
  const topY = V.y0 + V.top, up = V3(0, 1, 0), fw = V3(V.fx, 0, V.fz), P = b => b.getWorldPosition(V3());
  const surf = (x, z, y) => { try { const h = G.physics.groundHeight(x, z, y); return Number.isFinite(h) ? h : -99; } catch { return -99; } };
  // (a part deep under the top is in the thing's face, not over its top: all of the need down to 30 cm under, none from 60,
  // faded between. Switched at one depth, a foot rising into range was folded 50 cm in one frame: the window vault)
  const near = v => v <= 0 ? 0 : v * (1 - easeS(span(v, 0.3, 0.6)));
  // how much a point counts as over the top: all of it over the top itself or within 16 cm of coming to it, none from 40 cm
  // before, 12 cm past it or 20 cm to its side, and smoothly between (the top's edge is found to a few millimetres: in
  // steps of 8 cm the fold came in in steps too, a foot 17 cm in one frame)
  const isOver = (x, z) => Math.abs(surf(x, z, topY + 0.45) - topY) < 0.15;
  const edge = (p, dx, dz, most) => { if (isOver(p.x, p.z)) return 0; let lo = 0, hi = -1; for (let d = 0.05; d <= most + 1e-6; d += 0.05) { if (isOver(p.x + dx * d, p.z + dz * d)) { hi = d; break; } lo = d; }
    if (hi < 0) return 9; for (let i = 0; i < 4; i++) { const m = (lo + hi) / 2; if (isOver(p.x + dx * m, p.z + dz * m)) hi = m; else lo = m; } return hi; };
  const over = p => { const dF = edge(p, fw.x, fw.z, 0.4); if (dF === 0) return 1;
    return Math.max(1 - span(dF, 0.16, 0.4), 1 - span(edge(p, -fw.x, -fw.z, 0.15), 0.04, 0.12), 1 - span(edge(p, -fw.z, fw.x, 0.2), 0, 0.2), 1 - span(edge(p, fw.z, -fw.x, 0.2), 0, 0.2)); };
  for (const side of ['Left', 'Right']) {
    const S = LEGUP[side], thigh = J(side + 'UpLeg'), shin = J(side + 'Leg'), foot = J(side + 'Foot'), toe = J(side + 'ToeBase');
    const H0 = P(thigh), K0 = P(shin), needK = over(K0) * near(topY + 0.14 - K0.y);
    S.k = needK > S.k ? Math.min(needK, S.k + 9 * dtv) : approach(S.k, needK, 12, dtv);   // (in as it is needed, 9 m/s at most; out eased)
    if (S.k > 0.004) {
      const d = K0.clone().sub(H0); let n = d.clone().cross(up); if (n.length() < 0.2 * d.length()) n = d.clone().cross(fw); n.normalize();
      const most = Math.max(0.02, Math.min(1.3, d.angleTo(up) - 0.05)), y = a => d.clone().applyAxisAngle(n, a).y - d.y;
      let lo = 0, hi = most; if (y(hi) > S.k) for (let i = 0; i < 10; i++) { const m = (lo + hi) / 2; if (y(m) < S.k) lo = m; else hi = m; }
      rotateWorld(T, thigh, new T.Quaternion().setFromAxisAngle(n, hi)); thigh.updateMatrixWorld(true);
    }
    const A0 = P(foot), T0 = P(toe), needA = Math.max(over(A0) * near(topY + 0.13 - A0.y), over(T0) * near(topY + 0.07 - T0.y));
    S.a = needA > S.a ? Math.min(needA, S.a + 9 * dtv) : approach(S.a, needA, 12, dtv);
    if (S.a > 0.004) {
      const H1 = P(thigh), K1 = P(shin), tgt = A0.clone().add(V3(0, S.a, 0)), mid = H1.clone().lerp(tgt, 0.5);
      twoBoneIK(T, thigh, shin, foot, tgt, K1.clone().add(K1.clone().sub(mid).normalize().multiplyScalar(0.4)), 1); thigh.updateMatrixWorld(true);
    }
  }
}
const PLANT = { w: 0, at: null };
function plantHand() {
  const V = st.vault;
  if (!V || !V.win || !V.handL) {   // (TPP, 14 Dec: let go over about a tenth of a second, not on the vault's last frame: the hand 13 cm)
    if (PLANT.w > 0.02 && PLANT.at && !st.dead) { PLANT.w = approach(PLANT.w, 0, 9, frameDt); const pole = J('LeftForeArm').getWorldPosition(V3()).addScaledVector(bodyF(), -0.4).addScaledVector(bodyR(), -0.1).add(V3(0, 0.15, 0));
      twoBoneIK(T, J('LeftArm'), J('LeftForeArm'), J('LeftHand'), PLANT.at, pole, PLANT.w); if (wristLimit(J('LeftHand'))) J('LeftHand').updateMatrixWorld(true); } else PLANT.w = 0;
    return;
  }
  const ss = x => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x), ramp = (t, a, b) => clamp((t - a) / (b - a), 0, 1);
  const f = clamp(V.tau / Math.max(0.05, V.T), 0, 1), a = Math.max(0.06, V.hA), b = V.hB;
  let plant = ss(ramp(f, 0, a)) * (1 - ss(ramp(f, b - 0.14, b + 0.04)));
  // (TPP, 14 Dec: and only while the arm reaches. Upstairs, and late in any window vault, the body goes on while the game
  // still has its hands down, and the arm was stretched out at the sill, the palm 12 to 79 cm over it. Once the hand
  // has been planted, the first moment the shoulder is further from it than the arm reaches it lets go, over a tenth of
  // a second, and does not take hold again; while it holds, the body comes down onto it (PLANT.short: see holdTop))
  if (PLANT.V !== V) { PLANT.V = V; PLANT.was = PLANT.gone = false; PLANT.rk = 1; }
  PLANT.short = null;
  { const sh = J('LeftArm').getWorldPosition(V3()), el = J('LeftForeArm').getWorldPosition(V3()), len = sh.distanceTo(el) + el.distanceTo(J('LeftHand').getWorldPosition(V3()));
    const wr = V.handL.clone().add(V3(0, 0.07, 0)), far = sh.distanceTo(wr);
    if (plant > 0.9 && far <= len * 1.04) PLANT.was = true;
    if (PLANT.was && far > len * 1.1) PLANT.gone = true;
    PLANT.rk = approach(PLANT.rk, PLANT.gone ? 0 : 1, 11, Math.max(frameDt, 1e-4));
    const hh = Math.hypot(sh.x - wr.x, sh.z - wr.z), L1 = len * 0.98;
    if (plant > 0.5 && !PLANT.gone && hh < L1) PLANT.short = sh.y - wr.y - Math.sqrt(L1 * L1 - hh * hh);
    plant *= PLANT.rk; }
  // the clip's own hand, kept inside the opening (10 cm in from the jambs, over the sill) while it is within the wall's depth
  const [bx, bz, ww, dd, hh, y0] = V.win, alongX = ww >= dd, half = (alongX ? ww : dd) / 2, depH = (alongX ? dd : ww) / 2;
  const hp = J('LeftHand').getWorldPosition(V3()), lat = alongX ? hp.x - bx : hp.z - bz, dep = Math.abs(alongX ? hp.z - bz : hp.x - bx), lim = half - 0.1;
  const inBand = dep < depH + 0.15, out = inBand && (Math.abs(lat) > lim || hp.y < y0 + hh + 0.06), outW = out ? 1 - ss(ramp(dep, depH, depH + 0.15)) : 0;   // (TPP, 14 Dec: eased out over the band's last 15 cm: switched, the hand dropped 22 cm in one frame past the sill's far edge)
  const keep = hp.clone();
  if (out) { const l = clamp(lat, -lim, lim); if (alongX) keep.x = lerp(keep.x, bx + l, outW); else keep.z = lerp(keep.z, bz + l, outW); keep.y = lerp(keep.y, Math.max(keep.y, y0 + hh + 0.06), outW); }
  const w = Math.max(plant, out ? Math.max(outW, 0.011) : 0); if (w < 0.01) { PLANT.w = 0; return; }
  const target = keep.lerp(V.handL.clone().add(V3(0, 0.05, 0)), plant);   // planted: the wrist a little over the sill at the game's hand
  const fw = bodyF(), r = bodyR();
  const pole = J('LeftForeArm').getWorldPosition(V3()).addScaledVector(fw, -0.4).addScaledVector(r, -0.1).add(V3(0, 0.15, 0));
  twoBoneIK(T, J('LeftArm'), J('LeftForeArm'), J('LeftHand'), target, pole, w); PLANT.w = w; PLANT.at = target.clone();
  // planted, the palm flat on the sill, fingers along the way he goes (the clip's fingers pointed down into it)
  if (plant > 0.01) {
    const hand = J('LeftHand'), fing = J('LeftHandIndex1').getWorldPosition(V3()).sub(hand.getWorldPosition(V3())).normalize();
    rotateWorld(T, hand, new T.Quaternion().setFromUnitVectors(fing, fw).slerp(new T.Quaternion(), 1 - plant)); hand.updateMatrixWorld(true);
    if (wristLimit(hand)) hand.updateMatrixWorld(true);   // (TPP, 14 Dec: no further than a wrist goes; flat on the sill under an arm coming down past upright it was 150 degrees)
    // (TPP, 14 Dec: and the palm on the sill itself: with the wrist 5 cm over the game's hand the palm was 10 to 18 cm over it)
    J('LeftArm').updateMatrixWorld(true);
    let top = V.handL.y; try { const h = G.physics.groundHeight(V.handL.x, V.handL.z, V.handL.y + 0.35); if (Number.isFinite(h) && Math.abs(h - top) < 0.2) top = h; } catch { /* the game's hand */ }
    const g2 = palm('Left').y - (top + PALM_UP);
    if (Math.abs(g2) > 0.005 && Math.abs(g2) < 0.3) { twoBoneIK(T, J('LeftArm'), J('LeftForeArm'), hand, hand.getWorldPosition(V3()).add(V3(0, -g2 * plant, 0)), pole, 1); J('LeftArm').updateMatrixWorld(true); }
    // (what the arm at full stretch still leaves between the palm and the sill: the body comes down by that, see holdTop)
    if (plant > 0.5 && !PLANT.gone) { const left = palm('Left').y - (top + PALM_UP); if (left > 0.004) PLANT.short = Math.max(PLANT.short ?? -9, left); }
  }
}
/* ---- TPP (14 Dec): through a window the free arm is not left inside the body. The squeeze turns each limb in from the
   frame by its root; the right arm, turned in from the jamb, ended 9 to 12 cm inside the chest. An arm whose elbow or
   wrist is inside the trunk (an oval round the line from the lower back to the neck) is solved again: the wrist moved out
   to the oval's edge, the elbow out to that arm's own side and back. */
// TPP (14 Dec, later): its push comes in and goes out over three or four frames. It was all or nothing: as a window vault
// began, the free right hand, inside the trunk for one frame of the blend from the rifle, was thrown 16 cm out in that
// frame (measured in slow motion, and there before the hands' work). In a vault the wrist's push is kept from frame to
// frame and follows what the pass asks for (45 a second); the arm is solved to its own wrist moved by that much.
const AOT = { Left: { d: null, n: -1 }, Right: { d: null, n: -1 } };
function armOutOfTorso(side) {
  const A = AOT[side], sh = J(side + 'Arm'), el = J(side + 'ForeArm'), hn = J(side + 'Hand');
  // (only in a vault: eased everywhere, a moving arm was left 3 to 4 cm in the vest for the frames the push took to come in)
  if (A.n === frameN || window.__noAotEase || !st.vault) { armOutOfTorso0(side); return; }   // (a second call in one frame: as it was)
  const first = A.n !== frameN - 1; A.n = frameN; if (!A.d) A.d = V3();
  const raw = hn.getWorldPosition(V3()), ep = el.getWorldPosition(V3()), q0 = [sh.quaternion.clone(), el.quaternion.clone(), hn.quaternion.clone()];
  armOutOfTorso0(side);
  const want = hn.getWorldPosition(V3()).sub(raw); if (first) A.d.set(0, 0, 0);   // (not called last frame: nothing is carried over)
  A.d.lerp(want, 1 - Math.exp(-45 * Math.max(frameDt, 1e-4)));
  if (A.d.distanceTo(want) < 0.004) { A.d.copy(want); return; }   // (there: the pass's own pose stands)
  sh.quaternion.copy(q0[0]); el.quaternion.copy(q0[1]); hn.quaternion.copy(q0[2]); sh.updateMatrixWorld(true);
  if (A.d.length() > 0.003) { const wr = raw.clone().add(A.d); twoBoneIK(T, sh, el, hn, wr, elbowClear(side, wr, ep), 1); sh.updateMatrixWorld(true); }
}
function armOutOfTorso0(side) {
  const a = J('Spine').getWorldPosition(V3()), ax = J('Neck').getWorldPosition(V3()).sub(a), len = ax.length(); ax.normalize();
  const r = J('RightArm').getWorldPosition(V3()).sub(J('LeftArm').getWorldPosition(V3())); r.addScaledVector(ax, -r.dot(ax)).normalize(); const f = ax.clone().cross(r).normalize();
  const hw = ELBOW.half + 0.02, hd = ELBOW.depth + 0.02, sg = side === 'Right' ? 1 : -1;
  const out = p => { const d = p.clone().sub(a), t = d.dot(ax) / len; if (t < -0.35 || t > 0.85) return 1; const x = d.dot(r) / hw, z = (d.dot(f) - ELBOW.fwd) / hd; return Math.sqrt(x * x + z * z) - 1; };
  // (and of the thighs: kneeling, the left one is up in front of him, and a hand coming up to the gun went 7 cm through it)
  const caps = [['LeftUpLeg', 'LeftLeg'], ['RightUpLeg', 'RightLeg']].map(([p0, p1]) => [J(p0).getWorldPosition(V3()), J(p1).getWorldPosition(V3())]);
  // out of a thigh always the same way: over its top (a thigh standing upright: to that arm's own side). By the nearest
  // way out, a hand passing through a thigh was thrown from one side of it to the other as it crossed the middle (23 cm)
  const legIn = p => { let best = null, bt = 0; for (const [c0, c1] of caps) { const q = seg(p, c0, c1), d = p.clone().sub(q), l2 = d.lengthSq(), R2 = 0.105 * 0.105; if (l2 >= R2) continue;
      const axc = c1.clone().sub(c0).normalize(), upP = V3(0, 1, 0).addScaledVector(axc, -axc.y), k = upP.length(), side0 = r.clone().multiplyScalar(sg).addScaledVector(axc, -r.dot(axc) * sg);
      const u = upP.add(side0.multiplyScalar(Math.max(0, 1 - k * 1.5))).normalize(), du = d.dot(u), t = -du + Math.sqrt(Math.max(0, du * du - l2 + R2)); if (t > bt) { bt = t; best = u.multiplyScalar(t); } } return best; };
  const sh = J(side + 'Arm'), el = J(side + 'ForeArm'), hn = J(side + 'Hand'), wr = hn.getWorldPosition(V3()), ep = el.getWorldPosition(V3());
  const fore = k => el.getWorldPosition(V3()).lerp(hn.getWorldPosition(V3()), k), armIn = () => out(hn.getWorldPosition(V3())) < 0 || out(fore(0.5)) < 0 || out(fore(0.75)) < 0;
  const elIn = out(ep) < 0;
  if (!armIn() && !elIn && !legIn(wr) && !legIn(fore(0.6))) return;
  // the elbow stays on its own side of the arm (its own place is the pole): a new pole every time a hand touched the trunk
  // swung the forearm round in one frame (the hand 24 cm, an elbow 26 at the end of a window vault)
  // (elbowClear from the elbow's own place: its swing out of the trunk is eased from frame to frame, and none is no change)
  const pole = () => elbowClear(side, wr, ep);
  for (let i = 0; i < 10; i++) {
    const push = legIn(wr); if (push) wr.add(push);
    twoBoneIK(T, sh, el, hn, wr, pole(), 1); sh.updateMatrixWorld(true);   // (f is the trunk's back: forward is -f)
    const pm = legIn(fore(0.6)), inT = armIn(); if (!pm && !inT) break;
    if (pm) wr.add(pm.multiplyScalar(1.3)); if (inT) wr.addScaledVector(r, sg * 0.02);
  }
}
// the clip's moment at game time tau: start..plant over 0..hA*T, plant..landing over hA*T..T
function clipAt(V, tau) {
  if (V.sync) {   // by where he is along the way (see vaultBegin)
    const Y = V.sync, s = ((st.gameX ?? st.pos.x) - Y.x0) * Y.fx + ((st.gameZ ?? st.pos.z) - Y.z0) * Y.fz, pl = Math.max(V.start, V.m.plantT);
    const t = s <= Y.sPlant ? lerp(V.start, pl, clamp(s / Y.sPlant, 0, 1)) : lerp(pl, V.land, clamp((s - Y.sPlant) / Math.max(0.1, Y.sEnd - Y.sPlant), 0, 1));
    return Math.max(V.t || V.start, t);   // (never back)
  }
  const tp = Math.max(0.02, V.hA * V.T), m = V.m;
  if (tau <= tp) return lerp(V.start, Math.max(V.start, m.plantT), clamp(tau / tp, 0, 1));
  return lerp(Math.max(V.start, m.plantT), V.land, clamp((tau - tp) / Math.max(0.02, V.T - tp), 0, 1));
}
// each frame of the game's vault: the clip's moment, and its height (vaultStep's, without its travel: the game moves him)
function vaultFollow(tau) {
  const V = st.vault; if (!V) return;
  V.tau = tau; V.t = clipAt(V, tau); if (st.vaultO) st.vaultO.t = V.t;
  const m = V.m, fr = m.R[Math.min(m.R.length - 1, Math.round(V.t / V.clip.dur * (m.R.length - 1)))];
  const ss = x => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);
  if (V.onto) {
    const clipTop = m.R[m.R.length - 1].feet, f0 = m.R[V.i0].footSoFar, span = Math.max(0.05, clipTop - f0);
    const u = clamp((fr.footSoFar - f0) / span, 0, 1);
    V.rise = u * clipTop; st.vaultY = u * V.top;
    st.pos.y = V.y0;
  } else {
    const { lift, to } = V.clear, from = V.anchor ? Math.max(V.start + 0.05, Math.min(V.clear.from, ...Object.values(V.hold).map(h => h.a))) : V.clear.from;
    let w = ss((V.t - V.start) / Math.max(0.05, from - V.start)) * ss(tau / 0.15);   // TPP: eased in over the game's first 0.15 s too
    if (V.t > to) w *= 1 - ss((V.t - to) / Math.max(0.05, m.land + 0.1 - to));
    // (TPP, 14 Dec: by the hands, see vaultBegin; lowered to a lower top only as far as the clip's feet are off the floor)
    let y = (V.anchor ? V.liftH : lift) * w + (V.adj || 0); if (y < 0) y = Math.max(y, -Math.max(0, fr.feet - m.feet0));
    st.vaultY = y; V.rise = 0;
    // the floor goes from this side's to the far side's as the body goes over
    // TPP (14 Dec, his "after the vaulting animation I'm immediately on the floor, I couldn't even see me falling"): only
    // when the far side is within a short drop (VAULT_DROP). Over a rail or out of a window upstairs the far side's floor is
    // the ground 3 m down, and the body was lowered all that way inside the vault's own clip and then held there, while
    // the game's player was still up in the air, falling. Over a long drop the body goes to the game's own height as the
    // vault ends (st.gameY) and then falls with the game, by the game's gravity, as from any ledge (vaultEnd)
    const u = ss((V.t - m.plantT) / Math.max(0.05, m.land - m.plantT));
    // TPP (14 Dec, later): over a long drop the body no longer rises to the game's height inside the vault. The game carries
    // its player over the sill a metre up and leaves him 85 cm over the floor he came from, past the sill, and then
    // drops him; rising to that took the planted hands off the sill half way through their hold (the hands in the air,
    // his next complaint). He keeps the clip's own arc over the sill, at the floor he came from, and is brought to the
    // game's height in the first 0.4 s of the fall (vaultEnd, drive: never upward, see st.dropOff)
    st.pos.y = V.y0 - V.yFar > VAULT_DROP ? V.y0 : lerp(V.y0, V.yFar, u);
  }
}
// the game's vault is over: the playground's onEnd; an 'over' clip plays its landing on at its own speed
const VAULT_DROP = 1.3;   // metres: a far side lower than this is a fall, not a step down
function vaultEnd() {
  const V = st.vault; if (!V) return;
  st.vaultYOut = V.onto ? 0 : st.vaultY || 0; st.vaultOutT = 0.4;   // (the hands come back to the gun at half speed for 0.4 s: see solve)
  st.busy = null; st.vault = null; st.vaultY = 0;
  if (V.onto) st.climbFade = V.rise;
  else {
    // (a long drop: no holding him on the far floor: he is in the air, and falls)
    st.postVault = V.y0 - V.yFar > VAULT_DROP ? null : { yFar: V.yFar, t: 0 };
    // TPP (14 Dec): how he joins the game's height after any vault over something (drive): see st.dropOff there
    st.dropOff = { off: Math.max(0, (st.gameY ?? st.pos.y) - st.pos.y), t: 0, T: 0.4, floor: V.yFar };
  }
  if (st.vaultO) { st.vaultO.speed = 1; st.vaultO = null; }
}

/* ---- peeking (Q / E). The game moves its eye up to 50 cm to the side and 20 cm down (gun hooks 18). Irfan turned down a lean
   that moved the legs: here the feet stay where they stand (each leg solved back to its own foot), the pelvis goes at most
   8 cm to that side and tilts, and the spine bends sideways above it, most of it low in the back; the neck takes a little
   back so the face does not tip as far as the back. Solved so the eye ends across the body where the game's eye is.   */
// standBend (his ruling, 14 Dec: "dont rotate hip, just do side bent, no hip movements"): standing, the hips take no part at all
const PEEK = { hips: 0.08, hipsShare: 0.16, bend: [['Hips', 0.35], ['Spine', 0.3], ['Spine1', 0.2], ['Spine2', 0.15]], standBend: [['Hips', 0], ['Spine', 0.4], ['Spine1', 0.35], ['Spine2', 0.25]], neck: 0.25, max: 60 * DEG };
const leanBy = (ax, a, up = 0) => {   // up: how much he is standing (0 crouched, 1 standing): the bend's shares go from PEEK.bend to PEEK.standBend
  PEEK.bend.forEach(([n, k], i) => { const kk = lerp(k, PEEK.standBend[i][1], up); if (Math.abs(kk) < 1e-4) return; rotateWorld(T, J(n), new T.Quaternion().setFromAxisAngle(ax, a * kk)); J(n).updateMatrixWorld(true); });
  rotateWorld(T, J('Neck'), new T.Quaternion().setFromAxisAngle(ax, -a * PEEK.neck)); J('Neck').updateMatrixWorld(true);
};
function peek(dt) {
  const want = st.leanX || 0;
  st.peekOn = Math.abs(want) > 0.03 && !st.dead && !st.vault && !st.busy && st.stance !== 'prone';
  st.peekErr = null; st.peekA = 0;
  if (!st.peekOn) return;
  const r = bodyR(), f = bodyF(), across = () => eyeWorld().sub(st.pos).dot(r);
  const before = across();
  // where the feet are (kept there at the end) and where the knees point
  const keep = st.grounded ? ['L', 'R'].map(k => { const L = LOCK[k], ft = J(L.end); return [L, ft.getWorldPosition(V3()), ft.getWorldQuaternion(new T.Quaternion()), J(L.mid).getWorldPosition(V3()), J(L.toe).getWorldPosition(V3()).sub(ft.getWorldPosition(V3())).setY(0)]; }) : null;
  // 1. the pelvis to that side
  // TPP (14 Dec, his ruling after trying it: "the crouch peeking is really good, the standing peeking is bad; dont rotate hip,
  // just do side bent, no hip movements; I told you before not to move the lower body"). Standing, nothing below the waist
  // moves: no shift of the pelvis, no drop, no tilt of the hips; the lean is a side bend of the back alone (PEEK.standBend).
  // Crouched it is as it was, untouched (the pelvis up to 8 cm across, the hips tilting with the back). That evening I had
  // made the standing hips take 40 % of the lean (20 cm across, 9 down): that is what he turned down.
  const upS = 1 - easeS(clamp(st.crouchT, 0, 1)), low = 1 - upS;
  const shift = clamp(want * PEEK.hipsShare, -PEEK.hips, PEEK.hips) * low;
  if (Math.abs(shift) > 0.002) { const H0 = J('Hips'), hp = H0.getWorldPosition(V3()).addScaledVector(r, shift); H0.position.copy(H0.parent.worldToLocal(hp)); H0.updateMatrixWorld(true); }
  // 2. the hips tilt and the spine bends about the body's forward axis until the eye is across where the game's is
  const goal = before + want;
  let a = 0, prev = across(), step = 0.25 * Math.sign(want);
  leanBy(f, step, upS); a = step;
  for (let i = 0; i < 5; i++) {   // secant steps: the eye moves almost in proportion to the bend
    const now = across(); if (Math.abs(goal - now) < 0.005) break;
    const slope = (now - prev) / step; if (!Number.isFinite(slope) || Math.abs(slope) < 1e-3) break;
    const d = clamp(a + (goal - now) / slope, -PEEK.max, PEEK.max) - a; if (Math.abs(d) < 1e-4) break;
    prev = now; step = d; leanBy(f, d, upS); a += d;
  }
  // 3. the legs back onto their feet, knees as they pointed (crouched only: standing, the hips have not moved)
  if (keep && low > 0.01) for (const [L, at, q, knee, toe0] of keep) {
    const hipY = J(L.up).getWorldPosition(V3()).y;
    // (TPP, 14 Dec: a standing leg bends over its own toes; pushed straight ahead of the body, a foot that pointed out,
    // with the hips now up to 20 cm across, stood 66 degrees round on its shin)
    const dir = toe0.lengthSq() > 1e-6 ? toe0.clone().normalize() : f;
    legIK(L, at, knee.y < hipY - 0.1 ? knee.clone() : J(L.up).getWorldPosition(V3()).lerp(at, 0.5).addScaledVector(dir, 0.5), Math.min(st.pos.y + KNEE_FLOOR, knee.y));   // TPP (12 Dec): a kneeling leg (its knee well under its hip) keeps its own plane, and its knee is held up to where it was before the lean
    const ft = J(L.end); ft.quaternion.copy(ft.parent.getWorldQuaternion(new T.Quaternion()).invert().multiply(q)); ft.updateMatrixWorld(true);
  }
  st.peekA = a; st.peekShift = shift;
  st.peekErr = Math.abs(goal - across());
}

/* ---- the game's state into st: what the playground's move() did, with the game moving the player.
   s is the state of the frame (tpp/gamestate.js, or rig-state.js until that is there): see CONTRACT.md */
const GUN_OF = id => (id && GUNS[id] ? id : 'rifle');   // a gun the body has no model for is drawn as the rifle (the game retired its pistol: 2 draws the knife)
const gunOf = s => GUN_OF(s.gun === 'frag' ? (s.slotGun || G.weapon.current) : s.gun);   // a frag out: the gun stays in the left hand (the throw's low hold)   // a gun the body has no model for (the pistol until tpp/pistol3p.js) is drawn as the rifle
const lastPos = V3(), mv = V3();
let primed = false, airT = 0;
function resetBody() {   // a respawn, a new round, a jump across the map: start clean where the game put him
  for (const o of st.overlays) { o.done = true; o.target = 0; o.w = 0; }
  st.overlays = []; st.dead = false; st.busy = null; st.proneMode = false; st.vault = null; st.vaultO = null; st.postVault = null; st.dropOff = null; st.vaultY = 0; st.climbFade = 0;
  st.stance = 'stand'; st.crouchT = 0; st.reload = 0; st.sw = null; st.throwing = false; st.cooking = false; st.backDrop = null; st.landing = false; st.runJump = false;
  st.timers = []; st.animVel = [0, 0]; st.animSpeed = 0; st.proneVel = [0, 0]; st.crawlMix = 0; st.turnStepW = 0; st.restHipW = 0; st.chestAimW = undefined; st.fireUp = 0; st.knifeSwing = 0;   // (TPP, 14 Dec: what today's easings keep)
  grenadeMesh.visible = false;
  for (const k of ['L', 'R']) { LOCK[k].at = null; LOCK[k].w = 0; LOCK[k].step = null; }
  st.bodyYaw = st.prevBodyYaw = st.yaw; st.turnRate = 0; st.restW = 0;
  st.ct.on = false; st.ct.s = 0; st.ct.outW = 0; st.ct.moving = 0;
}
function drive(s, dt) {
  if (!primed) { primed = true; st.pos.copy(s.pos); lastPos.copy(s.pos); st.yaw = st.bodyYaw = s.yaw; st.gun = gunOf(s); }
  st.yaw = s.yaw; st.pitch = s.pitch;
  // came back to life, or moved by the game across the map (not by a vault): start clean there
  if (s.alive && st.dead) { st.pos.copy(s.pos); lastPos.copy(s.pos); st.yaw = s.yaw; resetBody(); st.gun = gunOf(s); }
  else if (!st.vault && !st.dead && s.pos.distanceTo(lastPos) > 2.5) { st.pos.copy(s.pos); lastPos.copy(s.pos); resetBody(); }
  // the events of this frame
  for (const e of s.events) {
    if (e.type === 'fire') fireFx();
    else if (e.type === 'knife') { if (st.gun !== 'knife') { st.sw = null; st.gun = 'knife'; } fireFx(); }   // the quick knife: out and swung at once, as the game does
    else if (e.type === 'uncook') { stop('throw', 0.2); st.throwing = false; st.cooking = false; grenadeMesh.visible = false; }
    else if (e.type === 'swap') swapTo(GUN_OF(e.to));
    else if (e.type === 'hit') hit();
    else if (e.type === 'die' && !st.dead) die(e.headshot && e.gun === 'sniper' ? 'sniperHead' : undefined);
    else if (e.type === 'jump' && !s.vault) st.tookOff = true;
  }
  if (!s.alive && !st.dead) die();
  // a gun the game has out that the body does not (a pick-up, a missed switch)
  if (!st.sw && !st.dead && s.gun && gunOf(s) !== st.gun) swapTo(gunOf(s));
  // the game's ammunition (the bolt locked back on an empty rifle; the shotgun's shells to load)
  { const id = GUN_OF(s.slotGun || G.weapon.current), n = Number.isFinite(s.ammo) ? s.ammo : G.weapon.ammo; if (st.ammo[id] != null && Number.isFinite(n)) st.ammo[id] = n; }
  // the reload: the game's own clock (the playground's reloadPose is timed by the game's numbers)
  const R0 = s.reload;
  if (R0 && !st.dead && GUNS[GUN_OF(R0.gun)] && !GUNS[GUN_OF(R0.gun)].knife) {
    const id = GUN_OF(R0.gun);
    if (!st.reload || st.reload.gun !== id) { st.sprint = false; st.reload = { gun: id, t: 0, empty: !!R0.empty, T: R0.T, n: Math.max(1, MAG[id] - (st.ammo[id] || 0)), in: 0, seated: false }; }
    st.reload.t = R0.t; st.reload.T = R0.T;
  } else if (st.reload) { restParts(GUNS[st.reload.gun]); st.reload = 0; }
  // grenades: drawn back while the pin is out (the game's cook), thrown when the game lets go
  const cooking = !!(s.nade && s.nade.phase === 'cook') && !st.dead;
  if (cooking && !st.throwing && !st.vault && st.busy !== 'down' && st.busy !== 'up') grenade();   // (TPP: a pin pulled while lying down or getting up: drawn back once he is down or up, with that stance's throw)
  st.cooking = cooking;
  // the vault
  const V = s.vault;
  if (V && !st.vault && !st.dead && V.seq !== st.vaultSeq) { st.vaultSeq = V.seq; vaultBegin(Object.assign({}, V, { from: V.from || lastPos.clone() })); }
  st.gameY = s.pos.y; st.gameX = s.pos.x; st.gameZ = s.pos.z;
  if (st.vault && V) vaultFollow(V.t);
  else if (st.vault) vaultEnd();
  // where he is: the game's place; his height eased up a step (the game lifts the feet a whole step in one frame)
  if (!st.dead) {
    st.pos.x = s.pos.x; st.pos.z = s.pos.z;
    if (st.vault) { /* vaultFollow set it */ }
    else if (st.postVault) {
      st.postVault.t += dt; st.pos.y = Math.min(s.pos.y, st.postVault.yFar);
      if ((s.grounded && st.postVault.t > 0.05) || st.postVault.t > 0.8) st.postVault = null;
    } else if (st.dropOff) {
      // TPP (14 Dec): after a vault he is under the game's player by what the game lifted it over the thing (the game ends
      // its vault with the player still up at the top's height, and drops it). That goes out as the square of the time,
      // over 0.4 s: slower than the game's fall at every moment, so he only ever goes down; and never under the far
      // side's floor as it was measured when the vault began, nor above the game's player. One rule for a long drop
      // (upstairs: he falls with the game), a level far side (he stays on its floor while the game's player comes down
      // to it) and a far side lower than was measured (he was held 9 frames at the wrong floor, in the air, and then
      // jumped 18 cm up to the game's player: measured at the yard wall; now he follows it down through that height)
      const D = st.dropOff; D.t += dt; const k = clamp(D.t / D.T, 0, 1);
      // (the floor that is really under the game's player now, if that is lower: at the yard wall the far side is a terrace
      // 43 cm down, the floor measured at the vault's end was the near one, and he hung there for 5 frames before he fell)
      // (down to it as a fall, 25 m/s2, not in one frame: past the terrace's edge the floor under him steps 15 cm)
      try { const h = G.physics.groundHeight(s.pos.x, s.pos.z, s.pos.y + 0.05); if (Number.isFinite(h) && h < D.floor) { D.fv = (D.fv || 0) + 25 * dt; D.floor = Math.max(h, D.floor - D.fv * dt); } else D.fv = 0; } catch { /* as measured */ }
      st.pos.y = Math.min(s.pos.y, Math.max(D.floor, s.pos.y - D.off * (1 - k * k)));
      if (st.postVault) { st.postVault.t += dt; if ((s.grounded && st.postVault.t > 0.05) || st.postVault.t > 0.8) st.postVault = null; }
      if ((s.grounded && D.t > 0.05) || (k >= 1 && s.pos.y <= D.floor + 0.02) || D.t > 1.2 || (k >= 1 && !st.postVault)) { st.dropOff = null; st.postVault = null; }
    } else {
      const d = s.pos.y - st.pos.y;
      st.pos.y = s.grounded && d > 0 && d < 0.45 ? approach(st.pos.y, s.pos.y, 22, dt) : s.pos.y;
    }
  }
  // how fast he really goes (against a wall the game's speed is not his travel), eased a little
  if (dt > 0) { mv.set((s.pos.x - lastPos.x) / dt, s.vel.y, (s.pos.z - lastPos.z) / dt); if (mv.lengthSq() > 400) mv.set(s.vel.x, s.vel.y, s.vel.z); }
  if (st.dead || st.vault) st.vel.set(0, 0, 0);
  else { st.vel.x = approach(st.vel.x, mv.x, 30, dt); st.vel.z = approach(st.vel.z, mv.z, 30, dt); st.vel.y = s.vel.y; }
  lastPos.copy(s.pos);
  // stance, sprint, aim (the game's)
  const busy = !!st.vault || !!st.postVault;
  if (st.proneMode) { /* lying down, getting down or up: goProne / proneTo set the stance */ }
  else if (!st.busy || st.busy === 'vault') st.stance = s.crouching && !busy ? 'crouch' : 'stand';
  st.sprint = !!s.sprinting && !busy && !st.dead;
  st.sprintT = approach(st.sprintT, st.sprint ? 1 : 0, 10, dt);
  st.ads = s.ads > 0.02 && !st.dead && !st.throwing; st.adsT = s.ads;
  st.leanX = s.lean ? s.lean.x : 0;
  // on the ground: the game's, except the few frames it lets the feet drop off a heap or a step (no jump clips for those)
  if (s.grounded || busy) airT = 0; else airT += dt;
  const was = st.grounded;
  st.grounded = busy ? true : s.grounded || !(st.tookOff || s.vel.y > 1 || airT > 0.12 || s.pos.y - onBox(s.pos.x, s.pos.z, s.pos.y) > 0.35);
  if (!st.dead) jumpClips(was);
  // the stance's height, eased (move())
  st.crouchT = approach(st.crouchT, st.stance === 'crouch' ? 1 : 0, 11, dt);
  // the body turns to the aim when moving, aiming or firing; standing still the upper body twists first (move())
  const moving = Math.hypot(st.vel.x, st.vel.z) > 0.25, diff = wrap(st.yaw - st.bodyYaw);
  // TPP (12 Dec): kneeling (crouched, standing still on the ground), the legs turn by the kneeling turn clips (crouchTurn)
  const kneel = st.stance === 'crouch' && !moving && st.grounded && !st.dead && !st.busy && !st.vault && !st.postVault && !st.proneMode && !st.overlays.some(o => o.full && !o.done);
  if (!kneel) crouchTurnOff();
  if (st.dead || st.busy) { /* the body stays */ }
  else if (kneel) crouchTurn(dt);
  else if (st.stance === 'prone') {   // crawling, the body follows the aim slowly; lying still, the prone turn clip turns it (animate)
    // TPP: and, as the turn clip does, only into room for the whole body (in a narrow lane the head and feet were pushed both ways)
    const ny = st.bodyYaw + (moving ? diff * (1 - Math.exp(-3 * dt)) : 0);
    if (ny !== st.bodyYaw && proneRoom(st.pos, ny) <= Math.max(0.02, proneRoom(st.pos, st.bodyYaw))) st.bodyYaw = ny;
  }
  else if (moving || st.ads || st.cooldown > 0) st.bodyYaw += diff * (1 - Math.exp(-10 * dt));
  else if (Math.abs(diff) > TURN_DEAD) { const excess = Math.abs(diff) - TURN_DEAD; st.bodyYaw += Math.sign(diff) * excess * (1 - Math.exp(-12 * dt)); }
  const yaw0 = st.prevBodyYaw ?? st.bodyYaw;
  st.turnRate = approach(st.turnRate || 0, dt > 0 ? wrap(st.bodyYaw - yaw0) / dt : 0, 8, dt); st.prevBodyYaw = st.bodyYaw;
}
// the jump clips, as move() started them (alpine.html 2098-2130), from the game's take-off and landing
function jumpClips(was) {
  const sp2 = Math.hypot(st.vel.x, st.vel.z), landW = sp2 < 1 ? 1 : clamp(1.2 - sp2 / 4, 0.3, 0.9);
  if (!st.grounded && (was || st.tookOff)) {
    st.landing = false; st.tookOff = false;
    const fwdSp = st.vel.x * -Math.sin(st.bodyYaw) + st.vel.z * -Math.cos(st.bodyYaw);
    const runJ = st.vel.y > 0 && sp2 > 2.2 && fwdSp > 0.5 * sp2 ? 'rifle_jump_forward' : null;
    if (runJ) {
      const R = JM.run[runJ], gU = GAME.gravity, air = st.vel.y / gU + st.vel.y / (gU * Math.sqrt(GAME.fallMul));
      play(runJ, { full: true, from: R.off, end: R.touch + 0.25, speed: (R.touch - R.off) / Math.max(0.2, air), fadeIn: 0.08, fadeOut: 0.2, tag: 'runjump' });
      st.runJump = true;
    } else {
      st.runJump = false;
      const airW = sp2 > 2 ? 0.6 : 1;
      // (TPP, 14 Dec: from a crouch the jump's pose comes in over 0.16 s, not 0.05: from the kneel the hips are 45 cm under
      // the jump's, and in three frames that was 18 cm in one of them)
      if (st.vel.y > 0) play('rifle_jump_up', { full: true, from: JM.off, fadeIn: lerp(0.05, 0.16, clamp(st.crouchT, 0, 1)), fadeOut: 0.15, tag: 'jump' }).target = airW;
      play('rifle_jump_loop', { full: true, fadeIn: st.vel.y > 0 ? 0.25 : 0.12, tag: 'air', hold: true }).target = airW;
    }
  } else st.tookOff = false;
  if (!st.grounded && !st.landing && st.vel.y < 0 && !(st.runJump && has('runjump'))) {
    const below = onBox(st.pos.x, st.pos.z, st.pos.y), h = st.pos.y - below, vy = -st.vel.y;
    const gF = GAME.gravity * GAME.fallMul, tHit = (-vy + Math.sqrt(vy * vy + 2 * gF * Math.max(0, h))) / gF;
    if (tHit <= JM.touch) { st.landing = true; stop('air', Math.max(0.05, tHit)); play('rifle_jump_down', { full: true, from: JM.touch - tHit, fadeIn: Math.max(0.05, tHit * 0.8), fadeOut: 0.25, end: JM.touch + 0.3, tag: 'land' }).target = landW; }
  }
  if (st.grounded && !was) {
    stop('air', 0.08); stop('jump', 0.08);
    for (const o of st.overlays) if (o.tag === 'runjump' && !o.done && o.t < o.end - 0.33) { o.done = true; o.target = 0; o.fadeOut = 0.15; }
    if (!st.landing && !(st.runJump && has('runjump'))) play('rifle_jump_down', { full: true, from: JM.touch, fadeIn: 0.04, fadeOut: 0.25, end: JM.touch + 0.3, tag: 'land' }).target = landW;
    st.runJump = false;
    for (const o of st.overlays) if (o.tag === 'land' && !o.done) o.target = landW;
    st.landing = false;
  }
}

/* ---- the playground's frame(), without its movement (alpine.html 2210-2228) */
function tick(dt) {
  if (st.timers && st.timers.length) { const due = []; st.timers = st.timers.filter(x => (x.t -= dt) > 0 || (due.push(x), false)); for (const x of due) x.fn(); }
  st.cooldown = Math.max(0, st.cooldown - dt);
  switchTick(dt);
  if (st.act) { st.act.t += dt; if (st.act.t > 0.6) st.act = null; }
  animate(dt);
  // for the checks (tpp/checks, kit3.js): the pose as the clips alone give it, before anything is solved on top
  if (window.__TPP_CLIPPOSE) { body.position.copy(st.pos); body.rotation.y = st.bodyYaw; body.updateMatrixWorld(true); window.__TPP_CLIPPOSE(S, st); }
  const keepQ = S.bones.map(b => b.quaternion.clone());
  solve(dt);
  st.eyeLast = eyeWorld().y - st.pos.y;
  const bad = S.bones.find(b => !Number.isFinite(b.quaternion.x + b.quaternion.y + b.quaternion.z + b.quaternion.w));
  if (bad) { console.warn('[tpp] bad bone after solve: ' + bad.name); S.bones.forEach((b, i) => b.quaternion.copy(keepQ[i])); body.updateMatrixWorld(true); }
  st.flashT = (st.flashT || 0) - dt; if (st.flashT <= 0) flash.visible = false;
}

// everything drawn for the soldier, shown or hidden together (hidden in first person, and off the match)
const drawn = [body, gunRoot, grenadeMesh, flash, shellMesh];
let shown = true;
function setVisible(v) {
  if (v === shown) return; shown = v;
  body.visible = v; gunRoot.visible = v;
  if (!v) { grenadeMesh.visible = false; flash.visible = false; shellMesh.visible = false; }
}

return { LOOK, CHEST, READY_OUT, REST, BACK, ELBOW, palm, PEEK, CT, KH, GRIP_FINGERS, HOLD, LEGUP, HAND_TOP,   // (for the playground's checks, test-broken.js)
  st, S, lib, body, gunRoot, drawn, GUNS, STYLE, MAG, J, eyeWorld, play, stop, has, drive, tick, setAim, setVisible, resetBody, goProne, proneTo, proneRoom, proneGround, PRONE_BODY, PRONE_STEP, GAME, DOWN, UP, VM, VAULTS, LOCK, T, get shown() { return shown; } };

}
