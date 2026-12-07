import {
  BoxGeometry,
  BufferGeometry,
  CylinderGeometry,
  Euler,
  Float32BufferAttribute,
  Matrix4,
  Quaternion,
  SphereGeometry,
  TorusGeometry,
  Vector3,
} from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import ManifoldModule from 'manifold-3d';
import wasmUrl from 'manifold-3d/manifold.wasm?url';
import type { Analysis, Axis, Connector, MeshData, Part, Vec3 } from '../types';

type Kernel = Awaited<ReturnType<typeof ManifoldModule>>;
type Solid = ReturnType<Kernel['Manifold']['cube']>;
let kernel: Kernel | undefined;
let initialization: Promise<void> | undefined;
const MAX_TRIANGLES = 2_000_000;
const axisIndex = (axis: Axis) => ({ x: 0, y: 1, z: 2 })[axis];
const uid = () => crypto.randomUUID();

/** Pass wasmBinary in Node tests; the desktop renderer uses Vite's local WASM asset. */
export function initializeEngine(wasmBinary?: Uint8Array): Promise<void> {
  if (!initialization)
    initialization = (async () => {
      // Emscripten supports wasmBinary although the package's narrow type omits it.
      const options = { locateFile: () => wasmUrl, ...(wasmBinary ? { wasmBinary } : {}) };
      kernel = await ManifoldModule(options);
      kernel.setup();
    })().catch((error) => {
      initialization = undefined;
      throw error;
    });
  return initialization;
}

export function ensureKernel(): Kernel {
  if (!kernel) throw new Error('The geometry engine is still loading. Try again in a moment.');
  return kernel;
}

function finiteVector(value: Vec3, label: string, positive = false) {
  if (
    !Array.isArray(value) ||
    value.length !== 3 ||
    value.some((v) => !Number.isFinite(v) || Math.abs(v) > 1e6 || (positive && v <= 0))
  ) {
    throw new Error(`${label} must contain three ${positive ? 'positive ' : ''}finite dimensions.`);
  }
}

function validateMesh(mesh: MeshData) {
  if (
    !mesh.positions.length ||
    mesh.positions.length % 3 ||
    !mesh.indices.length ||
    mesh.indices.length % 3
  ) {
    throw new Error('Mesh data must contain vertices and complete triangles.');
  }
  if (mesh.indices.length / 3 > MAX_TRIANGLES)
    throw new Error(
      'This mesh exceeds the two-million-triangle limit. Simplify it before importing.',
    );
  if (mesh.positions.some((v) => !Number.isFinite(v) || Math.abs(v) > 1e6))
    throw new Error('The mesh contains invalid coordinates.');
  const count = mesh.positions.length / 3;
  if (mesh.indices.some((i) => !Number.isInteger(i) || i < 0 || i >= count))
    throw new Error('The mesh contains an invalid triangle index.');
}

/** Weld coincident positions; STL does not carry shared vertex topology. */
export function weldMesh(mesh: MeshData, tolerance = 1e-6): MeshData {
  validateMesh(mesh);
  const positions: number[] = [];
  const map = new Map<string, number>();
  const remap: number[] = [];
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const key = mesh.positions
      .slice(i, i + 3)
      .map((v) => Math.round(v / tolerance))
      .join(',');
    let index = map.get(key);
    if (index === undefined) {
      index = positions.length / 3;
      positions.push(...mesh.positions.slice(i, i + 3));
      map.set(key, index);
    }
    remap.push(index);
  }
  return { positions, indices: mesh.indices.map((i) => remap[i]) };
}

function fromGeometry(geometry: BufferGeometry): MeshData {
  try {
    const positions = Array.from(geometry.getAttribute('position').array);
    const indices = geometry.index
      ? Array.from(geometry.index.array)
      : Array.from({ length: positions.length / 3 }, (_, i) => i);
    const mesh = weldMesh({ positions, indices });
    // Sphere poles and cylinder centers can duplicate a position in one face.
    mesh.indices = mesh.indices.filter((_, i, all) => {
      const j = Math.floor(i / 3) * 3;
      return all[j] !== all[j + 1] && all[j] !== all[j + 2] && all[j + 1] !== all[j + 2];
    });
    return mesh;
  } finally {
    geometry.dispose();
  }
}

