import type { Part, PrimitiveKind, Project, Vec3 } from './types';
export const uid = () => crypto.randomUUID();
export function createPart(
  kind: PrimitiveKind,
  name?: string,
  size: Vec3 = [25, 25, 25],
  position: Vec3 = [0, 0, 15],
  color = '#b8c4d5',
  group = 'Components',
): Part {
  return {
    id: uid(),
    name: name || kind[0].toUpperCase() + kind.slice(1),
    group,
    color,
    visible: true,
    locked: false,
    position,
    rotation: [0, 0, 0],
    scale: [1, 1, 1],
    primitive: { kind, size },
  };
}
export function emptyProject(): Project {
  return {
    schemaVersion: 1,
    id: uid(),
    name: 'Untitled assembly',
    parts: [],
    connectors: [],
    bed: [220, 220, 250],
    updatedAt: new Date().toISOString(),
  };
}
export function demoProject(): Project {
  const p = emptyProject();
  p.name = 'CyberGuardian';
  const add = (
    kind: PrimitiveKind,
    name: string,
    size: Vec3,
    pos: Vec3,
    group: string,
    color = '#b8c4d5',
    rot: Vec3 = [0, 0, 0],
  ) => {
    const v = createPart(kind, name, size, pos, color, group);
    v.rotation = rot;
    p.parts.push(v);
  };
  add('cylinder', 'Display plinth', [88, 88, 9], [0, 0, 4.5], 'Base', '#58647a');
  add('cylinder', 'Plinth inset', [71, 71, 3], [0, 0, 10], 'Base', '#a47aeb');
  add('box', 'Hip chassis', [34, 23, 12], [0, 0, 53], 'Torso', '#4a556a');
  add('box', 'Torso shell', [43, 28, 33], [0, 0, 78], 'Torso');
  add('box', 'Chest armor', [34, 5, 21], [0, -16, 79], 'Torso', '#e0e7ef');
  add('box', 'Reactor strip', [24, 2, 3], [0, -19, 81], 'Torso', '#ffa448');
  add('cylinder', 'Neck coupling', [12, 12, 7], [0, 0, 98], 'Head', '#49576a');
  add('box', 'Head shell', [29, 25, 25], [0, 0, 115], 'Head', '#e0e7ef');
  add('box', 'Visor surround', [25, 3, 11], [0, -14, 116], 'Head', '#263649');
  add('box', 'Visor lens', [21, 2, 5], [0, -16, 117], 'Head', '#ffa448');
  for (const sign of [-1, 1]) {
    const side = sign === -1 ? 'L' : 'R';
    add('box', `Foot ${side}`, [18, 28, 10], [sign * 14, -3, 17], 'Lower body', '#e0e7ef');
    add('box', `Shin ${side}`, [13, 16, 26], [sign * 14, 0, 36], 'Lower body');
    add(
      'cylinder',
      `Shoulder joint ${side}`,
      [14, 14, 11],
      [sign * 29, 0, 86],
      `${side} arm`,
      '#49576a',
      [0, 90, 0],
    );
    add('box', `Upper arm ${side}`, [13, 19, 24], [sign * 37, 0, 77], `${side} arm`, '#b8c4d5', [
      0,
      -sign * 12,
      0,
    ]);
    add('sphere', `Elbow ${side}`, [12, 12, 12], [sign * 41, 0, 61], `${side} arm`, '#49576a');
    add('box', `Forearm ${side}`, [14, 17, 23], [sign * 43, -2, 45], `${side} arm`, '#e0e7ef', [
      0,
      -sign * 5,
      0,
    ]);
    add('box', `Gripper ${side}`, [12, 15, 10], [sign * 45, -2, 27], `${side} arm`, '#67778c');
    add(
      'cylinder',
      `Ear cap ${side}`,
      [13, 13, 5],
      [sign * 18, 0, 115],
      'Head',
      '#a47aeb',
      [0, 90, 0],
    );
    add('cone', `Antenna ${side}`, [3, 3, 22], [sign * 16, 1, 136], 'Head', '#ffa448', [
      0,
      sign * 9,
      0,
    ]);
  }
  return p;
}
export function validateProject(value: unknown): Project {
  const p = value as Project;
  if (
    !p ||
    p.schemaVersion !== 1 ||
    typeof p.name !== 'string' ||
    !Array.isArray(p.parts) ||
    p.parts.length > 300 ||
    !Array.isArray(p.connectors)
  )
    throw Error('This is not a supported DABHAND project.');
  const vector = (v: unknown) =>
    Array.isArray(v) &&
    v.length === 3 &&
    v.every((x) => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= 1e6);
  if (!vector(p.bed) || p.bed.some((x) => x <= 0)) throw Error('Invalid print bed.');
  const ids = new Set<string>();
  for (const part of p.parts) {
    if (
      typeof part.id !== 'string' ||
      ids.has(part.id) ||
      typeof part.name !== 'string' ||
      typeof part.group !== 'string' ||
      typeof part.color !== 'string' ||
      !/^#[0-9a-f]{6}$/i.test(part.color) ||
      !vector(part.position) ||
      !vector(part.rotation) ||
      !vector(part.scale) ||
      part.scale.some((x) => x <= 0)
    )
      throw Error('Invalid component data.');
    ids.add(part.id);
    if (part.primitive && !part.mesh) {
      if (
        !['box', 'sphere', 'cylinder', 'cone', 'torus'].includes(part.primitive.kind) ||
        !vector(part.primitive.size) ||
        part.primitive.size.some((x) => x <= 0)
      )
        throw Error('Invalid primitive dimensions.');
    } else if (
      !part.mesh ||
      !Array.isArray(part.mesh.positions) ||
      !Array.isArray(part.mesh.indices) ||
      part.mesh.positions.length > 9e6 ||
      part.mesh.positions.length < 9 ||
      part.mesh.indices.length < 3 ||
      part.mesh.indices.length > 6e6 ||
      part.mesh.positions.length % 3 ||
      part.mesh.indices.length % 3 ||
      !part.mesh.positions.every(Number.isFinite) ||
      !part.mesh.indices.every(
        (i) => Number.isInteger(i) && i >= 0 && i < part.mesh!.positions.length / 3,
      )
    )
      throw Error('Invalid mesh data.');
  }
  return p;
}
