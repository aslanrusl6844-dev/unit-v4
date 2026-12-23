// Газовая плита с духовкой и стиральная машина: заготовки.
import { T, V, V3, mesh, box, cyl, lathe, std, phys, mm, rnd, reseed, shell, display, rod, smooth, FONT, M } from './kit.js';

const flameMat = () => new T.ShaderMaterial({ transparent: true, depthWrite: false, blending: T.AdditiveBlending, side: T.DoubleSide, uniforms: { t: { value: 0 }, a: { value: 0 } },
  vertexShader: 'varying vec2 u;uniform float t;attribute float s;varying float q;void main(){u=uv;q=s;vec3 p=position;float w=sin(t*13.+s*37.)*.5+sin(t*23.+s*11.)*.5;p.y*=1.+w*.16;p.x+=w*.0012*uv.y;gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(p,1.);}',
  fragmentShader: 'varying vec2 u;uniform float a;void main(){float y=u.y,c=1.-abs(u.x-.5)*2.;float b=smoothstep(0.,.5,c)*(1.-smoothstep(.35,1.,y));vec3 col=mix(vec3(.25,.55,1.),vec3(.12,.2,.95),y);col+=vec3(.5,.75,1.)*(1.-smoothstep(0.,.4,y))*c;gl_FragColor=vec4(col*b*a*1.5,b*a);}' });
function flameRing(r, n, h) {
  const g = new T.ConeGeometry(r * .13, h, 7, 4, true); g.translate(0, h / 2, 0); const m = flameMat(), q = new T.InstancedMesh(g, m, n), o = new T.Object3D(), s = new Float32Array(n);
  for (let i = 0; i < n; i++) { const a = i / n * Math.PI * 2; o.position.set(Math.cos(a) * r, 0, Math.sin(a) * r); o.rotation.set(Math.sin(a) * .5, 0, -Math.cos(a) * .5); o.updateMatrix(); q.setMatrixAt(i, o.matrix); s[i] = rnd(); }
  g.setAttribute('s', new T.InstancedBufferAttribute(s, 1)); q.frustumCulled = false; q.renderOrder = 5; return q;
}