const primitiveCache = new Map<string, MeshData>();
/** Local-space triangulation, always centred at the origin. */
export function getMesh(part: Part): MeshData {
  if (part.mesh) {
    validateMesh(part.mesh);
    return part.mesh;
  }
  if (!part.primitive) throw new Error(`${part.name} has no geometry.`);
  const { kind, size } = part.primitive;
  finiteVector(size, 'Primitive size', true);
  const key = `${kind}:${size.join(',')}`;
  const cached = primitiveCache.get(key);
  if (cached) return cached;
  let geometry: BufferGeometry;
  if (kind === 'box') geometry = new BoxGeometry(...size);
  else if (kind === 'sphere')
    geometry = new SphereGeometry(1, 32, 20).scale(size[0] / 2, size[1] / 2, size[2] / 2);
  else if (kind === 'cylinder' || kind === 'cone') {
    geometry = new CylinderGeometry(kind === 'cone' ? 0 : 1, 1, 1, 48, 1, false);
    geometry.rotateX(Math.PI / 2).scale(size[0] / 2, size[1] / 2, size[2]);
  } else if (kind === 'torus') {
    geometry = new TorusGeometry(0.35, 0.15, 20, 48).scale(size[0], size[1], size[2] / 0.3);
  } else throw new Error('Unsupported primitive.');
  const mesh = fromGeometry(geometry);
  if (primitiveCache.size > 300) primitiveCache.clear();
  primitiveCache.set(key, mesh);
  return mesh;
}

