import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { getMesh } from '../engine';
import type { Axis, Part, Vec3 } from '../types';

export interface ViewportCutPlane {
  id: string;
  axis: Axis;
  offset: number;
  active?: boolean;
  label?: string;
}

export interface ViewportProps {
  parts: Part[];
  selectedIds: string[];
  onSelect: (ids: string[]) => void;
  onTransform: (id: string, position: Vec3, rotation: Vec3, scale: Vec3) => void;
  mode: 'select' | 'translate' | 'rotate' | 'scale';
  explosion: number;
  wireframe: boolean;
  showBed: boolean;
  bed: Vec3;
  view: 'perspective' | 'front' | 'top' | 'right';
  fitKey: number;
  sectionZ: number | null;
  cutPlanes?: ViewportCutPlane[];
}

type PartMesh = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
type Camera = THREE.PerspectiveCamera | THREE.OrthographicCamera;
interface ViewState {
  scene: THREE.Scene;
  renderer: THREE.WebGLRenderer;
  camera: Camera;
  perspective: THREE.PerspectiveCamera;
  orthographic: THREE.OrthographicCamera;
  orbit: OrbitControls;
  transform: TransformControls;
  content: THREE.Group;
  stage: THREE.Group;
  planes: THREE.Group;
  meshes: Map<string, PartMesh>;
  fit: () => void;
  updateSelection: () => void;
  resize: () => void;
  hasFit: boolean;
}

const rad = Math.PI / 180;
const deg = 180 / Math.PI;
const colors = { grid: 0x272f44, major: 0x404b64, accent: 0xa869ff, cyan: 0x4de6ed };

function disposeTree(root: THREE.Object3D) {
  root.traverse((object) => {
    const renderable = object as THREE.Mesh;
    renderable.geometry?.dispose();
    const materials = renderable.material;
    for (const material of Array.isArray(materials) ? materials : materials ? [materials] : []) {
      (material as THREE.MeshBasicMaterial).map?.dispose();
      material.dispose();
    }
  });
  root.clear();
}

function buildBed(stage: THREE.Group, bed: Vec3, visible: boolean) {
  disposeTree(stage);
  stage.visible = visible;
  const width = Math.max(10, bed[0]);
  const depth = Math.max(10, bed[1]);
  const extent = Math.ceil((Math.max(width, depth) * 1.7) / 10) * 10;
  const grid = new THREE.GridHelper(extent, Math.min(100, extent / 10), colors.major, colors.grid);
  grid.rotation.x = Math.PI / 2;
  grid.position.z = -0.35;
  const gridMaterial = grid.material as THREE.Material;
  gridMaterial.transparent = true;
  gridMaterial.opacity = 0.7;
  stage.add(grid);

  const points = [
    new THREE.Vector3(-width / 2, -depth / 2, 0),
    new THREE.Vector3(width / 2, -depth / 2, 0),
    new THREE.Vector3(width / 2, depth / 2, 0),
    new THREE.Vector3(-width / 2, depth / 2, 0),
  ];
  const border = new THREE.LineLoop(
    new THREE.BufferGeometry().setFromPoints(points),
    new THREE.LineBasicMaterial({ color: colors.accent, transparent: true, opacity: 0.8 }),
  );
  stage.add(border);
  const surface = new THREE.Mesh(
    new THREE.PlaneGeometry(width, depth),
    new THREE.MeshStandardMaterial({
      color: 0x202032,
      transparent: true,
      opacity: 0.28,
      roughness: 1,
      depthWrite: false,
    }),
  );
  surface.position.z = -0.45;
  surface.receiveShadow = true;
  stage.add(surface);

  const tickMaterial = new THREE.LineBasicMaterial({
    color: 0xbd8cfd,
    transparent: true,
    opacity: 0.75,
  });
  const tickPoints: THREE.Vector3[] = [];
  for (let x = -width / 2; x <= width / 2; x += 10) {
    tickPoints.push(
      new THREE.Vector3(x, -depth / 2, 0.1),
      new THREE.Vector3(x, -depth / 2 + 2, 0.1),
    );
  }
  stage.add(
    new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(tickPoints), tickMaterial),
  );
}

