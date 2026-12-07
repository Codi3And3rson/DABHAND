import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Box,
  Boxes,
  MousePointer2,
  Move,
  RotateCw,
  Scaling,
  Scissors,
  Split,
  Copy,
  Link2,
  Layers,
  Plus,
  FolderOpen,
  Save,
  Download,
  Upload,
  Undo2,
  Redo2,
  Search,
  Eye,
  EyeOff,
  ChevronDown,
  ChevronRight,
  Check,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  Settings2,
  X,
  Trash2,
  Maximize,
  Grid3X3,
  ScanLine,
  PanelBottom,
  History,
  SlidersHorizontal,
  Cpu,
  Play,
  Square,
  ImagePlus,
  ArrowRight,
  LoaderCircle,
  Command,
  Info,
  RotateCcw,
  Package,
  Activity,
  Lock,
  Unlock,
  Link,
  Home,
  Lightbulb,
  CheckSquare2,
  Minus,
  FilePlus2,
  FlipHorizontal2,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type {
  AIPlan,
  Analysis,
  Axis,
  Part,
  PrimitiveKind,
  Project,
  RuntimeStatus,
  Vec3,
} from './types';
import { createPart, demoProject, emptyProject, uid, validateProject } from './project';
import { desktop } from './bridge';
import { FloatingComposer } from './components/FloatingComposer';
import {
  initializeEngine,
  getMesh,
  splitPart,
  booleanParts,
  hollowPart,
  addPinSocket,
  analyzePart,
  exportStl,
  importStl,
  suggestOrientation,
  repairPart,
  simplifyPart,
  createThreadedPair,
} from './engine';
import { export3MF, exportSTLBundle, safeName } from './export';
import Viewport from './components/Viewport';
import SeparationDialog from './components/SeparationDialog';
import { compileGenerationInWorker } from './engine/generation-client';
import { inspectImageMeshInWorker } from './engine/image-mesh-client';

type Mode = 'select' | 'translate' | 'rotate' | 'scale';
type Modal =
  | 'primitive'
  | 'cut'
  | 'hollow'
  | 'connector'
  | 'export'
  | 'settings'
  | 'analysis'
  | 'about'
  | 'boolean'
  | 'threads'
  | 'simplify'
  | null;
interface LogEntry {
  id: string;
  time: string;
  message: string;
  kind: 'success' | 'info' | 'error';
}
const axes: Axis[] = ['x', 'y', 'z'];
const short = (n: number, d = 1) =>
  Number.isFinite(n) ? n.toLocaleString(undefined, { maximumFractionDigits: d }) : '—';