export function stove(c) {
  reseed(5);
  const W = c.w, H = c.h, D = c.d, G = new T.Group(), skin = shell(c.color, c.metal), top = H, pan = .10, foot = .03, bt = .10, zf = D / 2 - .03;
  const knobs = [], fl = [], enamel = std('#2a2c30', .4, { metalness: .2 });
  // корпус
  for (const x of [-1, 1]) box(G, .02, H - foot, D - .05, skin, x * (W / 2 - .01), foot + (H - foot) / 2, -.02, .004);
  box(G, W - .02, H - foot, .02, M.dark, 0, foot + (H - foot) / 2, -D / 2 + .015); box(G, W - .02, .02, D - .06, M.dark, 0, foot + .01, -.02);
  for (const x of [-1, 1]) for (const z of [-1, 1]) cyl(G, .015, .018, foot, M.dark, x * (W / 2 - .05), foot / 2, z * (D / 2 - .09));
  box(G, W, .028, D - .02, c.metal ? skin : std('#c9cdd0', .3, { metalness: .9 }), 0, top - .014, -.01, .01, 3);
  box(G, W - .05, .006, D - .08, c.dark ? std('#222428', .3, { metalness: .5 }) : std('#b9bdc1', .28, { metalness: .95 }), 0, top + .001, -.012, .003);
  // горелки, решётки, ручки
  const bz = [-.125, .125], bxx = W * .235, rs = [.034, .046, .046, .028];
  [[-1, 0], [1, 0], [-1, 1], [1, 1]].forEach(([sx, zi], i) => {
    const x = sx * bxx, z = bz[zi] - .012, r = rs[i]; cyl(G, r * 1.55, r * 1.7, .006, enamel, x, top + .007, z, 40); cyl(G, r * 1.05, r * 1.12, .014, std('#a9adb1', .35, { metalness: .9 }), x, top + .016, z, 40); cyl(G, r * .92, r * .98, .008, M.iron, x, top + .026, z, 40);
    const f = flameRing(r * 1.12, Math.round(r * 620), .024); f.position.set(x, top + .019, z); f.visible = false; G.add(f);
    const L = new T.PointLight('#5a8cff', 0, .5, 1.6); L.position.set(x, top + .06, z); G.add(L); fl.push({ f, L });
    for (let a = 0; a < 4; a++) { const an = a * Math.PI / 2 + Math.PI / 4; const q = box(G, .085, .008, .008, M.iron, x + Math.cos(an) * .075, top + .046, z + Math.sin(an) * .075, .003); q.rotation.y = -an; const l = box(G, .008, .042, .008, M.iron, x + Math.cos(an) * .113, top + .024, z + Math.sin(an) * .113, .003); l.rotation.y = -an; }
    const ring = mesh(new T.TorusGeometry(.115, .0042, 8, 48).rotateX(Math.PI / 2), M.iron, x, top + .046, z); G.add(ring);
  });
  const py = top - .03 - pan / 2, P = box(G, W - .002, pan, .03, skin, 0, py, zf - .002, .006, 3); P.castShadow = false;
  const knob = (id, x) => { const k = new T.Group(); k.position.set(x, py, zf + .014); cyl(k, .021, .023, .006, M.chrome, 0, 0, 0, 36).rotation.x = Math.PI / 2; const b = cyl(k, .0165, .019, .026, c.metal ? M.dark : M.chrome, 0, 0, .014, 36); b.rotation.x = Math.PI / 2; box(k, .003, .014, .003, std('#e23b2e', .5), 0, .009, .0275, .001); k.userData.act = id; G.add(k); knobs.push(k); };
  const kx = [-.4, -.27, .27, .4].map((v) => v * W * .98 / .9 * .95); ['g0', 'g2', 'g3', 'g1'].forEach((id, i) => knob(id, kx[i])); knob('heat', -.075 * W / .6);
  const disp = display(.085, .034, 256, 102); disp.m.position.set(.055 * W / .6, py, zf + .0145); G.add(disp.m);
  // духовка
  const oy1 = top - .03 - pan - .006, oy0 = foot + bt + .006, oh = oy1 - oy0, om = (oy0 + oy1) / 2, iw = W - .09, inD = D - .16, iz = zf - .02 - inD / 2, cav = std('#33363b', .55, { side: T.BackSide, metalness: .3 });
  const C = mesh(new T.BoxGeometry(iw, oh - .06, inD), cav, 0, om, iz); C.castShadow = false; G.add(C);
  for (const [w, h, x, y] of [[W - .04, .03, 0, oy1 - .015], [W - .04, .03, 0, oy0 + .015], [.045, oh, -W / 2 + .0425, om], [.045, oh, W / 2 - .0425, om]]) box(G, w, h, .02, enamel, x, y, zf - .022, .003);
  const rackY = [om - .075, om + .075]; for (const y of rackY) for (let i = 0; i < 9; i++) rod(G, [-iw / 2 + .01 + i * (iw - .02) / 8, y, iz - inD / 2 + .02], [-iw / 2 + .01 + i * (iw - .02) / 8, y, iz + inD / 2 - .02], .002, .002, M.chrome, 6);
  const tray = new T.Group(); tray.position.set(0, rackY[0] + .004, iz); tray.userData = { act: 'tray', z: iz }; G.add(tray);
  box(tray, iw - .04, .006, inD - .06, M.iron, 0, .004, 0, .003); for (const z of [-1, 1]) box(tray, iw - .04, .028, .005, M.iron, 0, .016, z * (inD / 2 - .032)); for (const x of [-1, 1]) box(tray, .005, .028, inD - .06, M.iron, x * (iw / 2 - .022), .016, 0);
  const crust = std('#c98436', .55), pie = lathe([[0, 0], [.105, 0], [.125, .03], [.118, .038], [.1, .034], [.05, .045], [0, .047]], crust, 40); pie.position.set(-.06 * W / .6, .008, 0); tray.add(pie);
  for (let i = 0; i < 5; i++) for (const s of [0, 1]) { const q = box(tray, .2 * Math.cos((i - 2) * .42), .005, .012, mm('#dc9f4e', .5), -.06 * W / .6, .056, 0, .002); const o = (i - 2) * .036; if (s) { q.rotation.y = Math.PI / 2; q.position.x += o; } else q.position.z += o; q.position.y -= Math.abs(i - 2) * .003; }
  for (let i = 0; i < 4; i++) { const b = lathe([[0, 0], [.03, .002], [.036, .016], [.026, .032], [0, .037]], mm('#d69342', .5), 24); b.position.set(.13 * W / .6 + (i % 2) * .062 - .02, .008, (i < 2 ? -.045 : .045)); b.scale.setScalar(.85); tray.add(b); }
  const lamp = new T.PointLight('#ffc98a', 0, .9, 1.3); lamp.position.set(iw * .3, oy1 - .07, iz + inD * .2); G.add(lamp); const bulb = new T.MeshBasicMaterial({ color: '#222' }); const bl = mesh(new T.SphereGeometry(.018, 16, 12), bulb, iw / 2 - .012, oy1 - .07, iz - inD * .25); bl.castShadow = false; G.add(bl);
  const heatM = new T.MeshBasicMaterial({ color: '#2a1a14' }); for (let i = 0; i < 4; i++) { const h = mesh(new T.CylinderGeometry(.004, .004, iw * .8, 8).rotateZ(Math.PI / 2), heatM, 0, oy1 - .042, iz - .1 + i * .065); h.castShadow = false; G.add(h); }
  const door = new T.Group(); door.position.set(0, oy0 + .004, zf - .008); door.userData.act = 'oven'; G.add(door);
  const dh = oh - .008, dw = W - .006, fr = .055; for (const [w, h, x, y] of [[dw, fr, 0, dh - fr / 2], [dw, fr, 0, fr / 2], [fr, dh - 2 * fr + .004, -dw / 2 + fr / 2, dh / 2], [fr, dh - 2 * fr + .004, dw / 2 - fr / 2, dh / 2]]) box(door, w, h, .03, skin, x, y, .015, .004);
  const g1 = box(door, dw - 2 * fr + .01, dh - 2 * fr + .01, .006, M.smoke, 0, dh / 2, .024, .002); g1.castShadow = false; const g2 = box(door, dw - 2 * fr + .01, dh - 2 * fr + .01, .004, M.glass, 0, dh / 2, .006, .002); g2.castShadow = false;
  const hy = dh - fr / 2; rod(door, [-dw / 2 + .06, hy, .066], [dw / 2 - .06, hy, .066], .009, .009, M.chrome); for (const x of [-1, 1]) box(door, .014, .014, .04, M.chrome, x * (dw / 2 - .09), hy, .046, .004);
  // нижний ящик
  const low = new T.Group(); low.position.set(0, foot + bt / 2, zf - .008); low.userData = { act: 'low', z: zf - .008 }; G.add(low); box(low, W - .006, bt - .004, .03, skin, 0, 0, .015, .004); box(low, W * .4, .01, .012, M.chrome, 0, .02, .034, .004); box(low, iw, .004, D * .6, enamel, 0, -bt / 2 + .012, -D * .3); for (const x of [-1, 1]) box(low, .004, bt * .6, D * .6, enamel, x * iw / 2, -.012, -D * .3); for (let i = 0; i < 2; i++) cyl(low, .12 - i * .02, .11 - i * .02, .018, M.iron, -.06 + i * .12, -bt / 2 + .026 + i * .004, -.17 - i * .02, 40);
  let temp = 180; const show = (heat) => disp.draw((g, w) => { g.textAlign = 'center'; g.fillStyle = heat ? '#ff9b57' : '#9fdcff'; g.font = `600 62px ${FONT}`; g.fillText(heat ? temp + '°' : '20:16', w / 2, 74); }); show(false); let was = false;
  return {
    g: G, W, H, D,
    acts: [{ ids: ['oven'], off: 'Открыть духовку', on: 'Закрыть духовку' }, { ids: ['g0', 'g1', 'g2', 'g3'], off: 'Зажечь газ', on: 'Погасить газ' }, { ids: ['heat'], off: 'Включить духовку', on: 'Выключить духовку' }],
    allow: (id, open) => id !== 'tray' || open.oven,
    step(k, t) { door.rotation.x = k('oven') * 1.5; tray.position.z = tray.userData.z + k('tray') * .24; low.position.z = low.userData.z + k('low') * D * .5;
      fl.forEach(({ f, L }, i) => { const e = k('g' + i); f.visible = e > .01; f.material.uniforms.a.value = e; f.material.uniforms.t.value = t; f.scale.setScalar(.6 + .4 * e); L.intensity = e * (.16 + .015 * Math.sin(t * 17 + i)); }); knobs.forEach((q) => { q.rotation.z = -k(q.userData.act) * 1.9; });
      const h = k('heat'); lamp.intensity = Math.max(h, k('oven') * .35) * .42; bulb.color.setRGB(.15 + h * 2, .13 + h * 1.5, .1 + h * .9); heatM.color.setRGB(.16 + h * 1.6, .1 + h * .34, .08 + h * .06); if ((h > .5) !== was) { was = h > .5; show(was); } },
    busy: (k) => [0, 1, 2, 3].some((i) => k('g' + i) > .01),
    spread: (k) => ({ w: 0, x: 0, z: k('oven') * .62 }), face: (o) => (o.oven ? [-.42, .42] : [-.6, .6]), pit: (k) => .16 + k('g0') * .22,
    front: oh + .05, frontWhy: 'чтобы открывалась дверца духовки',
    parts: { hob: ['Конфорки', V3(0, H, 0), -.3, .75, 2], grate: ['Решётка', V3(-bxx, H + .03, .1), -.4, .5, 4], oven: ['Духовка', V3(0, om, D / 2), 0, .12, 1.9, ['oven']], knobs: ['Ручки', V3(0, py, D / 2), .1, .1, 3], low: ['Ящик для посуды', V3(0, foot + bt / 2, D / 2), .2, .4, 2.4, ['low']] },
  };
}

