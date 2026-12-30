import * as THREE from './vendor/three.module.js';

// Куб использует изображение конкретной плитки на каждой из шести граней.
// Внешняя геометрия и анимация существуют только пока плитка активна.
let renderer = null;
let canvas = null;
let scene = null;
let camera = null;
let cube = null;
let activeIcon = null;
let activeImage = null;
let activeTexture = null;
let activeBitmap = null;
let raf = 0;
let startTime = 0;
let lastFrame = 0;
let resizeObserver = null;
let hideTimer = 0;
let generation = 0;

const clock = new THREE.Clock();

function ensureRenderer() {
  if (renderer) return;

  canvas = document.createElement('canvas');
  canvas.className = 'liquid-head-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.opacity = '0';

  renderer = new THREE.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    powerPreference: 'low-power',
    premultipliedAlpha: false
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearColor(0x000000, 0);

  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(34, 1, 0.1, 20);
  camera.position.set(0, 0, 3.15);
  camera.lookAt(0, 0, 0);

  // Мягкий свет нужен только для ощущения объёма.
  scene.add(new THREE.HemisphereLight(0xffffff, 0x5b6478, 1.4));
  const key = new THREE.DirectionalLight(0xffffff, 1.5);
  key.position.set(-2, 3, 4);
  scene.add(key);
}

function resize() {
  if (!renderer || !activeIcon) return;
  const rect = activeIcon.getBoundingClientRect();
  const width = Math.max(1, Math.round(rect.width * 1.7));
  const height = Math.max(1, Math.round(rect.height * 1.7));
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
}

function disposeCube() {
  if (cube && scene) {
    scene.remove(cube);
    cube.traverse(object => {
      if (!object.isMesh) return;
      object.geometry.dispose();
      if (Array.isArray(object.material)) object.material.forEach(material => material.dispose());
      else object.material.dispose();
    });
  }
  cube = null;
  if (activeTexture) {
    activeTexture.dispose();
    activeTexture = null;
  }
  if (activeBitmap) {
    activeBitmap.close?.();
    activeBitmap = null;
  }
}

function createCube() {
  disposeCube();

  // Куб создаётся немедленно, не ожидая сеть или декодирование favicon.
  const placeholder = document.createElement('canvas');
  placeholder.width = 64;
  placeholder.height = 64;
  const ctx = placeholder.getContext('2d');
  const gradient = ctx.createLinearGradient(0, 0, 64, 64);
  gradient.addColorStop(0, '#9b7bff');
  gradient.addColorStop(1, '#36c5f0');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 64, 64);

  activeTexture = new THREE.CanvasTexture(placeholder);
  activeTexture.colorSpace = THREE.SRGBColorSpace;
  activeTexture.minFilter = THREE.LinearMipmapLinearFilter;
  activeTexture.magFilter = THREE.LinearFilter;
  activeTexture.generateMipmaps = true;

  // Небольшое скругление рёбер: делим каждую грань на сегменты
  // и слегка сдвигаем вершины к поверхности скруглённого куба.
  // UV-координаты и группы материалов BoxGeometry сохраняются,
  // поэтому изображение плитки остаётся на всех шести сторонах.
  const geometry = new THREE.BoxGeometry(1.08, 1.08, 1.08, 5, 5, 5);
  const position = geometry.attributes.position;
  const half = 1.08 / 2;
  const radius = 0.085;
  const inner = half - radius;
  const point = new THREE.Vector3();
  const core = new THREE.Vector3();
  const normal = new THREE.Vector3();

  for (let i = 0; i < position.count; i++) {
    point.fromBufferAttribute(position, i);
    core.set(
      THREE.MathUtils.clamp(point.x, -inner, inner),
      THREE.MathUtils.clamp(point.y, -inner, inner),
      THREE.MathUtils.clamp(point.z, -inner, inner)
    );
    normal.subVectors(point, core).normalize();
    point.copy(core).addScaledVector(normal, radius);
    position.setXYZ(i, point.x, point.y, point.z);
  }
  position.needsUpdate = true;
  geometry.computeVertexNormals();
  const materials = Array.from({ length: 6 }, () => new THREE.MeshBasicMaterial({
    map: activeTexture,
    color: 0xffffff,
    toneMapped: false
  }));

  cube = new THREE.Group();
  cube.add(new THREE.Mesh(geometry, materials));
  cube.scale.setScalar(0.08);
  cube.position.y = -0.08;
  scene.add(cube);
}

async function loadTileBitmap(image, imageUrl) {
  // Используем уже загруженный элемент <img>, а не повторный fetch().
  // Для favicon он теперь получает изображение через встроенный API Chrome
  // (extension://.../_favicon/), поэтому не зависит от CORS стороннего сайта.
  if (!image.complete || !image.naturalWidth) {
    await new Promise((resolve, reject) => {
      const onLoad = () => { cleanup(); resolve(); };
      const onError = () => { cleanup(); reject(new Error('Tile image failed to load: ' + (image.currentSrc || image.src || imageUrl))); };
      const cleanup = () => {
        image.removeEventListener('load', onLoad);
        image.removeEventListener('error', onError);
      };
      image.addEventListener('load', onLoad, { once: true });
      image.addEventListener('error', onError, { once: true });
      // Закрываем гонку: картинка могла загрузиться между проверкой и подпиской.
      if (image.complete) {
        cleanup();
        if (image.naturalWidth) resolve();
        else reject(new Error('Tile image has no decoded pixels: ' + (image.currentSrc || image.src || imageUrl)));
      }
    });
  }

  if (!image.naturalWidth || !image.naturalHeight) {
    throw new Error('Tile image has no usable dimensions: ' + (image.currentSrc || image.src || imageUrl));
  }

  const bitmap = await createImageBitmap(image);
  if (!bitmap.width || !bitmap.height) {
    bitmap.close?.();
    throw new Error('Decoded tile image is empty');
  }
  console.info('[Greeb] Tile texture decoded from tile image:', bitmap.width + 'x' + bitmap.height, image.currentSrc || image.src || imageUrl);
  return bitmap;
}