export default function Viewport(props: ViewportProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const stateRef = useRef<ViewState | null>(null);
  const current = useRef(props);
  current.current = props;
  const [error, setError] = useState('');
  const [triangles, setTriangles] = useState(0);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: 'high-performance',
      });
    } catch {
      setError(
        'The 3D viewport needs WebGL 2. Update your graphics driver and restart DABHAND. Your project remains available.',
      );
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setClearColor(0x111622, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.35;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.localClippingEnabled = true;
    renderer.domElement.setAttribute('aria-label', 'Interactive 3D assembly viewport');
    renderer.domElement.setAttribute('data-testid', 'viewport-canvas');
    renderer.domElement.style.cssText =
      'width:100%;height:100%;display:block;outline:none;touch-action:none;';
    renderer.domElement.tabIndex = 0;
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.fog = new THREE.Fog(0x121722, 700, 1700);
    const perspective = new THREE.PerspectiveCamera(36, 1, 0.1, 10000);
    perspective.up.set(0, 0, 1);
    perspective.position.set(220, -300, 205);
    const orthographic = new THREE.OrthographicCamera(-130, 130, 130, -130, 0.1, 10000);
    orthographic.up.set(0, 0, 1);
    const orbit = new OrbitControls(perspective, renderer.domElement);
    orbit.target.set(0, 0, 65);
    orbit.enableDamping = true;
    orbit.dampingFactor = 0.1;
    orbit.minDistance = 2;
    orbit.maxDistance = 5000;
    orbit.screenSpacePanning = true;
    orbit.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.DOLLY,
      RIGHT: THREE.MOUSE.PAN,
    };
    const transform = new TransformControls(perspective, renderer.domElement);
    transform.setSize(0.85);
    transform.setSpace('world');
    scene.add(transform.getHelper());

    const content = new THREE.Group();
    const stage = new THREE.Group();
    const planes = new THREE.Group();
    scene.add(content, stage, planes);
    scene.add(new THREE.HemisphereLight(0xe2ebff, 0x4b3f68, 2));
    const key = new THREE.DirectionalLight(0xdde9ff, 3.2);
    key.position.set(-140, -180, 300);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.left = -180;
    key.shadow.camera.right = 180;
    key.shadow.camera.top = 240;
    key.shadow.camera.bottom = -160;
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 900;
    key.shadow.bias = -0.00015;
    key.shadow.normalBias = 0.2;
    scene.add(key);
    const rim = new THREE.DirectionalLight(0xb38cff, 2.1);
    rim.position.set(90, 100, 180);
    scene.add(rim);
    const fill = new THREE.DirectionalLight(0x98dffb, 1.3);
    fill.position.set(200, -30, 50);
    scene.add(fill);

    const meshes = new Map<string, PartMesh>();
    const state: ViewState = {
      scene,
      renderer,
      camera: perspective,
      perspective,
      orthographic,
      orbit,
      transform,
      content,
      stage,
      planes,
      meshes,
      hasFit: false,
      resize: () => {
        const width = container.clientWidth || 1;
        const height = container.clientHeight || 1;
        renderer.setSize(width, height, false);
        perspective.aspect = width / height;
        perspective.updateProjectionMatrix();
        const halfHeight = (orthographic.top - orthographic.bottom) / 2;
        orthographic.left = (-halfHeight * width) / height;
        orthographic.right = (halfHeight * width) / height;
        orthographic.updateProjectionMatrix();
      },
      fit: () => {
        content.updateMatrixWorld(true);
        const box = new THREE.Box3();
        for (const mesh of meshes.values()) if (mesh.visible) box.expandByObject(mesh);
        if (box.isEmpty()) box.set(new THREE.Vector3(-35, -35, 0), new THREE.Vector3(35, 35, 80));
        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        const radius = Math.max(size.length() / 2, 10);
        const view = current.current.view;
        const aspect = (container.clientWidth || 1) / (container.clientHeight || 1);
        const direction =
          view === 'front'
            ? new THREE.Vector3(0, -1, 0)
            : view === 'right'
              ? new THREE.Vector3(1, 0, 0)
              : view === 'top'
                ? new THREE.Vector3(0, 0, 1)
                : new THREE.Vector3(1.2, -1.8, 1.05).normalize();
        const camera = view === 'perspective' ? perspective : orthographic;
        state.camera = camera;
        orbit.object = camera;
        transform.camera = camera;
        orbit.enableRotate = view === 'perspective';
        camera.up.set(0, view === 'top' ? 1 : 0, view === 'top' ? 0 : 1);
        // Leave the lower viewport clear for the assembly controls and AI composer.
        center.addScaledVector(camera.up, -radius * 0.34);
        const distance =
          ((radius / Math.sin(THREE.MathUtils.degToRad(perspective.fov / 2))) * 1.22) /
          Math.min(1, aspect);
        camera.position.copy(center).addScaledVector(direction, distance);
        camera.near = Math.max(0.01, distance / 1000);
        camera.far = Math.max(10000, distance * 10);
        camera.zoom = 1;
        const halfHeight = Math.max(radius * 1.18, (radius * 1.18) / aspect);
        orthographic.top = halfHeight;
        orthographic.bottom = -halfHeight;
        orthographic.left = -halfHeight * aspect;
        orthographic.right = halfHeight * aspect;
        orbit.target.copy(center);
        camera.lookAt(center);
        camera.updateProjectionMatrix();
        orbit.update();
        state.hasFit = true;
      },
      updateSelection: () => {
        const { selectedIds, mode, explosion, parts } = current.current;
        for (const [id, mesh] of meshes) {
          const selected = selectedIds.includes(id);
          mesh.material.emissive.setHex(selected ? 0x0d535c : 0x000000);
          mesh.material.emissiveIntensity = selected ? 0.22 : 0;
          const edge = mesh.children[0] as
            THREE.LineSegments<THREE.EdgesGeometry, THREE.LineBasicMaterial> | undefined;
          if (edge) {
            edge.material.color.setHex(selected ? colors.cyan : 0x151b29);
            edge.material.opacity = selected ? 1 : 0.38;
            edge.renderOrder = selected ? 2 : 0;
          }
        }
        const selected = parts.find((part) => part.id === selectedIds[0]);
        const selectedMesh = selected && meshes.get(selected.id);
        if (
          mode !== 'select' &&
          selectedIds.length === 1 &&
          selectedMesh?.visible &&
          !selected?.locked &&
          explosion === 0
        ) {
          transform.setMode(mode);
          transform.attach(selectedMesh);
        } else transform.detach();
      },
    };
    stateRef.current = state;
    let lastTransform = 0;
    transform.addEventListener('dragging-changed', (event) => {
      orbit.enabled = !event.value;
    });
    transform.addEventListener('mouseUp', () => {
      lastTransform = performance.now();
      const object = transform.object;
      if (!object) return;
      const scale = object.scale.toArray().map((value) => Math.max(0.01, Math.abs(value))) as Vec3;
      current.current.onTransform(
        object.userData.partId,
        object.position.toArray() as Vec3,
        [object.rotation.x * deg, object.rotation.y * deg, object.rotation.z * deg],
        scale,
      );
    });

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let pointerStart: { x: number; y: number; button: number } | null = null;
    const onPointerDown = (event: PointerEvent) => {
      pointerStart = { x: event.clientX, y: event.clientY, button: event.button };
    };
    const onPointerUp = (event: PointerEvent) => {
      if (
        !pointerStart ||
        pointerStart.button !== 0 ||
        transform.dragging ||
        performance.now() - lastTransform < 100
      )
        return;
      const moved = Math.hypot(event.clientX - pointerStart.x, event.clientY - pointerStart.y);
      pointerStart = null;
      if (moved > 4) return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.set(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(pointer, state.camera);
      const hits = raycaster.intersectObjects(
        [...meshes.values()].filter((mesh) => mesh.visible),
        false,
      );
      const hit = hits.find(
        (item) =>
          current.current.sectionZ === null || item.point.z <= current.current.sectionZ + 0.001,
      );
      const id = hit?.object.userData.partId as string | undefined;
      if (id) {
        const previous = current.current.selectedIds;
        const multi = event.ctrlKey || event.metaKey || event.shiftKey;
        current.current.onSelect(
          multi
            ? previous.includes(id)
              ? previous.filter((value) => value !== id)
              : [...previous, id]
            : [id],
        );
      } else if (!event.ctrlKey && !event.shiftKey && !event.metaKey) current.current.onSelect([]);
    };
    const onDoubleClick = () => state.fit();
    const onContextMenu = (event: MouseEvent) => event.preventDefault();
    const onContextLost = (event: Event) => {
      event.preventDefault();
      setError(
        'The graphics context was interrupted. Save the project and restart DABHAND to restore the viewport.',
      );
    };
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);
    renderer.domElement.addEventListener('dblclick', onDoubleClick);
    renderer.domElement.addEventListener('contextmenu', onContextMenu);
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    const observer = new ResizeObserver(state.resize);
    observer.observe(container);
    state.resize();
    renderer.setAnimationLoop(() => {
      orbit.update();
      renderer.render(scene, state.camera);
    });

    return () => {
      stateRef.current = null;
      observer.disconnect();
      renderer.setAnimationLoop(null);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('dblclick', onDoubleClick);
      renderer.domElement.removeEventListener('contextmenu', onContextMenu);
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      transform.detach();
      transform.dispose();
      orbit.dispose();
      disposeTree(content);
      disposeTree(stage);
      disposeTree(planes);
      key.shadow.map?.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, []);

  useEffect(() => {
    const state = stateRef.current;
    if (!state) return;
    state.transform.detach();
    disposeTree(state.content);
    state.meshes.clear();
    let totalTriangles = 0;
    const center = new THREE.Vector3();
    const visibleParts = props.parts.filter((part) => part.visible);
    for (const part of visibleParts) center.add(new THREE.Vector3(...part.position));
    center.divideScalar(visibleParts.length || 1);
    for (const part of props.parts) {
      try {
        const data = getMesh(part);
        let geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(data.positions, 3));
        geometry.setIndex(data.indices);
        if (data.indices.length < 300_000) {
          const indexed = geometry;
          geometry = toCreasedNormals(indexed, 40 * rad);
          indexed.dispose();
        } else geometry.computeVertexNormals();
        geometry.computeBoundingBox();
        const material = new THREE.MeshStandardMaterial({
          color: part.color || '#d4dde7',
          metalness: 0.32,
          roughness: 0.34,
          wireframe: props.wireframe,
          side: THREE.FrontSide,
          clippingPlanes:
            props.sectionZ === null
              ? []
              : [new THREE.Plane(new THREE.Vector3(0, 0, -1), props.sectionZ)],
          clipShadows: true,
        });
        const mesh: PartMesh = new THREE.Mesh(geometry, material);
        mesh.name = part.name;
        mesh.userData.partId = part.id;
        mesh.position.fromArray(part.position);
        mesh.rotation.set(part.rotation[0] * rad, part.rotation[1] * rad, part.rotation[2] * rad);
        mesh.scale.fromArray(part.scale);
        if (props.explosion > 0) {
          const direction = mesh.position.clone().sub(center);
          if (direction.lengthSq() < 0.001) direction.set(0, 0, 1);
          direction.normalize();
          mesh.position.addScaledVector(direction, props.explosion * 45);
        }
        mesh.visible = part.visible;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        const edgeMaterial = new THREE.LineBasicMaterial({
          color: 0x151b29,
          transparent: true,
          opacity: 0.38,
        });
        edgeMaterial.clippingPlanes = material.clippingPlanes;
        const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 32), edgeMaterial);
        mesh.add(edges);
        state.content.add(mesh);
        state.meshes.set(part.id, mesh);
        if (part.visible) totalTriangles += data.indices.length / 3;
      } catch (cause) {
        setError(
          `Could not display ${part.name}: ${cause instanceof Error ? cause.message : 'invalid geometry'}`,
        );
      }
    }
    setTriangles(totalTriangles);
    state.updateSelection();
    if (!state.hasFit) state.fit();
  }, [props.parts, props.explosion]);

  useEffect(() => {
    stateRef.current?.updateSelection();
  }, [props.selectedIds, props.mode, props.explosion]);
  useEffect(() => {
    const state = stateRef.current;
    if (!state) return;
    const planes =
      props.sectionZ === null ? [] : [new THREE.Plane(new THREE.Vector3(0, 0, -1), props.sectionZ)];
    for (const mesh of state.meshes.values()) {
      mesh.material.wireframe = props.wireframe;
      mesh.material.clippingPlanes = planes;
      mesh.material.needsUpdate = true;
      const edges = mesh.children[0] as
        THREE.LineSegments<THREE.EdgesGeometry, THREE.LineBasicMaterial> | undefined;
      if (edges) {
        edges.material.clippingPlanes = planes;
        edges.material.needsUpdate = true;
      }
    }
  }, [props.wireframe, props.sectionZ]);
  useEffect(() => {
    const state = stateRef.current;
    if (state) buildBed(state.stage, props.bed, props.showBed);
  }, [props.bed, props.showBed]);
  useEffect(() => {
    const state = stateRef.current;
    if (!state) return;
    disposeTree(state.planes);
    if (!props.cutPlanes?.length) return;
    state.content.updateMatrixWorld(true);
    const bounds = new THREE.Box3();
    for (const mesh of state.meshes.values()) bounds.expandByObject(mesh);
    if (bounds.isEmpty()) return;
    const center = bounds.getCenter(new THREE.Vector3());
    const size = bounds.getSize(new THREE.Vector3());
    const axisColors = { x: 0xec949e, y: 0x6de0bb, z: 0xbb91ff };
    for (const cut of props.cutPlanes) {
      if (!Number.isFinite(cut.offset)) continue;
      const cutGroup = new THREE.Group();
      cutGroup.position.copy(center);
      cutGroup.position[cut.axis] = cut.offset;
      const width = Math.max(12, (cut.axis === 'x' ? size.z : size.x) * 1.16);
      const height = Math.max(12, (cut.axis === 'y' ? size.z : size.y) * 1.16);
      const plane = new THREE.Mesh(
        new THREE.PlaneGeometry(width, height),
        new THREE.MeshBasicMaterial({
          color: axisColors[cut.axis],
          transparent: true,
          opacity: cut.active ? 0.18 : 0.075,
          side: THREE.DoubleSide,
          depthWrite: false,
        }),
      );
      if (cut.axis === 'x') cutGroup.rotation.y = Math.PI / 2;
      if (cut.axis === 'y') cutGroup.rotation.x = Math.PI / 2;
      const border = new THREE.LineSegments(
        new THREE.EdgesGeometry(plane.geometry),
        new THREE.LineBasicMaterial({
          color: axisColors[cut.axis],
          transparent: true,
          opacity: cut.active ? 0.95 : 0.5,
          depthWrite: false,
        }),
      );
      cutGroup.add(plane, border);
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 64;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#131827e8';
        ctx.fillRect(0, 0, 320, 64);
        ctx.fillStyle = `#${axisColors[cut.axis].toString(16)}`;
        ctx.font = '500 24px Segoe UI, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(
          cut.label || `${cut.axis.toUpperCase()} = ${cut.offset.toFixed(1)} mm`,
          160,
          33,
          300,
        );
        const texture = new THREE.CanvasTexture(canvas);
        texture.colorSpace = THREE.SRGBColorSpace;
        const label = new THREE.Sprite(
          new THREE.SpriteMaterial({
            map: texture,
            transparent: true,
            depthTest: false,
            depthWrite: false,
          }),
        );
        const scale = Math.max(12, size.length() * 0.19);
        label.scale.set(scale, scale / 5, 1);
        label.position.set(width / 2, height / 2, 0.1);
        label.renderOrder = 10;
        cutGroup.add(label);
      }
      state.planes.add(cutGroup);
    }
  }, [props.cutPlanes, props.parts]);
  useEffect(() => {
    stateRef.current?.fit();
  }, [props.view, props.fitKey]);

  return (
    <div
      className="viewport-canvas"
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        minHeight: 200,
        overflow: 'hidden',
        background: 'radial-gradient(ellipse at 50% 42%, #252d42 0%, #151b29 48%, #11151e 100%)',
      }}
    >
      <div ref={containerRef} style={{ position: 'absolute', inset: 0 }} />
      <div
        style={{
          position: 'absolute',
          left: 18,
          top: 16,
          color: '#8490a8',
          fontSize: 10,
          letterSpacing: '0.14em',
          pointerEvents: 'none',
          textTransform: 'uppercase',
        }}
      >
        {props.view === 'perspective' ? 'Perspective' : `${props.view} · orthographic`}{' '}
        <span style={{ color: '#444f65', margin: '0 6px' }}>/</span> {triangles.toLocaleString()}{' '}
        triangles
      </div>
      <div
        style={{
          position: 'absolute',
          right: 20,
          top: 18,
          width: 54,
          height: 54,
          pointerEvents: 'none',
          opacity: 0.8,
        }}
        aria-hidden="true"
      >
        <svg viewBox="0 0 64 64" width="54" height="54">
          <path
            d="M32 8 53 20 53 44 32 56 11 44 11 20Z"
            fill="#20283b"
            stroke="#6c7994"
            strokeWidth="1.1"
          />
          <path
            d="M11 20 32 32 53 20M32 32V56M32 8V32"
            fill="none"
            stroke="#6c7994"
            strokeWidth="1.1"
          />
          <text x="22" y="22" fill="#b4c4de" fontSize="8" fontFamily="sans-serif">
            Z
          </text>
          <text x="17" y="42" fill="#a5b5d0" fontSize="8" fontFamily="sans-serif">
            Y
          </text>
          <text x="40" y="42" fill="#c7d7ee" fontSize="8" fontFamily="sans-serif">
            X
          </text>
        </svg>
      </div>
      <div
        style={{
          position: 'absolute',
          bottom: 20,
          left: 18,
          width: 62,
          height: 62,
          pointerEvents: 'none',
        }}
        aria-hidden="true"
      >
        <svg viewBox="0 0 70 70" width="62" height="62">
          <path d="M24 47H55" stroke="#e88a8d" strokeWidth="2" />
          <path d="M24 47 11 59" stroke="#72bde9" strokeWidth="2" />
          <path d="M24 47V14" stroke="#76dfb4" strokeWidth="2" />
          <circle cx="24" cy="47" r="3" fill="#a7bad0" />
          <text x="58" y="51" fill="#e88a8d" fontSize="10">
            X
          </text>
          <text x="2" y="67" fill="#72bde9" fontSize="10">
            Y
          </text>
          <text x="20" y="10" fill="#76dfb4" fontSize="10">
            Z
          </text>
        </svg>
      </div>
      <div
        style={{
          position: 'absolute',
          bottom: 16,
          right: 18,
          display: 'flex',
          gap: 14,
          color: '#78869f',
          fontSize: 10,
          pointerEvents: 'none',
        }}
      >
        <span>{props.view === 'perspective' ? 'Drag to orbit' : 'Orthographic view'}</span>
        <span>Right-drag to pan</span>
        <span>Scroll to zoom</span>
      </div>
      {props.explosion > 0 && props.mode !== 'select' && (
        <div
          style={{
            position: 'absolute',
            bottom: 45,
            left: '50%',
            transform: 'translateX(-50%)',
            color: '#e8d5b3',
            background: '#302b2bcc',
            padding: '8px 12px',
            border: '1px solid #645142',
            borderRadius: 6,
            fontSize: 11,
            whiteSpace: 'nowrap',
          }}
        >
          Return explosion to 0 to transform components
        </div>
      )}
      {props.sectionZ !== null && (
        <div
          style={{
            position: 'absolute',
            top: 44,
            left: 18,
            color: '#d4b9fa',
            fontSize: 11,
            pointerEvents: 'none',
          }}
        >
          Section at Z {props.sectionZ.toFixed(1)} mm · visual inspection
        </div>
      )}
      {error && (
        <div
          role="alert"
          style={{
            position: 'absolute',
            bottom: 55,
            left: 20,
            right: 20,
            padding: '12px 16px',
            borderRadius: 8,
            border: '1px solid #915c5c',
            background: '#352128ed',
            color: '#ffd6d6',
            fontSize: 12,
          }}
        >
          {error}
          <button
            onClick={() => setError('')}
            style={{
              marginLeft: 12,
              background: 'none',
              color: '#ffd6d6',
              border: 0,
              cursor: 'pointer',
            }}
            aria-label="Dismiss viewport error"
          >
            ×
          </button>
        </div>
      )}
    </div>
  );
}
