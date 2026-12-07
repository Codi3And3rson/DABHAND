import { zipSync, strToU8 } from 'fflate';
import type { Part } from './types';
import { exportStl, toWorldMesh } from './engine';
export const safeName = (s: string) =>
  s.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').slice(0, 100) || 'component';
const xml = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
const buffer = (data: Uint8Array) => data.slice().buffer as ArrayBuffer;
export function exportSTLBundle(parts: Part[]): ArrayBuffer {
  return buffer(
    zipSync(
      Object.fromEntries(
        parts.map((part, i) => [
          `${String(i + 1).padStart(2, '0')}_${safeName(part.name)}.stl`,
          new Uint8Array(exportStl([part])),
        ]),
      ),
      { level: 6 },
    ),
  );
}
export function export3MF(parts: Part[]): ArrayBuffer {
  const objects = parts
    .map((p, i) => {
      const m = toWorldMesh(p);
      let vertices = '';
      let triangles = '';
      for (let v = 0; v < m.positions.length; v += 3)
        vertices += `<vertex x="${m.positions[v]}" y="${m.positions[v + 1]}" z="${m.positions[v + 2]}"/>`;
      for (let t = 0; t < m.indices.length; t += 3)
        triangles += `<triangle v1="${m.indices[t]}" v2="${m.indices[t + 1]}" v3="${m.indices[t + 2]}"/>`;
      return `<object id="${i + 1}" type="model" name="${xml(p.name)}"><mesh><vertices>${vertices}</vertices><triangles>${triangles}</triangles></mesh></object>`;
    })
    .join('');
  const model = `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><metadata name="Application">DABHAND Studio</metadata><resources>${objects}</resources><build>${parts.map((_, i) => `<item objectid="${i + 1}"/>`).join('')}</build></model>`;
  return buffer(
    zipSync(
      {
        '[Content_Types].xml': strToU8(
          '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>',
        ),
        '_rels/.rels': strToU8(
          '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>',
        ),
        '3D/3dmodel.model': strToU8(model),
      },
      { level: 6 },
    ),
  );
}
