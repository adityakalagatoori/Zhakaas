// parts3d.js: procedural clay-style builders for physical spare parts (no external model files).
// Style: claymorphism. Every form is rounded or inflated, materials are matte MeshPhysicalMaterial
// with a soft sheen and a light clearcoat. Palette: white and lightest violet (no green, no amber).
// Each builder returns a THREE.Group. Units are roughly centimetres scaled to about 1 unit.
// Ported from web/js/parts3d.js (npm three instead of the vendored copy).
import * as THREE from 'three';

export const PART_NAMES = ['bearing', 'belt', 'sensor', 'valve', 'motor', 'gearbox', 'oring'];

export const PART_LABELS = {
  bearing: 'Deep-groove ball bearing',
  belt: 'V-belt on pulleys',
  sensor: 'Inductive proximity sensor',
  valve: 'Solenoid valve',
  motor: 'AC induction motor',
  gearbox: 'Planetary gearbox',
  oring: 'O-ring on flange',
};

// Theme accents: violet #6d28d9 and its lightest tint #a78bfa.
export const THEME = { violet: 0x6d28d9, lilac: 0xa78bfa, ink: 0x1e1433 };

// Clay palette: white base, lightest violet shades, one dark violet for small details.
export const PALETTE = {
  cream: 0xffffff,
  creamDeep: 0xf4f0ff,
  mint: 0xede9fe,
  greenTint: 0xddd6fe, // a light violet (kept under its old name so the builders read the same)
  amberTint: 0xf5f0ff,
  amberLight: 0xfbf9ff,
  slate: 0xcfc6ec,
  slateLight: 0xeeeafb,
  slateDark: 0x9d8fc9,
  ink: 0x4c3a7a,
};

// ---- clay materials --------------------------------------------------------
// Matte, soft surface: roughness 0.62, no real metal, light clearcoat and sheen.
export function clay(color, o = {}) {
  return new THREE.MeshPhysicalMaterial({
    color,
    roughness: o.roughness !== undefined ? o.roughness : 0.62,
    metalness: 0.08,
    clearcoat: 0.2,
    clearcoatRoughness: 0.5,
    sheen: 0.4,
    sheenColor: new THREE.Color(0xffffff),
    sheenRoughness: 0.6,
    side: THREE.DoubleSide,
    transparent: o.opacity !== undefined && o.opacity < 1,
    opacity: o.opacity !== undefined ? o.opacity : 1,
    emissive: o.emissive !== undefined ? o.emissive : 0x000000,
    emissiveIntensity: o.emissiveIntensity !== undefined ? o.emissiveIntensity : 0,
  });
}

