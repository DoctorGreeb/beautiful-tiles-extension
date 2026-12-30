# Third-party assets and licenses

## Vitruvian 3D head

The interactive head is loaded from the public repository:

- Asset: `godot_project/vitruvian_head.glb`
- Source: https://github.com/ibrews/VitruvianGodot
- Asset license: CC0 1.0 (public domain), as stated in that project's `NOTICE.md`.
- Character base: Vitruvian / Antonia Polygon, distributed through CharMorph-Vitruvian.

The extension applies each tile's own image as the GLTF skin material's base-color texture. The GLB includes 26 facial morph targets, including `Jaw_Lower`, `Mouth_Large_Opened`, and speech visemes.

## Three.js

The local renderer dependencies in `vendor/` are from Three.js r174:

- https://github.com/mrdoob/three.js
- License: MIT (license header included in each source file).
