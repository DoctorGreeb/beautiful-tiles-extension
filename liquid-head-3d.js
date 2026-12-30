import * as THREE from './vendor/three.module.js';
import { GLTFLoader } from './vendor/GLTFLoader.js';

const MODEL_URL = 'https://raw.githubusercontent.com/ibrews/VitruvianGodot/main/godot_project/vitruvian_head.glb';
const MORPH_JAW = 'Jaw_Lower';
const MORPH_OPEN = 'Mouth_Large_Opened';

let renderer = null;
let canvas = null;
let activeIcon = null;
let activePivot = null;
let activeMeshes = [];
let tileTexture = null;
let raf = 0;
let lastFrame = 0;
let mouthValue = 0;
let lookX = 0;
let lookY = 0;
let targetLookX = 0;
let targetLookY = 0;
let modelPromise = null;
let baseModel = null;
let scene = null;
let camera = null;
let resizeObserver = null;

function loadModel() {
  if (!modelPromise) {
    modelPromise = fetch(MODEL_URL, { cache: 'force-cache' })
      .then(response => {
        if (!response.ok) throw new Error('Не удалось загрузить 3D-модель: HTTP ' + response.status);
        return response.arrayBuffer();
      })
      .then(buffer => new Promise((resolve, reject) => {
        new GLTFLoader().parse(buffer, '', gltf => resolve(gltf.scene), reject);
      }))
      .then(model => {
        // В GLB уже есть 26 настоящих FACS blendshape-морфов.
        // Подгоняем модель один раз, а затем клонируем её для каждой плитки.
        // GLB уже ориентирован правильно: Y — вверх, лицо смотрит вдоль +Z.
        // Не вращаем модель: камера находится перед лицом на оси +Z.
        model.rotation.set(0, 0, 0);
        model.updateMatrixWorld(true);
        const bounds = new THREE.Box3().setFromObject(model);
        const center = bounds.getCenter(new THREE.Vector3());
        const size = bounds.getSize(new THREE.Vector3());
        const scale = 1.72 / Math.max(size.y, 0.001);
        model.scale.setScalar(scale);
        model.position.set(-center.x * scale, -center.y * scale, -center.z * scale);
        model.updateMatrixWorld(true);
        return model;
      });
  }
  return modelPromise;
}

function ensureRenderer() {
  if (renderer) return;
  canvas = document.createElement('canvas');
  canvas.className = 'liquid-head-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  renderer = new THREE.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    powerPreference: 'low-power',
    premultipliedAlpha: false
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.35));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.18;

  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(36, 1, 0.1, 30);
  camera.position.set(0, 0, 2.85);
  camera.lookAt(0, 0, 0);

  scene.add(new THREE.HemisphereLight(0xeaf2ff, 0x574b50, 2.05));
  const key = new THREE.DirectionalLight(0xffffff, 2.5);
  key.position.set(-2.2, 2.8, 3.2);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xa9c9ff, 1.15);
  fill.position.set(2.5, 0.2, 2.0);
  scene.add(fill);
  const rim = new THREE.DirectionalLight(0xffd5c6, 1.0);
  rim.position.set(0.5, 1.4, -2.0);
  scene.add(rim);
}

function applyTileTexture(model, image) {
  if (tileTexture) {
    tileTexture.dispose();
    tileTexture = null;
  }
  if (!image || !image.complete || !image.naturalWidth) return;

  tileTexture = new THREE.Texture(image);
  tileTexture.colorSpace = THREE.SRGBColorSpace;
  tileTexture.flipY = true;
  tileTexture.wrapS = THREE.ClampToEdgeWrapping;
  tileTexture.wrapT = THREE.ClampToEdgeWrapping;
  tileTexture.minFilter = THREE.LinearMipmapLinearFilter;
  tileTexture.magFilter = THREE.LinearFilter;
  tileTexture.generateMipmaps = true;
  tileTexture.needsUpdate = true;

  model.traverse(object => {
    if (!object.isMesh) return;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      if (!material) continue;
      if (material.name === 'VitSkin') {
        // На кожу натягивается ИМЕННО изображение этой плитки.
        // Убираем металлический/хромовый отклик и vertex tint.
        material.map = tileTexture;
        material.color.set(0xffffff);
        material.vertexColors = false;
        material.metalness = 0;
        material.roughness = 0.88;
        material.normalMap = null;
        material.roughnessMap = null;
        material.metalnessMap = null;

        // У исходной модели UV0 — развёртка человеческой кожи.
        // Для изображения плитки используем отдельную фронтальную проекцию
        // по координатам самой головы, а не пытаемся растянуть квадрат по UV-островам.
        material.onBeforeCompile = shader => {
          shader.vertexShader = shader.vertexShader.replace(
            '#include <common>',
            '#include <common>\\nvarying vec2 vTileProjectionUv;\\nvarying float vTileFrontMask;'
          );
          shader.vertexShader = shader.vertexShader.replace(
            '#include <project_vertex>',
            `// Координаты после morph targets: текстура двигается вместе с лицом и челюстью.
            vTileProjectionUv = vec2(
              0.5 + transformed.x / 0.2758,
              (transformed.y - 1.4701) / 0.2758
            );
            vTileFrontMask = smoothstep(-0.035, 0.045, transformed.z);
            #include <project_vertex>`
          );
          shader.fragmentShader = shader.fragmentShader.replace(
            '#include <common>',
            '#include <common>\\nvarying vec2 vTileProjectionUv;\\nvarying float vTileFrontMask;'
          );
          shader.fragmentShader = shader.fragmentShader.replace(
            '#include <map_fragment>',
            `#ifdef USE_MAP
              vec2 tileUv = clamp(vTileProjectionUv, vec2(0.001), vec2(0.999));
              vec4 tileColor = texture2D(map, tileUv);
              diffuseColor.rgb = mix(diffuseColor.rgb, tileColor.rgb, vTileFrontMask);
            #endif`
          );
        };
        material.customProgramCacheKey = () => 'greeb-tile-front-projection-v2';
        material.needsUpdate = true;
      }
    }
  });
}