// ---- rounded geometry helpers ---------------------------------------------
// Box with rounded edges: clamp each vertex to an inner box, then push it out by r.
export function roundedBoxGeo(w, h, d, r = 0.12, seg = 3) {
  const g = new THREE.BoxGeometry(w, h, d, seg * 2, seg * 2, seg * 2);
  const hw = w / 2 - r;
  const hh = h / 2 - r;
  const hd = d / 2 - r;
  const pos = g.attributes.position;
  const v = new THREE.Vector3();
  const c = new THREE.Vector3();
  const clamp = (x, m) => Math.max(-m, Math.min(m, x));
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    c.set(clamp(v.x, hw), clamp(v.y, hh), clamp(v.z, hd));
    const dir = v.clone().sub(c);
    if (dir.lengthSq() > 1e-12) {
      dir.normalize();
      v.copy(c).addScaledVector(dir, r);
    }
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

// Rounded rectangle in (radius, y) space, sampled corner by corner. Used for lathe profiles.
export function rrect(r0, r1, y0, y1, k = 0.06, seg = 4) {
  const out = [];
  const corner = (cx, cy, a0) => {
    for (let i = 0; i <= seg; i++) {
      const a = a0 + (i / seg) * (Math.PI / 2);
      out.push([cx + Math.cos(a) * k, cy + Math.sin(a) * k]);
    }
  };
  corner(r0 + k, y0 + k, Math.PI);
  corner(r1 - k, y0 + k, Math.PI * 1.5);
  corner(r1 - k, y1 - k, 0);
  corner(r0 + k, y1 - k, Math.PI / 2);
  return out;
}

// Lathe around Y from a profile of [radius, y] points. The spline softens every corner.
export function softLathe(profile, segments = 56) {
  const curve = new THREE.SplineCurve(profile.map(([r, y]) => new THREE.Vector2(r, y)));
  const pts = curve.getPoints(profile.length * 6);
  pts.push(pts[0].clone());
  return new THREE.LatheGeometry(pts, segments);
}

// ---- helpers ---------------------------------------------------------------
function mesh(geo, mat, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}
function alongX(m) { m.rotation.z = Math.PI / 2; return m; }
function alongZ(m) { m.rotation.x = Math.PI / 2; return m; }
function markName(group, name) {
  group.name = name;
  group.userData.kind = name;
  return group;
}

// Gear: rounded disc with instanced rounded teeth. Axis Y.
const _dummy = new THREE.Object3D();
function gear(teeth, radius, thickness, mat, inward = false) {
  const g = new THREE.Group();
  g.add(mesh(softLathe(rrect(0, radius, -thickness / 2, thickness / 2, Math.min(0.08, thickness / 3)), 48), mat));
  const toothW = ((2 * Math.PI * radius) / teeth) * 0.5;
  const im = new THREE.InstancedMesh(roundedBoxGeo(0.1, thickness * 0.9, toothW, 0.03, 1), mat, teeth);
  im.castShadow = true;
  im.receiveShadow = true;
  const r = inward ? radius - 0.05 : radius + 0.05;
  for (let i = 0; i < teeth; i++) {
    const a = (i / teeth) * Math.PI * 2;
    _dummy.position.set(Math.cos(a) * r, 0, Math.sin(a) * r);
    _dummy.rotation.set(0, -a, 0);
    _dummy.updateMatrix();
    im.setMatrixAt(i, _dummy.matrix);
  }
  im.instanceMatrix.needsUpdate = true;
  g.add(im);
  return g;
}

// ---- bearing ---------------------------------------------------------------
export function buildBearing() {
  const g = new THREE.Group();
  const ringMat = clay(PALETTE.slateLight);
  g.add(mesh(softLathe(rrect(0.82, 1.0, -0.25, 0.25, 0.09), 64), ringMat));
  g.add(mesh(softLathe(rrect(0.36, 0.58, -0.25, 0.25, 0.09), 64), ringMat));
  // fat cage ring between the balls
  g.add(mesh(new THREE.TorusGeometry(0.7, 0.075, 16, 56).rotateX(Math.PI / 2), clay(PALETTE.slateDark)));
  const ballGeo = new THREE.SphereGeometry(0.12, 22, 16);
  const ballMat = clay(PALETTE.mint, { roughness: 0.5 });
  const n = 10;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    g.add(mesh(ballGeo, ballMat, Math.cos(a) * 0.7, 0, Math.sin(a) * 0.7));
  }
  g.rotation.x = 0.6;
  return markName(g, 'bearing');
}

// ---- V-belt over two pulleys ----------------------------------------------
function pulleyProfile(R) {
  return [
    [0.12, -0.3], [R - 0.08, -0.3], [R, -0.22], [R, -0.16], [R - 0.2, -0.05],
    [R - 0.2, 0.05], [R, 0.16], [R, 0.22], [R - 0.08, 0.3], [0.12, 0.3],
  ];
}
// Tangent points of the external tangent between two circles on the X axis.
function beltPath(c1, r1, c2, r2, samples = 48) {
  const d = c2 - c1;
  const nx = (r1 - r2) / d;
  const ny = Math.sqrt(1 - nx * nx);
  const aT = Math.atan2(ny, nx);
  const pts = [];
  for (let i = 0; i <= samples; i++) {
    const a = aT - (i / samples) * 2 * aT;
    pts.push(new THREE.Vector3(c2 + Math.cos(a) * r2, Math.sin(a) * r2, 0));
  }
  for (let i = 0; i <= samples; i++) {
    const a = -aT + (i / samples) * (2 * Math.PI - 2 * aT);
    pts.push(new THREE.Vector3(c1 + Math.cos(a) * r1, Math.sin(a) * r1, 0));
  }
  return pts;
}
export function buildBelt() {
  const g = new THREE.Group();
  const c1 = -1.2, r1 = 0.9, c2 = 1.2, r2 = 0.55;
  const beltR1 = r1 - 0.13, beltR2 = r2 - 0.13;
  const pulleyMat = clay(PALETTE.slateLight);
  const p1 = alongZ(mesh(softLathe(pulleyProfile(r1), 56), pulleyMat));
  p1.position.x = c1;
  const p2 = alongZ(mesh(softLathe(pulleyProfile(r2), 56), pulleyMat));
  p2.position.x = c2;
  g.add(p1, p2);
  const curve = new THREE.CatmullRomCurve3(beltPath(c1, beltR1, c2, beltR2), true, 'centripetal');
  g.add(mesh(new THREE.TubeGeometry(curve, 220, 0.1, 14, true), clay(PALETTE.greenTint, { roughness: 0.66 })));
  // soft hub caps
  g.add(mesh(new THREE.CapsuleGeometry(0.1, 0.5, 6, 14).rotateX(Math.PI / 2), clay(PALETTE.cream), c1, 0, 0));
  g.add(mesh(new THREE.CapsuleGeometry(0.1, 0.5, 6, 14).rotateX(Math.PI / 2), clay(PALETTE.cream), c2, 0, 0));
  return markName(g, 'belt');
}