export function toWorldMesh(part: Part): MeshData {
  finiteVector(part.position, 'Position');
  finiteVector(part.rotation, 'Rotation');
  finiteVector(part.scale, 'Scale');
  if (part.scale.some((v) => Math.abs(v) < 1e-6)) throw new Error('Scale cannot be zero.');
  const mesh = getMesh(part);
  const rotation = new Quaternion().setFromEuler(
    new Euler(...(part.rotation.map((v) => (v * Math.PI) / 180) as Vec3), 'XYZ'),
  );
  const matrix = new Matrix4().compose(
    new Vector3(...part.position),
    rotation,
    new Vector3(...part.scale),
  );
  const point = new Vector3();
  const positions: number[] = [];
  for (let i = 0; i < mesh.positions.length; i += 3) {
    point.fromArray(mesh.positions, i).applyMatrix4(matrix);
    positions.push(point.x, point.y, point.z);
  }
  const indices = [...mesh.indices];
  if (matrix.determinant() < 0)
    for (let i = 0; i < indices.length; i += 3)
      [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
  return { positions, indices };
}

export function solidFromMesh(mesh: MeshData): Solid {
  const k = ensureKernel();
  const welded = weldMesh(mesh);
  const input = new k.Mesh({
    numProp: 3,
    vertProperties: new Float32Array(welded.positions),
    triVerts: new Uint32Array(welded.indices),
  });
  input.merge();
  let solid: Solid;
  try {
    solid = new k.Manifold(input);
  } catch {
    throw new Error(
      'This operation needs a closed, consistently oriented solid. Repair the mesh first.',
    );
  }
  if (solid.status() !== 'NoError' || solid.isEmpty()) {
    const status = solid.status();
    solid.delete();
    throw new Error(`The mesh is not a usable solid (${status}). Repair it before editing.`);
  }
  return solid;
}

export function meshFromSolid(solid: Solid): MeshData {
  if (solid.status() !== 'NoError' || solid.isEmpty() || solid.volume() <= 1e-8)
    throw new Error('The operation produced no solid. Check the dimensions and overlap.');
  // Boolean intersections can leave near-zero edges. Collapse them before
  // rounding to STL-compatible float positions, otherwise welding can turn a
  // tiny valid edge into a non-manifold edge. 0.00001 mm is below print precision.
  const original = solid.asOriginal();
  const clean = original.simplify(1e-5);
  try {
    const mesh = clean.getMesh();
    const positions: number[] = [];
    for (let i = 0; i < mesh.vertProperties.length; i += mesh.numProp)
      positions.push(...mesh.vertProperties.slice(i, i + 3));
    return weldMesh({ positions, indices: Array.from(mesh.triVerts) });
  } finally {
    clean.delete();
    original.delete();
  }
}

export function meshPart(original: Part, mesh: MeshData, name = original.name, preserveId = true): Part {
  // Re-centre geometry so the gizmo stays at the component's own centre.
  const { min, max } = meshBounds(mesh);
  const position = min.map((v, i) => (v + max[i]) / 2) as Vec3;
  return {
    ...original,
    id: preserveId ? original.id : uid(),
    name,
    primitive: undefined,
    position,
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
    mesh: {
      positions: mesh.positions.map((v, i) => v - position[i % 3]),
      indices: [...mesh.indices],
    },
  };
}

export async function splitPart(part: Part, axis: Axis, offset: number): Promise<Part[]> {
  await initializeEngine();
  if (!Number.isFinite(offset)) throw new Error('Cut position must be finite.');
  const solid = solidFromMesh(toWorldMesh(part));
  let halves: [Solid, Solid] | undefined;
  try {
    const normal: Vec3 = [0, 0, 0];
    normal[axisIndex(axis)] = 1;
    halves = solid.splitByPlane(normal, offset);
    if (halves.some((s) => s.isEmpty()))
      throw new Error('The cutting plane does not pass through the component.');
    return halves.map((s, i) =>
      meshPart(
        part,
        meshFromSolid(s),
        `${part.name} · ${i === 0 ? 'upper' : 'lower'} ${axis.toUpperCase()}`,
        false,
      ),
    );
  } finally {
    halves?.forEach((s) => s.delete());
    solid.delete();
  }
}

export async function booleanParts(
  parts: Part[],
  operation: 'union' | 'subtract' | 'intersect',
): Promise<Part> {
  await initializeEngine();
  if (parts.length < 2)
    throw new Error(
      'Select at least two components. The first selected component is the subtraction target.',
    );
  const solids: Solid[] = [];
  try {
    for (const part of parts) solids.push(solidFromMesh(toWorldMesh(part)));
    const k = ensureKernel();
    const result =
      operation === 'union'
        ? k.Manifold.union(solids)
        : operation === 'subtract'
          ? k.Manifold.difference(solids)
          : k.Manifold.intersection(solids);
    solids.push(result);
    return meshPart(parts[0], meshFromSolid(result), `${parts[0].name} · ${operation}`);
  } finally {
    solids.reverse().forEach((s) => s.delete());
  }
}

/** A spherical erosion creates an actual cavity, with closed inner/outer surfaces. */
export async function hollowPart(part: Part, thickness: number): Promise<Part> {
  await initializeEngine();
  if (!Number.isFinite(thickness) || thickness < 0.2)
    throw new Error('Wall thickness must be at least 0.2 mm.');
  const world = toWorldMesh(part);
  if (world.indices.length / 3 > 5000)
    throw new Error(
      'Hollowing currently supports up to 5,000 triangles. Simplify this component first.',
    );
  const solids: Solid[] = [];
  try {
    const outer = solidFromMesh(world);
    solids.push(outer);
    const kernelSphere = ensureKernel().Manifold.sphere(thickness / Math.cos(Math.PI / 12), 12);
    solids.push(kernelSphere);
    const inner = outer.minkowskiDifference(kernelSphere);
    solids.push(inner);
    if (inner.isEmpty() || inner.volume() < 1e-6)
      throw new Error('The wall is too thick for this component; no internal cavity remains.');
    const hollow = outer.subtract(inner);
    solids.push(hollow);
    return meshPart(part, meshFromSolid(hollow), `${part.name} · hollow ${thickness} mm`);
  } finally {
    solids.reverse().forEach((s) => s.delete());
  }
}

export async function addPinSocket(
  a: Part,
  b: Part,
  axis: Axis,
  radius: number,
  depth: number,
  clearance: number,
): Promise<{ parts: Part[]; connector: Connector }> {
  await initializeEngine();
  if (a.id === b.id) throw new Error('Choose two different components.');
  if (
    ![radius, depth, clearance].every(Number.isFinite) ||
    radius <= 0 ||
    depth <= 0 ||
    clearance < 0
  )
    throw new Error('Pin radius and depth must be positive; clearance cannot be negative.');
  const am = toWorldMesh(a),
    bm = toWorldMesh(b);
  const ab = meshBounds(am),
    bb = meshBounds(bm),
    i = axisIndex(axis);
  const direction = bb.min[i] + bb.max[i] >= ab.min[i] + ab.max[i] ? 1 : -1;
  const aface = direction > 0 ? ab.max[i] : ab.min[i];
  const bface = direction > 0 ? bb.min[i] : bb.max[i];
  const gap = (bface - aface) * direction;
  if (gap < -0.05 || gap > depth / 3)
    throw new Error(
      'Align two opposing faces before creating a connector. The faces must touch or have a gap smaller than one-third of the pin depth.',
    );
  const centre: Vec3 = [0, 0, 0];
  for (let j = 0; j < 3; j++) {
    if (j === i) centre[j] = (aface + bface) / 2;
    else {
      const low = Math.max(ab.min[j], bb.min[j]),
        high = Math.min(ab.max[j], bb.max[j]);
      if (high - low <= 2 * (radius + clearance + 0.4))
        throw new Error('The shared face is too narrow for this pin and socket.');
      centre[j] = (low + high) / 2;
    }
  }
  if (depth / 2 + clearance >= Math.min(ab.max[i] - ab.min[i], bb.max[i] - bb.min[i]))
    throw new Error('The pin is too deep for these parts.');
  const solids: Solid[] = [];
  const remember = <T extends Solid>(s: T): T => {
    solids.push(s);
    return s;
  };
  try {
    const as = remember(solidFromMesh(am)),
      bs = remember(solidFromMesh(bm));
    const pinBase = remember(ensureKernel().Manifold.cylinder(depth, radius, radius, 48, true));
    const socketBase = remember(
      ensureKernel().Manifold.cylinder(
        depth + 2 * clearance,
        radius + clearance,
        radius + clearance,
        48,
        true,
      ),
    );
    const rotation: Vec3 = axis === 'x' ? [0, 90, 0] : axis === 'y' ? [90, 0, 0] : [0, 0, 0];
    const pr = remember(pinBase.rotate(rotation)),
      sr = remember(socketBase.rotate(rotation));
    const pin = remember(pr.translate(centre)),
      socket = remember(sr.translate(centre));
    const pinContact = remember(as.intersect(pin)),
      socketContact = remember(bs.intersect(socket));
    if (pinContact.volume() < 0.05 || socketContact.volume() < 0.05)
      throw new Error(
        'No solid material exists at the proposed connection. Try a different axis or reposition the parts.',
      );
    const withPin = remember(as.add(pin)),
      withSocket = remember(bs.subtract(socket));
    const parts = [
      meshPart(a, meshFromSolid(withPin), `${a.name} · pin`),
      meshPart(b, meshFromSolid(withSocket), `${b.name} · socket`),
    ];
    const connector: Connector = {
      id: uid(),
      name: `${a.name} ↔ ${b.name}`,
      type: 'pin',
      axis,
      radius,
      depth,
      clearance,
      fromPartId: a.id,
      toPartId: b.id,
    };
    return { parts, connector };
  } finally {
    solids.reverse().forEach((s) => s.delete());
  }
}

function meshBounds(mesh: MeshData): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity],
    max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.positions.length; i++) {
    const a = i % 3;
    min[a] = Math.min(min[a], mesh.positions[i]);
    max[a] = Math.max(max[a], mesh.positions[i]);
  }
  return { min, max };
}

