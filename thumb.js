// Draws a preview picture of an STL, 3MF or OBJ file, on the dispatcher's device.
// Loaded only when casting a job, so printers never download three.js.
import * as THREE from 'three';
import { STLLoader } from './vendor/three-0.170.0/examples/jsm/loaders/STLLoader.js';
import { ThreeMFLoader } from './vendor/three-0.170.0/examples/jsm/loaders/3MFLoader.js';
import { OBJLoader } from './vendor/three-0.170.0/examples/jsm/loaders/OBJLoader.js';

const SIZE = 480;
export const PREVIEWABLE = ['stl', '3mf', 'obj'];
export let lastError = '';
export let lastStats = null;   // { volume_mm3, area_mm2, height_mm } of the last file
export let lastSize = null;    // largest of width, depth and height, mm

// Solid volume and surface area of every mesh, in world space (mm).
function measure(obj) {
  let volume = 0, area = 0;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const t = new THREE.Vector3(), u = new THREE.Vector3(), w = new THREE.Vector3();
  obj.traverse(o => {
    if (!o.isMesh || !o.geometry) return;
    const pos = o.geometry.attributes.position, idx = o.geometry.index;
    const n = idx ? idx.count : pos.count;
    for (let i = 0; i + 2 < n; i += 3) {
      a.fromBufferAttribute(pos, idx ? idx.getX(i) : i).applyMatrix4(o.matrixWorld);
      b.fromBufferAttribute(pos, idx ? idx.getX(i + 1) : i + 1).applyMatrix4(o.matrixWorld);
      c.fromBufferAttribute(pos, idx ? idx.getX(i + 2) : i + 2).applyMatrix4(o.matrixWorld);
      volume += a.dot(t.crossVectors(b, c)) / 6;
      area += u.subVectors(b, a).cross(w.subVectors(c, a)).length() / 2;
    }
  });
  return { volume_mm3: Math.abs(volume), area_mm2: area };
}

// Common filament colour names -> render colour. Anything else renders orange.
const COLOURS = {
  black: 0x45474c, white: 0xf2f2f0, grey: 0x8a8d92, gray: 0x8a8d92, silver: 0xb8bcc2,
  red: 0xd42a2a, orange: 0xff6a00, yellow: 0xf5c518, green: 0x2a9a4a, blue: 0x2357d9,
  purple: 0x7a3fc2, pink: 0xf28cb8, brown: 0x7a4b2a, gold: 0xc9a227, clear: 0xcfe7ef
};
const colourFor = name => {
  const n = String(name || '').toLowerCase();
  const hit = Object.keys(COLOURS).find(k => n.includes(k));
  return hit ? COLOURS[hit] : 0xff6a26;
};

async function load(file) {
  const ext = file.name.split('.').pop().toLowerCase();
  if (ext === 'stl') {
    const geo = new STLLoader().parse(await file.arrayBuffer());
    // Many STLs store blank normals; work them out from the shape instead.
    geo.deleteAttribute('normal');
    geo.computeVertexNormals();
    const g = new THREE.Group();
    g.add(new THREE.Mesh(geo));
    g.rotation.x = -Math.PI / 2;            // print files are Z-up
    return g;
  }
  if (ext === '3mf') {
    const g = new ThreeMFLoader().parse(await file.arrayBuffer());
    g.rotation.x = -Math.PI / 2;            // 3MF is Z-up too
    return g;
  }
  if (ext === 'obj') return new OBJLoader().parse(await file.text());
  return null;
}

// Returns a JPEG data URL, or null if the file can't be drawn.
export async function makeThumb(file, colourName) {
  const ext = file.name.split('.').pop().toLowerCase();
  if (!PREVIEWABLE.includes(ext)) return null;
  let renderer;
  lastError = '';
  lastStats = null;
  lastSize = null;
  try {
    const obj = await load(file);
    if (!obj) { lastError = 'file could not be read'; return null; }

    const mat = new THREE.MeshStandardMaterial({ color: colourFor(colourName), roughness: 0.55, metalness: 0.05 });
    obj.traverse(o => {
      if (o.isMesh) {
        o.material = mat;
        if (o.geometry && !o.geometry.attributes.normal) o.geometry.computeVertexNormals();
      }
    });

    // Centre the model and sit it on the bed.
    obj.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(obj);
    if (box.isEmpty()) { lastError = 'file has no shape in it'; return null; }
    const size = box.getSize(new THREE.Vector3());
    const centre = box.getCenter(new THREE.Vector3());
    lastStats = { ...measure(obj), height_mm: size.y };
    lastSize = Math.max(size.x, size.y, size.z);
    const wrap = new THREE.Group();
    obj.position.sub(new THREE.Vector3(centre.x, box.min.y, centre.z));
    wrap.add(obj);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x1e2024);
    scene.add(wrap);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x404348, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.position.set(1, 2, 1.5);
    scene.add(sun);

    // Camera from the front-right, above, framing the whole model.
    const radius = size.length() / 2;
    const cam = new THREE.PerspectiveCamera(30, 1, radius / 100, radius * 100);
    const dist = radius / Math.sin(THREE.MathUtils.degToRad(15)) * 1.15;
    const target = new THREE.Vector3(0, size.y / 2, 0);
    cam.position.copy(target).add(new THREE.Vector3(1, 0.8, 1.3).normalize().multiplyScalar(dist));
    cam.lookAt(target);

    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = SIZE;
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    renderer.setSize(SIZE, SIZE, false);
    renderer.render(scene, cam);
    const url = canvas.toDataURL('image/jpeg', 0.82);

    mat.dispose();
    obj.traverse(o => o.geometry && o.geometry.dispose());
    if (!url.startsWith('data:image/jpeg')) { lastError = 'this browser could not save the picture'; return null; }
    return url;
  } catch (e) {
    console.warn('Preview failed for', file.name, e);
    lastError = e && e.message ? e.message : String(e);
    return null;
  } finally {
    if (renderer) { renderer.dispose(); renderer.forceContextLoss(); }
  }
}
