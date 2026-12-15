// The third-person camera: over the right shoulder, moved for the drawing only (rig.js puts the game's camera back after the
// frame, so the game's aim, shots and sound stay at its eye). The screen's centre is made honest: the camera looks at the point
// the game's eye ray hits, so the game's crosshair sits on what the shot will hit. Aiming down the sights it goes to the game's
// own first-person view (its gun, scope and zoom).
export function makeCam(T, G, B) {
  const C = G.camera, P = G.player;
  const CAM = { dist: 2.6, side: 0.55, up: 0.12, proneUp: 0.3, radius: 0.22, minAim: 0.5, deadDist: 3.0, fpAt: 0.6, hideNear: 0.45 };
  const save = { p: new T.Vector3(), q: new T.Quaternion(), fov: 74 };
  const V3 = () => new T.Vector3(), aimPt = V3(), pivot = V3(), want = V3(), head = V3(), dir = V3(), tp = V3(), tq = new T.Quaternion(), m = new T.Matrix4();
  const up = new T.Vector3(0, 1, 0);
  let aimD = 30, near = false, pivotY = null, orbit = null;
  const approach = (v, to, rate, dt) => to + (v - to) * Math.exp(-rate * dt);
  const ray = (o, d, max) => { try { return G.physics.raycast(o, d, max); } catch { return null; } };

  // where the game's eye ray hits (the shot's point), smoothed so the view does not flick across an edge: closer at once
  // nearly, farther a little slower (in distance's logarithm)
  function aim(dt) {
    const h = ray(P.eye, P.forward, 300), d = Math.max(0.3, h ? h.dist : 300);
    aimD = Math.exp(approach(Math.log(aimD), Math.log(d), d < aimD ? 40 : 22, dt));
    B.setAim(P.eye, P.forward, d);
    return d;
  }
  // put the camera where the third-person view is; returns { fp } (first person this frame)
  function place(s, dt) {
    save.p.copy(C.position); save.q.copy(C.quaternion); save.fov = C.fov;
    const st = B.st, ads = s.ads || 0, e = st.dead ? 0 : ads * ads * (3 - 2 * ads);
    const yaw = P.yaw, pitch = P.pitch;
    const f = V3().set(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)), r = V3().set(Math.cos(yaw), 0, -Math.sin(yaw));
    if (st.dead) {
      // down: looking at the body from behind and above, where it lies
      B.J('Hips').getWorldPosition(pivot); pivot.y += 0.7;
      const fl = V3().set(-Math.sin(yaw), 0, -Math.cos(yaw));
      want.copy(pivot).addScaledVector(fl, -CAM.deadDist).add(V3().set(0, 1.2, 0));
      head.copy(pivot);
    } else {
      // the pivot: the game's eye (its peek included) over the body's eased height, a little higher
      // lying down (rig-prone.js) the camera rides higher than the 0.42 m eye: at 0.54 m it saw grass blades and little else.
      // The crosshair stays honest: the camera still looks where the eye's ray hits
      const pw = Math.min(1, Math.max(0, st.proneW || 0)), y = st.pos.y + (P.eye.y - P.pos.y) + CAM.up + CAM.proneUp * pw * pw * (3 - 2 * pw);
      pivotY = pivotY == null || Math.abs(pivotY - y) > 0.6 ? y : approach(pivotY, y, 25, dt);
      pivot.set(P.eye.x, pivotY, P.eye.z);
      want.copy(pivot).addScaledVector(r, CAM.side).addScaledVector(f, -CAM.dist);
      head.set(st.pos.x, pivotY, st.pos.z);
    }
    // never through a wall, a roof or the ground: in toward the head as far as the nearest thing allows
    dir.subVectors(want, head); const len = dir.length(); dir.normalize();
    const h = ray(head, dir, len + CAM.radius);
    const k = h ? Math.max(0.05, (h.dist - CAM.radius) / len) : 1;
    tp.copy(head).addScaledVector(dir, len * Math.min(1, k));
    // for the checks (window.__TPP.cam.orbit = { a, d, up }): round the body, a radians from behind (PI/2 his right side, PI the front)
    if (orbit && !st.dead) {
      const by = st.bodyYaw, c = B.J('Spine2').getWorldPosition(V3()), a = by + Math.PI + orbit.a;
      tp.set(c.x - Math.sin(a) * orbit.d, c.y + (orbit.up || 0.2), c.z - Math.cos(a) * orbit.d);
      m.lookAt(tp, c, up); tq.setFromRotationMatrix(m);
      C.position.copy(tp); C.quaternion.copy(tq); C.updateMatrixWorld(true);
      return { fp: false, near: false };
    }
    // looking at where the shot goes (down: at the body)
    if (st.dead) aimPt.copy(pivot).add(up.clone().multiplyScalar(0.7));   // he lies in the lower part of the screen, under the game's card in the middle
    // (no nearer than 0.5 m: it was 2 m until 11 Dec, and anything the eye's ray hit nearer than that put the crosshair off the
    // shot, 23 px with a wall 0.8 m ahead standing, 10 px crouched looking 50 degrees down, 15 px lying at 1.2 m)
    else aimPt.copy(P.eye).addScaledVector(P.forward, Math.max(CAM.minAim, aimD));
    m.lookAt(tp, aimPt, up); tq.setFromRotationMatrix(m);
    // aiming down the sights: into the game's own eye and view
    C.position.copy(tp).lerp(save.p, e);
    C.quaternion.copy(tq).slerp(save.q, e);
    C.updateMatrixWorld(true);
    near = C.position.distanceTo(st.dead ? pivot : P.eye) < (near ? CAM.hideNear + 0.15 : CAM.hideNear);   // (a little more room to come back out: no flicker at the edge)
    // no room behind him (his back to a wall): the game's own first-person view, its gun and arms, rather than the inside of his head
    if (near && !st.dead) { C.position.copy(save.p); C.quaternion.copy(save.q); C.updateMatrixWorld(true); return { fp: true, near }; }
    return { fp: e >= CAM.fpAt, near };
  }
  function restore() { C.position.copy(save.p); C.quaternion.copy(save.q); C.fov = save.fov; C.updateMatrixWorld(true); }
  return { aim, place, restore, CAM, get aimD() { return aimD; }, get orbit() { return orbit; }, set orbit(v) { orbit = v; } };
}
