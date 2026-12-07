const { randomUUID } = require('node:crypto');
const THREE = require('three');
const KINDS = ['box', 'cylinder', 'sphere', 'cone', 'torus'];
function localMinZ(kind, size, rotation, scale = [1, 1, 1]) {
  let geometry;
  if (kind === 'box') geometry = new THREE.BoxGeometry(...size);
  else if (kind === 'sphere')
    geometry = new THREE.SphereGeometry(1, 32, 20).scale(size[0] / 2, size[1] / 2, size[2] / 2);
  else if (kind === 'cylinder' || kind === 'cone')
    geometry = new THREE.CylinderGeometry(kind === 'cone' ? 0 : 1, 1, 1, 48)
      .rotateX(Math.PI / 2)
      .scale(size[0] / 2, size[1] / 2, size[2]);
  else if (kind === 'torus')
    geometry = new THREE.TorusGeometry(0.35, 0.15, 20, 48).scale(size[0], size[1], size[2] / 0.3);
  else fail('Unsupported primitive.');
  try {
    geometry.scale(...scale);
    geometry.applyMatrix4(
      new THREE.Matrix4().makeRotationFromEuler(
        new THREE.Euler(...rotation.map((v) => (v * Math.PI) / 180), 'XYZ'),
      ),
    );
    geometry.computeBoundingBox();
    return geometry.boundingBox.min.z;
  } finally {
    geometry.dispose();
  }
}
function componentContext(part) {
  const out = {
    id: part.id,
    name: part.name,
    group: part.group,
    locked: part.locked,
    primitive: part.primitive,
    centerPosition: part.position,
    rotation: part.rotation,
    scale: part.scale,
  };
  if (part.primitive)
    out.basePosition = [
      part.position[0],
      part.position[1],
      part.position[2] +
        localMinZ(part.primitive.kind, part.primitive.size, part.rotation, part.scale),
    ];
  return out;
}
function fail(message) {
  throw new Error(message);
}
function text(value, label, limit = 160) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) fail(`Invalid ${label}.`);
  return value.trim();
}
function vector(value, label, min = -10000, max = 10000) {
  if (
    !Array.isArray(value) ||
    value.length !== 3 ||
    value.some((n) => typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max)
  )
    fail(`Invalid ${label}: expected three finite millimetre values.`);
  return value.slice();
}
function validatePart(part, allowMesh = true) {
  if (!part || typeof part !== 'object') fail('Invalid component.');
  const out = {
    id: text(part.id, 'component id', 100),
    name: text(part.name, 'component name'),
    group: text(part.group || 'Assembly', 'group'),
    color: /^#[0-9a-f]{6}$/i.test(part.color) ? part.color : '#a8afbf',
    visible: part.visible !== false,
    locked: part.locked === true,
    position: vector(part.position, 'position'),
    rotation: vector(part.rotation, 'rotation', -3600, 3600),
    scale: vector(part.scale, 'scale', 0.001, 1000),
  };
  if (part.mesh && allowMesh) {
    const { positions, indices } = part.mesh;
    if (
      !Array.isArray(positions) ||
      !Array.isArray(indices) ||
      positions.length < 9 ||
      positions.length % 3 ||
      indices.length < 3 ||
      indices.length % 3 ||
      positions.length > 6000000 ||
      indices.length > 12000000
    )
      fail('Invalid mesh size.');
    if (
      positions.some((n) => !Number.isFinite(n) || Math.abs(n) > 100000) ||
      indices.some((n) => !Number.isSafeInteger(n) || n < 0 || n >= positions.length / 3)
    )
      fail('Mesh contains invalid coordinates or indices.');
    out.mesh = { positions: positions.slice(), indices: indices.slice() };
  } else if (part.primitive) {
    if (!KINDS.includes(part.primitive.kind)) fail('Unsupported primitive.');
    out.primitive = {
      kind: part.primitive.kind,
      size: vector(part.primitive.size, 'size', 0.01, 10000),
    };
  } else fail('Component has no supported geometry.');
  return out;
}
function validateProject(input) {
  if (!input || input.schemaVersion !== 1) fail('Unsupported DABHAND project version.');
  if (
    !Array.isArray(input.parts) ||
    input.parts.length > 300 ||
    !Array.isArray(input.connectors) ||
    input.connectors.length > 1000
  )
    fail('Invalid project components.');
  const parts = input.parts.map((p) => validatePart(p));
  const ids = new Set(parts.map((p) => p.id));
  if (ids.size !== parts.length) fail('Component ids must be unique.');
  const connectors = input.connectors.map((c) => {
    if (
      !c ||
      c.type !== 'pin' ||
      !['x', 'y', 'z'].includes(c.axis) ||
      !ids.has(c.fromPartId) ||
      !ids.has(c.toPartId) ||
      c.fromPartId === c.toPartId
    )
      fail('Invalid assembly connector.');
    if (
      ![c.radius, c.depth, c.clearance].every((n) => Number.isFinite(n) && n >= 0 && n <= 1000) ||
      c.radius === 0 ||
      c.depth === 0
    )
      fail('Invalid connector dimensions.');
    return {
      id: text(c.id, 'connector id', 100),
      name: text(c.name, 'connector name'),
      type: 'pin',
      axis: c.axis,
      clearance: c.clearance,
      radius: c.radius,
      depth: c.depth,
      fromPartId: c.fromPartId,
      toPartId: c.toPartId,
    };
  });
  return {
    schemaVersion: 1,
    id: text(input.id, 'project id', 100),
    name: text(input.name, 'project name'),
    parts,
    connectors,
    bed: vector(input.bed, 'print bed', 1, 10000),
    updatedAt:
      typeof input.updatedAt === 'string' && Number.isFinite(Date.parse(input.updatedAt))
        ? input.updatedAt
        : new Date().toISOString(),
  };
}
function parsePlan(raw, existingParts = []) {
  if (typeof raw !== 'string' || raw.length > 100000)
    fail('The model returned an oversized or empty response.');
  let plan;
  try {
    plan = JSON.parse(
      raw
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, ''),
    );
  } catch {
    fail('The model did not produce a valid assembly plan. Try a simpler description.');
  }
  if (!plan || !Array.isArray(plan.parts) || plan.parts.length < 1 || plan.parts.length > 32)
    fail('The plan must contain 1–32 components.');
  const existingById = new Map(existingParts.map((p) => [p.id, p]));
  const usedIds = new Set();
  const features = [];
  const parts = plan.parts.map((p) => {
    if (!p || typeof p !== 'object') fail('Invalid generated component.');
    if ('mesh' in p) fail('Generated mesh data is not accepted. Use bounded primitive features.');
    const existing = typeof p.id === 'string' ? existingById.get(p.id) : undefined;
    if (existing?.locked) fail('The model attempted to modify a locked component.');
    if (existing?.mesh)
      fail('AI primitive plans cannot replace an existing mesh. Generate a new component instead.');
    const id = existing ? existing.id : randomUUID();
    if (usedIds.has(id)) fail('The plan attempted to modify a component more than once.');
    usedIds.add(id);
    const primitive = p.primitive || { kind: p.kind, size: p.size };
    const rotation = vector(p.rotation || existing?.rotation || [0, 0, 0], 'rotation', -3600, 3600);
    const scale = vector(existing?.scale || [1, 1, 1], 'scale', 0.001, 1000);
    const position = vector(p.basePosition ?? p.position, 'placement');
    if (p.basePosition) {
      vector(primitive.size, 'size', 0.01, 10000);
      position[2] -= localMinZ(primitive.kind, primitive.size, rotation, scale);
    }
    if (p.features !== undefined && (!Array.isArray(p.features) || p.features.length > 8))
      fail('Each generated component supports at most 8 features.');
    for (const feature of p.features || []) {
      if (
        !feature ||
        typeof feature !== 'object' ||
        !['subtract', 'union'].includes(feature.operation)
      )
        fail('Unsupported generated feature operation.');
      if ('mesh' in feature || 'id' in feature || 'partId' in feature)
        fail('Generated features must be primitive tools without component references.');
      if (!KINDS.includes(feature.kind)) fail('Unsupported feature primitive.');
      const size = vector(feature.size, 'feature size', 0.01, 10000);
      const rotation = vector(feature.rotation || [0, 0, 0], 'feature rotation', -3600, 3600);
      const position = vector(feature.basePosition, 'feature bottom placement');
      position[2] -= localMinZ(feature.kind, size, rotation);
      features.push({
        partId: id,
        operation: feature.operation,
        tool: validatePart(
          {
            id: randomUUID(),
            name: `${p.name} feature`,
            group: 'AI features',
            color: p.color,
            visible: true,
            locked: false,
            position,
            rotation,
            scale: [1, 1, 1],
            primitive: { kind: feature.kind, size },
          },
          false,
        ),
      });
      if (features.length > 64) fail('A generated plan supports at most 64 total features.');
    }
    return validatePart(
      {
        id,
        name: p.name,
        group: p.group || existing?.group || 'AI assembly',
        color: p.color ?? existing?.color,
        visible: existing?.visible !== false,
        locked: false,
        position,
        rotation,
        scale,
        primitive,
      },
      false,
    );
  });
  return {
    name: text(plan.name || 'AI assembly', 'assembly name'),
    summary: text(
      plan.summary || `Generated ${parts.length} editable components.`,
      'assembly summary',
      2400,
    ),
    parts,
    ...(features.length ? { features } : {}),
  };
}
const triple = { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 };
const PLAN_SCHEMA = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    summary: { type: 'string' },
    parts: {
      type: 'array',
      minItems: 1,
      maxItems: 32,
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          group: { type: 'string' },
          kind: { type: 'string', enum: KINDS },
          size: triple,
          basePosition: triple,
          rotation: triple,
          color: { type: 'string' },
          features: {
            type: 'array',
            maxItems: 8,
            items: {
              type: 'object',
              properties: {
                operation: { type: 'string', enum: ['subtract', 'union'] },
                kind: { type: 'string', enum: KINDS },
                size: { ...triple, items: { type: 'number', minimum: 0.01, maximum: 10000 } },
                basePosition: triple,
                rotation: triple,
              },
              required: ['operation', 'kind', 'size', 'basePosition', 'rotation'],
              additionalProperties: false,
            },
          },
        },
        required: [
          'id',
          'name',
          'group',
          'kind',
          'size',
          'basePosition',
          'rotation',
          'color',
          'features',
        ],
        additionalProperties: false,
      },
    },
  },
  required: ['name', 'summary', 'parts'],
  additionalProperties: false,
};
module.exports = { validateProject, validatePart, parsePlan, PLAN_SCHEMA, componentContext };