// ---- proximity sensor ------------------------------------------------------
export function buildSensor() {
  const g = new THREE.Group();
  // capsule-shaped body: total length 1.3 along Y
  g.add(mesh(new THREE.CapsuleGeometry(0.25, 0.8, 10, 28), clay(PALETTE.slateLight)));
  g.add(mesh(softLathe(rrect(0.2, 0.3, -0.07, 0.07, 0.05), 32), clay(PALETTE.cream), 0, 0.25, 0));
  g.add(mesh(new THREE.SphereGeometry(0.2, 24, 14, 0, Math.PI * 2, 0, Math.PI / 2), clay(PALETTE.slate), 0, 0.65, 0));
  // violet LED dome on the side of the body
  g.add(mesh(new THREE.SphereGeometry(0.08, 18, 12), clay(PALETTE.mint, { emissive: THEME.violet, emissiveIntensity: 1.1 }), 0.25, -0.4, 0));
  // soft cable with bends
  const cable = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, -0.65, 0), new THREE.Vector3(0, -1.2, 0),
    new THREE.Vector3(0.25, -1.8, 0.2), new THREE.Vector3(0.8, -2.2, 0.3),
    new THREE.Vector3(1.6, -2.2, 0.2),
  ]);
  g.add(mesh(new THREE.TubeGeometry(cable, 48, 0.06, 12, false), clay(PALETTE.ink, { roughness: 0.7 })));
  return markName(g, 'sensor');
}

// ---- solenoid valve --------------------------------------------------------
export function buildValve() {
  const g = new THREE.Group();
  g.add(mesh(roundedBoxGeo(1.2, 0.6, 0.8, 0.14, 3), clay(PALETTE.slateLight)));
  g.add(mesh(softLathe(rrect(0, 0.33, -0.28, 0.28, 0.12), 40), clay(PALETTE.amberTint), 0, 0.575, 0)); // coil
  g.add(mesh(softLathe(rrect(0, 0.36, -0.04, 0.04, 0.03), 40), clay(PALETTE.cream), 0, 0.88, 0)); // coil cap
  g.add(mesh(roundedBoxGeo(0.22, 0.14, 0.16, 0.04, 2), clay(PALETTE.ink), 0.42, 0.5, 0)); // lead box
  // capsule ports: A and B on the sides, P underneath, exhaust at the front
  const portA = alongX(mesh(new THREE.CapsuleGeometry(0.14, 0.02, 4, 18), clay(PALETTE.cream)));
  portA.position.set(-0.75, 0, 0);
  const portB = alongX(mesh(new THREE.CapsuleGeometry(0.14, 0.02, 4, 18), clay(PALETTE.cream)));
  portB.position.set(0.75, 0, 0);
  g.add(portA, portB);
  g.add(mesh(new THREE.CapsuleGeometry(0.14, 0.02, 4, 18), clay(PALETTE.cream), 0, -0.45, 0));
  g.add(alongZ(mesh(new THREE.CapsuleGeometry(0.09, 0.04, 4, 14), clay(PALETTE.cream), 0, 0, 0.49)));
  return markName(g, 'valve');
}

