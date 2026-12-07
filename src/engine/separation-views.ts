import * as THREE from 'three';
import type { Part, Vec3 } from '../types';
import { toWorldMesh, toBufferGeometry } from './index';

/** Three fixed, labeled orthographic views; only the selected source mesh is shown. */
export function createSeparationViews(part: Part): string {
  const output = document.createElement('canvas');
  output.width = 1200;
  output.height = 510;
  const context = output.getContext('2d');
  if (!context) throw Error('Could not create the model reference image.');
  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: false,
    preserveDrawingBuffer: true,
  });
  renderer.setSize(400, 390);
  renderer.setPixelRatio(1);
  renderer.setClearColor(0xf0f3f8);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene();
  const geometry = toBufferGeometry(toWorldMesh(part));
  geometry.computeBoundingBox();
  const box = geometry.boundingBox!;
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const material = new THREE.MeshStandardMaterial({
    color: 0x8798af,
    metalness: 0,
    roughness: 0.8,
  });
  const mesh = new THREE.Mesh(geometry, material);
  scene.add(mesh);
  const edgeGeometry = new THREE.EdgesGeometry(geometry, 35);
  const edgeMaterial = new THREE.LineBasicMaterial({
    color: 0x34445e,
    transparent: true,
    opacity: 0.5,
  });
  mesh.add(new THREE.LineSegments(edgeGeometry, edgeMaterial));
  scene.add(new THREE.HemisphereLight(0xffffff, 0x97a5bc, 2));
  const light = new THREE.DirectionalLight(0xffffff, 3);
  scene.add(light);
  const views: {
    name: string;
    direction: Vec3;
    up: Vec3;
    width: number;
    height: number;
    xLabel: string;
    yLabel: string;
  }[] = [
    {
      name: 'FRONT',
      direction: [0, -1, 0],
      up: [0, 0, 1],
      width: size.x,
      height: size.z,
      xLabel: `X: ${box.min.x.toFixed(1)} to ${box.max.x.toFixed(1)}`,
      yLabel: `Z: ${box.min.z.toFixed(1)} to ${box.max.z.toFixed(1)}`,
    },
    {
      name: 'RIGHT',
      direction: [1, 0, 0],
      up: [0, 0, 1],
      width: size.y,
      height: size.z,
      xLabel: `Y: ${box.min.y.toFixed(1)} to ${box.max.y.toFixed(1)}`,
      yLabel: `Z: ${box.min.z.toFixed(1)} to ${box.max.z.toFixed(1)}`,
    },
    {
      name: 'TOP',
      direction: [0, 0, 1],
      up: [0, 1, 0],
      width: size.x,
      height: size.y,
      xLabel: `X: ${box.min.x.toFixed(1)} to ${box.max.x.toFixed(1)}`,
      yLabel: `Y: ${box.min.y.toFixed(1)} to ${box.max.y.toFixed(1)}`,
    },
  ];
  context.fillStyle = '#f0f3f8';
  context.fillRect(0, 0, output.width, output.height);
  context.fillStyle = '#1d2940';
  context.font = 'bold 22px Arial';
  context.fillText(`SOURCE MESH · Z up · dimensions in millimeters`, 22, 30);
  try {
    views.forEach((view, i) => {
      const half = Math.max(view.height, (view.width * 390) / 400, 1) * 0.62;
      const camera = new THREE.OrthographicCamera(
        (-half * 400) / 390,
        (half * 400) / 390,
        half,
        -half,
        0.01,
        Math.max(10000, size.length() * 5),
      );
      camera.up.set(...view.up);
      const dir = new THREE.Vector3(...view.direction);
      camera.position.copy(center).addScaledVector(dir, Math.max(100, size.length() * 2));
      camera.lookAt(center);
      camera.updateProjectionMatrix();
      light.position
        .copy(camera.position)
        .add(new THREE.Vector3(-size.x * 0.5, -size.y * 0.5, size.z));
      renderer.render(scene, camera);
      context.drawImage(renderer.domElement, i * 400, 58);
      context.fillStyle = '#1d2940';
      context.font = 'bold 18px Arial';
      context.fillText(view.name, i * 400 + 18, 58);
      context.font = '15px Arial';
      context.fillText(`Horizontal ${view.xLabel} mm`, i * 400 + 18, 470);
      context.fillText(`Vertical ${view.yLabel} mm`, i * 400 + 18, 494);
      context.strokeStyle = '#c0cad9';
      context.beginPath();
      context.moveTo(i * 400, 45);
      context.lineTo(i * 400, 510);
      context.stroke();
    });
    return output.toDataURL('image/png');
  } finally {
    geometry.dispose();
    material.dispose();
    edgeGeometry.dispose();
    edgeMaterial.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
}
