// factory3d.js: stylised clay-model factory (hall with a rounded sawtooth roof, rounded chimneys,
// a conveyor with soft crates, rotating machines, stacked crates). Built procedurally.
// Repeats use InstancedMesh. Mesh budget: about 50 draw calls.
// Ported from web/js/factory3d.js to npm three. Palette: white and lightest violet.
import * as THREE from 'three';
import { addStudioLights, clay, roundedBoxGeo, softLathe, rrect, PALETTE, THEME } from './parts3d.js';
import { createStage, buildKeyedTrack, easeOutCubic } from './scene3d.js';

function mesh(geo, mat, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

// Hall: sawtooth roof profile (XY), extruded along Z with a bevel so every edge is rounded.
function buildHall(group) {
  const shape = new THREE.Shape();
  shape.moveTo(-8, 0);
  shape.lineTo(8, 0);
  shape.lineTo(8, 4);
  for (let i = 3; i >= 0; i--) { // sawtooth from right to left
    const start = -8 + 4 * i;
    shape.lineTo(start + 4, 7);
    shape.lineTo(start, 4);
  }
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 11.2, bevelEnabled: true, bevelThickness: 0.3, bevelSize: 0.3, bevelSegments: 5, curveSegments: 6,
  });
  const hall = mesh(geo, clay(PALETTE.slateLight));
  hall.position.z = -6;
  group.add(hall);

  // soft glazed bays on the front wall (faint violet glow)
  const glazeMat = clay(PALETTE.mint, { emissive: 0x7c3aed, emissiveIntensity: 0.35 });
  for (let i = 0; i < 4; i++) {
    group.add(mesh(roundedBoxGeo(2.6, 2.4, 0.1, 0.12, 2), glazeMat, -6 + 4 * i, 2.4, 6.2));
  }
  // roof glazing on each sloped face
  const roofGlass = clay(PALETTE.greenTint, { emissive: 0x7c3aed, emissiveIntensity: 0.25 });
  for (let i = 0; i < 4; i++) {
    const slope = mesh(roundedBoxGeo(3.0, 0.14, 11.4, 0.05, 1), roofGlass, -6 + 4 * i + 0.5, 5.7, -6);
    slope.rotation.z = -Math.atan2(3, 3.0) * 0.5;
    group.add(slope);
  }
  // rounded door and a lilac signage pill
  group.add(mesh(roundedBoxGeo(1.8, 2.6, 0.14, 0.2, 2), clay(PALETTE.ink), 0, 1.3, 6.25));
  group.add(mesh(roundedBoxGeo(6, 0.34, 0.14, 0.15, 2), clay(PALETTE.amberTint, { emissive: THEME.lilac, emissiveIntensity: 0.25 }), 0, 3.6, 6.25));
}

// Rounded chimneys with soft caps and a smoke InstancedMesh.
function buildChimneys(group) {
  const brick = clay(PALETTE.creamDeep);
  const cap = clay(PALETTE.slateDark);
  const xs = [-6.5, -1.5, 4];
  const shaft = softLathe(rrect(0.5, 0.62, -3.5, 3.5, 0.2), 24);
  const top = softLathe(rrect(0.6, 0.75, -0.1, 0.1, 0.08), 24);
  xs.forEach((x) => {
    group.add(mesh(shaft, brick, x, 6.5, -10));
    group.add(mesh(top, cap, x, 10.1, -10));
  });
  const puffs = new THREE.InstancedMesh(
    new THREE.SphereGeometry(0.5, 12, 10),
    clay(PALETTE.cream, { opacity: 0.3 }),
    12
  );
  puffs.castShadow = false;
  group.add(puffs);
  return { puffs, xs };
}