/** Topology and face-angle checks only; not a thin-wall or self-intersection solver. */
export function analyzePart(part: Part): Analysis {
  const mesh = weldMesh(toWorldMesh(part));
  const bounds = meshBounds(mesh);
  const dimensions = bounds.max.map((v, i) => v - bounds.min[i]) as Vec3;
  const edges = new Map<string, { count: number; direction: number }>();
  let volume = 0,
    surfaceArea = 0,
    overhangArea = 0,
    degenerateTriangles = 0;
  const a = new Vector3(),
    b = new Vector3(),
    c = new Vector3(),
    ab = new Vector3(),
    ac = new Vector3(),
    normal = new Vector3();
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const ids = mesh.indices.slice(i, i + 3);
    a.fromArray(mesh.positions, ids[0] * 3);
    b.fromArray(mesh.positions, ids[1] * 3);
    c.fromArray(mesh.positions, ids[2] * 3);
    normal.crossVectors(ab.subVectors(b, a), ac.subVectors(c, a));
    const twiceArea = normal.length();
    if (twiceArea < 1e-10) degenerateTriangles++;
    surfaceArea += twiceArea / 2;
    // Exclude a flat contact face. Floating parts still need placement on the bed.
    if (
      twiceArea > 0 &&
      normal.z / twiceArea < -Math.SQRT1_2 &&
      Math.max(a.z, b.z, c.z) > bounds.min[2] + 0.05
    )
      overhangArea += twiceArea / 2;
    volume += a.dot(new Vector3().crossVectors(b, c)) / 6;
    for (let j = 0; j < 3; j++) {
      const start = ids[j],
        end = ids[(j + 1) % 3],
        key = `${Math.min(start, end)},${Math.max(start, end)}`;
      const value = edges.get(key) ?? { count: 0, direction: 0 };
      value.count++;
      value.direction += start < end ? 1 : -1;
      edges.set(key, value);
    }
  }
  let boundaryEdges = 0,
    nonManifoldEdges = 0,
    inconsistent = 0;
  for (const value of edges.values()) {
    if (value.count === 1) boundaryEdges++;
    else if (value.count !== 2) nonManifoldEdges++;
    else if (value.direction !== 0) inconsistent++;
  }
  const warnings: string[] = [];
  if (boundaryEdges) warnings.push(`${boundaryEdges} open boundary edges.`);
  if (nonManifoldEdges) warnings.push(`${nonManifoldEdges} non-manifold edges.`);
  if (inconsistent) warnings.push(`${inconsistent} edges have inconsistent face winding.`);
  if (degenerateTriangles) warnings.push(`${degenerateTriangles} zero-area triangles.`);
  if (volume <= 0) warnings.push('The mesh has zero or inverted volume.');
  if (bounds.min[2] < -0.01) warnings.push('The part extends below the print bed.');
  if (bounds.min[2] > 0.1)
    warnings.push('The part is above the print bed; place it on the bed before printing.');
  if (overhangArea / surfaceArea > 0.03)
    warnings.push('Downward faces exceed 45°; consider supports or another orientation.');
  return {
    triangles: mesh.indices.length / 3,
    volume: Math.abs(volume),
    surfaceArea,
    dimensions,
    bounds,
    watertight:
      boundaryEdges === 0 &&
      nonManifoldEdges === 0 &&
      inconsistent === 0 &&
      degenerateTriangles === 0 &&
      volume > 0,
    boundaryEdges,
    nonManifoldEdges: nonManifoldEdges + inconsistent,
    degenerateTriangles,
    overhangPercent: surfaceArea ? (overhangArea / surfaceArea) * 100 : 0,
    warnings,
  };
}