// ---- AC induction motor ----------------------------------------------------
export function buildMotor() {
  const g = new THREE.Group();
  // inflated housing: capsule along X, total length 1.6
  g.add(alignCapsuleX(mesh(new THREE.CapsuleGeometry(0.5, 0.6, 12, 32), clay(PALETTE.slate))));
  const finCount = 14;
  const finMat = clay(PALETTE.slateDark);
  for (let i = 0; i < finCount; i++) {
    const a = (i / finCount) * Math.PI * 2;
    const fin = mesh(roundedBoxGeo(1.2, 0.22, 0.06, 0.025, 1), finMat, 0, Math.cos(a) * 0.6, Math.sin(a) * 0.6);
    fin.rotation.x = a;
    g.add(fin);
  }
  g.add(alongX(mesh(softLathe(rrect(0, 0.52, -0.1, 0.1, 0.06), 40), clay(PALETTE.cream))).translateX(-0.9));
  g.add(alongX(mesh(softLathe(rrect(0, 0.52, -0.1, 0.1, 0.06), 40), clay(PALETTE.cream))).translateX(0.9));
  g.add(alongX(mesh(new THREE.CapsuleGeometry(0.07, 0.3, 4, 14), clay(PALETTE.amberTint))).translateX(1.22));
  g.add(mesh(roundedBoxGeo(0.5, 0.3, 0.4, 0.08, 2), clay(PALETTE.ink), 0, 0.72, 0)); // terminal box
  return markName(g, 'motor');
}
// CapsuleGeometry runs along Y; turn the mesh so its axis lies along X.
function alignCapsuleX(m) { return alongX(m); }

// ---- planetary gearbox -----------------------------------------------------
export function buildGearbox() {
  const g = new THREE.Group();
  g.add(mesh(softLathe(rrect(0.95, 1.25, -0.22, 0.22, 0.09), 64), clay(PALETTE.slate)));
  g.add(gear(24, 0.95, 0.44, clay(PALETTE.slateDark), true)); // ring gear teeth
  g.add(gear(12, 0.4, 0.3, clay(PALETTE.amberLight)));          // sun
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2;
    const planet = gear(8, 0.22, 0.3, clay(PALETTE.mint));
    planet.position.set(Math.cos(a) * 0.62, 0, Math.sin(a) * 0.62);
    g.add(planet);
  }
  g.add(mesh(softLathe(rrect(0, 0.85, -0.03, 0.03, 0.02), 40), clay(PALETTE.slateDark), 0, -0.22, 0)); // carrier
  g.add(mesh(new THREE.CapsuleGeometry(0.1, 0.3, 6, 16), clay(PALETTE.cream), 0, 0.45, 0)); // output shaft
  g.rotation.x = Math.PI / 2;
  return markName(g, 'gearbox');
}

// ---- O-ring on flange ------------------------------------------------------
export function buildOring() {
  const g = new THREE.Group();
  g.add(mesh(softLathe(rrect(0.5, 1.0, -0.08, 0.08, 0.05), 64), clay(PALETTE.slateLight)));
  const ring = mesh(new THREE.TorusGeometry(0.6, 0.13, 20, 80), clay(PALETTE.ink, { roughness: 0.55 }));
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 0.1;
  g.add(ring);
  g.rotation.x = 0.7;
  return markName(g, 'oring');
}

const BUILDERS = {
  bearing: buildBearing,
  belt: buildBelt,
  sensor: buildSensor,
  valve: buildValve,
  motor: buildMotor,
  gearbox: buildGearbox,
  oring: buildOring,
};

export function buildPart(name) {
  const fn = BUILDERS[name];
  if (!fn) throw new Error(`buildPart: unknown part "${name}"`);
  return fn();
}

// Soft studio light: a strong hemisphere fill, one soft shadow-casting key, and a faint rim
// so silhouettes read. No harsh specular: the clay materials are matte.
export function addStudioLights(scene) {
  const hemi = new THREE.HemisphereLight(0xffffff, 0x3b2a6b, 1.6);
  const key = new THREE.DirectionalLight(0xfffcff, 1.3);
  key.position.set(5, 9, 6);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.bias = -0.0005;
  key.shadow.radius = 4; // only used by PCF and VSM shadow maps; kept for the clay look
  const cam = key.shadow.camera;
  cam.left = -8; cam.right = 8; cam.top = 8; cam.bottom = -8; cam.near = 1; cam.far = 40;
  const rim = new THREE.DirectionalLight(THEME.violet, 0.45);
  rim.position.set(-6, 3, -5);
  const warm = new THREE.DirectionalLight(THEME.lilac, 0.18);
  warm.position.set(-3, -2, 6);
  scene.add(hemi, key, rim, warm);
  return [hemi, key, rim, warm];
}