function collectMorphMeshes(model) {
  const result = [];
  model.traverse(object => {
    if (object.isMesh && object.morphTargetDictionary && object.morphTargetInfluences) {
      result.push(object);
    }
  });
  return result;
}

function setMorph(name, value) {
  for (const mesh of activeMeshes) {
    const index = mesh.morphTargetDictionary[name];
    if (index !== undefined) mesh.morphTargetInfluences[index] = value;
  }
}

function resize() {
  if (!renderer || !activeIcon) return;
  const rect = activeIcon.getBoundingClientRect();
  const width = Math.max(1, Math.round(rect.width * 1.3));
  const height = Math.max(1, Math.round(rect.height * 1.3));
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
}

async function showHead(detail) {
  const icon = detail && detail.icon;
  if (!icon) return;
  activeIcon = icon;

  try {
    ensureRenderer();
    const base = await loadModel();
    // Если курсор уже ушёл с плитки, не показываем запоздавшую модель.
    if (!icon.isConnected || activeIcon !== icon) return;

    if (activePivot) scene.remove(activePivot);
    if (tileTexture) {
      tileTexture.dispose();
      tileTexture = null;
    }

    const model = base.clone(true);
    activePivot = new THREE.Group();
    activePivot.add(model);
    scene.add(activePivot);
    activeMeshes = collectMorphMeshes(model);
    applyTileTexture(model, detail.image);

    activeIcon = icon;
    if (canvas.parentElement !== icon) icon.appendChild(canvas);
    resize();
    mouthValue = 0;
    lastFrame = 0;
    startLoop();
  } catch (error) {
    console.error('[Greeb] 3D head load failed:', error);
    canvas?.remove();
    activeIcon = null;
  }
}

function moveHead(detail) {
  if (!activeIcon || !detail) return;
  targetLookX = (detail.x - 0.5) * 0.8;
  targetLookY = (detail.y - 0.5) * 0.55;
}

function hideHead() {
  targetLookX = 0;
  targetLookY = 0;
  activeIcon = null;
  // Даём плавно исчезнуть и не держим рендер постоянно.
  setTimeout(() => {
    if (activeIcon) return;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    if (canvas) canvas.remove();
    if (activePivot && scene) scene.remove(activePivot);
    activePivot = null;
    activeMeshes = [];
    if (tileTexture) {
      tileTexture.dispose();
      tileTexture = null;
    }
  }, 180);
}

function renderFrame(now) {
  raf = 0;
  if (!renderer || !activeIcon || !activePivot) return;

  const dt = lastFrame ? Math.min(0.06, (now - lastFrame) / 1000) : 1 / 60;
  lastFrame = now;

  const raw = Math.max(0, Math.min(1, Number(window.__gmtMouthLevel) || 0));
  const attack = 1 - Math.exp(-dt * 25);
  const release = 1 - Math.exp(-dt * 8);
  mouthValue += (raw - mouthValue) * (raw > mouthValue ? attack : release);

  // Два полноценных morph target-а: опускание челюсти и широкое раскрытие рта.
  // Дополнительный запас амплитуды делает движение заметным даже на маленькой плитке.
  const jaw = Math.min(1.18, mouthValue * 1.28);
  const open = Math.min(1.12, mouthValue * 1.08);
  setMorph(MORPH_JAW, jaw);
  setMorph(MORPH_OPEN, open);
  setMorph('aa_02', mouthValue * 0.34);

  lookX += (targetLookX - lookX) * (1 - Math.exp(-dt * 7));
  lookY += (targetLookY - lookY) * (1 - Math.exp(-dt * 7));
  activePivot.rotation.y = -lookX;
  activePivot.rotation.x = lookY;

  resize();
  renderer.render(scene, camera);
  raf = requestAnimationFrame(renderFrame);
}

function startLoop() {
  if (!raf) raf = requestAnimationFrame(renderFrame);
}

window.addEventListener('resize', resize, { passive: true });

export { showHead, moveHead, hideHead };