export function exportStl(parts: Part[]): ArrayBuffer {
  if (!parts.length) throw new Error('Select at least one component to export.');
  const meshes = parts.map(toWorldMesh);
  const count = meshes.reduce((sum, mesh) => sum + mesh.indices.length / 3, 0);
  const buffer = new ArrayBuffer(84 + 50 * count),
    data = new DataView(buffer);
  new Uint8Array(buffer, 0, 80).set(
    new TextEncoder().encode('DABHAND | binary STL | millimetres | assembly coordinates'),
  );
  data.setUint32(80, count, true);
  const a = new Vector3(),
    b = new Vector3(),
    c = new Vector3(),
    normal = new Vector3(),
    edge = new Vector3();
  let offset = 84;
  for (const mesh of meshes)
    for (let i = 0; i < mesh.indices.length; i += 3) {
      a.fromArray(mesh.positions, mesh.indices[i] * 3);
      b.fromArray(mesh.positions, mesh.indices[i + 1] * 3);
      c.fromArray(mesh.positions, mesh.indices[i + 2] * 3);
      normal.subVectors(b, a).cross(edge.subVectors(c, a)).normalize();
      for (const v of [normal, a, b, c])
        for (const n of [v.x, v.y, v.z]) {
          data.setFloat32(offset, n, true);
          offset += 4;
        }
      data.setUint16(offset, 0, true);
      offset += 2;
    }
  return buffer;
}

