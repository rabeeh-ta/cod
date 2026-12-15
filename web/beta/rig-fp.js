// The new character's arms in first person (14 Dec 2026: "this is still an issue.. i think its from old character").
// In first person the game draws its own arms, hung on the camera, in the gun's own pass: with the knife, the old soldier's
// arm (a low-poly arm with block fingers); with a gun, two bare-handed arms it solves onto the gun. Neither is the green
// swat's. Those arms are not drawn any more; his own sleeves, gloves and hands are drawn in their place, moved by the
// game's own arms:
//   - the knife and the guns stay the game's, where the game puts them (sway, swing, recoil, reload are all the game's);
//   - with the knife, our hand holds it as the third-person body's hand does (rig-body.js KH: the fist from Mixamo's knife
//     stab, the handle along the fist's own line), turned round the handle to where the wrist is straightest and set just
//     under the guard, where the game's own hand holds it;
//   - with a gun, each hand is where the game's hand is, turned as it is (its knuckles' line and its thumb's side, read off
//     the game's own finger bones), its fingers in the third-person body's grip;
//   - the forearm and the upper arm run along the game's own (the elbow and shoulder on the same lines).
// The game draws its first-person knife one and a half times life size in a life-size hand; so does this (ARM_SCALE).
// Nothing of the game is changed: its arms are skipped for the drawing only (their layers, put back after the frame).
import { twoBoneIK, rotateWorld } from '/beta/anim.js';