function buildConveyor(group) {
  const z = 8.5;
  group.add(mesh(roundedBoxGeo(16, 0.22, 1.4, 0.09, 2), clay(PALETTE.ink, { roughness: 0.7 }), 0, 1.1, z));
  group.add(mesh(roundedBoxGeo(16, 0.16, 0.12, 0.05, 1), clay(PALETTE.slate), 0, 1.3, z - 0.7));
  group.add(mesh(roundedBoxGeo(16, 0.16, 0.12, 0.05, 1), clay(PALETTE.slate), 0, 1.3, z + 0.7));
  const legGeo = roundedBoxGeo(0.22, 1.1, 0.22, 0.07, 1);
  const legMat = clay(PALETTE.slateDark);
  [-7.8, 7.8].forEach((x) => {
    group.add(mesh(legGeo, legMat, x, 0.55, z - 0.6));
    group.add(mesh(legGeo, legMat, x, 0.55, z + 0.6));
  });
  // capsule rollers at both ends
  const rollerGeo = new THREE.CapsuleGeometry(0.22, 1.2, 6, 16).rotateZ(Math.PI / 2);
  [-7.9, 7.9].forEach((x) => group.add(mesh(rollerGeo, clay(PALETTE.cream), x, 1.0, z)));
  // soft crates riding the belt: one InstancedMesh, positions updated per frame
  const beltCrates = new THREE.InstancedMesh(
    roundedBoxGeo(0.8, 0.6, 0.8, 0.1, 1),
    clay(PALETTE.amberTint),
    8
  );
  beltCrates.castShadow = true;
  beltCrates.receiveShadow = true;
  group.add(beltCrates);
  return { beltCrates, z };
}

function buildMachines(group) {
  const positions = [[-4.5, 14], [0, 14.6], [4.5, 14]];
  const housing = clay(PALETTE.slate);
  const wheelMat = clay(PALETTE.mint, { roughness: 0.5 });
  const wheels = [];
  positions.forEach(([x, z], i) => {
    group.add(mesh(roundedBoxGeo(2.0, 1.4, 1.4, 0.3, 3), housing, x, 0.7, z));
    group.add(mesh(roundedBoxGeo(1.5, 0.5, 0.9, 0.2, 2), clay(PALETTE.slateDark), x, 1.65, z));
    const spin = new THREE.Group();
    spin.position.set(x, 2.3, z - 0.3);
    spin.add(mesh(new THREE.TorusGeometry(0.7, 0.2, 14, 40), wheelMat));
    spin.add(mesh(new THREE.CapsuleGeometry(0.07, 1.2, 4, 10), clay(PALETTE.cream)));
    spin.add(mesh(new THREE.CapsuleGeometry(0.07, 1.2, 4, 10).rotateZ(Math.PI / 2), clay(PALETTE.cream)));
    spin.userData.speed = 0.8 + i * 0.35;
    group.add(spin);
    wheels.push(spin);
  });
  return wheels;
}

function buildStackedCrates(group) {
  const stacks = new THREE.InstancedMesh(roundedBoxGeo(1.0, 0.8, 1.0, 0.1, 1), clay(PALETTE.amberLight), 10);
  stacks.castShadow = true;
  stacks.receiveShadow = true;
  const layout = [
    [7.5, 0, 11.5], [8.7, 0, 11.5], [7.5, 0, 10.3],
    [8.1, 0.8, 10.9], [8.1, 0, 12.8], [6.2, 0, 12.6],
    [6.2, 0.8, 12.6], [9.4, 0, 9.8], [9.4, 0.8, 9.8], [8.1, 1.6, 10.9],
  ];
  const m = new THREE.Matrix4();
  layout.forEach(([x, y, z], i) => {
    m.makeTranslation(x, 0.4 + y, z);
    stacks.setMatrixAt(i, m);
  });
  stacks.instanceMatrix.needsUpdate = true;
  group.add(stacks);
}

function buildBeacon(group) {
  group.add(mesh(new THREE.CapsuleGeometry(0.06, 3.8, 4, 10), clay(PALETTE.slateDark), -9.5, 2.1, 8));
  const lamp = mesh(new THREE.SphereGeometry(0.24, 18, 12), clay(PALETTE.amberTint, { emissive: THEME.lilac, emissiveIntensity: 1.2 }), -9.5, 4.3, 8);
  group.add(lamp);
  return lamp;
}