export function importStl(buffer: ArrayBuffer, name: string): Part {
  if (buffer.byteLength > 200 * 1024 * 1024) throw new Error('STL imports are limited to 200 MB.');
  if (buffer.byteLength >= 84) {
    const count = new DataView(buffer).getUint32(80, true);
    const ascii = /^\s*solid\b/i.test(new TextDecoder().decode(buffer.slice(0, 80)));
    if (!ascii || 84 + count * 50 === buffer.byteLength) {
      if (count > MAX_TRIANGLES || 84 + count * 50 > buffer.byteLength)
        throw new Error('Invalid or oversized binary STL triangle count.');
    }
  }
  let geometry: BufferGeometry;
  try {
    geometry = new STLLoader().parse(buffer);
  } catch {
    throw new Error('Could not read this STL. Choose a valid binary or ASCII STL file.');
  }
  const mesh = fromGeometry(geometry);
  validateMesh(mesh);
  const part: Part = {
    id: uid(),
    name: name.replace(/\.stl$/i, ''),
    group: 'Imported',
    color: '#b7c2d8',
    visible: true,
    locked: false,
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
    mesh,
  };
  return meshPart(part, mesh);
}

export function separateShells(part: Part): Part[] {
  const mesh = weldMesh(toWorldMesh(part));
  const parents = Array.from({ length: mesh.positions.length / 3 }, (_, i) => i);
  const find = (v: number): number => {
    while (parents[v] !== v) {
      parents[v] = parents[parents[v]];
      v = parents[v];
    }
    return v;
  };
  const union = (a: number, b: number) => {
    parents[find(a)] = find(b);
  };
  for (let i = 0; i < mesh.indices.length; i += 3) {
    union(mesh.indices[i], mesh.indices[i + 1]);
    union(mesh.indices[i], mesh.indices[i + 2]);
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const root = find(mesh.indices[i]);
    const group = groups.get(root) ?? [];
    group.push(...mesh.indices.slice(i, i + 3));
    groups.set(root, group);
  }
  if (groups.size < 2)
    throw new Error('This is one connected surface. Use a plane split to divide it.');
  const separated = [...groups.values()].map((indices, i) => {
    const remap = new Map<number, number>();
    const positions: number[] = [];
    const localIndices = indices.map((index) => {
      let mapped = remap.get(index);
      if (mapped === undefined) {
        mapped = positions.length / 3;
        remap.set(index, mapped);
        positions.push(...mesh.positions.slice(index * 3, index * 3 + 3));
      }
      return mapped;
    });
    return meshPart(
      part,
      { positions, indices: localIndices },
      `${part.name} · shell ${i + 1}`,
      false,
    );
  });
  if (separated.some(component => !analyzePart(component).watertight))
    throw new Error('Surface-only separation would expose an enclosed cavity or an invalid shell. Use Intelligent separation to preserve the complete solid.');
  return separated;
}