export function washer(c) {
  reseed(9);
  const W = c.w, H = c.h, D = c.d, G = new T.Group(), skin = shell(c.color, c.metal), zf = D / 2 - .02, cy = H * .46, R = Math.min(W * .315, .19);
  // лицевая панель с круглым вырезом
  const s = new T.Shape(); const hw = W / 2 - .002, y0 = .07, y1 = H - .135; s.moveTo(-hw, y0); s.lineTo(hw, y0); s.lineTo(hw, y1); s.lineTo(-hw, y1); s.lineTo(-hw, y0); const hole = new T.Path(); hole.absarc(0, cy, R, 0, Math.PI * 2, true); s.holes.push(hole);
  G.add(mesh(new T.ExtrudeGeometry(s, { depth: .012, bevelEnabled: true, bevelSize: .002, bevelThickness: .002, bevelSegments: 2, curveSegments: 72 }), skin, 0, 0, zf - .012));
  for (const x of [-1, 1]) box(G, .012, H - .06, D - .03, skin, x * (W / 2 - .006), .03 + (H - .06) / 2, -.012, .004); box(G, W - .01, H - .06, .012, M.dark, 0, H / 2, -D / 2 + .01); box(G, W, .032, D, skin, 0, H - .016, 0, .008, 3); box(G, W - .004, .058, .014, skin, 0, .04, zf - .004, .003);
  for (const x of [-1, 1]) for (const z of [-1, 1]) cyl(G, .018, .02, .02, M.dark, x * (W / 2 - .06), .01, z * (D / 2 - .07));
  box(G, W - .002, .1, .016, skin, 0, H - .084, zf - .001, .004); const pn = box(G, W * .62, .072, .006, M.black, W * .16, H - .084, zf + .008, .003); pn.castShadow = false;
  const tray = new T.Group(); tray.position.set(-W * .33, H - .084, zf + .004); tray.userData = { act: 'soap', z: zf + .004 }; G.add(tray); box(tray, W * .28, .08, .01, skin, 0, 0, .003, .004); box(tray, W * .16, .008, .012, M.dark, 0, .026, .009, .003); box(tray, W * .25, .05, .2, M.white, 0, -.006, -.1, .004); box(tray, W * .1, .004, .16, std('#5b8fd6', .4), -W * .055, .02, -.1); box(tray, W * .1, .004, .16, std('#dfe8f4', .4), W * .06, .02, -.1);
  const kn = new T.Group(); kn.position.set(-W * .02, H - .084, zf + .012); kn.userData.act = 'run'; G.add(kn); cyl(kn, .024, .027, .022, M.chrome, 0, 0, .008, 48).rotation.x = Math.PI / 2; box(kn, .003, .012, .003, std('#17181a'), 0, .014, .0195, .001);
  const disp = display(.13, .046, 320, 113); disp.m.position.set(W * .24, H - .084, zf + .0118); G.add(disp.m);
  // манжета и барабан
  const steel = std('#c3c8cc', .28, { metalness: 1, side: T.DoubleSide }), rub = std('#5e6266', .75), dl = Math.min(D - .16, .36); G.add(mesh(new T.TorusGeometry(R - .006, .013, 14, 72), rub, 0, cy, zf - .012)); const cuff = mesh(new T.CylinderGeometry(R - .008, R + .012, .06, 64, 1, true).rotateX(Math.PI / 2), rub, 0, cy, zf - .042); cuff.material = std('#6b7074', .75, { side: T.DoubleSide }); G.add(cuff);
  const drum = new T.Group(); drum.position.set(0, cy, zf - .07); G.add(drum); const tub = mesh(new T.CylinderGeometry(R + .035, R + .035, dl, 64, 1, true).rotateX(Math.PI / 2), steel, 0, 0, -dl / 2); tub.castShadow = false; drum.add(tub); const bk = mesh(new T.CircleGeometry(R + .035, 64), steel, 0, 0, -dl); drum.add(bk);
  const hm = new T.MeshBasicMaterial({ color: '#33383c' }), hg = new T.CircleGeometry(.0042, 8), ho = new T.InstancedMesh(hg, hm, 26 * 9), o = new T.Object3D(); for (let i = 0; i < 26; i++) for (let j = 0; j < 9; j++) { const a = (i + (j % 2) / 2) / 26 * Math.PI * 2; o.position.set(Math.cos(a) * (R + .0342), Math.sin(a) * (R + .0342), -.02 - j * (dl - .04) / 8); o.lookAt(0, 0, o.position.z); o.updateMatrix(); ho.setMatrixAt(i * 9 + j, o.matrix); } drum.add(ho);
  for (let i = 0; i < 3; i++) { const a = i * Math.PI * 2 / 3 + .4, r = R + .012, q = box(drum, .05, .036, dl * .9, steel, Math.cos(a) * r, Math.sin(a) * r, -dl / 2, .014, 4); q.rotation.z = a - Math.PI / 2; }
  // бельё: мягкие комки
  const things = []; [['#d9483b', .068], ['#f4f1ea', .075], ['#3f6fb5', .07], ['#f0c24a', .055], ['#e8e4dc', .066], ['#5a9c8a', .06], ['#8a6bb0', .052]].forEach(([col, r], i) => { const g = smooth(new T.IcosahedronGeometry(r, 9)), p = g.attributes.position, v = V3(); for (let k = 0; k < p.count; k++) { v.fromBufferAttribute(p, k); const n = v.clone().normalize(), f = 1 + .2 * Math.sin(n.x * 5 + i) * Math.cos(n.y * 6 + i * 2) + .1 * Math.sin(n.z * 13 + n.x * 9); v.multiplyScalar(f); p.setXYZ(k, v.x * 1.15, v.y * .8, v.z); } g.computeVertexNormals(); const q = mesh(g, std(col, .95)); q.userData.i = i; drum.parent.add(q); things.push(q); });
  const L = new T.PointLight('#f4f8ff', 0, .8, 1.3); L.position.set(0, cy + R * .7, zf - .1); G.add(L);
  // дверца
  const door = new T.Group(); door.position.set(-R - .028, cy, zf + .004); door.userData.act = 'door'; G.add(door); const dx = R + .028; door.add(mesh(new T.TorusGeometry(R + .004, .024, 20, 80), c.metal || c.dark ? M.dark : M.chrome, dx, 0, .012)); const gl = lathe([[0, -.062], [R * .5, -.058], [R * .8, -.04], [R - .01, 0]], phys('#dbe9ee', .04, { transparent: true, opacity: .26, side: T.DoubleSide, depthWrite: false }), 56); gl.rotation.x = Math.PI / 2; gl.position.set(dx, 0, .01); gl.castShadow = false; door.add(gl); const fg = mesh(new T.CircleGeometry(R - .006, 64), phys('#0e1216', .04, { transparent: true, opacity: .32, depthWrite: false }), dx, 0, .022); fg.castShadow = false; door.add(fg); box(door, .018, .1, .02, M.chrome, dx * 2 - .02, 0, .034, .008, 3);
  let spin = 0, speed = 0, left = 60, shown = ''; const show = (on, txt) => { const key = on + txt; if (key === shown) return; shown = key; disp.draw((g, w) => { if (!on) return; g.textAlign = 'center'; g.fillStyle = '#9fdcff'; g.font = `600 58px ${FONT}`; g.fillText(txt, w / 2, 78); }); };
  return {
    g: G, W, H, D, power: true,
    acts: [{ ids: ['door'], off: 'Открыть дверцу', on: 'Закрыть дверцу' }, { ids: ['run'], off: 'Запустить стирку', on: 'Остановить' }, { ids: ['soap'], off: 'Лоток для порошка', on: 'Закрыть лоток' }],
    // С открытой дверцей стирка не запускается, при стирке дверца закрыта — как в настоящей.
    clash: { run: ['door'], door: ['run'] }, needPower: ['run'],
    step(k, t, dt, on) { door.rotation.y = -k('door') * 2.1; tray.position.z = tray.userData.z + k('soap') * .15; const want = k('run') > .6 && k('door') < .05 && on ? 4.6 : 0; speed += (want - speed) * Math.min(1, dt * 1.4); if (speed < .02 && !want) speed = 0; spin += speed * dt; drum.rotation.z = spin; kn.rotation.z = -k('run') * 1.6;
      const f = Math.min(1, speed / 4.6), rr = R + .03; things.forEach((q) => { const i = q.userData.i, a0 = -Math.PI / 2 + (i - 3) * .3, ph = spin * .9 + i * 1.3, tum = -Math.PI / 2 + 1.25 * Math.sin(ph) + .5; const a = a0 * (1 - f) + tum * f, lift = f * .035 * (1 + Math.sin(ph * 1.7)), r = rr - .06 - (i % 2) * .03 * (1 - f) - lift; q.position.set(Math.cos(a) * r, cy + Math.sin(a) * r, zf - .12 - (i % 3) * .07); q.rotation.set(ph * f, i, ph * f * 1.3 + i); });
      L.intensity = on ? Math.max(k('door'), f * .7) * .4 : 0; if (speed > .1) left = Math.max(0, left - dt); if (k('run') < .1) left = 60; show(on, k('run') > .5 ? (left > 59 ? '1:00' : '0:' + String(Math.ceil(left)).padStart(2, '0')) : '40°'); },
    busy: () => speed > 0, spread: (k) => ({ w: k('door') * .5 * W, x: -k('door') * .22 * W }), face: () => [.05, .55],
    front: R * 2 + .06, frontWhy: 'чтобы открывалась дверца',
    parts: { drum: ['Барабан', V3(0, cy, D / 2 - .1), .15, .05, 2.4, ['door']], door: ['Дверца', V3(0, cy, D / 2), 0, .05, 2], panel: ['Панель', V3(.05, H - .08, D / 2), 0, .1, 3], soap: ['Лоток', V3(-W * .3, H - .08, D / 2), -.2, .4, 3.2, ['soap']] },
  };
}