function IconButton({
  icon: Icon,
  label,
  onClick,
  active = false,
  disabled = false,
  className = '',
}: {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      title={label}
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className={`icon-button ${active ? 'active' : ''} ${className}`}
    >
      <Icon size={17} />
    </button>
  );
}
function Tool({
  icon: Icon,
  label,
  onClick,
  active = false,
  disabled = false,
}: {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      title={label}
      className={`tool ${active ? 'active' : ''}`}
      onClick={onClick}
      disabled={disabled}
    >
      <Icon size={21} strokeWidth={1.5} />
      <span>{label}</span>
    </button>
  );
}
function Field({
  label,
  value,
  onChange,
  min,
  max,
  step = 1,
  suffix,
}: {
  label: string;
  value: number;
  onChange: (n: number) => void;
  min?: number;
  max?: number;
  step?: number;
  suffix?: string;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <div>
        <input
          aria-label={label}
          type="number"
          value={Number.isFinite(value) ? Number(value.toFixed(3)) : 0}
          step={step}
          min={min}
          max={max}
          onChange={(e) => {
            if (e.target.value === '') return;
            const n = Number(e.target.value);
            if (
              Number.isFinite(n) &&
              (min === undefined || n >= min) &&
              (max === undefined || n <= max)
            )
              onChange(n);
          }}
        />
        {suffix && <small>{suffix}</small>}
      </div>
    </label>
  );
}
function Section({
  title,
  children,
  extra,
}: {
  title: string;
  children: ReactNode;
  extra?: ReactNode;
}) {
  return (
    <section className="inspector-section">
      <h3>
        <ChevronDown size={13} />
        {title}
        {extra}
      </h3>
      {children}
    </section>
  );
}
function Dialog({
  title,
  subtitle,
  onClose,
  children,
  wide = false,
  className = '',
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
  className?: string;
}) {
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        className={`dialog ${wide ? 'wide' : ''} ${className}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <header>
          <div>
            <h2>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <IconButton icon={X} label="Close dialog" onClick={onClose} />
        </header>
        {children}
      </section>
    </div>
  );
}

export default function App() {
  const [project, setProject] = useState<Project>(demoProject);
  const projectRef = useRef(project);
  const filePaths = useRef(new WeakMap<Project, string | undefined>());
  const [past, setPast] = useState<Project[]>([]);
  const [future, setFuture] = useState<Project[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [mode, setMode] = useState<Mode>('select');
  const [engineReady, setEngineReady] = useState(false);
  const [recoveryLoaded, setRecoveryLoaded] = useState(false);
  const recoveryLoadedRef = useRef(false);
  const [engineError, setEngineError] = useState('');
  const [busy, setBusy] = useState('');
  const [path, setPath] = useState<string>();
  const pathRef = useRef(path);
  pathRef.current = path;
  const [savedAt, setSavedAt] = useState('');
  const [dirty, setDirty] = useState(false);
  const [modal, setModal] = useState<Modal>(null);
  const [separationSource, setSeparationSource] = useState<Part | null>(null);
  const closeSeparation = useCallback(() => setSeparationSource(null), []);
  const [nav, setNav] = useState('project');
  const [bottom, setBottom] = useState('activity');
  const [search, setSearch] = useState('');
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [explosion, setExplosion] = useState(0);
  const [wireframe, setWireframe] = useState(false);
  const [showBed, setShowBed] = useState(true);
  const [view, setView] = useState<'perspective' | 'front' | 'top' | 'right'>('perspective');
  const [fitKey, setFitKey] = useState(0);
  const [sectionZ, setSectionZ] = useState<number | null>(null);
  const [toast, setToast] = useState<{ message: string; error: boolean } | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([
    {
      id: uid(),
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      message: 'CyberGuardian sample loaded · each component is independently editable.',
      kind: 'info',
    },
  ]);
  const [runtime, setRuntime] = useState<RuntimeStatus>({
    state: 'stopped',
    model: 'Local model',
    message: 'Checking local runtime…',
    vision: false,
  });
  const [prompt, setPrompt] = useState('');
  const [composerMode, setComposerMode] = useState<'text' | 'image'>('text');
  const [meshSource, setMeshSource] = useState<{ file: File; data: ArrayBuffer } | null>(null);
  const [meshPreview, setMeshPreview] = useState<string>();
  const [attachmentError, setAttachmentError] = useState('');
  const [attachmentBusy, setAttachmentBusy] = useState(false);
  const [meshDrag, setMeshDrag] = useState(false);
  const meshInput = useRef<HTMLInputElement>(null);
  const composerScene = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!meshSource) {
      setMeshPreview(undefined);
      return;
    }
    const url = URL.createObjectURL(meshSource.file);
    setMeshPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [meshSource]);
  const [reference, setReference] = useState<{ name: string; dataUrl: string } | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiQuality, setAiQuality] = useState<'draft' | 'detailed'>('detailed');
  const [aiScope, setAiScope] = useState<'create' | 'edit'>('create');
  const [aiStage, setAiStage] = useState('');
  const [aiElapsed, setAiElapsed] = useState(0);
  const aiController = useRef<AbortController | null>(null);
  const proposalSource = useRef<{ project: Project; context: Part[] } | null>(null);
  const [plan, setPlan] = useState<AIPlan | null>(null);
  const [imageMeshReady, setImageMeshReady] = useState<boolean | null>(null);
  const [imageHeight, setImageHeight] = useState('60');
  const targetHeight = Number(imageHeight);
  const validImageHeight =
    Number.isFinite(targetHeight) && targetHeight >= 10 && targetHeight <= 240;
  const [imageAnalysis, setImageAnalysis] = useState<Analysis | null>(null);
  const imageMeshActive = useRef(false);
  useEffect(() => {
    if (!desktop.imageMeshReady) {
      setImageMeshReady(false);
      return;
    }
    void desktop
      .imageMeshReady()
      .then(setImageMeshReady)
      .catch(() => setImageMeshReady(false));
  }, []);
  const [previewSelectedIds, setPreviewSelectedIds] = useState<string[]>([]);
  const [previewView, setPreviewView] = useState<'perspective' | 'front' | 'top' | 'right'>(
    'perspective',
  );
  const [previewWireframe, setPreviewWireframe] = useState(false);
  const [previewFitKey, setPreviewFitKey] = useState(0);
  const [booleanOp, setBooleanOp] = useState<'union' | 'subtract' | 'intersect'>('union');
  const [simplifyTolerance, setSimplifyTolerance] = useState(0.1);
  const [threadDiameter, setThreadDiameter] = useState(12);
  const [threadPitch, setThreadPitch] = useState(2);
  const [threadLength, setThreadLength] = useState(16);
  const [kind, setKind] = useState<PrimitiveKind>('box');
  const [newName, setNewName] = useState('');
  const [newSize, setNewSize] = useState<Vec3>([25, 25, 25]);
  const [axis, setAxis] = useState<Axis>('z');
  const [offset, setOffset] = useState(75);
  const [thickness, setThickness] = useState(2);
  const [pinRadius, setPinRadius] = useState(2);
  const [pinDepth, setPinDepth] = useState(8);
  const [clearance, setClearance] = useState(0.2);
  const [exportFormat, setExportFormat] = useState('3mf');
  const [exportScope, setExportScope] = useState('visible');
  const [validation, setValidation] = useState<
    { id: string; name: string; analysis: Analysis | null; error?: string }[]
  >([]);
  const selection = useMemo(
    () =>
      selectedIds.map((id) => project.parts.find((p) => p.id === id)).filter((p): p is Part => !!p),
    [project.parts, selectedIds],
  );
  const selected = selection[0];
  const editable = !!selected && !selected.locked;
  const analysis = useMemo(() => {
    if (!selected || !engineReady) return null;
    try {
      return analyzePart(selected);
    } catch {
      return null;
    }
  }, [selected, engineReady]);
  const groups = useMemo(
    () =>
      Object.entries(
        project.parts
          .filter(
            (p) =>
              p.name.toLowerCase().includes(search.toLowerCase()) ||
              p.group.toLowerCase().includes(search.toLowerCase()),
          )
          .reduce<Record<string, Part[]>>((acc, p) => {
            (acc[p.group || 'Components'] ||= []).push(p);
            return acc;
          }, {}),
      ),
    [project.parts, search],
  );
  const triangleCount = useMemo(() => {
    if (!engineReady) return 0;
    return project.parts.reduce((n, p) => {
      try {
        return n + getMesh(p).indices.length / 3;
      } catch {
        return n;
      }
    }, 0);
  }, [project.parts, engineReady]);
  const proposalMetrics = useMemo(
    () => new Map(plan?.parts.map((part) => [part.id, imageAnalysis || analyzePart(part)]) || []),
    [plan, imageAnalysis],
  );
  useEffect(() => {
    if (!aiBusy) return;
    const started = Date.now();
    setAiElapsed(0);
    const timer = setInterval(() => setAiElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [aiBusy]);
  useEffect(
    () => () => {
      if (aiController.current) {
        aiController.current.abort();
        if (imageMeshActive.current) void desktop.cancelImageMesh?.().catch(() => {});
        else void desktop.cancelGeneration().catch(() => {});
      }
    },
    [],
  );
  const log = useCallback(
    (message: string, kind: LogEntry['kind'] = 'success') =>
      setLogs((v) =>
        [
          {
            id: uid(),
            time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            message,
            kind,
          },
          ...v,
        ].slice(0, 100),
      ),
    [],
  );
  const notify = useCallback(
    (message: string, error = false) => {
      setToast({ message, error });
      log(message, error ? 'error' : 'success');
    },
    [log],
  );
  const commit = useCallback(
    (next: Project, label: string) => {
      const prev = projectRef.current;
      if (next.parts.length > 300) {
        setToast({
          message: 'Projects support at most 300 components. Use a new project for this assembly.',
          error: true,
        });
        return;
      }
      filePaths.current.set(prev, pathRef.current);
      setPast((v) => [...v.slice(-29), prev]);
      setFuture([]);
      next = { ...next, updatedAt: new Date().toISOString() };
      projectRef.current = next;
      setProject(next);
      setDirty(true);
      setValidation([]);
      log(label);
    },
    [log],
  );
  const updatePart = useCallback(
    (id: string, update: Partial<Part>, label = 'Component updated') => {
      const p = projectRef.current;
      commit(
        { ...p, parts: p.parts.map((part) => (part.id === id ? { ...part, ...update } : part)) },
        label,
      );
    },
    [commit],
  );
  const undo = useCallback(() => {
    if (!past.length) return;
    const next = past[past.length - 1];
    filePaths.current.set(projectRef.current, pathRef.current);
    setFuture([projectRef.current, ...future]);
    setPast(past.slice(0, -1));
    projectRef.current = next;
    setProject(next);
    setPath(filePaths.current.get(next));
    setDirty(true);
    setValidation([]);
  }, [past, future]);
  const redo = useCallback(() => {
    if (!future.length) return;
    const next = future[0];
    filePaths.current.set(projectRef.current, pathRef.current);
    setPast([...past, projectRef.current]);
    setFuture(future.slice(1));
    projectRef.current = next;
    setProject(next);
    setPath(filePaths.current.get(next));
    setDirty(true);
    setValidation([]);
  }, [past, future]);
  async function run(label: string, fn: () => Promise<void> | void) {
    if (busy) return;
    setBusy(label);
    try {
      await new Promise((r) => setTimeout(r, 30));
      await fn();
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e), true);
    } finally {
      setBusy('');
    }
  }
  async function save(as = false) {
    await run('Saving project', async () => {
      const p = projectRef.current;
      const file = await desktop.saveProject(p, as ? undefined : path);
      if (file) {
        setPath(file);
        filePaths.current.set(p, file);
        setSavedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
        if (projectRef.current === p) setDirty(false);
        notify('Project saved locally.');
      }
    });
  }
  async function open() {
    await run('Opening project', async () => {
      const result = await desktop.openProject();
      if (result) {
        const p = validateProject(result.project);
        commit(p, `Opened ${p.name}`);
        setPath(result.path);
        filePaths.current.set(projectRef.current, result.path);
        setDirty(false);
        setSelectedIds([]);
        setFitKey((v) => v + 1);
      }
    });
  }
  function removeSelected() {
    if (!selection.length) return;
    const ids = selection.filter((p) => !p.locked).map((p) => p.id);
    const p = projectRef.current;
    commit(
      {
        ...p,
        parts: p.parts.filter((p) => !ids.includes(p.id)),
        connectors: p.connectors.filter(
          (c) => !ids.includes(c.fromPartId) && !ids.includes(c.toPartId),
        ),
      },
      `Removed ${ids.length} component(s)`,
    );
    setSelectedIds([]);
  }
  function duplicate() {
    if (!selection.length) return;
    const copies = selection.map((p) => ({
      ...p,
      id: uid(),
      name: p.name + ' copy',
      position: [p.position[0] + 20, p.position[1], p.position[2]] as Vec3,
      locked: false,
    }));
    commit(
      { ...project, parts: [...project.parts, ...copies] },
      `Duplicated ${copies.length} component(s)`,
    );
    setSelectedIds(copies.map((p) => p.id));
  }
  useEffect(
    () => desktop.onBeforeClose?.(() => (recoveryLoadedRef.current ? projectRef.current : null)),
    [],
  );
  useEffect(() => {
    let live = true;
    initializeEngine()
      .then(() => {
        if (live) setEngineReady(true);
      })
      .catch((e) => setEngineError(String(e)));
    desktop
      .loadRecovery()
      .then((p) => {
        if (p && live && projectRef.current.updatedAt === project.updatedAt) {
          try {
            validateProject(p);
            projectRef.current = p;
            setProject(p);
            setDirty(true);
            log('Recovered the last local working session.', 'info');
          } catch {
            /* keep sample */
          }
        }
      })
      .catch((e) => {
        if (live) notify(String(e), true);
      })
      .finally(() => {
        if (live) {
          recoveryLoadedRef.current = true;
          setRecoveryLoaded(true);
        }
      });
    return () => {
      live = false;
    };
  }, [log]);
  useEffect(() => {
    let live = true;
    const check = () =>
      desktop
        .getRuntime()
        .then((r) => {
          if (live) setRuntime(r);
        })
        .catch(() => {});
    check();
    const id = setInterval(check, 5000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, []);
  useEffect(() => {
    if (!engineReady || !recoveryLoaded) return;
    const timer = setTimeout(
      () => desktop.saveRecovery(project).catch((e) => notify(String(e), true)),
      1000,
    );
    return () => clearTimeout(timer);
  }, [project, engineReady, recoveryLoaded, notify]);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (separationSource) {
        if (e.key === 'Escape') setSeparationSource(null);
        return;
      }
      if (busy) return;
      const target = e.target as HTMLElement;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      if (e.ctrlKey || e.metaKey) {
        if (e.key === 's') {
          e.preventDefault();
          void save(e.shiftKey);
        }
        if (e.key === 'o') {
          e.preventDefault();
          void open();
        }
        if (e.key === 'z') {
          e.preventDefault();
          e.shiftKey ? redo() : undo();
        }
        if (e.key === 'y') {
          e.preventDefault();
          redo();
        }
        if (e.key === 'd') {
          e.preventDefault();
          duplicate();
        }
        return;
      }
      if (e.key === 'Escape') {
        setModal(null);
        setPlan(null);
        setSelectedIds([]);
      }
      if (e.key === 'Delete') removeSelected();
      if (e.key.toLowerCase() === 'v') setMode('select');
      if (e.key.toLowerCase() === 'g') setMode('translate');
      if (e.key.toLowerCase() === 'r') setMode('rotate');
      if (e.key.toLowerCase() === 's') setMode('scale');
      if (e.key.toLowerCase() === 'f') setFitKey((v) => v + 1);
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  function select(id: string, multi = false) {
    setSelectedIds((v) =>
      multi ? (v.includes(id) ? v.filter((x) => x !== id) : [...v, id]) : [id],
    );
  }
  function openCut() {
    if (analysis)
      setOffset(
        (analysis.bounds.min[axes.indexOf(axis)] + analysis.bounds.max[axes.indexOf(axis)]) / 2,
      );
    setModal('cut');
  }
  async function replaceGeometry(label: string, operation: () => Promise<Part[]>, all = false) {
    await run(label, async () => {
      const parts = await operation();
      const ids = (all ? selection : selection.slice(0, 1)).map((p) => p.id);
      const p = projectRef.current;
      commit(
        {
          ...p,
          parts: [...p.parts.filter((v) => !ids.includes(v.id)), ...parts],
          connectors: p.connectors.filter(
            (c) => !ids.includes(c.fromPartId) && !ids.includes(c.toPartId),
          ),
        },
        label,
      );
      setSelectedIds(parts.map((p) => p.id));
      setModal(null);
    });
  }
  async function importMesh() {
    await run('Importing STL', async () => {
      const f = await desktop.openMesh();
      if (!f) return;
      const part = importStl(f.data, f.name.replace(/\.stl$/i, ''));
      commit({ ...project, parts: [...project.parts, part] }, `Imported ${f.name}`);
      setSelectedIds([part.id]);
      setFitKey((v) => v + 1);
    });
  }
  function validate() {
    const results = project.parts.map((p) => {
      try {
        return { id: p.id, name: p.name, analysis: analyzePart(p) };
      } catch (e) {
        return { id: p.id, name: p.name, analysis: null, error: String(e) };
      }
    });
    setValidation(results);
    setBottom('validation');
    setModal('analysis');
    log(`Inspected ${results.length} components for mesh topology and overhangs.`);
  }
  function orient() {
    if (!selected) return;
    void run('Orienting component', () => {
      const suggested = suggestOrientation(selected);
      const p = { ...selected, rotation: suggested.rotation };
      const a = analyzePart(p);
      p.position = [p.position[0], p.position[1], p.position[2] - a.bounds.min[2]];
      updatePart(p.id, p, 'Suggested orientation applied: ' + suggested.reason);
    });
  }
  function arrange() {
    void run('Arranging print bed', () => {
      let x = -project.bed[0] / 2 + 8,
        y = -project.bed[1] / 2 + 8,
        row = 0;
      const parts = project.parts.map((p) => {
        if (!p.visible) return p;
        if (p.locked) throw Error('Unlock visible components before arranging the bed.');
        const a = analyzePart(p);
        if (a.dimensions[0] > project.bed[0] - 16)
          throw Error(`${p.name} is wider than the print bed.`);
        if (x + a.dimensions[0] > project.bed[0] / 2 - 8) {
          x = -project.bed[0] / 2 + 8;
          y += row + 6;
          row = 0;
        }
        if (y + a.dimensions[1] > project.bed[1] / 2 - 8)
          throw Error('The parts do not fit on this bed. Increase the bed size in Settings.');
        const next = {
          ...p,
          position: [
            p.position[0] + x - a.bounds.min[0],
            p.position[1] + y - a.bounds.min[1],
            p.position[2] - a.bounds.min[2],
          ] as Vec3,
        };
        x += a.dimensions[0] + 6;
        row = Math.max(row, a.dimensions[1]);
        return next;
      });
      commit({ ...project, parts }, 'Arranged visible components on the print bed');
      setExplosion(0);
      setFitKey((v) => v + 1);
    });
  }
  function mirror() {
    if (!selected) return;
    void run('Mirroring component', () => {
      const mesh = getMesh(selected);
      const index = axes.indexOf(axis);
      const positions = mesh.positions.map((x, i) => (i % 3 === index ? -x : x));
      const indices = [...mesh.indices];
      for (let i = 0; i < indices.length; i += 3)
        [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
      updatePart(
        selected.id,
        { mesh: { positions, indices }, primitive: undefined },
        `Mirrored ${selected.name} on local ${axis.toUpperCase()}`,
      );
    });
  }
  async function generate() {
    if (!prompt.trim() || aiBusy || aiController.current || !engineReady || attachmentBusy) return;
    if (aiScope === 'edit' && !selection.length) {
      notify('Select the components you want to edit first.', true);
      return;
    }
    if (aiScope === 'edit' && selection.some((part) => part.locked)) {
      notify('Unlock the selected components before requesting an AI edit.', true);
      return;
    }
    const snapshot = projectRef.current;
    const context = aiScope === 'edit' ? selection : [];
    const controller = new AbortController();
    aiController.current = controller;
    setPlan(null);
    proposalSource.current = null;
    setAiBusy(true);
    setImageAnalysis(null);
    setAiStage('Loading local model');
    try {
      // generate owns runtime startup so cancellation also covers a cold model load.
      setAiStage('Designing locally');
      const proposal = await desktop.generate({
        prompt,
        parts: context,
        image: reference?.dataUrl,
        quality: aiQuality,
      });
      controller.signal.throwIfAborted();
      setAiStage('Building and checking geometry');
      const compiled = await compileGenerationInWorker(proposal, snapshot.bed, controller.signal);
      controller.signal.throwIfAborted();
      proposalSource.current = { project: snapshot, context };
      setPlan(compiled);
      setPreviewSelectedIds([]);
      setPreviewView('perspective');
      setPreviewWireframe(false);
      setPreviewFitKey((value) => value + 1);
      log(
        `AI built ${compiled.parts.length} checked components. Review the 3D preview before applying.`,
        'info',
      );
    } catch (e) {
      if (controller.signal.aborted)
        log('Local generation cancelled. The project was not changed.', 'info');
      else notify(e instanceof Error ? e.message : String(e), true);
    } finally {
      aiController.current = null;
      setAiBusy(false);
      setAiStage('');
      void desktop
        .getRuntime()
        .then(setRuntime)
        .catch(() => {});
    }
  }
  async function attachReference() {
    if (aiBusy || attachmentBusy) return;
    setAttachmentError('');
    setAttachmentBusy(true);
    try {
      const image = await desktop.chooseImage();
      if (image) setReference(image);
    } catch (error) {
      setAttachmentError(error instanceof Error ? error.message : String(error));
    } finally {
      setAttachmentBusy(false);
    }
  }
  async function attachMeshImage(file?: File) {
    if (!file || aiBusy || attachmentBusy || !desktop.validateImageMesh) return;
    setAttachmentError('');
    setAttachmentBusy(true);
    try {
      if (file.size > 24 * 1024 * 1024) throw Error('Choose a transparent PNG under 24 MB.');
      const data = await file.arrayBuffer();
      await desktop.validateImageMesh(data);
      setMeshSource({ file, data });
    } catch (error) {
      setAttachmentError(
        error instanceof Error
          ? error.message.replace(/^Error invoking remote method .*?: Error: /, '')
          : String(error),
      );
    } finally {
      setAttachmentBusy(false);
    }
  }
  async function generateImageMesh() {
    if (
      aiController.current ||
      !engineReady ||
      !desktop.generateImageMesh ||
      !validImageHeight ||
      !meshSource ||
      attachmentBusy
    )
      return;
    const controller = new AbortController(),
      snapshot = projectRef.current;
    aiController.current = controller;
    imageMeshActive.current = true;
    setPlan(null);
    setImageAnalysis(null);
    proposalSource.current = null;
    setAiBusy(true);
    setAiStage('TRELLIS.2 image to mesh');
    try {
      const nativeResult = await desktop.generateImageMesh({
        name: meshSource.file.name,
        data: meshSource.data,
      });
      controller.signal.throwIfAborted();
      if (!nativeResult) return;
      setAiStage('Inspecting the generated mesh');
      const { part, analysis } = await inspectImageMeshInWorker(
        nativeResult.data,
        nativeResult.name,
        targetHeight,
        controller.signal,
      );
      controller.signal.throwIfAborted();
      proposalSource.current = { project: snapshot, context: [] };
      setImageAnalysis(analysis);
      setPlan({
        name: nativeResult.name,
        summary: analysis.watertight
          ? 'TRELLIS.2 image mesh, scaled to ' +
            short(targetHeight, 2) +
            ' mm tall. Check the base, walls and supports in your slicer.'
          : '“' +
            part.name +
            '” is ' +
            short(targetHeight, 2) +
            ' mm tall. It can be edited, but cannot be exported for printing until its geometry is closed and valid.',
        parts: [part],
      });
      setPreviewSelectedIds([]);
      setPreviewView('perspective');
      setPreviewWireframe(false);
      setPreviewFitKey((value) => value + 1);
    } catch (error) {
      if (!controller.signal.aborted)
        notify(error instanceof Error ? error.message : String(error), true);
    } finally {
      aiController.current = null;
      imageMeshActive.current = false;
      void desktop
        .getRuntime()
        .then(setRuntime)
        .catch(() => {});
      setAiBusy(false);
      setAiStage('');
    }
  }
  async function cancelGeneration() {
    aiController.current?.abort();
    setAiStage('Cancelling');
    try {
      if (imageMeshActive.current) await desktop.cancelImageMesh?.();
      else await desktop.cancelGeneration();
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), true);
    }
  }
  function applyPlan(newAssembly: boolean) {
    if (!plan) return;
    const p = projectRef.current;
    const source = proposalSource.current;
    if (!source || p.id !== source.project.id) {
      notify(
        'The project changed after this proposal was requested. Generate a fresh proposal.',
        true,
      );
      return;
    }
    if (newAssembly && p !== source.project) {
      notify(
        'The scene changed after this proposal was requested. Generate again before replacing the assembly.',
        true,
      );
      return;
    }
    const ids = new Set(plan.parts.map((p) => p.id));
    const stale = source.context.some(
      (original) =>
        ids.has(original.id) &&
        JSON.stringify(p.parts.find((part) => part.id === original.id)) !==
          JSON.stringify(original),
    );
    if (stale) {
      notify(
        'A component in this proposal changed or was removed. Generate a fresh proposal to preserve your edits.',
        true,
      );
      return;
    }
    if (p.parts.some((part) => part.locked && (newAssembly || ids.has(part.id)))) {
      notify('Unlock affected components before applying this proposal.', true);
      return;
    }
    const nextParts = newAssembly
      ? plan.parts
      : [...p.parts.filter((part) => !ids.has(part.id)), ...plan.parts];
    if (nextParts.length > 300) {
      notify('This would exceed 300 components. Use the proposal as a new assembly instead.', true);
      return;
    }
    commit(
      {
        ...p,
        name: newAssembly ? plan.name : p.name,
        parts: nextParts,
        connectors: newAssembly
          ? []
          : p.connectors.filter((c) => !ids.has(c.fromPartId) && !ids.has(c.toPartId)),
      },
      `Applied local AI proposal: ${plan.name}`,
    );
    setSelectedIds(plan.parts.map((p) => p.id));
    setPlan(null);
    proposalSource.current = null;
    setFitKey((v) => v + 1);
    setExplosion(0);
  }
  const exportParts = useMemo(
    () => (exportScope === 'selected' ? selection : project.parts.filter((p) => p.visible)),
    [exportScope, selection, project.parts],
  );
  const exportIssues = useMemo(() => {
    if (modal !== 'export' || !engineReady) return [];
    return exportParts.flatMap((part) => {
      try {
        const a = analyzePart(part);
        if (a.watertight) return [];
        const reasons = [
          a.boundaryEdges ? a.boundaryEdges + ' open edges' : '',
          a.nonManifoldEdges ? a.nonManifoldEdges + ' non-manifold edges' : '',
          a.degenerateTriangles ? a.degenerateTriangles + ' zero-area triangles' : '',
          a.volume <= 0 ? 'zero or inverted volume' : '',
          ...a.warnings
            .filter((warning) => warning.includes('face winding'))
            .map((warning) => warning.replace(/\.$/, '')),
        ].filter(Boolean);
        return [{ part, reason: reasons.join(', ') || 'the surface is not closed and valid' }];
      } catch {
        return [{ part, reason: 'the geometry could not be validated' }];
      }
    });
  }, [modal, engineReady, exportParts]);
  async function doExport() {
    await run('Exporting geometry', async () => {
      const parts = exportParts;
      if (!engineReady || !parts.length || exportIssues.length) return;
      const data =
        exportFormat === '3mf'
          ? export3MF(parts)
          : exportFormat === 'zip'
            ? exportSTLBundle(parts)
            : exportStl(parts);
      const result = await desktop.exportFile({
        name: safeName(project.name) + '.' + (exportFormat === 'zip' ? 'zip' : exportFormat),
        data,
      });
      if (result) {
        notify(`Exported ${parts.length} component(s) as ${exportFormat.toUpperCase()}.`);
        setModal(null);
      }
    });
  }
  const newScene = (sample = false) => {
    const p = sample ? demoProject() : emptyProject();
    commit(p, sample ? 'Loaded CyberGuardian sample' : 'Created a new assembly');
    setPath(undefined);
    setSelectedIds([]);
    setPath(undefined);
    setExplosion(0);
    setFitKey((v) => v + 1);
  };

  return (
    <div className={`studio ${busy ? 'is-busy' : ''}`}>
      <header className="titlebar">
        <div className="brand">
          <div className="brand-mark">
            <Box size={24} />
          </div>
          <strong>
            DABHAND<span>STUDIO</span>
          </strong>
        </div>
        <div className="menubar">
          <button onClick={() => newScene()}>New</button>
          <button onClick={() => void open()}>Open</button>
          <button onClick={() => void save()}>Save</button>
          <button onClick={() => setModal('settings')}>Settings</button>
          <button onClick={() => setModal('about')}>Help</button>
        </div>
        <div className="document-title">
          {project.name}
          {dirty && <span className="dirty-dot" />}
          <span className="tag">LOCAL PROJECT</span>
        </div>
        <button className="runtime-pill" onClick={() => setModal('settings')}>
          <span className={`status-dot ${runtime.state === 'ready' ? 'green' : ''}`} />
          {runtime.state === 'ready' ? 'AI ready' : 'Local AI'}
          <ChevronDown size={12} />
        </button>
      </header>
      <div className="toolbar">
        <div className="tool-group">
          <Tool
            icon={MousePointer2}
            label="Select"
            active={mode === 'select'}
            onClick={() => setMode('select')}
          />
          <Tool
            icon={Move}
            label="Move"
            active={mode === 'translate'}
            onClick={() => setMode('translate')}
          />
          <Tool
            icon={RotateCw}
            label="Rotate"
            active={mode === 'rotate'}
            onClick={() => setMode('rotate')}
          />
          <Tool
            icon={Scaling}
            label="Scale"
            active={mode === 'scale'}
            onClick={() => setMode('scale')}
          />
          <small>TRANSFORM</small>
        </div>
        <div className="tool-group">
          <Tool icon={Scissors} label="Cut" disabled={!editable} onClick={openCut} />
          <Tool
            icon={Split}
            label="Separate"
            disabled={!editable || selection.length !== 1 || !engineReady}
            onClick={() => setSeparationSource(selected!)}
          />
          <Tool icon={FlipHorizontal2} label="Mirror" disabled={!editable} onClick={mirror} />
          <Tool icon={Box} label="Hollow" disabled={!editable} onClick={() => setModal('hollow')} />
          <small>EDIT GEOMETRY</small>
        </div>
        <div className="tool-group">
          <Tool
            icon={Boxes}
            label="Boolean"
            disabled={selection.length < 2 || selection.some((p) => p.locked)}
            onClick={() => setModal('boolean')}
          />
          <Tool
            icon={Link2}
            label="Connector"
            disabled={selection.length !== 2 || selection.some((p) => p.locked)}
            onClick={() => setModal('connector')}
          />
          <Tool
            icon={CheckSquare2}
            label="Inspect"
            disabled={!project.parts.length || !engineReady}
            onClick={validate}
          />
          <small>ASSEMBLY & ANALYSIS</small>
        </div>
        <div className="tool-group add-group">
          <Tool
            icon={Plus}
            label="Add part"
            disabled={!engineReady}
            onClick={() => setModal('primitive')}
          />
          <Tool
            icon={Upload}
            label="Import STL"
            disabled={!engineReady}
            onClick={() => void importMesh()}
          />
          <small>CREATE</small>
        </div>
        <div className="toolbar-end">
          <div className="undo-pair">
            <IconButton icon={Undo2} label="Undo (Ctrl+Z)" disabled={!past.length} onClick={undo} />
            <IconButton
              icon={Redo2}
              label="Redo (Ctrl+Y)"
              disabled={!future.length}
              onClick={redo}
            />
          </div>
          <button
            className="primary export-top"
            disabled={!engineReady || !project.parts.length}
            onClick={() => setModal('export')}
          >
            <Download size={17} />
            Export
            <ChevronDown size={13} />
          </button>
        </div>
      </div>
      <div className="studio-body">
        <nav className="rail">
          <button className={nav === 'project' ? 'active' : ''} onClick={() => setNav('project')}>
            <FolderOpen />
            <span>Project</span>
          </button>
          <button className={nav === 'parts' ? 'active' : ''} onClick={() => setNav('parts')}>
            <Box />
            <span>Parts</span>
          </button>
          <button className={nav === 'history' ? 'active' : ''} onClick={() => setNav('history')}>
            <History />
            <span>History</span>
          </button>
          <button onClick={() => setModal('primitive')}>
            <Plus />
            <span>Create</span>
          </button>
          <div className="rail-bottom">
            <button onClick={() => setModal('settings')}>
              <Settings2 />
              <span>Settings</span>
            </button>
          </div>
        </nav>
        <aside className="project-panel">
          <div className="panel-heading">
            <h2>{nav === 'history' ? 'History' : nav === 'parts' ? 'Components' : 'Project'}</h2>
            <IconButton icon={Plus} label="Add component" onClick={() => setModal('primitive')} />
          </div>
          {nav === 'history' ? (
            <div className="history-list">
              {logs.map((l) => (
                <div className="history-item" key={l.id}>
                  <span className={`log-dot ${l.kind}`} />
                  <div>
                    <p>{l.message}</p>
                    <small>{l.time}</small>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <>
              <div className="project-card">
                <div className="project-thumbnail">
                  <Boxes size={32} strokeWidth={1.2} />
                </div>
                <div>
                  <input
                    aria-label="Project name"
                    value={project.name}
                    onChange={(e) =>
                      commit({ ...project, name: e.target.value }, 'Renamed project')
                    }
                  />
                  <p>Component assembly</p>
                  <div className="project-badges">
                    <span>{project.parts.length} parts</span>
                    <span>mm</span>
                  </div>
                </div>
              </div>
              <div className="tree-search">
                <Search size={15} />
                <input
                  placeholder="Search components…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <span>⌕</span>
              </div>
              <div className="tree">
                <div className="tree-root">
                  <ChevronDown size={14} />
                  <Boxes size={16} />
                  <strong>{project.name}</strong>
                </div>
                {groups.map(([group, parts]) => (
                  <div key={group}>
                    <button
                      className="tree-group"
                      onClick={() =>
                        setCollapsed((v) =>
                          v.includes(group) ? v.filter((x) => x !== group) : [...v, group],
                        )
                      }
                    >
                      {collapsed.includes(group) ? (
                        <ChevronRight size={14} />
                      ) : (
                        <ChevronDown size={14} />
                      )}
                      <Box size={15} />
                      <strong>{group}</strong>
                      <span>{parts.length}</span>
                    </button>
                    {!collapsed.includes(group) &&
                      parts.map((p) => (
                        <div
                          key={p.id}
                          className={`tree-part ${selectedIds.includes(p.id) ? 'selected' : ''} ${!p.visible ? 'muted' : ''}`}
                          onClick={(e) => select(p.id, e.ctrlKey || e.metaKey || e.shiftKey)}
                        >
                          <span className="tree-guide" />
                          <Box size={13} />
                          <span className="part-name">{p.name}</span>
                          {p.locked && <Lock size={11} />}
                          <button
                            title={`${p.visible ? 'Hide' : 'Show'} ${p.name}`}
                            aria-label={`${p.visible ? 'Hide' : 'Show'} ${p.name}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              updatePart(
                                p.id,
                                { visible: !p.visible },
                                `${p.visible ? 'Hid' : 'Showed'} ${p.name}`,
                              );
                            }}
                          >
                            {p.visible ? <Eye size={13} /> : <EyeOff size={13} />}
                          </button>
                        </div>
                      ))}
                  </div>
                ))}
                {!project.parts.length && (
                  <div className="empty-tree">
                    <Box size={30} />
                    <p>Your assembly starts here.</p>
                    <button className="secondary" onClick={() => setModal('primitive')}>
                      Add your first part
                    </button>
                  </div>
                )}
                {project.connectors.length > 0 && (
                  <div className="connector-tree">
                    <h4>
                      <Link2 size={14} />
                      Connections <span>{project.connectors.length}</span>
                    </h4>
                    {project.connectors.map((c) => (
                      <p key={c.id}>
                        <Link size={12} />
                        {c.name}
                        <span>{c.clearance} mm</span>
                      </p>
                    ))}
                  </div>
                )}
              </div>
              <div className="project-footer">
                <span>
                  <span className="status-dot green" />
                  Local workspace
                </span>
                <IconButton icon={Save} label="Save project" onClick={() => void save()} />
              </div>
            </>
          )}
        </aside>
        <main className="workarea">
          <div className="viewport-header">
            <div className="breadcrumbs">
              <Home size={14} />
              <ChevronRight size={12} />
              {project.name}
              <ChevronRight size={12} />
              <span>{selected ? selected.name : 'Assembly'}</span>
            </div>
            <div className="view-modes">
              <button className={explosion === 0 ? 'active' : ''} onClick={() => setExplosion(0)}>
                <Box size={13} />
                Modeling
              </button>
              <button
                className={explosion > 0 ? 'active' : ''}
                onClick={() => setExplosion(explosion ? 0 : 0.7)}
              >
                <Layers size={13} />
                Assembly
              </button>
            </div>
            <select
              aria-label="Camera view"
              value={view}
              onChange={(e) => setView(e.target.value as typeof view)}
            >
              <option value="perspective">Perspective</option>
              <option value="front">Front</option>
              <option value="top">Top</option>
              <option value="right">Right</option>
            </select>
            <IconButton
              icon={Maximize}
              label="Fit model (F)"
              onClick={() => setFitKey((v) => v + 1)}
            />
          </div>
          <div className="scene" ref={composerScene}>
            {engineReady ? (
              <Viewport
                parts={project.parts}
                selectedIds={selectedIds}
                onSelect={setSelectedIds}
                onTransform={(id, position, rotation, scale) =>
                  updatePart(id, { position, rotation, scale }, 'Transformed component')
                }
                mode={mode}
                explosion={explosion}
                wireframe={wireframe}
                showBed={showBed}
                bed={project.bed}
                view={view}
                fitKey={fitKey}
                sectionZ={sectionZ}
              />
            ) : (
              <div className="engine-loading">
                {engineError ? <AlertTriangle /> : <LoaderCircle className="spin" />}
                <p>{engineError || 'Starting solid geometry engine…'}</p>
              </div>
            )}
            <div className="scene-tools">
              <IconButton
                icon={MousePointer2}
                label="Selection tool"
                active={mode === 'select'}
                onClick={() => setMode('select')}
              />
              <IconButton
                icon={Move}
                label="Transform move"
                active={mode === 'translate'}
                onClick={() => setMode('translate')}
              />
              <IconButton
                icon={Grid3X3}
                label="Toggle wireframe"
                active={wireframe}
                onClick={() => setWireframe(!wireframe)}
              />
              <IconButton
                icon={ScanLine}
                label="Toggle section view"
                active={sectionZ !== null}
                onClick={() => setSectionZ(sectionZ === null ? 75 : null)}
              />
            </div>
            <div className="assembly-control">
              <div>
                <Layers size={15} />
                <strong>Exploded view</strong>
                <button
                  aria-label="Toggle exploded view"
                  className={`switch ${explosion > 0 ? 'on' : ''}`}
                  onClick={() => setExplosion(explosion ? 0 : 0.7)}
                >
                  <span />
                </button>
              </div>
              <label>
                <input
                  aria-label="Explosion amount"
                  type="range"
                  min="0"
                  max="1.5"
                  step="0.01"
                  value={explosion}
                  onChange={(e) => setExplosion(Number(e.target.value))}
                />
                <span>{explosion.toFixed(2)}</span>
              </label>
              {explosion > 0 && <small>Display only · exports use actual positions</small>}
              {sectionZ !== null && (
                <label className="section-slider">
                  <span>Z</span>
                  <input
                    aria-label="Section height"
                    type="range"
                    min="0"
                    max={project.bed[2]}
                    value={sectionZ}
                    onChange={(e) => setSectionZ(Number(e.target.value))}
                  />
                  <span>{sectionZ} mm</span>
                </label>
              )}
            </div>
            <div className="viewport-bottom">
              <div className="scene-options">
                <span>
                  <MousePointer2 size={13} />
                  {selection.length ? `${selection.length} selected` : 'Select a component'}
                </span>
                <button className={showBed ? 'active' : ''} onClick={() => setShowBed(!showBed)}>
                  <Grid3X3 size={14} />
                  Print bed
                </button>
                <span>
                  {project.bed[0]} × {project.bed[1]} mm
                </span>
              </div>
            </div>
          </div>
          <section className="bottom-panel">
            <div className="bottom-tabs">
              <button
                className={bottom === 'activity' ? 'active' : ''}
                onClick={() => setBottom('activity')}
              >
                <Activity size={14} />
                Activity<span>{logs.length}</span>
              </button>
              <button
                className={bottom === 'validation' ? 'active' : ''}
                onClick={() => setBottom('validation')}
              >
                <CheckSquare2 size={14} />
                Validation{validation.length > 0 && <span>{validation.length}</span>}
              </button>
              <button
                className={bottom === 'assembly' ? 'active' : ''}
                onClick={() => setBottom('assembly')}
              >
                <Boxes size={14} />
                Assembly info
              </button>
              <div />
              <span className="engine-label">Manifold solid geometry</span>
            </div>
            <div className="bottom-content">
              {bottom === 'activity' ? (
                <>
                  <div className="activity-entries">
                    {logs.slice(0, 3).map((l) => (
                      <div key={l.id}>
                        {l.kind === 'error' ? (
                          <AlertTriangle size={15} className="amber" />
                        ) : l.kind === 'success' ? (
                          <CheckCircle2 size={15} className="green-text" />
                        ) : (
                          <Info size={15} className="purple-text" />
                        )}
                        <span>{l.message}</span>
                        <time>{l.time}</time>
                      </div>
                    ))}
                  </div>
                  <div className="session-card">
                    <span>WORKSPACE</span>
                    <strong>
                      {project.parts.length}
                      <small> components</small>
                    </strong>
                    <p>{short(triangleCount, 0)} triangles · millimeters</p>
                  </div>
                </>
              ) : bottom === 'validation' ? (
                <div className="validation-summary">
                  {validation.length ? (
                    <>
                      <CheckSquare2 className="purple-text" />
                      <div>
                        <strong>
                          {validation.filter((v) => v.analysis?.watertight).length} /{' '}
                          {validation.length} components are closed meshes
                        </strong>
                        <p>
                          Overhang estimates available. Wall thickness, collisions, supports, and
                          printer calibration require separate review.
                        </p>
                      </div>
                      <button className="secondary" onClick={() => setModal('analysis')}>
                        View results
                      </button>
                    </>
                  ) : (
                    <>
                      <Info size={18} />
                      <p>Run Inspect to check mesh topology and overhangs for each component.</p>
                      <button className="secondary" onClick={validate} disabled={!engineReady}>
                        Inspect assembly
                      </button>
                    </>
                  )}
                </div>
              ) : (
                <div className="assembly-summary">
                  <div>
                    <span>Components</span>
                    <strong>{project.parts.length}</strong>
                  </div>
                  <div>
                    <span>Connections</span>
                    <strong>{project.connectors.length}</strong>
                  </div>
                  <div>
                    <span>Print volume</span>
                    <strong>
                      {project.bed.join(' × ')} <small>mm</small>
                    </strong>
                  </div>
                  <button className="secondary" onClick={arrange} disabled={!engineReady}>
                    Arrange on bed
                    <ArrowRight size={14} />
                  </button>
                </div>
              )}
            </div>
          </section>
        </main>
        <aside className="inspector">
          <div className="panel-heading inspector-tabs">
            <h2>Properties</h2>
            <span>COMPONENT</span>
          </div>
          {selected ? (
            <>
              <div className="selected-title">
                <span className="selected-icon">
                  <Box size={20} />
                </span>
                <div>
                  <input
                    aria-label="Component name"
                    value={selected.name}
                    onChange={(e) =>
                      updatePart(selected.id, { name: e.target.value }, 'Renamed component')
                    }
                  />
                  <small>
                    {selection.length > 1
                      ? `${selection.length} selected · editing first`
                      : selected.primitive
                        ? `${selected.primitive.kind} · parametric`
                        : 'Mesh component'}
                  </small>
                </div>
                <IconButton
                  icon={selected.locked ? Lock : Unlock}
                  label={selected.locked ? 'Unlock component' : 'Lock component'}
                  onClick={() => updatePart(selected.id, { locked: !selected.locked })}
                />
              </div>
              <div className="inspector-scroll">
                <Section title="Transform" extra={<span className="unit-label">mm / deg</span>}>
                  <fieldset disabled={!editable}>
                    <div className="vector-label">Position</div>
                    <div className="vector-row">
                      {axes.map((a, i) => (
                        <Field
                          key={a}
                          label={a.toUpperCase()}
                          value={selected.position[i]}
                          step={0.5}
                          onChange={(v) => {
                            const next = [...selected.position] as Vec3;
                            next[i] = v;
                            updatePart(selected.id, { position: next }, 'Moved component');
                          }}
                        />
                      ))}
                    </div>
                    <div className="vector-label">Rotation</div>
                    <div className="vector-row">
                      {axes.map((a, i) => (
                        <Field
                          key={a}
                          label={'R' + a.toUpperCase()}
                          value={selected.rotation[i]}
                          onChange={(v) => {
                            const next = [...selected.rotation] as Vec3;
                            next[i] = v;
                            updatePart(selected.id, { rotation: next }, 'Rotated component');
                          }}
                        />
                      ))}
                    </div>
                    <div className="vector-label">Scale</div>
                    <div className="vector-row">
                      {axes.map((a, i) => (
                        <Field
                          key={a}
                          label={'S' + a.toUpperCase()}
                          min={0.01}
                          step={0.1}
                          value={selected.scale[i]}
                          onChange={(v) => {
                            const next = [...selected.scale] as Vec3;
                            next[i] = v;
                            updatePart(selected.id, { scale: next }, 'Scaled component');
                          }}
                        />
                      ))}
                    </div>
                  </fieldset>
                </Section>
                <Section title="Geometry">
                  <fieldset disabled={!editable}>
                    {selected.primitive ? (
                      <>
                        <div className="vector-label">Local dimensions</div>
                        <div className="vector-row">
                          {['Width', 'Depth', 'Height'].map((a, i) => (
                            <Field
                              key={a}
                              label={a}
                              min={0.2}
                              value={selected.primitive!.size[i]}
                              suffix=""
                              onChange={(v) => {
                                const size = [...selected.primitive!.size] as Vec3;
                                size[i] = v;
                                updatePart(
                                  selected.id,
                                  { primitive: { ...selected.primitive!, size } },
                                  'Changed primitive dimensions',
                                );
                              }}
                            />
                          ))}
                        </div>
                      </>
                    ) : (
                      <p className="subtle">
                        Mesh geometry · use transforms or solid operations to modify.
                      </p>
                    )}
                    <div className="metric-row">
                      <span>Triangles</span>
                      <strong>{short(analysis?.triangles || 0, 0)}</strong>
                    </div>
                    <div className="metric-row">
                      <span>Bounding size</span>
                      <strong>{analysis?.dimensions.map((v) => short(v)).join(' × ')} mm</strong>
                    </div>
                  </fieldset>
                </Section>
                <Section title="Appearance">
                  <div className="color-row">
                    <label className="color-swatch" style={{ background: selected.color }}>
                      <input
                        type="color"
                        aria-label="Component color"
                        value={selected.color}
                        onChange={(e) =>
                          updatePart(
                            selected.id,
                            { color: e.target.value },
                            'Changed component color',
                          )
                        }
                      />
                    </label>
                    <div>
                      <strong>Studio material</strong>
                      <span>Color is for visualization</span>
                    </div>
                  </div>
                  <label className="inline-field">
                    Group
                    <input
                      aria-label="Component group"
                      value={selected.group}
                      onChange={(e) =>
                        updatePart(
                          selected.id,
                          { group: e.target.value },
                          'Changed component group',
                        )
                      }
                    />
                  </label>
                </Section>
                <Section title="Mesh health">
                  {analysis ? (
                    <>
                      <div
                        className={`health-heading ${analysis.watertight ? 'green-text' : 'amber'}`}
                      >
                        {analysis.watertight ? (
                          <CheckCircle2 size={16} />
                        ) : (
                          <AlertTriangle size={16} />
                        )}
                        <strong>{analysis.watertight ? 'Closed surface' : 'Needs repair'}</strong>
                      </div>
                      <div className="metric-row">
                        <span>Volume</span>
                        <strong>{short(analysis.volume / 1000, 2)} cm³</strong>
                      </div>
                      <div className="metric-row">
                        <span>Open edges</span>
                        <strong>{analysis.boundaryEdges}</strong>
                      </div>
                      <div className="metric-row">
                        <span>Overhang area &gt;45°</span>
                        <strong className={analysis.overhangPercent > 10 ? 'amber' : ''}>
                          {short(analysis.overhangPercent)}%
                        </strong>
                      </div>
                      <p className="analysis-note">
                        Geometry checks are estimates. Confirm wall thickness, fit, and supports in
                        your slicer.
                      </p>
                    </>
                  ) : (
                    <p className="subtle">Mesh analysis unavailable.</p>
                  )}
                </Section>
                <Section title="Print preparation">
                  <button className="full-button" disabled={!editable} onClick={orient}>
                    <RotateCcw size={15} />
                    Suggest flat orientation
                  </button>
                  <button
                    className="full-button"
                    disabled={!editable}
                    onClick={() => {
                      if (analysis)
                        updatePart(
                          selected.id,
                          {
                            position: [
                              selected.position[0],
                              selected.position[1],
                              selected.position[2] - analysis.bounds.min[2],
                            ],
                          },
                          'Placed component on bed',
                        );
                    }}
                  >
                    <Grid3X3 size={15} />
                    Place on print bed
                  </button>
                </Section>
                {project.connectors.filter(
                  (c) => c.fromPartId === selected.id || c.toPartId === selected.id,
                ).length > 0 && (
                  <Section title="Connections">
                    {project.connectors
                      .filter((c) => c.fromPartId === selected.id || c.toPartId === selected.id)
                      .map((c) => (
                        <div className="connection-item" key={c.id}>
                          <Link size={13} />
                          <div>
                            {c.name}
                            <small>Radial clearance {c.clearance} mm</small>
                          </div>
                        </div>
                      ))}
                  </Section>
                )}
                <Section title="Mesh tools">
                  <button
                    className="full-button"
                    disabled={!editable}
                    onClick={() =>
                      void replaceGeometry('Repaired mesh topology', async () => [
                        await repairPart(selected!),
                      ])
                    }
                  >
                    <CheckSquare2 size={15} />
                    Weld & repair topology
                  </button>
                  <button
                    className="full-button"
                    disabled={!editable}
                    onClick={() => setModal('simplify')}
                  >
                    <Minus size={15} />
                    Simplify details
                  </button>
                </Section>
                <div className="part-actions">
                  <button className="secondary" onClick={duplicate}>
                    <Copy size={14} />
                    Duplicate
                  </button>
                  <IconButton
                    icon={Trash2}
                    label="Delete selected components"
                    disabled={!editable}
                    onClick={removeSelected}
                  />
                </div>
              </div>
            </>
          ) : (
            <div className="inspector-empty">
              <div className="empty-glyph">
                <MousePointer2 size={28} />
              </div>
              <h3>Every part, in your hands.</h3>
              <p>
                Select a component in the scene or project tree to edit its dimensions, inspect its
                mesh, and prepare it for print.
              </p>
              <div className="shortcut-row">
                <kbd>Ctrl</kbd>
                <span>+ click to select multiple</span>
              </div>
              <button className="secondary" onClick={() => setModal('primitive')}>
                <Plus size={15} />
                Create a component
              </button>
              <div className="assembly-facts">
                <span>ASSEMBLY</span>
                <div>
                  <span>Components</span>
                  <strong>{project.parts.length}</strong>
                </div>
                <div>
                  <span>Connections</span>
                  <strong>{project.connectors.length}</strong>
                </div>
                <div>
                  <span>Units</span>
                  <strong>Millimeters</strong>
                </div>
              </div>
            </div>
          )}
        </aside>
        <FloatingComposer scene={composerScene}>
          <div className="composer-modes" role="group" aria-label="How to create your model">
            <button
              type="button"
              aria-pressed={composerMode === 'text'}
              disabled={aiBusy || attachmentBusy}
              onClick={() => {
                setComposerMode('text');
                setAttachmentError('');
              }}
            >
              Describe a model
            </button>
            <button
              type="button"
              aria-pressed={composerMode === 'image'}
              disabled={aiBusy || attachmentBusy}
              onClick={() => {
                setComposerMode('image');
                setAttachmentError('');
              }}
            >
              Turn image into mesh
            </button>
          </div>
          {composerMode === 'text' ? (
            <div className="composer-inputs">
              <label className="stacked-field">
                {aiScope === 'edit' ? 'What should change?' : 'What do you want to make?'}
                <textarea
                  aria-label="AI prompt"
                  rows={3}
                  maxLength={5000}
                  disabled={aiBusy}
                  value={prompt}
                  onChange={(event) => setPrompt(event.target.value)}
                  placeholder={
                    aiScope === 'edit'
                      ? 'Make the selected base 10 mm wider.'
                      : 'A 180 mm desk organizer with two removable cups and a tray…'
                  }
                  onKeyDown={(event) => {
                    if (
                      event.key === 'Enter' &&
                      (event.ctrlKey || event.metaKey) &&
                      !event.nativeEvent.isComposing
                    ) {
                      event.preventDefault();
                      void generate();
                    }
                  }}
                />
              </label>
              {reference ? (
                <div className="composer-attachment">
                  <img src={reference.dataUrl} alt="Reference preview" />
                  <span title={reference.name}>{reference.name}</span>
                  <button
                    className="secondary"
                    disabled={aiBusy || attachmentBusy}
                    onClick={() => void attachReference()}
                  >
                    Replace reference
                  </button>
                  <button
                    className="secondary"
                    disabled={aiBusy || attachmentBusy}
                    onClick={() => {
                      setReference(null);
                      setAttachmentError('');
                    }}
                  >
                    Remove reference
                  </button>
                </div>
              ) : (
                <div className="composer-line">
                  <button
                    className="secondary"
                    disabled={aiBusy || attachmentBusy}
                    onClick={() => void attachReference()}
                  >
                    <ImagePlus size={14} /> Add reference image
                  </button>
                  <small>Optional</small>
                </div>
              )}
            </div>
          ) : imageMeshReady ? (
            <div className="composer-inputs">
              <input
                ref={meshInput}
                hidden
                type="file"
                accept="image/png,.png"
                aria-label="Choose a transparent PNG"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  void attachMeshImage(file);
                }}
              />
              <div
                className={meshDrag ? 'composer-drop dragging' : 'composer-drop'}
                onDragOver={(event) => {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = aiBusy || attachmentBusy ? 'none' : 'copy';
                  if (!aiBusy && !attachmentBusy) setMeshDrag(true);
                }}
                onDragLeave={(event) => {
                  if (
                    !(event.relatedTarget instanceof Node) ||
                    !event.currentTarget.contains(event.relatedTarget)
                  )
                    setMeshDrag(false);
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  setMeshDrag(false);
                  if (aiBusy || attachmentBusy) return;
                  if (event.dataTransfer.files.length !== 1) {
                    setAttachmentError('Drop one transparent PNG at a time.');
                    return;
                  }
                  void attachMeshImage(event.dataTransfer.files[0]);
                }}
              >
                {meshSource ? (
                  <div className="composer-attachment">
                    {meshPreview && <img src={meshPreview} alt="Source image preview" />}
                    <span title={meshSource.file.name}>{meshSource.file.name}</span>
                    <button
                      className="secondary"
                      disabled={aiBusy || attachmentBusy}
                      onClick={() => meshInput.current?.click()}
                    >
                      Replace image
                    </button>
                    <button
                      className="secondary"
                      disabled={aiBusy || attachmentBusy}
                      onClick={() => {
                        setMeshSource(null);
                        setAttachmentError('');
                      }}
                    >
                      Remove image
                    </button>
                  </div>
                ) : (
                  <button
                    className="composer-browse"
                    disabled={aiBusy || attachmentBusy}
                    onClick={() => meshInput.current?.click()}
                  >
                    <ImagePlus size={20} /> <strong>Drop a transparent PNG or browse</strong>
                    <small>One subject, transparent background · up to 24 MB</small>
                  </button>
                )}
              </div>
            </div>
          ) : (
            <p className="composer-note">
              {imageMeshReady === null
                ? 'Checking for the local image model…'
                : 'The optional image-to-mesh model is not installed. You can still describe a model.'}
            </p>
          )}
          {attachmentBusy && <small role="status">Checking image…</small>}
          {attachmentError && (
            <p className="composer-error" role="alert">
              {attachmentError}
            </p>
          )}
          <div className="composer-footer">
            {composerMode === 'text' ? (
              <label className="stacked-field">
                Task
                <select
                  aria-label="Generation task"
                  value={aiScope}
                  disabled={aiBusy}
                  onChange={(event) => setAiScope(event.target.value as 'create' | 'edit')}
                >
                  <option value="create">Create new</option>
                  <option value="edit">Edit selected ({selection.length})</option>
                </select>
              </label>
            ) : imageMeshReady ? (
              <label className="stacked-field">
                Target height (mm)
                <input
                  type="number"
                  min="10"
                  max="240"
                  step="any"
                  value={imageHeight}
                  aria-invalid={!validImageHeight}
                  disabled={aiBusy}
                  onChange={(event) => setImageHeight(event.target.value)}
                />
              </label>
            ) : null}
            <button
              className="primary"
              onClick={() => void (composerMode === 'text' ? generate() : generateImageMesh())}
              disabled={
                aiBusy ||
                !!busy ||
                !engineReady ||
                attachmentBusy ||
                (composerMode === 'text'
                  ? !prompt.trim() || (aiScope === 'edit' && !selection.length)
                  : !imageMeshReady || !meshSource || !validImageHeight)
              }
            >
              {aiBusy ? <LoaderCircle size={15} className="spin" /> : <Sparkles size={15} />}
              {aiBusy ? 'Generating…' : 'Generate preview'}
            </button>
            {aiBusy && (
              <button
                className="secondary"
                disabled={aiStage === 'Cancelling'}
                aria-label="Cancel generation"
                onClick={() => void cancelGeneration()}
              >
                <Square size={13} /> Cancel
              </button>
            )}
          </div>
          {composerMode === 'image' && imageMeshReady && !validImageHeight && (
            <small className="amber">Enter a height between 10 and 240 mm.</small>
          )}
          {composerMode === 'image' && meshSource && runtime.state === 'ready' && !aiBusy && (
            <small className="composer-note">
              Generating will switch from the idle text model to the image model.
            </small>
          )}
          {aiBusy && (
            <div className="ai-progress" role="status">
              <span>
                {aiStage} · {Math.floor(aiElapsed / 60)}:{String(aiElapsed % 60).padStart(2, '0')}
              </span>
              <span>
                {imageMeshActive.current
                  ? 'Image-to-mesh runs offline and can take several minutes.'
                  : 'Detailed CPU generation can take several minutes.'}
              </span>
            </div>
          )}
          <details className="composer-advanced">
            <summary>Advanced</summary>
            <div className="composer-line">
              {composerMode === 'text' && (
                <label className="stacked-field">
                  Detail
                  <select
                    aria-label="Generation detail"
                    value={aiQuality}
                    disabled={aiBusy}
                    onChange={(event) => setAiQuality(event.target.value as 'draft' | 'detailed')}
                  >
                    <option value="detailed">Detailed · slower</option>
                    <option value="draft">Quick draft</option>
                  </select>
                </label>
              )}
              <span>{composerMode === 'image' ? 'TRELLIS.2 · local Vulkan' : runtime.model}</span>
              <button className="secondary" disabled={aiBusy} onClick={() => setModal('settings')}>
                Configure local AI
              </button>
            </div>
          </details>
        </FloatingComposer>
      </div>
      <footer className="statusbar">
        <span>
          <span className={`status-dot ${engineReady ? 'green' : ''}`} />
          {busy || 'Ready'}
        </span>
        <i />
        <span>
          {selection.length
            ? `Selection: ${selection.length} component${selection.length > 1 ? 's' : ''}`
            : 'No selection'}
        </span>
        <i />
        <span>Units: millimeters (mm)</span>
        <div />
        <span>
          <Cpu size={13} />
          {runtime.state === 'ready' ? 'Local AI connected' : 'Local processing'}
        </span>
        <i />
        <span>
          <Save size={12} />
          {dirty
            ? 'Unsaved changes · recovery enabled'
            : savedAt
              ? `Saved ${savedAt}`
              : 'Local recovery enabled'}
        </span>
        <i />
        <span className="version">v0.2.0</span>
      </footer>
      {toast && (
        <div role="status" className={`toast ${toast.error ? 'error' : ''}`}>
          {toast.error ? <AlertTriangle size={17} /> : <CheckCircle2 size={17} />}
          <span>{toast.message}</span>
          <IconButton icon={X} label="Dismiss notification" onClick={() => setToast(null)} />
        </div>
      )}
      {busy && (
        <div className="busy-indicator">
          <LoaderCircle className="spin" size={15} />
          {busy}…
        </div>
      )}

      {separationSource && (
        <SeparationDialog
          part={separationSource}
          bed={project.bed}
          onClose={closeSeparation}
          onApply={(parts) => {
            const current = projectRef.current;
            const source = current.parts.find((p) => p.id === separationSource.id);
            if (source !== separationSource || source.locked) {
              notify(
                'The source changed while the separation preview was open. Reopen Separate to analyze the current component.',
                true,
              );
              return;
            }
            if (parts.length < 2 || current.parts.length - 1 + parts.length > 300) {
              notify(
                'This separation must produce 2 or more components within the 300-component project limit.',
                true,
              );
              return;
            }
            const index = current.parts.findIndex((p) => p.id === source.id);
            commit(
              {
                ...current,
                parts: [
                  ...current.parts.slice(0, index),
                  ...parts,
                  ...current.parts.slice(index + 1),
                ],
                connectors: current.connectors.filter(
                  (c) => c.fromPartId !== source.id && c.toPartId !== source.id,
                ),
              },
              `Separated ${source.name} into ${parts.length} closed components; source geometry preserved in Undo`,
            );
            setSelectedIds(parts.map((p) => p.id));
            setSeparationSource(null);
            setExplosion(0.45);
            setFitKey((v) => v + 1);
          }}
        />
      )}
      {modal === 'primitive' && (
        <Dialog
          title="Create a component"
          subtitle="A solid, editable part with dimensions in millimeters."
          onClose={() => setModal(null)}
        >
          <div className="dialog-body">
            <button className="full-button" onClick={() => setModal('threads')}>
              <Settings2 size={16} />
              Create a threaded screw & nut
              <ArrowRight size={14} />
            </button>
            <div className="primitive-grid">
              {(['box', 'cylinder', 'sphere', 'cone', 'torus'] as PrimitiveKind[]).map((k) => (
                <button key={k} className={kind === k ? 'active' : ''} onClick={() => setKind(k)}>
                  <Box size={23} />
                  {k[0].toUpperCase() + k.slice(1)}
                </button>
              ))}
            </div>
            <label className="stacked-field">
              Component name
              <input
                value={newName}
                placeholder="Name your component"
                onChange={(e) => setNewName(e.target.value)}
              />
            </label>
            <div className="vector-row">
              {['Width (X)', 'Depth (Y)', 'Height (Z)'].map((s, i) => (
                <Field
                  key={s}
                  label={s}
                  value={newSize[i]}
                  min={0.2}
                  onChange={(v) => setNewSize((p) => p.map((n, j) => (j === i ? v : n)) as Vec3)}
                  suffix="mm"
                />
              ))}
            </div>
          </div>
          <footer>
            <button className="secondary" onClick={() => setModal(null)}>
              Cancel
            </button>
            <button
              className="primary"
              onClick={() => {
                const part = createPart(kind, newName || undefined, newSize, [
                  0,
                  0,
                  newSize[2] / 2,
                ]);
                commit({ ...project, parts: [...project.parts, part] }, `Created ${part.name}`);
                setSelectedIds([part.id]);
                setModal(null);
                setNewName('');
              }}
            >
              Create component
              <Plus size={15} />
            </button>
          </footer>
        </Dialog>
      )}
      {modal === 'boolean' && (
        <Dialog
          title="Boolean solid operation"
          subtitle="Combine the selected solids, or cut one with another."
          onClose={() => setModal(null)}
        >
          <div className="dialog-body">
            <label className="stacked-field">
              Operation
              <select
                value={booleanOp}
                onChange={(e) => setBooleanOp(e.target.value as typeof booleanOp)}
              >
                <option value="union">Union · combine all selected solids</option>
                <option value="subtract">
                  Subtract · cut other solids from the first selected
                </option>
                <option value="intersect">Intersect · retain shared material</option>
              </select>
            </label>
            <p className="dialog-note">
              First component: {selection[0]?.name}. Inputs are replaced by the result. Undo
              restores the original parts. Subtract a cylinder to create a drain hole through a
              hollow wall.
            </p>
          </div>
          <footer>
            <button className="secondary" onClick={() => setModal(null)}>
              Cancel
            </button>
            <button
              className="primary"
              disabled={!!busy}
              onClick={() =>
                void replaceGeometry(
                  'Applied solid ' + booleanOp,
                  async () => [await booleanParts(selection, booleanOp)],
                  true,
                )
              }
            >
              Apply operation
              <Boxes size={15} />
            </button>
          </footer>
        </Dialog>
      )}
      {modal === 'simplify' && (
        <Dialog
          title="Simplify component"
          subtitle="Reduce geometric details within a dimensional tolerance."
          onClose={() => setModal(null)}
        >
          <div className="dialog-body">
            <Field
              label="Maximum deviation"
              value={simplifyTolerance}
              min={0.001}
              max={5}
              step={0.05}
              onChange={setSimplifyTolerance}
              suffix="mm"
            />
            <p className="dialog-note">
              Inspect the result around mating surfaces and fine features. Undo is available if the
              detail loss is too large.
            </p>
          </div>
          <footer>
            <button className="secondary" onClick={() => setModal(null)}>
              Cancel
            </button>
            <button
              className="primary"
              disabled={!!busy}
              onClick={() =>
                void replaceGeometry('Simplified component', async () => [
                  await simplifyPart(selected!, simplifyTolerance),
                ])
              }
            >
              Simplify mesh
              <Minus size={15} />
            </button>
          </footer>
        </Dialog>
      )}
      {modal === 'threads' && (
        <Dialog
          title="Threaded screw & nut"
          subtitle="Create a matched, editable helical connection."
          onClose={() => setModal(null)}
        >
          <div className="dialog-body">
            <div className="vector-row">
              <Field
                label="Diameter"
                value={threadDiameter}
                min={4}
                max={100}
                onChange={setThreadDiameter}
              />
              <Field
                label="Pitch"
                value={threadPitch}
                min={1}
                max={50}
                step={0.5}
                onChange={setThreadPitch}
              />
              <Field
                label="Length"
                value={threadLength}
                min={2}
                max={1000}
                onChange={setThreadLength}
              />
            </div>
            <div style={{ marginTop: 18 }}>
              <Field
                label="Radial clearance"
                value={clearance}
                min={0}
                max={1}
                step={0.05}
                onChange={setClearance}
                suffix="mm"
              />
            </div>
            <p className="dialog-note">
              A coarse triangular thread profile with a hex head and nut. This is a custom printable
              thread, not an ISO or ANSI fastener. Use 2–30 turns, with pitch no greater than half
              the diameter. Print a fit sample before use.
            </p>
          </div>
          <footer>
            <button className="secondary" onClick={() => setModal(null)}>
              Cancel
            </button>
            <button
              className="primary"
              disabled={!!busy}
              onClick={() =>
                void run('Creating threaded pair', async () => {
                  const parts = await createThreadedPair({
                    diameter: threadDiameter,
                    pitch: threadPitch,
                    length: threadLength,
                    clearance,
                  });
                  commit(
                    { ...project, parts: [...project.parts, ...parts] },
                    'Created a threaded screw and nut',
                  );
                  setSelectedIds(parts.map((p) => p.id));
                  setModal(null);
                  setFitKey((v) => v + 1);
                })
              }
            >
              Create threaded pair
              <Settings2 size={15} />
            </button>
          </footer>
        </Dialog>
      )}
      {modal === 'cut' && (
        <Dialog
          title="Split with a plane"
          subtitle="Creates two independently editable solids with closed cut surfaces."
          onClose={() => setModal(null)}
        >
          <div className="dialog-body">
            <label className="stacked-field">
              Plane normal
              <select
                value={axis}
                onChange={(e) => {
                  const a = e.target.value as Axis;
                  setAxis(a);
                  if (analysis) {
                    const i = axes.indexOf(a);
                    setOffset((analysis.bounds.min[i] + analysis.bounds.max[i]) / 2);
                  }
                }}
              >
                {axes.map((a) => (
                  <option key={a} value={a}>
                    {a.toUpperCase()} axis
                  </option>
                ))}
              </select>
            </label>
            <Field
              label="Plane position (world coordinates)"
              value={offset}
              step={0.5}
              onChange={setOffset}
              suffix="mm"
            />
            <p className="dialog-note">
              Select the resulting two parts to add a mating pin and socket. Use Separate to extract
              existing disconnected shells.
            </p>
          </div>
          <footer>
            <button className="secondary" onClick={() => setModal(null)}>
              Cancel
            </button>
            <button
              className="primary"
              disabled={!!busy}
              onClick={() =>
                void replaceGeometry('Split component into closed solids', () =>
                  splitPart(selected!, axis, offset),
                )
              }
            >
              <Scissors size={15} />
              Split component
            </button>
          </footer>
        </Dialog>
      )}
      {modal === 'hollow' && (
        <Dialog
          title="Hollow component"
          subtitle="Subtract an offset inner cavity from a closed solid."
          onClose={() => setModal(null)}
        >
          <div className="dialog-body">
            <Field
              label="Wall thickness"
              value={thickness}
              min={0.2}
              step={0.2}
              onChange={setThickness}
              suffix="mm"
            />
            <p className="dialog-note">
              Uses a spherical inward offset on closed meshes up to 5,000 triangles. This creates an
              enclosed cavity; add resin drain holes with a cylinder and Subtract. Thickness is in
              world millimeters.
            </p>
          </div>
          <footer>
            <button className="secondary" onClick={() => setModal(null)}>
              Cancel
            </button>
            <button
              className="primary"
              disabled={!!busy}
              onClick={() =>
                void replaceGeometry('Hollowed component', async () => [
                  await hollowPart(selected!, thickness),
                ])
              }
            >
              Create cavity
              <Box size={15} />
            </button>
          </footer>
        </Dialog>
      )}
      {modal === 'connector' && (
        <Dialog
          title="Pin & socket connection"
          subtitle="Add a pin to the first selected part and a matching socket to the second."
          onClose={() => setModal(null)}
        >
          <div className="dialog-body">
            <div className="connection-pair">
              <Box size={16} />
              {selection[0]?.name}
              <ArrowRight size={14} />
              {selection[1]?.name}
            </div>
            <label className="stacked-field">
              Connection axis
              <select value={axis} onChange={(e) => setAxis(e.target.value as Axis)}>
                {axes.map((a) => (
                  <option key={a} value={a}>
                    {a.toUpperCase()} axis
                  </option>
                ))}
              </select>
            </label>
            <div className="vector-row">
              <Field
                label="Pin radius"
                value={pinRadius}
                min={0.2}
                step={0.1}
                onChange={setPinRadius}
              />
              <Field
                label="Pin length"
                value={pinDepth}
                min={0.5}
                step={0.5}
                onChange={setPinDepth}
              />
              <Field
                label="Radial clearance"
                value={clearance}
                min={0}
                step={0.05}
                onChange={setClearance}
              />
            </div>
            <p className="dialog-note">
              The parts must meet along the chosen axis and overlap across the other axes. Test fit
              tolerances with your printer and material.
            </p>
          </div>
          <footer>
            <button className="secondary" onClick={() => setModal(null)}>
              Cancel
            </button>
            <button
              className="primary"
              disabled={!!busy}
              onClick={() =>
                void run('Adding pin and socket', async () => {
                  const r = await addPinSocket(
                    selection[0],
                    selection[1],
                    axis,
                    pinRadius,
                    pinDepth,
                    clearance,
                  );
                  const ids = selection.map((p) => p.id);
                  commit(
                    {
                      ...project,
                      parts: project.parts.map((p) => r.parts.find((x) => x.id === p.id) || p),
                      connectors: [
                        ...project.connectors.filter(
                          (c) => !ids.includes(c.fromPartId) && !ids.includes(c.toPartId),
                        ),
                        r.connector,
                      ],
                    },
                    'Added a mating pin and socket',
                  );
                  setModal(null);
                })
              }
            >
              <Link2 size={15} />
              Create connection
            </button>
          </footer>
        </Dialog>
      )}
      {modal === 'export' && (
        <Dialog
          title="Export for printing"
          subtitle="Real geometry in millimeters. Exploded view does not affect exports."
          onClose={() => setModal(null)}
        >
          <div className="dialog-body">
            <label className="stacked-field">
              File format
              <select
                aria-label="File format"
                value={exportFormat}
                onChange={(e) => setExportFormat(e.target.value)}
              >
                <option value="3mf">3MF · separate objects in one project</option>
                <option value="stl">Binary STL · combined geometry</option>
                <option value="zip">ZIP · one binary STL per component</option>
              </select>
            </label>
            <label className="stacked-field">
              Components
              <select
                aria-label="Export components"
                value={exportScope}
                onChange={(e) => setExportScope(e.target.value)}
              >
                <option value="visible">
                  All visible components ({project.parts.filter((p) => p.visible).length})
                </option>
                <option value="selected">Selected components ({selection.length})</option>
              </select>
            </label>
            {exportIssues.length > 0 && (
              <div className="export-warning" role="alert">
                <strong>Print export blocked</strong>
                <ul>
                  {exportIssues.map(({ part, reason }) => (
                    <li key={part.id}>
                      <strong>{part.name}:</strong> {reason}.
                    </li>
                  ))}
                </ul>
                <p>
                  Inspect these components. Repair can weld duplicate vertices, but it does not fill
                  arbitrary holes. Repair or replace them, or select only closed components to
                  export.
                </p>
              </div>
            )}
            <div className="info-callout">
              <Info size={18} />
              <p>
                Exports check for closed meshes. Inspect wall thickness, clearances, orientation,
                and supports in your slicer before printing.
              </p>
            </div>
          </div>
          <footer>
            <button className="secondary" onClick={() => setModal(null)}>
              Cancel
            </button>
            <button
              className="primary"
              disabled={!!busy || !engineReady || !exportParts.length || !!exportIssues.length}
              onClick={() => void doExport()}
            >
              <Download size={16} />
              Export geometry
            </button>
          </footer>
        </Dialog>
      )}
      {modal === 'settings' && (
        <Dialog
          title="Local workspace settings"
          subtitle="Your geometry, projects, prompts, and model inference stay on this computer."
          onClose={() => setModal(null)}
          wide
        >
          <div className="dialog-body settings-body">
            <div className="runtime-status-card">
              <div className="runtime-icon">
                <Cpu size={24} />
              </div>
              <div>
                <span>LOCAL AI RUNTIME</span>
                <h3>{runtime.model || 'llama.cpp'}</h3>
                <p>{runtime.message}</p>
              </div>
              <span className={`state-label ${runtime.state}`}>{runtime.state}</span>
            </div>
            <div className="button-row">
              <button
                className="secondary"
                disabled={!!busy || runtime.state === 'ready'}
                onClick={() =>
                  void run('Starting local AI', async () =>
                    setRuntime(await desktop.startRuntime()),
                  )
                }
              >
                <Play size={14} />
                Start runtime
              </button>
              <button
                className="secondary"
                disabled={!!busy || runtime.state === 'stopped' || runtime.state === 'missing'}
                onClick={() =>
                  void run('Stopping local AI', async () => setRuntime(await desktop.stopRuntime()))
                }
              >
                <Square size={13} />
                Stop
              </button>
              <button
                className="secondary"
                disabled={!!busy}
                onClick={() =>
                  void run('Configuring local AI', async () =>
                    setRuntime(await desktop.configureRuntime()),
                  )
                }
              >
                <FolderOpen size={14} />
                Choose local model
              </button>
            </div>
            <p className="dialog-note">
              Text prompts generate editable shapes with real cutouts, cavities and fused details.{' '}
              {runtime.vision
                ? 'The installed model also accepts reference images.'
                : 'A compatible vision GGUF and projector are required for image input.'}{' '}
              Review the 3D result and geometry checks before changing your project. Generation
              stays on this computer.
            </p>
            <hr />
            <h3>Print bed dimensions</h3>
            <div className="vector-row">
              {['Width', 'Depth', 'Height'].map((a, i) => (
                <Field
                  key={a}
                  label={a}
                  value={project.bed[i]}
                  min={10}
                  suffix="mm"
                  onChange={(v) => {
                    const bed = [...project.bed] as Vec3;
                    bed[i] = v;
                    commit({ ...project, bed }, 'Updated print bed dimensions');
                  }}
                />
              ))}
            </div>
            <hr />
            <div className="settings-bottom">
              <div>
                <h3>Sample assembly</h3>
                <p>Explore the component-first CyberGuardian model.</p>
              </div>
              <button
                className="secondary"
                onClick={() => {
                  newScene(true);
                  setModal(null);
                }}
              >
                Load sample
              </button>
            </div>
            <p className="dialog-note">
              Automatic recovery stores your last workspace locally. Use Save to keep a named
              .dabhand project file. Loading a sample or creating a new assembly can be undone.
            </p>
          </div>
          <footer>
            <button className="primary" onClick={() => setModal(null)}>
              Done
              <Check size={15} />
            </button>
          </footer>
        </Dialog>
      )}
      {modal === 'analysis' && (
        <Dialog
          title="Component inspection"
          subtitle="Measured geometry checks, independent for every component."
          onClose={() => setModal(null)}
          wide
        >
          <div className="dialog-body">
            <div className="analysis-table-wrap">
              <table className="analysis-table">
                <thead>
                  <tr>
                    <th>Component</th>
                    <th>Surface</th>
                    <th>Volume</th>
                    <th>Overhangs</th>
                  </tr>
                </thead>
                <tbody>
                  {validation.map((v) => (
                    <tr key={v.id} onClick={() => setSelectedIds([v.id])}>
                      <td>{v.name}</td>
                      <td>
                        {v.analysis ? (
                          <span className={v.analysis.watertight ? 'green-text' : 'amber'}>
                            {v.analysis.watertight ? 'Closed' : 'Open / invalid'}
                          </span>
                        ) : (
                          <span className="amber">Invalid mesh</span>
                        )}
                      </td>
                      <td>{v.analysis ? `${short(v.analysis.volume / 1000, 2)} cm³` : '—'}</td>
                      <td>{v.analysis ? `${short(v.analysis.overhangPercent)}%` : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="dialog-note">
              Overhang area estimates use a 45° threshold. Closed surfaces alone do not certify
              printability. Thin walls, self-intersections, inter-part collisions, resin drainage,
              and support generation are not comprehensively checked.
            </p>
          </div>
          <footer>
            <button
              className="secondary"
              onClick={() => {
                arrange();
                setModal(null);
              }}
            >
              Arrange on bed
            </button>
            <button className="primary" onClick={() => setModal(null)}>
              Done
              <Check size={15} />
            </button>
          </footer>
        </Dialog>
      )}
      {modal === 'about' && (
        <Dialog
          title="DABHAND Studio"
          subtitle="A local, component-first modelling workspace · v0.2.0"
          onClose={() => setModal(null)}
        >
          <div className="dialog-body">
            <p>
              Build an assembly from solids, split it into printable components, create mating
              connections, and export it to your slicer.
            </p>
            <div className="help-grid">
              <kbd>V / G / R / S</kbd>
              <span>Select / move / rotate / scale</span>
              <kbd>F</kbd>
              <span>Fit assembly to view</span>
              <kbd>Ctrl + click</kbd>
              <span>Select multiple components</span>
              <kbd>Ctrl + Z / Y</kbd>
              <span>Undo / redo</span>
              <kbd>Ctrl + S</kbd>
              <span>Save a local project</span>
              <kbd>Ctrl + D</kbd>
              <span>Duplicate selection</span>
              <kbd>Delete</kbd>
              <span>Remove unlocked selection</span>
            </div>
            <p className="dialog-note">
              AI builds approximate assemblies from geometric primitives and checked solid
              operations. This build does not perform detailed organic mesh reconstruction,
              arbitrary curved-surface semantic segmentation, support generation, or toolpath
              slicing. Separate now combines measured neck detection with local AI suggestions for
              editable, closed planar splits. Open exported files in your preferred slicer.
            </p>
          </div>
          <footer>
            <button className="primary" onClick={() => setModal(null)}>
              Back to workspace
            </button>
          </footer>
        </Dialog>
      )}
      {plan && (
        <Dialog
          title="Review AI proposal"
          subtitle="Generated and checked locally. Orbit the model and inspect each component."
          onClose={() => setPlan(null)}
          wide
          className="generation-dialog"
        >
          <div className="dialog-body">
            <div className="proposal-title">
              <Sparkles className="purple-text" />
              <div>
                <h3>{plan.name}</h3>
                <p>{plan.summary}</p>
              </div>
            </div>
            <div className="generation-preview-tools">
              <label>
                View
                <select
                  aria-label="Proposal view"
                  value={previewView}
                  onChange={(event) => setPreviewView(event.target.value as typeof previewView)}
                >
                  <option value="perspective">Perspective</option>
                  <option value="front">Front</option>
                  <option value="top">Top · inspect cavities</option>
                  <option value="right">Right</option>
                </select>
              </label>
              <button
                className={previewWireframe ? 'active' : ''}
                onClick={() => setPreviewWireframe(!previewWireframe)}
              >
                <Boxes size={14} /> Wireframe
              </button>
              <button onClick={() => setPreviewFitKey((value) => value + 1)}>
                <Maximize size={14} /> Fit
              </button>
              {imageAnalysis ? (
                <span>
                  {imageAnalysis.watertight ? 'Closed mesh' : 'Open mesh; repair required'}
                </span>
              ) : (
                <span>{plan.parts.length} components · closed geometry checked</span>
              )}
            </div>
            <div className="generation-preview" data-testid="generation-preview">
              <Viewport
                parts={plan.parts}
                selectedIds={previewSelectedIds}
                onSelect={setPreviewSelectedIds}
                onTransform={() => {}}
                mode="select"
                explosion={0}
                wireframe={previewWireframe}
                showBed={true}
                bed={proposalSource.current?.project.bed || project.bed}
                view={previewView}
                fitKey={previewFitKey}
                sectionZ={null}
              />
            </div>
            {!!plan.diagnostics?.length && (
              <div className="generation-warnings" role="status">
                <strong>
                  <AlertTriangle size={15} /> Placement review
                </strong>
                <ul>
                  {plan.diagnostics.map((diagnostic, index) => (
                    <li key={index}>
                      <button onClick={() => setPreviewSelectedIds(diagnostic.partIds)}>
                        {diagnostic.message}
                      </button>
                    </li>
                  ))}
                </ul>
                <p>
                  Placement checks use bounding boxes. Inspect actual contact and fit in the
                  preview.
                </p>
              </div>
            )}
            <div className="plan-list">
              {plan.parts.map((p) => (
                <button
                  key={p.id}
                  className={previewSelectedIds.includes(p.id) ? 'selected' : ''}
                  onClick={() => setPreviewSelectedIds([p.id])}
                >
                  <span className="plan-color" style={{ background: p.color }} />
                  <Box size={15} />
                  <strong>{p.name}</strong>
                  <span>
                    {imageAnalysis ? 'Image mesh' : p.mesh ? 'Detailed solid' : p.primitive?.kind}
                  </span>
                  <small>
                    {proposalMetrics
                      .get(p.id)
                      ?.dimensions.map((v) => short(v))
                      .join(' × ')}{' '}
                    mm
                  </small>
                </button>
              ))}
            </div>
            <p className="dialog-note">
              Apply adds new components and replaces only components you asked to edit. Use as new
              assembly replaces the scene; Undo restores it. Closed geometry is not a printability
              guarantee: inspect walls, fits and supports.
            </p>
          </div>
          <footer>
            <button className="secondary" onClick={() => setPlan(null)}>
              Discard
            </button>
            <button className="secondary" onClick={() => applyPlan(true)}>
              Use as new assembly
            </button>
            <button className="primary" onClick={() => applyPlan(false)}>
              Apply to project
              <Check size={15} />
            </button>
          </footer>
        </Dialog>
      )}
    </div>
  );
}