/** Compare six orthogonal placements using overhang area and height. */
export function suggestOrientation(part: Part): { rotation: Vec3; reason: string } {
  const candidates: Vec3[] = [
    [0, 0, 0],
    [90, 0, 0],
    [-90, 0, 0],
    [180, 0, 0],
    [0, 90, 0],
    [0, -90, 0],
  ];
  let best = candidates[0],
    score = Infinity;
  for (const rotation of candidates) {
    const analysis = analyzePart({ ...part, rotation, position: [0, 0, 0] });
    const value = analysis.overhangPercent * 3 + analysis.dimensions[2] * 0.1;
    if (value < score) {
      score = value;
      best = rotation;
    }
  }
  return {
    rotation: best,
    reason:
      'Best of six orthogonal orientations, weighted for fewer downward faces and lower height. Check supports in your slicer.',
  };
}

/** Reweld and collapse redundant faces only when the kernel validates the result. */
export async function repairPart(part: Part): Promise<Part> {
  await initializeEngine();
  const mesh = weldMesh(toWorldMesh(part));
  const unique = new Set<string>();
  const indices: number[] = [];
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const tri = mesh.indices.slice(i, i + 3);
    if (new Set(tri).size < 3) continue;
    const key = [...tri].sort((a, b) => a - b).join(',');
    if (!unique.has(key)) {
      unique.add(key);
      indices.push(...tri);
    }
  }
  const solid = solidFromMesh({ positions: mesh.positions, indices });
  try {
    return meshPart(part, meshFromSolid(solid), `${part.name} · repaired`);
  } finally {
    solid.delete();
  }
}

export async function simplifyPart(part: Part, tolerance = 0.1): Promise<Part> {
  await initializeEngine();
  if (!Number.isFinite(tolerance) || tolerance <= 0 || tolerance > 5)
    throw new Error('Simplification tolerance must be between 0 and 5 mm.');
  const solid = solidFromMesh(toWorldMesh(part));
  let simplified: Solid | undefined;
  try {
    simplified = solid.simplify(tolerance);
    return meshPart(part, meshFromSolid(simplified), `${part.name} · simplified`);
  } finally {
    simplified?.delete();
    solid.delete();
  }
}

export function toBufferGeometry(mesh: MeshData): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(mesh.positions, 3));
  geometry.setIndex(mesh.indices);
  geometry.computeVertexNormals();
  return geometry;
}