async function showHead(detail) {
  const icon = detail && detail.icon;
  const image = detail && detail.image;
  const imageUrl = detail && detail.imageUrl;
  if (!icon || !image) return;

  const myGeneration = ++generation;
  clearTimeout(hideTimer);
  if (activeImage && activeImage !== image) {
    activeImage.style.transition = 'opacity 190ms ease';
    activeImage.style.setProperty('opacity', '1', 'important');
  }
  activeIcon = icon;
  activeImage = image;
  image.style.transition = 'opacity 560ms ease';
  image.style.setProperty('opacity', '1', 'important');

  try {
    ensureRenderer();
    if (!icon.isConnected || activeIcon !== icon || myGeneration !== generation) return;

    // Сначала показываем сам куб. Загрузка текстуры теперь не может
    // заблокировать появление анимации.
    createCube();
    if (resizeObserver) resizeObserver.disconnect();
    resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(icon);
    if (canvas.parentElement !== icon) icon.appendChild(canvas);
    resize();
    canvas.style.opacity = '0';
    requestAnimationFrame(() => {
      if (activeIcon === icon && canvas) {
        canvas.style.opacity = '1';
        // Исходная картинка плавно уходит под куб по мере его увеличения.
        image.style.setProperty('opacity', '0.12', 'important');
      }
    });
    startTime = performance.now();
    lastFrame = 0;
    startLoop();

    // Текстуру подгружаем отдельно и применяем к уже работающему кубу.
    try {
      const bitmap = await loadTileBitmap(image, imageUrl);
      if (!icon.isConnected || activeIcon !== icon || myGeneration !== generation) {
        bitmap.close?.();
        return;
      }
      activeBitmap = bitmap;

      // Обрезаем только лишние поля по длинной стороне через UV,
      // не перерисовывая bitmap в canvas. Квадратная область заполняет грань.
      const aspect = bitmap.width / bitmap.height;
      activeTexture.image = bitmap;
      if (aspect > 1) {
        activeTexture.repeat.set(1 / aspect, 1);
        activeTexture.offset.set((1 - 1 / aspect) / 2, 0);
      } else if (aspect < 1) {
        activeTexture.repeat.set(1, aspect);
        activeTexture.offset.set(0, (1 - aspect) / 2);
      } else {
        activeTexture.repeat.set(1, 1);
        activeTexture.offset.set(0, 0);
      }
      activeTexture.needsUpdate = true;
    } catch (textureError) {
      console.error('[Greeb] Tile texture could not be loaded; cube remains visible:', textureError);
    }
  } catch (error) {
    console.error('[Greeb] 3D tile cube could not start:', error);
    canvas?.remove();
    activeIcon = null;
  }
}

function moveHead() {
  // Движение курсора не управляет кубом: вращение остаётся непрерывным и плавным.
}

function hideHead() {
  if (!activeIcon) return;
  const oldIcon = activeIcon;
  activeIcon = null;
  if (activeImage) {
    activeImage.style.transition = 'opacity 190ms ease';
    activeImage.style.setProperty('opacity', '1', 'important');
    activeImage = null;
  }
  generation++;
  if (canvas) canvas.style.opacity = '0';

  hideTimer = setTimeout(() => {
    if (activeIcon) return;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    if (resizeObserver) resizeObserver.disconnect();
    resizeObserver = null;
    if (canvas) canvas.remove();
    disposeCube();
    oldIcon?.classList.remove('cube-hover-active');
  }, 190);
}

function renderFrame(now) {
  raf = 0;
  if (!renderer || !activeIcon || !cube) return;

  const elapsed = (now - startTime) / 1000;
  const dt = lastFrame ? Math.min(0.05, (now - lastFrame) / 1000) : 1 / 60;
  lastFrame = now;

  // Упругий подъём: куб ускоряется вниз, мягко приземляется и снова взлетает.
  const bouncePhase = (elapsed * 1.22) % 1;
  const bounce = Math.pow(Math.max(0, Math.sin(bouncePhase * Math.PI)), 0.82);
  const settle = Math.exp(-elapsed * 5.2);
  const appear = 1 - settle;

  const impact = Math.pow(Math.max(0, Math.cos(bouncePhase * Math.PI * 2)), 18);
  const squashY = 1 - impact * 0.16;
  const stretchXZ = 1 + impact * 0.075;

  const targetScale = 0.08 + appear * 0.92;
  const scale = targetScale * (1 + bounce * 0.035);
  cube.scale.set(scale * stretchXZ, scale * squashY, scale * stretchXZ);
  cube.position.y = -0.13 + bounce * 0.34;

  // Несколько несинхронных осей дают живое кувыркание без резких рывков.
  cube.rotation.x += dt * 0.72;
  cube.rotation.y += dt * 1.08;
  cube.rotation.z += dt * 0.43;
  cube.rotation.x += Math.sin(elapsed * 1.7) * dt * 0.18;
  cube.rotation.z += Math.cos(elapsed * 1.3) * dt * 0.12;

  renderer.render(scene, camera);
  raf = requestAnimationFrame(renderFrame);
}

function startLoop() {
  if (!raf) raf = requestAnimationFrame(renderFrame);
}

window.addEventListener('resize', resize, { passive: true });

export { showHead, moveHead, hideHead };