// mountFactory(container, opts): opts { scroll: 0..1, bindScroll, introOnEnter, label, onContextLost }
// Returns the stage: { available, setProgress(p), dispose() }. setProgress(p) moves the camera along an arc.
export function mountFactory(container, opts = {}) {
  const label = opts.label || 'Clay-style 3D factory with conveyor, machines and stacked crates';
  // keys: [progress, theta (rad), camera height]
  const track = buildKeyedTrack([
    [0, -0.5, 5, 0], [0.5, 0, 6.5, 0], [1, 0.5, 5, 0],
  ]);
  const camOut = new THREE.Vector3();
  let parts = null;
  const dummy = new THREE.Object3D();

  const stage = createStage(container, {
    label,
    fov: 38,
    cameraZ: 26,
    background: 0xfaf8ff,
    scroll: opts.scroll,
    bindScroll: opts.bindScroll,
    introOnEnter: opts.introOnEnter !== false,
    introDuration: 2.6,
    onContextLost: opts.onContextLost,
    build(s) {
      addStudioLights(s.scene);
      const ground = new THREE.Mesh(
        new THREE.PlaneGeometry(70, 50),
        clay(0xddd6fe, { roughness: 0.9 })
      );
      ground.rotation.x = -Math.PI / 2;
      ground.receiveShadow = true;
      s.scene.add(ground);
      const grid = new THREE.GridHelper(70, 35, THEME.violet, 0xc4b5fd);
      grid.position.y = 0.01;
      grid.material.transparent = true;
      grid.material.opacity = 0.22;
      s.scene.add(grid);

      const world = new THREE.Group();
      world.name = 'factory';
      buildHall(world);
      const chimneys = buildChimneys(world);
      const conveyor = buildConveyor(world);
      const wheels = buildMachines(world);
      buildStackedCrates(world);
      const lamp = buildBeacon(world);
      s.scene.add(world);
      parts = { chimneys, conveyor, wheels, lamp };
    },
    onFrame(dt, elapsed, p, s) {
      if (!parts) return;
      const e = easeOutCubic(s.intro);
      s.scene.position.y = (1 - e) * -2.5; // intro: the factory rises into place
      animate(parts, elapsed);
      camTrackApply(p, elapsed, s.camera, e);
    },
    onResize(aspect, camera) {
      camera.fov = aspect < 0.9 ? 55 : 38;
      camera.updateProjectionMatrix();
    },
  });

  // camera arc: track gives (theta, height) keyed to progress; intro pulls the camera in from further back
  function camTrackApply(p, elapsed, camera, e) {
    track.sample(p, camOut);
    const theta = camOut.x + Math.sin(elapsed * 0.1) * 0.02;
    const dist = 26 - (1 - e) * 4;
    camera.position.set(Math.sin(theta) * 9, camOut.y + Math.sin(elapsed * 0.4) * 0.05, dist);
    camera.lookAt(0, 3, 6);
  }

  function animate(pt, elapsed) {
    const d = dummy;
    // belt crates: wrap along the belt
    const n = pt.conveyor.beltCrates;
    for (let i = 0; i < n.count; i++) {
      const u = (elapsed * 0.6 + i / n.count) % 1;
      d.position.set(-7.6 + u * 15.2, 1.1 + 0.2 + 0.3, pt.conveyor.z);
      d.rotation.set(0, 0, 0);
      d.scale.setScalar(1);
      d.updateMatrix();
      n.setMatrixAt(i, d.matrix);
    }
    n.instanceMatrix.needsUpdate = true;
    // machine flywheels
    pt.wheels.forEach((w) => { w.rotation.z = elapsed * w.userData.speed; });
    // soft smoke puffs rising from each chimney
    const puffs = pt.chimneys.puffs;
    for (let i = 0; i < puffs.count; i++) {
      const u = (elapsed * 0.35 + i / puffs.count) % 1;
      const x = pt.chimneys.xs[i % pt.chimneys.xs.length];
      d.position.set(x + Math.sin(elapsed * 0.4 + i) * 0.3 * u, 10.5 + u * 7, -10);
      d.scale.setScalar(0.6 + u * 2.2);
      d.rotation.set(0, 0, 0);
      d.updateMatrix();
      puffs.setMatrixAt(i, d.matrix);
    }
    puffs.instanceMatrix.needsUpdate = true;
    // beacon pulse
    pt.lamp.material.emissiveIntensity = 0.9 + Math.sin(elapsed * 4) * 0.5;
  }

  return stage;
}