/** Reflect about a world-axis plane through this component's centre. */
export function mirrorPart(part: Part, axis: Axis): Part {
  const mesh = toWorldMesh(part),
    index = axisIndex(axis),
    bounds = meshBounds(mesh);
  const twiceCentre = bounds.min[index] + bounds.max[index];
  const positions = mesh.positions.map((v, i) => (i % 3 === index ? twiceCentre - v : v));
  const indices = [...mesh.indices];
  for (let i = 0; i < indices.length; i += 3)
    [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
  return meshPart(part, { positions, indices }, `${part.name} · mirrored ${axis.toUpperCase()}`);
}

export interface ThreadOptions {
  diameter: number;
  pitch: number;
  length: number;
  clearance: number;
}

/** Printable triangular-profile helical threads; not an ISO/ANSI fastener standard. */
export async function createThreadedPair({
  diameter,
  pitch,
  length,
  clearance,
}: ThreadOptions): Promise<Part[]> {
  await initializeEngine();
  if (
    ![diameter, pitch, length, clearance].every(Number.isFinite) ||
    diameter < 4 ||
    diameter > 100 ||
    pitch < 1 ||
    pitch > diameter / 2 ||
    length < pitch * 2 ||
    length / pitch > 30 ||
    clearance < 0 ||
    clearance > 1
  ) {
    throw new Error(
      'Use diameter 4–100 mm, pitch 1 mm to half the diameter, 2–30 turns, and radial clearance 0–1 mm.',
    );
  }
  const solids: Solid[] = [];
  const remember = <T extends Solid>(solid: T): T => {
    solids.push(solid);
    return solid;
  };
  const k = ensureKernel();
  const ridgeHeight = Math.min(pitch * 0.42, diameter * 0.12);
  function threadedShaft(extraRadius: number): Solid {
    const coreRadius = diameter / 2 - ridgeHeight + extraRadius;
    const positions: number[] = [],
      indices: number[] = [];
    // Sample a continuous helical radial field as one indexed shell. This avoids
    // long coplanar intersection seams between a separate ridge and core.
    const radialSteps = 64,
      verticalSteps = Math.ceil((length / pitch) * 16);
    for (let i = 0; i <= verticalSteps; i++)
      for (let j = 0; j < radialSteps; j++) {
        const angle = (j / radialSteps) * 2 * Math.PI,
          z = (i / verticalSteps) * length;
        const phase = ((((z / pitch - j / radialSteps + 0.5) % 1) + 1) % 1) - 0.5;
        const radius = coreRadius + ridgeHeight * Math.max(0, 1 - Math.abs(phase) / 0.31);
        positions.push(radius * Math.cos(angle), radius * Math.sin(angle), z);
      }
    for (let i = 0; i < verticalSteps; i++)
      for (let j = 0; j < radialSteps; j++) {
        const a = i * radialSteps + j,
          b = i * radialSteps + ((j + 1) % radialSteps);
        const c = (i + 1) * radialSteps + j,
          d = (i + 1) * radialSteps + ((j + 1) % radialSteps);
        indices.push(a, b, c, b, d, c);
      }
    const bottom = positions.length / 3;
    positions.push(0, 0, 0);
    const top = positions.length / 3;
    positions.push(0, 0, length);
    for (let j = 0; j < radialSteps; j++) {
      indices.push(bottom, (j + 1) % radialSteps, j);
      indices.push(
        top,
        verticalSteps * radialSteps + j,
        verticalSteps * radialSteps + ((j + 1) % radialSteps),
      );
    }
    return remember(solidFromMesh({ positions, indices }));
  }
  try {
    const shaft = threadedShaft(0),
      headHeight = Math.max(pitch * 1.5, 3);
    const raisedShaft = remember(shaft.translate([0, 0, headHeight - pitch / 2]));
    const head = remember(k.Manifold.cylinder(headHeight, diameter * 0.8, diameter * 0.8, 6));
    const screw = remember(raisedShaft.add(head));
    const nutHeight = Math.min(length - pitch, Math.max(pitch * 3, diameter * 0.6));
    const nutBody = remember(k.Manifold.cylinder(nutHeight, diameter * 0.85, diameter * 0.85, 6));
    const cutter = threadedShaft(clearance);
    const shiftedCutter = remember(cutter.translate([0, 0, -pitch / 2]));
    const nut = remember(nutBody.subtract(shiftedCutter));
    const base: Part = {
      id: uid(),
      name: 'Threaded screw',
      group: 'Threaded pair',
      color: '#a8b8d0',
      visible: true,
      locked: false,
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
    };
    const screwPart = meshPart(base, meshFromSolid(screw));
    const nutPart = meshPart(
      { ...base, id: uid(), name: 'Threaded nut', color: '#9f80ed' },
      meshFromSolid(nut),
    );
    screwPart.position[0] -= diameter * 1.05;
    nutPart.position[0] += diameter * 1.05;
    return [screwPart, nutPart];
  } finally {
    solids.reverse().forEach((s) => s.delete());
  }
}