export function makeFpArm(T, G, B) {
  const S = B.S, KH = B.KH, V = () => new T.Vector3();
  const OFF = new T.Vector3(0, -0.1, 0.043);   // the playground's knife model is the game's own moved by this (measured on the two geometries: same 2356 points)
  const src = []; S.model.traverse(m => { if (m.isSkinnedMesh && m.geometry.attributes.skinIndex) src.push(m); });   // (every part of him: the ones with nothing of an arm drop out below)
  if (!src.length || !KH) throw new Error('no arm meshes');
  const sk0 = src[0].skeleton, bindW = {}; sk0.bones.forEach((b, i) => { bindW[b.name] = sk0.boneInverses[i].clone().invert(); });
  // one arm: every bone of the soldier's skeleton at its bind place; that side's chain (arm, forearm, hand, fingers) moves
  function makeArm(Side) {
    const ARM = new RegExp('^' + Side + '(Arm|ForeArm|Hand)'), N = n => Side + n;
    const root = new T.Group(), bones = {}; root.name = 'tpp-fp-arm-' + Side; root.visible = false;
    for (const b of sk0.bones) { const nb = new T.Bone(); nb.name = b.name; bones[b.name] = nb; }
    for (const b of sk0.bones) {
      const nb = bones[b.name], par = ARM.test(b.name) && b.parent && ARM.test(b.parent.name) ? b.parent.name : null;
      (par ? bindW[par].clone().invert().multiply(bindW[b.name]) : bindW[b.name]).decompose(nb.position, nb.quaternion, nb.scale);
      (par ? bones[par] : root).add(nb);
    }
    const rest = {}; for (const n in bones) rest[n] = bones[n].quaternion.clone();
    const meshes = [];
    for (const m of src) {
      const g = m.geometry, si = g.attributes.skinIndex, sw = g.attributes.skinWeight, n = g.attributes.position.count, ok = new Uint8Array(n), names = m.skeleton.bones.map(b => b.name);
      for (let i = 0; i < n; i++) { let w = 0; for (let k = 0; k < 4; k++) if (ARM.test(names[si.getComponent(i, k)] || '')) w += sw.getComponent(i, k); ok[i] = w > 0.55 ? 1 : 0; }
      const idx = g.index ? g.index.array : null, nt = (idx ? idx.length : n) / 3, tri = [];
      for (let t = 0; t < nt; t++) { const a = idx ? idx[t * 3] : t * 3, b = idx ? idx[t * 3 + 1] : t * 3 + 1, c = idx ? idx[t * 3 + 2] : t * 3 + 2; if (ok[a] && ok[b] && ok[c]) tri.push(a, b, c); }
      if (!tri.length) continue;
      const ng = g.clone(); ng.setIndex(tri); ng.clearGroups();
      const mat = Array.isArray(m.material) ? m.material[0].clone() : m.material.clone();
      const nm = new T.SkinnedMesh(ng, mat); nm.name = 'tpp-fp-' + Side + '-' + m.name; nm.frustumCulled = false; nm.castShadow = false; nm.receiveShadow = false; nm.layers.set(1);
      root.add(nm); nm.bind(new T.Skeleton(m.skeleton.bones.map(b => bones[b.name] || bones[sk0.bones[0].name]), m.skeleton.boneInverses.map(x => x.clone())), m.bindMatrix.clone());
      meshes.push(nm);
    }
    const P = n => new T.Vector3().setFromMatrixPosition(bindW[n]);
    // the hand's own frame, for a gun: toward the knuckles, toward the thumb's side, and square to both
    const fL = bones[N('HandIndex1')].position.clone().normalize(), aL = bones[N('HandThumb1')].position.clone(); aL.addScaledVector(fL, -aL.dot(fL)).normalize();
    const frameT = new T.Matrix4().makeBasis(fL, aL, fL.clone().cross(aL)).transpose();
    const grip = (B.GRIP_FINGERS || []).filter(([b]) => b.name.startsWith(Side)).map(([b, q]) => [bones[b.name], q.clone()]).filter(x => x[0]);
    const open = Object.keys(bones).filter(n => n.startsWith(Side + 'Hand') && n !== Side + 'Hand').map(n => [bones[n], rest[n].clone()]);   // the hand open, as in the bind pose
    return { Side, root, bones, rest, meshes, open, LU: P(N('Arm')).distanceTo(P(N('ForeArm'))), LF: P(N('ForeArm')).distanceTo(P(N('Hand'))), frameT, grip, up: bones[N('Arm')], fo: bones[N('ForeArm')], ha: bones[N('Hand')] };
  }
  const arms = { Right: makeArm('Right'), Left: makeArm('Left') };
  // puts an arm: its hand at handPos turned hq (world), the forearm and upper arm along the given lines, at scale sA, under par
  function place(a, par, handPos, hq, foreDir, upDir, sA, fingers) {
    if (a.root.parent !== par) par.add(a.root);
    const elbow = handPos.clone().addScaledVector(foreDir, a.LF * sA), shoulder = elbow.clone().addScaledVector(upDir, a.LU * sA);
    a.up.quaternion.copy(a.rest[a.up.name]); a.fo.quaternion.copy(a.rest[a.fo.name]); a.ha.quaternion.copy(a.rest[a.ha.name]);
    par.updateWorldMatrix(true, false);
    const ps = par.getWorldScale(V()).x || 1;
    a.root.quaternion.copy(par.getWorldQuaternion(new T.Quaternion())).invert(); a.root.scale.setScalar(sA / ps); a.root.position.set(0, 0, 0); a.root.updateMatrixWorld(true);
    const at = par.worldToLocal(a.up.getWorldPosition(V()));   // (read before the root is moved)
    a.root.position.copy(par.worldToLocal(shoulder.clone())).sub(at); a.root.updateMatrixWorld(true);
    twoBoneIK(T, a.up, a.fo, a.ha, handPos, elbow, 1);
    a.dbg = { hand: handPos.clone(), elbow, shoulder, sA };   // (for the checks)
    // (15 Dec, his: "when I turn left or right the wrist is rotated, like a balloon". The hand follows the knife or the gun as it
    // sways; the forearm kept the roll the arm's solve left it, so the whole turn of the hand about the forearm went into
    // the wrist, and the sleeve and glove twisted round it. A forearm turns with the hand: the hand's roll about the
    // forearm's line, measured against the forearm's own, is shared: half taken by the forearm (its roll shows at the elbow), half left at the wrist; all of it at the wrist ballooned the wrist, all of it in the forearm the elbow; and the wrist
    // is left only its bend)
    if (!window.__noFpTwist) {
      const ax = handPos.clone().sub(a.fo.getWorldPosition(V())).normalize(), qf = a.fo.getWorldQuaternion(new T.Quaternion());
      const free = qf.clone().multiply(a.rest[a.ha.name]), d = hq.clone().multiply(free.clone().invert());   // the hand's turn from where the forearm alone would put it
      const pr = ax.dot(new T.Vector3(d.x, d.y, d.z)), tw = new T.Quaternion(ax.x * pr, ax.y * pr, ax.z * pr, d.w).normalize();   // its part about the forearm's line
      let ang = 2 * Math.acos(Math.min(1, Math.abs(tw.w))); if (tw.w < 0) { tw.x = -tw.x; tw.y = -tw.y; tw.z = -tw.z; tw.w = -tw.w; }
      if (ang > 1e-3) { a.tw = ang; const k = window.__TPP_FP_TWK != null ? window.__TPP_FP_TWK : 0.5; rotateWorld(T, a.fo, new T.Quaternion().slerp(tw, k)); a.fo.updateMatrixWorld(true); } else a.tw = 0;
    }
    a.ha.quaternion.copy(a.ha.parent.getWorldQuaternion(new T.Quaternion()).invert().multiply(hq));
    { // (for the checks: what twist is left in the wrist, degrees)
      const ax = handPos.clone().sub(a.fo.getWorldPosition(V())).normalize(), free = a.fo.getWorldQuaternion(new T.Quaternion()).multiply(a.rest[a.ha.name]), d = hq.clone().multiply(free.invert());
      const pr = ax.dot(new T.Vector3(d.x, d.y, d.z)), w = Math.abs(new T.Quaternion(ax.x * pr, ax.y * pr, ax.z * pr, d.w).normalize().w); a.twLeft = 2 * Math.acos(Math.min(1, w)) * 57.3; }
    for (const [b, q] of fingers) b.quaternion.copy(q);
    a.root.visible = true; a.root.updateMatrixWorld(true);
  }
  // ---- the knife
  const fist = KH.q.map(([b, q]) => [arms.Right.bones[b.name], q.clone()]).filter(x => x[0]);
  const e3 = KH.bL.clone().negate().normalize(), e2 = KH.uL.clone().addScaledVector(e3, -KH.uL.dot(e3)).normalize(), e1 = e2.clone().cross(e3);
  // The fist is on the handle as the third-person hand has it (the handle along the fist's own line), but which way round
  // the handle the hand is turned is free: the third-person hand's way put the palm toward the eye. It is turned about the
  // blade's line to where the wrist is straightest for a forearm that comes from where the game's own does (A.phi, found
  // once on the first frame the knife is out, then kept: the knife is rigid in the game's hand)
  const handBasisT = new T.Matrix4().makeBasis(e1, e2, e3).transpose();
  // where along the handle the fist is: the game's own hand holds its knife just under the guard (its wrist 2.3 cm down the
  // handle from the knife's origin, measured in the knife's own frame); with the third-person grip point our wrist was at
  // the handle's far end, 12.8 cm down, the fist on the pommel
  const GRIP_FP = new T.Vector3(0, 0, -0.093);
  // the arm is life size, as the game's own first-person arm is; it is the game's knife that is drawn one and a half times
  // its size (measured: the old arm's forearm 28 cm, the knife 37 cm long)
  const ARM_SCALE = window.__TPP_FP_SCALE || 1;
  let old = null, knife = null, gUp = null, gFo = null, gHa = null; const masked = [];
  const find = () => { old = knife = null; G.camera.traverse(o => { if (!old && o.isSkinnedMesh && !/^tpp-/.test(o.name) && o.skeleton.bones.some(b => /Bip01 R Hand/.test(b.name))) old = o; });   // (the first: the vault's arms are the same body, made later)
    if (!old) return false; const bn = n => old.skeleton.bones.find(b => b.name.includes(n)); gUp = bn('Bip01 R UpperArm'); gFo = bn('Bip01 R Forearm'); gHa = bn('Bip01 R Hand');
    if (gHa) for (const c of gHa.children) if (c.isMesh && !c.isSkinnedMesh) knife = c; return !!(gUp && gFo && gHa && knife); };
  const shown = o => { for (let p = o; p; p = p.parent) if (p.visible === false) return false; return true; };
  const skip = m => { masked.push([m, m.layers.mask]); m.layers.mask = 0; };
  const A = { arms, on: false, off: false, phi: window.__TPP_FP_PHI != null ? window.__TPP_FP_PHI * Math.PI / 180 : null, phiFit: 0, get old() { return old; }, get root() { return arms.Right.root; }, get meshes() { return [...arms.Right.meshes, ...arms.Left.meshes]; },
    // before the game's frame is drawn: true while our arms stand in
    before() {
      arms.Right.root.visible = arms.Left.root.visible = false; A.on = false;
      if (A.off) return false;
      if (!old || !old.parent || !knife || !knife.parent) find();
      let did = false;
      // the knife: the old arm's hand holds it
      if (old && knife && shown(old) && shown(knife) && knife.layers.mask !== 0 && old.layers.mask !== 0) {
        G.camera.updateMatrixWorld(true);
        // the knife as the playground's knife group would be, and from it the hand that holds it
        const Gp = knife.matrixWorld.clone().multiply(new T.Matrix4().makeTranslation(-OFF.x, -OFF.y, -OFF.z)), gp = V(), gq = new T.Quaternion(), gs = V(); Gp.decompose(gp, gq, gs);
        const hq0 = new T.Quaternion().setFromRotationMatrix(new T.Matrix4().makeRotationFromQuaternion(gq).multiply(handBasisT));
        const bladeW = KH.bL.clone().normalize().applyQuaternion(hq0), gh = gHa.getWorldPosition(V()), ge = gFo.getWorldPosition(V()), gFore = ge.clone().sub(gh).normalize();
        if (A.phi == null) { let best = -9; for (let d = 0; d < 360; d += 5) { const q = new T.Quaternion().setFromAxisAngle(bladeW, d * Math.PI / 180).multiply(hq0), sc = V().set(0, -1, 0).applyQuaternion(q).dot(gFore); if (sc > best) { best = sc; A.phi = d * Math.PI / 180; } } A.phiFit = best; }
        const hq = new T.Quaternion().setFromAxisAngle(bladeW, A.phi).multiply(hq0), a = arms.Right;
        const hs = ARM_SCALE * a.ha.scale.x * a.fo.scale.x * a.up.scale.x;
        const handPos = B.GUNS.knife.grip.clone().add(GRIP_FP).applyMatrix4(Gp).sub(KH.aL.clone().multiplyScalar(hs).applyQuaternion(hq));
        place(a, old.parent, handPos, hq, gFore, gUp.getWorldPosition(V()).sub(ge).normalize(), ARM_SCALE, fist);
        skip(old); did = true;   // (the knife is drawn: it is not part of that mesh)
      }
      // the vault's hands (web/vault.js): one or two more of the game's first-person bodies on the camera, the left one a right
      // arm in a mirror, each put with its hand on the ledge. Our arm goes where each is (hand, elbow, shoulder, its palm by
      // its thumb and fingers), the hand open and flat as theirs is, and theirs is skipped. (15 Dec, his: "in fpp, vaulting
      // has the same old character hands")
      const GA = G.weapon && G.weapon.arms, gunMeshes = GA ? [GA.right && GA.right.mesh, GA.left && GA.left.mesh] : [], taken = {};
      G.camera.traverse(o => {
        if (!o.isSkinnedMesh || /^tpp-/.test(o.name) || o === old || gunMeshes.includes(o) || !shown(o) || o.layers.mask === 0) return;
        const bn = n => o.skeleton.bones.find(b => b.name.startsWith('Bip01 R ' + n + '_')), h = bn('Hand'), fo = bn('Forearm'), up = bn('UpperArm'), fi = bn('Finger1'), th0 = bn('Finger0');
        if (!h || !fo || !up || !fi || !th0) return;
        let top = o; while (top.parent && top.parent !== G.camera) top = top.parent;
        const Side = top.scale.x < 0 ? 'Left' : 'Right'; if (taken[Side]) return; taken[Side] = top;
        if (!did) G.camera.updateMatrixWorld(true);
        const gh = h.getWorldPosition(V()), ge = fo.getWorldPosition(V()), gu = up.getWorldPosition(V()), f = fi.getWorldPosition(V()).sub(gh).normalize(), th = th0.getWorldPosition(V()).sub(gh); th.addScaledVector(f, -th.dot(f)).normalize();
        const a = arms[Side], hq = new T.Quaternion().setFromRotationMatrix(new T.Matrix4().makeBasis(f, th, f.clone().cross(th)).multiply(a.frameT));
        const sA = Math.min(1.3, Math.max(0.85, ge.distanceTo(gh) / a.LF));
        place(a, top.parent || G.camera, gh, hq, ge.clone().sub(gh).normalize(), gu.clone().sub(ge).normalize(), sA, a.open);
        top.traverse(m => { if (m.isMesh) skip(m); }); did = true;
      });
      // a gun: the game's two arms, each solved onto the gun by the game (a side the vault's hand has is the vault's: its gun arm is not drawn)
      if (GA) for (const [k, Side] of [['right', 'Right'], ['left', 'Left']]) if (taken[Side] && GA[k] && GA[k].mesh && shown(GA[k].mesh)) skip(GA[k].mesh);
      if (GA && !did) for (const [k, Side] of [['right', 'Right'], ['left', 'Left']]) {   // (not with the knife out: the game's gun arms are put away then, but not hidden)
        const ga = GA[k]; if (!ga || !ga.mesh || !ga.bone || !ga.bone.hand || !ga.bone.index1 || !shown(ga.mesh) || ga.mesh.layers.mask === 0) continue;
        if (!did) G.camera.updateMatrixWorld(true);
        const b = ga.bone, gh = b.hand.getWorldPosition(V()), ge = b.forearm.getWorldPosition(V()), gu = b.upperArm.getWorldPosition(V()), gi = b.index1.getWorldPosition(V()), gm = (b.middle1 || b.index1).getWorldPosition(V()), gt = b.thumb1.getWorldPosition(V());
        const f = gi.clone().add(gm).multiplyScalar(0.5).sub(gh).normalize(), th = gt.clone().sub(gh); th.addScaledVector(f, -th.dot(f)).normalize();
        const a = arms[Side], hq = new T.Quaternion().setFromRotationMatrix(new T.Matrix4().makeBasis(f, th, f.clone().cross(th)).multiply(a.frameT));
        // our forearm as long as the game's own (so the elbow is on the game's elbow), between 0.85 and 1.3 of life size
        const sA = Math.min(1.3, Math.max(0.85, ge.distanceTo(gh) / a.LF));
        place(a, ga.mesh.parent || G.camera, gh, hq, ge.clone().sub(gh).normalize(), gu.clone().sub(ge).normalize(), sA, a.grip);
        skip(ga.mesh); did = true;
      }
      A.on = did; return did;
    },
    after() { for (const [m, mask] of masked) m.layers.mask = mask; masked.length = 0; },
  };
  return A;
}
