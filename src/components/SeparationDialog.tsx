import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Box,
  Check,
  CheckCircle2,
  ChevronDown,
  Cpu,
  Layers,
  LoaderCircle,
  Maximize,
  Plus,
  RotateCcw,
  Scissors,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { Axis, Part, Vec3 } from '../types';
import type {
  SeparationCandidate,
  SeparationCut,
  SeparationPreview,
  SeparationProfile,
  SeparationReport,
} from '../separation-types';
import { desktop } from '../bridge';
import { analyzeSeparationInWorker, previewSeparationInWorker } from '../engine/separation-client';
import { createSeparationViews } from '../engine/separation-views';
import Viewport from './Viewport';
import './separation.css';

interface SeparationDialogProps {
  part: Part;
  bed: Vec3;
  onClose: () => void;
  onApply: (parts: Part[]) => void;
}

const axes: Axis[] = ['x', 'y', 'z'];
const palette = [
  '#b992f2',
  '#79c9dd',
  '#f0ba79',
  '#8bd1b3',
  '#d88eaf',
  '#8eabdf',
  '#d8cf85',
  '#aaa3dd',
];
const initialPrompt =
  'Separate this object into logical printable components. Preserve fine features and choose as few useful cuts as possible.';
const format = (value: number, digits = 2) =>
  Number.isFinite(value) ? value.toLocaleString(undefined, { maximumFractionDigits: digits }) : '—';
const isAbort = (error: unknown) => error instanceof Error && error.name === 'AbortError';
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const noTransform = () => {};

function CoordinateInput({
  value,
  onChange,
  label,
}: {
  value: number;
  onChange: (value: number) => void;
  label: string;
}) {
  const [draft, setDraft] = useState(Number.isFinite(value) ? String(value) : '');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (document.activeElement !== input.current)
      setDraft(Number.isFinite(value) ? String(Number(value.toFixed(4))) : '');
  }, [value]);
  return (
    <div className="sep-coordinate">
      <input
        ref={input}
        aria-label={label}
        aria-invalid={!Number.isFinite(value)}
        type="text"
        inputMode="decimal"
        value={draft}
        onChange={(event) => {
          const text = event.target.value;
          setDraft(text);
          onChange(text.trim() ? Number(text) : Number.NaN);
        }}
      />
      <span>mm</span>
    </div>
  );
}

function ProfileChart({
  profile,
  cuts,
  bounds,
  onAdd,
}: {
  profile?: SeparationProfile;
  cuts: SeparationCut[];
  bounds: { min: Vec3; max: Vec3 };
  onAdd: (axis: Axis, offset: number) => void;
}) {
  if (!profile?.samples.length)
    return (
      <div className="sep-profile-empty">Cross-section profile is not available for this axis.</div>
    );
  const index = axes.indexOf(profile.axis);
  const low = bounds.min[index],
    high = bounds.max[index];
  const samples = profile.samples.filter(
    (sample) => Number.isFinite(sample.offset) && Number.isFinite(sample.area),
  );
  const maxArea = Math.max(1, ...samples.map((sample) => sample.area));
  const x = (offset: number) => 10 + ((offset - low) / Math.max(high - low, 0.001)) * 480;
  const y = (area: number) => 85 - (area / maxArea) * 67;
  const line = samples
    .map(
      (sample, i) => `${i ? 'L' : 'M'}${x(sample.offset).toFixed(2)},${y(sample.area).toFixed(2)}`,
    )
    .join(' ');
  return (
    <div className="sep-profile-chart">
      <svg
        viewBox="0 0 500 100"
        role="img"
        aria-label={`${profile.axis.toUpperCase()} cross-section area profile. Valleys indicate narrow connections.`}
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          const fraction = Math.max(
            0.001,
            Math.min(0.999, (((event.clientX - rect.left) / rect.width) * 500 - 10) / 480),
          );
          onAdd(profile.axis, Number((low + fraction * (high - low)).toFixed(3)));
        }}
      >
        <defs>
          <linearGradient id="sep-profile-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#a67fe2" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#a67fe2" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        {[22, 43, 64, 85].map((height) => (
          <line
            key={height}
            x1="10"
            y1={height}
            x2="490"
            y2={height}
            stroke="#2c3447"
            strokeWidth="0.7"
          />
        ))}
        <path
          d={`${line} L${x(samples.at(-1)?.offset || high)},85 L${x(samples[0]?.offset || low)},85 Z`}
          fill="url(#sep-profile-fill)"
        />
        <path d={line} fill="none" stroke="#b49be1" strokeWidth="1.7" />
        {cuts
          .filter((cut) => cut.enabled && cut.axis === profile.axis && Number.isFinite(cut.offset))
          .map((cut) => (
            <g key={cut.id}>
              <line
                x1={x(cut.offset)}
                y1="10"
                x2={x(cut.offset)}
                y2="86"
                stroke="#e7c687"
                strokeDasharray="3 3"
              />
              <circle cx={x(cut.offset)} cy="10" r="3" fill="#e7c687" />
            </g>
          ))}
      </svg>
      <div className="sep-profile-scale">
        <span>{format(low)} mm</span>
        <span>Click the profile to place a plane</span>
        <span>{format(high)} mm</span>
      </div>
    </div>
  );
}

export default function SeparationDialog({ part, bed, onClose, onApply }: SeparationDialogProps) {
  const [source] = useState(() => structuredClone(part));
  const [report, setReport] = useState<SeparationReport | null>(null);
  const [analyzing, setAnalyzing] = useState(true);
  const [cuts, setCuts] = useState<SeparationCut[]>([]);
  const [activeCut, setActiveCut] = useState<string | null>(null);
  const [preview, setPreview] = useState<SeparationPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [showSource, setShowSource] = useState(true);
  const [showPlanes, setShowPlanes] = useState(true);
  const [explosion, setExplosion] = useState(0.45);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [fitKey, setFitKey] = useState(0);
  const [view, setView] = useState<'perspective' | 'front' | 'top' | 'right'>('perspective');
  const [profileAxis, setProfileAxis] = useState<Axis>('z');
  const [manualAxis, setManualAxis] = useState<Axis>('z');
  const [manualOffset, setManualOffset] = useState(0);
  const [prompt, setPrompt] = useState(initialPrompt);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiProgress, setAiProgress] = useState('');
  const [aiSummary, setAiSummary] = useState('');
  const [error, setError] = useState('');
  const [analysisAttempt, setAnalysisAttempt] = useState(0);
  const [applying, setApplying] = useState(false);
  const alive = useRef(true);
  const revision = useRef(0);
  const previewRevision = useRef(-1);
  const analysisRequest = useRef<AbortController | null>(null);
  const previewRequest = useRef<AbortController | null>(null);
  const aiRequestId = useRef(0);
  const aiPending = useRef(false);
  const dialog = useRef<HTMLElement>(null);

  const close = useCallback(() => {
    alive.current = false;
    analysisRequest.current?.abort();
    previewRequest.current?.abort();
    aiRequestId.current++;
    if (aiPending.current) void desktop.cancelSeparation().catch(() => {});
    onClose();
  }, [onClose]);

  useEffect(() => {
    alive.current = true;
    const controller = new AbortController();
    analysisRequest.current = controller;
    setAnalyzing(true);
    setError('');
    void analyzeSeparationInWorker(source, controller.signal)
      .then((result) => {
        if (!alive.current || controller.signal.aborted) return;
        setReport(result);
        setManualOffset(Number(((result.bounds.min[2] + result.bounds.max[2]) / 2).toFixed(3)));
      })
      .catch((cause) => {
        if (alive.current && !controller.signal.aborted && !isAbort(cause))
          setError(messageOf(cause));
      })
      .finally(() => {
        if (alive.current && !controller.signal.aborted) setAnalyzing(false);
      });
    return () => {
      alive.current = false;
      controller.abort();
      previewRequest.current?.abort();
      aiRequestId.current++;
      if (aiPending.current) void desktop.cancelSeparation().catch(() => {});
    };
  }, [source, analysisAttempt]);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close();
      } else if (event.key === 'Tab') {
        const controls = [
          ...(dialog.current?.querySelectorAll<HTMLElement>(
            'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]',
          ) || []),
        ].filter((element) => element.offsetParent !== null);
        const first = controls[0],
          last = controls.at(-1);
        if (
          event.shiftKey &&
          (document.activeElement === first || document.activeElement === dialog.current)
        ) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      previous?.focus();
    };
  }, [close]);

  const changeCuts = useCallback((next: SeparationCut[]) => {
    revision.current++;
    previewRevision.current = -1;
    previewRequest.current?.abort();
    previewRequest.current = null;
    setPreviewing(false);
    setCuts(next);
    setPreview(null);
    setShowSource(true);
    setSelectedIds([]);
    setError('');
  }, []);

  const createCut = (axis: Axis, offset: number, reason?: string): SeparationCut => ({
    id: crypto.randomUUID(),
    axis,
    offset,
    enabled: true,
    negativeName: `${source.name.slice(0, 80)} · ${axis === 'z' ? 'lower' : `−${axis.toUpperCase()}`}`,
    positiveName: `${source.name.slice(0, 80)} · ${axis === 'z' ? 'upper' : `+${axis.toUpperCase()}`}`,
    reason,
  });
  const hasCandidate = (candidate: SeparationCandidate) =>
    cuts.some(
      (cut) => cut.axis === candidate.axis && Math.abs(cut.offset - candidate.offset) < 0.001,
    );
  function addCut(axis: Axis, offset: number, reason?: string) {
    if (!Number.isFinite(offset) || cuts.length >= 12) return;
    const cut = createCut(axis, offset, reason);
    changeCuts([...cuts, cut]);
    setActiveCut(cut.id);
    setProfileAxis(axis);
    setShowPlanes(true);
  }
  function useDetected() {
    if (!report) return;
    const additions = report.candidates
      .filter((candidate) => !hasCandidate(candidate))
      .slice(0, Math.min(3, 12 - cuts.length))
      .map((candidate) => createCut(candidate.axis, candidate.offset, candidate.reason));
    if (additions.length) {
      changeCuts([...cuts, ...additions]);
      setActiveCut(additions[0].id);
      setShowPlanes(true);
    }
  }
  function editCut(id: string, update: Partial<SeparationCut>) {
    changeCuts(cuts.map((cut) => (cut.id === id ? { ...cut, ...update } : cut)));
    setActiveCut(id);
  }
  function setAxis(axis: Axis) {
    setManualAxis(axis);
    setProfileAxis(axis);
    if (report) {
      const index = axes.indexOf(axis);
      setManualOffset(
        Number(((report.bounds.min[index] + report.bounds.max[index]) / 2).toFixed(3)),
      );
    }
  }

  const invalidCuts = cuts.some(
    (cut) =>
      cut.enabled &&
      (!Number.isFinite(cut.offset) ||
        !cut.negativeName.trim() ||
        !cut.positiveName.trim() ||
        (report &&
          (cut.offset <= report.bounds.min[axes.indexOf(cut.axis)] ||
            cut.offset >= report.bounds.max[axes.indexOf(cut.axis)]))),
  );
  const enabledCount = cuts.filter((cut) => cut.enabled).length;

  async function buildPreview() {
    if (!report || invalidCuts || previewing) return;
    previewRequest.current?.abort();
    const controller = new AbortController();
    const requestRevision = revision.current;
    previewRequest.current = controller;
    setPreviewing(true);
    setError('');
    try {
      const result = await previewSeparationInWorker(
        source,
        structuredClone(cuts),
        controller.signal,
      );
      if (!alive.current || controller.signal.aborted || requestRevision !== revision.current)
        return;
      previewRevision.current = requestRevision;
      setPreview(result);
      setShowSource(false);
      setSelectedIds([]);
      setShowPlanes(false);
      setFitKey((value) => value + 1);
    } catch (cause) {
      if (alive.current && !controller.signal.aborted && !isAbort(cause)) {
        setPreview(null);
        setError(messageOf(cause));
      }
    } finally {
      if (alive.current && previewRequest.current === controller) {
        setPreviewing(false);
        previewRequest.current = null;
      }
    }
  }

  async function suggestLogicalParts() {
    if (!report || aiBusy || !prompt.trim()) return;
    const request = ++aiRequestId.current;
    const requestRevision = revision.current;
    const currentRequest = () => alive.current && request === aiRequestId.current;
    aiPending.current = true;
    setAiBusy(true);
    setError('');
    setAiProgress('Checking the local vision model…');
    try {
      let runtime = await desktop.getRuntime();
      if (!currentRequest()) return;
      if (runtime.state === 'missing') throw new Error(runtime.message);
      if (!runtime.vision)
        throw new Error(
          'Logical part suggestions need a local vision model and its matching projector. Configure them in Settings. Geometric detection and manual cuts work without AI.',
        );
      if (runtime.state !== 'ready') {
        setAiProgress('Loading the local vision model…');
        runtime = await desktop.startRuntime();
      }
      if (!currentRequest()) return;
      if (runtime.state !== 'ready') throw new Error(runtime.message);
      setAiProgress('Rendering three inspection views…');
      const image = await createSeparationViews(source);
      if (!currentRequest()) return;
      setAiProgress('Identifying logical components locally…');
      const suggestion = await desktop.suggestSeparation({
        prompt: prompt.trim(),
        image,
        source: {
          sourceId: report.sourceId,
          name: source.name,
          bounds: report.bounds,
          triangleCount: report.triangleCount,
          componentCount: report.componentCount,
          candidates: report.candidates,
        },
      });
      if (!currentRequest()) return;
      if (requestRevision !== revision.current)
        throw new Error(
          'The cut list changed while the model was thinking. Your edits were kept; request suggestions again to use the updated plan.',
        );
      changeCuts(suggestion.cuts);
      setAiSummary(suggestion.summary);
      setActiveCut(suggestion.cuts[0]?.id || null);
      setShowPlanes(true);
    } catch (cause) {
      if (currentRequest()) setError(messageOf(cause));
    } finally {
      aiPending.current = false;
      if (currentRequest()) {
        setAiBusy(false);
        setAiProgress('');
      }
    }
  }

  const sourceParts = useMemo(() => [{ ...source, visible: true }], [source]);
  const displayedParts = useMemo(
    () =>
      preview && !showSource
        ? preview.parts.map((component, index) => ({
            ...component,
            visible: true,
            color: palette[index % palette.length],
          }))
        : sourceParts,
    [preview, showSource, sourceParts],
  );
  const displayedCuts = useMemo(
    () =>
      showPlanes && (showSource || !preview || explosion === 0)
        ? cuts
            .filter((cut) => cut.enabled && Number.isFinite(cut.offset))
            .map((cut) => ({
              id: cut.id,
              axis: cut.axis,
              offset: cut.offset,
              active: cut.id === activeCut,
            }))
        : [],
    [cuts, activeCut, showPlanes, preview, showSource, explosion],
  );
  const warnings = [...new Set([...(report?.warnings || []), ...(preview?.warnings || [])])];
  const applicable =
    !!preview &&
    preview.parts.length >= 2 &&
    previewRevision.current === revision.current &&
    !previewing &&
    !invalidCuts &&
    preview.parts.every((component) => component.name.trim());
  const hasCurrentPreview = !!preview && previewRevision.current === revision.current;

  function apply() {
    if (!applicable || !preview || applying || source.locked) return;
    setApplying(true);
    try {
      onApply(preview.parts);
    } catch (cause) {
      setApplying(false);
      setError(messageOf(cause));
    }
  }

  return (
    <div className="sep-backdrop">
      <section
        ref={dialog}
        className="sep-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Intelligent part separation"
        tabIndex={-1}
      >
        <header className="sep-header">
          <div className="sep-title-icon">
            <Scissors size={24} />
          </div>
          <div>
            <div className="sep-eyebrow">COMPONENT WORKSPACE</div>
            <h2>Intelligent part separation</h2>
            <p>Inspect the object. Plan its components. Review the real geometry.</p>
          </div>
          <button className="sep-close" aria-label="Close part separation" onClick={close}>
            <X size={20} />
          </button>
        </header>
        <div className="sep-progress">
          <span className={report ? 'complete' : 'active'}>
            {report ? <Check size={12} /> : <span>1</span>}Analyze structure
          </span>
          <i />
          <span className={cuts.length ? 'complete' : report ? 'active' : ''}>
            {cuts.length ? <Check size={12} /> : <span>2</span>}Plan separation
          </span>
          <i />
          <span className={hasCurrentPreview ? 'complete' : cuts.length ? 'active' : ''}>
            {hasCurrentPreview ? <Check size={12} /> : <span>3</span>}Preview & apply
          </span>
          <div />
          <small>
            <Box size={12} />
            {source.name}
          </small>
        </div>
        <div className="sep-workspace">
          <div className="sep-visual-panel">
            <div className="sep-viewport-heading">
              <div className="sep-segmented">
                <button
                  className={showSource || !preview ? 'active' : ''}
                  onClick={() => setShowSource(true)}
                >
                  Original object
                </button>
                <button
                  className={preview && !showSource ? 'active' : ''}
                  disabled={!preview}
                  onClick={() => setShowSource(false)}
                >
                  {preview ? `${preview.parts.length} components` : 'Component preview'}
                </button>
              </div>
              <div />
              <select
                aria-label="Separation camera view"
                value={view}
                onChange={(event) => setView(event.target.value as typeof view)}
              >
                <option value="perspective">Perspective</option>
                <option value="front">Front</option>
                <option value="top">Top</option>
                <option value="right">Right</option>
              </select>
              <button
                className="sep-icon-button"
                aria-label="Fit separation view"
                onClick={() => setFitKey((value) => value + 1)}
              >
                <Maximize size={16} />
              </button>
            </div>
            <div className="sep-viewport">
              <Viewport
                parts={displayedParts}
                selectedIds={selectedIds}
                onSelect={setSelectedIds}
                onTransform={noTransform}
                mode="select"
                explosion={preview && !showSource ? explosion : 0}
                wireframe={false}
                showBed
                bed={bed}
                view={view}
                fitKey={fitKey}
                sectionZ={null}
                cutPlanes={displayedCuts}
              />
              {analyzing && (
                <div className="sep-analysis-overlay">
                  <LoaderCircle className="spin" size={20} />
                  <strong>Reading the object's structure</strong>
                  <span>Checking closed solids and sampling cross sections…</span>
                </div>
              )}
              {previewing && (
                <div className="sep-analysis-overlay">
                  <LoaderCircle className="spin" size={20} />
                  <strong>Building closed components</strong>
                  <span>Verifying volume, topology, and overlap…</span>
                  <button
                    className="secondary"
                    onClick={() => {
                      previewRequest.current?.abort();
                      previewRequest.current = null;
                      setPreviewing(false);
                    }}
                  >
                    Cancel preview
                  </button>
                </div>
              )}
              {!analyzing && (
                <div className="sep-view-badge">
                  <span className="status-dot green" />
                  {preview && !showSource
                    ? 'Verified geometry preview'
                    : 'Original geometry preserved'}
                </div>
              )}
            </div>
            <div className="sep-view-controls">
              <label>
                <input
                  type="checkbox"
                  checked={showPlanes}
                  onChange={(event) => setShowPlanes(event.target.checked)}
                />
                Cutting planes
              </label>
              {preview && !showSource ? (
                <label className="sep-explode">
                  <Layers size={13} />
                  Explode
                  <input
                    aria-label="Separation explosion amount"
                    type="range"
                    min="0"
                    max="1.2"
                    step="0.01"
                    value={explosion}
                    onChange={(event) => setExplosion(Number(event.target.value))}
                  />
                  <span>{explosion.toFixed(2)}</span>
                </label>
              ) : (
                <span className="sep-display-note">
                  All plane positions are world coordinates in mm
                </span>
              )}
            </div>
            {report && (
              <div className="sep-profile">
                <div className="sep-profile-heading">
                  <div>
                    <h3>Cross-section profile</h3>
                    <p>Valleys can reveal narrow joints between components.</p>
                  </div>
                  <div className="sep-axis-tabs">
                    {axes.map((axis) => (
                      <button
                        key={axis}
                        className={profileAxis === axis ? 'active' : ''}
                        onClick={() => setProfileAxis(axis)}
                      >
                        {axis.toUpperCase()}
                      </button>
                    ))}
                  </div>
                </div>
                <ProfileChart
                  profile={report.profiles.find((profile) => profile.axis === profileAxis)}
                  bounds={report.bounds}
                  cuts={cuts}
                  onAdd={(axis, offset) =>
                    addCut(axis, offset, 'Placed from the cross-section profile')
                  }
                />
              </div>
            )}
            {preview && (
              <div className="sep-preview-metrics">
                <div>
                  <CheckCircle2 size={16} />
                  <span>
                    <strong>
                      {preview.parts.length} / {preview.parts.length}
                    </strong>{' '}
                    closed components
                  </span>
                </div>
                <div>
                  <span>Volume difference</span>
                  <strong>{format(preview.relativeVolumeError * 100, 5)}%</strong>
                </div>
                <div>
                  <span>Result volume</span>
                  <strong>{format(preview.resultVolume / 1000, 3)} cm³</strong>
                </div>
              </div>
            )}
          </div>
          <aside className="sep-control-panel">
            {error && (
              <div className="sep-error" role="alert">
                <AlertTriangle size={17} />
                <div>
                  <strong>Separation needs attention</strong>
                  <p>{error}</p>
                  <span>The original component has not changed.</span>
                  {!report && !analyzing && (
                    <button
                      className="secondary"
                      onClick={() => setAnalysisAttempt((value) => value + 1)}
                    >
                      <RotateCcw size={13} />
                      Retry analysis
                    </button>
                  )}
                </div>
                <button aria-label="Dismiss separation error" onClick={() => setError('')}>
                  <X size={14} />
                </button>
              </div>
            )}
            <section className="sep-section">
              <div className="sep-section-heading">
                <h3>
                  <span>01</span>Detected structure
                </h3>
                {analyzing && <LoaderCircle size={14} className="spin" />}
              </div>
              {report ? (
                <>
                  <div className="sep-source-stats">
                    <div>
                      <span>Triangles</span>
                      <strong>{format(report.triangleCount, 0)}</strong>
                    </div>
                    <div>
                      <span>Closed solids</span>
                      <strong>{report.componentCount}</strong>
                    </div>
                    <div>
                      <span>Source volume</span>
                      <strong>{format(report.originalVolume / 1000, 2)} cm³</strong>
                    </div>
                  </div>
                  {report.componentCount > 1 && (
                    <div className="sep-shell-note">
                      <Layers size={15} />
                      <p>
                        <strong>{report.componentCount} solids are already disconnected.</strong>{' '}
                        Preview without cuts to extract them as editable components.
                      </p>
                    </div>
                  )}
                  {report.candidates.length ? (
                    <>
                      <div className="sep-candidates-heading">
                        <span>Potential narrow connections</span>
                        <button
                          onClick={useDetected}
                          disabled={cuts.length >= 12 || report.candidates.every(hasCandidate)}
                        >
                          Use detected cuts
                          <Plus size={12} />
                        </button>
                      </div>
                      <div className="sep-candidates">
                        {report.candidates.map((candidate) => (
                          <button
                            key={candidate.id}
                            className={`sep-candidate ${hasCandidate(candidate) ? 'added' : ''}`}
                            disabled={hasCandidate(candidate) || cuts.length >= 12}
                            onClick={() =>
                              addCut(candidate.axis, candidate.offset, candidate.reason)
                            }
                            title={candidate.reason}
                          >
                            <span className={`sep-axis-badge ${candidate.axis}`}>
                              {candidate.axis.toUpperCase()}
                            </span>
                            <div>
                              <strong>
                                {format(candidate.offset)} <small>mm</small>
                              </strong>
                              <p>{candidate.reason}</p>
                              <span className="sep-strength">
                                <i>
                                  <b
                                    style={{
                                      width: `${Math.max(0, Math.min(100, candidate.score * 100))}%`,
                                    }}
                                  />
                                </i>
                                Geometric strength {Math.round(candidate.score * 100)}/100
                              </span>
                            </div>
                            {hasCandidate(candidate) ? <Check size={15} /> : <Plus size={15} />}
                          </button>
                        ))}
                      </div>
                      <p className="sep-help">
                        Strength describes the cross-section shape. It does not measure whether a
                        cut matches a meaningful object part.
                      </p>
                    </>
                  ) : (
                    <p className="sep-help sep-empty-detection">
                      No strong narrow connections were detected. Use a manual plane or ask the
                      local vision model for a logical separation plan.
                    </p>
                  )}
                </>
              ) : (
                <p className="sep-help">
                  {analyzing
                    ? 'Topology and cross-section analysis run locally in the geometry worker.'
                    : 'Resolve the analysis error to plan a separation.'}
                </p>
              )}
            </section>
            <section className="sep-section sep-ai-section">
              <div className="sep-section-heading">
                <h3>
                  <Sparkles size={15} />
                  Logical part suggestions
                </h3>
                <span className="sep-local-tag">
                  <Cpu size={11} />
                  LOCAL AI
                </span>
              </div>
              <textarea
                aria-label="Separation instructions"
                rows={3}
                maxLength={3000}
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                placeholder="Describe which logical parts this object contains…"
              />
              <button
                className="sep-ai-button"
                onClick={() => void suggestLogicalParts()}
                disabled={!report || aiBusy || !prompt.trim()}
              >
                {aiBusy ? <LoaderCircle size={16} className="spin" /> : <Sparkles size={16} />}
                <span>{aiBusy ? aiProgress : 'Suggest logical parts'}</span>
                {!aiBusy && <ArrowRight size={15} />}
              </button>
              <p className="sep-help">
                The vision model proposes plane positions and part names from three views. Review
                its suggestions before cutting.
              </p>
              {aiSummary && (
                <div className="sep-ai-summary">
                  <Sparkles size={13} />
                  <p>{aiSummary}</p>
                </div>
              )}
            </section>
            <section className="sep-section">
              <div className="sep-section-heading">
                <h3>
                  <span>02</span>Separation plan
                </h3>
                <span className="sep-count">
                  {enabledCount} active {enabledCount === 1 ? 'plane' : 'planes'}
                </span>
              </div>
              <p className="sep-help">
                Planes run in order. Each splits the largest remaining component it crosses. Every
                cut creates closed surfaces.
              </p>
              <div className="sep-manual-plane">
                <label>
                  Plane normal
                  <select
                    aria-label="Manual separation axis"
                    value={manualAxis}
                    onChange={(event) => setAxis(event.target.value as Axis)}
                  >
                    {axes.map((axis) => (
                      <option key={axis} value={axis}>
                        {axis.toUpperCase()} axis
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  World position
                  <CoordinateInput
                    label="Manual separation position"
                    value={manualOffset}
                    onChange={setManualOffset}
                  />
                </label>
                <button
                  className="secondary"
                  disabled={!report || !Number.isFinite(manualOffset) || cuts.length >= 12}
                  onClick={() => addCut(manualAxis, manualOffset, 'Manually placed plane')}
                >
                  <Plus size={14} />
                  Add plane
                </button>
              </div>
              {cuts.length ? (
                <div className="sep-cuts">
                  {cuts.map((cut, index) => (
                    <article
                      key={cut.id}
                      className={`sep-cut ${activeCut === cut.id ? 'active' : ''} ${!cut.enabled ? 'disabled' : ''}`}
                      onFocus={() => setActiveCut(cut.id)}
                    >
                      <div className="sep-cut-heading">
                        <label>
                          <input
                            type="checkbox"
                            aria-label={`Enable cut ${index + 1}`}
                            checked={cut.enabled}
                            onChange={(event) => editCut(cut.id, { enabled: event.target.checked })}
                          />
                          <strong>Cut {String(index + 1).padStart(2, '0')}</strong>
                        </label>
                        <span className={`sep-axis-label ${cut.axis}`}>
                          {cut.axis.toUpperCase()} plane
                        </span>
                        <div />
                        <button
                          className="sep-icon-button"
                          aria-label={`Remove cut ${index + 1}`}
                          onClick={() => changeCuts(cuts.filter((item) => item.id !== cut.id))}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                      <div className="sep-cut-position">
                        <label>
                          Normal
                          <select
                            aria-label={`Cut ${index + 1} axis`}
                            value={cut.axis}
                            onChange={(event) =>
                              editCut(cut.id, { axis: event.target.value as Axis })
                            }
                          >
                            {axes.map((axis) => (
                              <option key={axis} value={axis}>
                                {axis.toUpperCase()}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label>
                          World position
                          <CoordinateInput
                            label={`Cut ${index + 1} position`}
                            value={cut.offset}
                            onChange={(value) => editCut(cut.id, { offset: value })}
                          />
                        </label>
                      </div>
                      <div className="sep-cut-names">
                        <label>
                          <span>−{cut.axis.toUpperCase()} side</span>
                          <input
                            aria-label={`Cut ${index + 1} negative part name`}
                            maxLength={100}
                            value={cut.negativeName}
                            onChange={(event) =>
                              editCut(cut.id, { negativeName: event.target.value })
                            }
                          />
                        </label>
                        <label>
                          <span>+{cut.axis.toUpperCase()} side</span>
                          <input
                            aria-label={`Cut ${index + 1} positive part name`}
                            maxLength={100}
                            value={cut.positiveName}
                            onChange={(event) =>
                              editCut(cut.id, { positiveName: event.target.value })
                            }
                          />
                        </label>
                      </div>
                      {cut.reason && <p className="sep-cut-reason">{cut.reason}</p>}
                    </article>
                  ))}
                </div>
              ) : (
                <div className="sep-no-cuts">
                  <Scissors size={20} />
                  <div>
                    <strong>No cutting planes yet</strong>
                    <p>
                      {report && report.componentCount > 1
                        ? 'The existing disconnected solids can be extracted directly.'
                        : 'Choose a detected connection, add a plane, or request AI suggestions.'}
                    </p>
                  </div>
                </div>
              )}
              {invalidCuts && (
                <p className="sep-inline-warning">
                  <AlertTriangle size={13} />
                  Each enabled cut needs two part names and a finite position inside the object's
                  bounds.
                </p>
              )}
            </section>
            {preview && (
              <section className="sep-section sep-results">
                <div className="sep-section-heading">
                  <h3>
                    <span>03</span>Review components
                  </h3>
                  <span className="sep-count">{preview.parts.length} parts</span>
                </div>
                <p className="sep-help">
                  Click a component to inspect it. Rename the parts before applying. Colors
                  distinguish parts in the preview.
                </p>
                <div className="sep-result-list">
                  {preview.parts.map((component, index) => (
                    <div
                      key={component.id}
                      className={`sep-result ${selectedIds.includes(component.id) ? 'selected' : ''}`}
                      onClick={() => {
                        setShowSource(false);
                        setSelectedIds([component.id]);
                      }}
                    >
                      <span style={{ background: palette[index % palette.length] }} />
                      <Box size={14} />
                      <input
                        aria-label={`Preview component ${index + 1} name`}
                        maxLength={100}
                        value={component.name}
                        onChange={(event) =>
                          setPreview((current) =>
                            current
                              ? {
                                  ...current,
                                  parts: current.parts.map((item) =>
                                    item.id === component.id
                                      ? { ...item, name: event.target.value }
                                      : item,
                                  ),
                                }
                              : current,
                          )
                        }
                      />
                      <CheckCircle2 size={14} />
                    </div>
                  ))}
                </div>
              </section>
            )}
            {warnings.length > 0 && (
              <details className="sep-warnings">
                <summary>
                  <AlertTriangle size={14} />
                  {warnings.length} inspection {warnings.length === 1 ? 'note' : 'notes'}
                  <ChevronDown size={13} />
                </summary>
                <ul>
                  {warnings.map((warning, index) => (
                    <li key={index}>{warning}</li>
                  ))}
                </ul>
              </details>
            )}
          </aside>
        </div>
        <footer className="sep-footer">
          <div className="sep-footer-note">
            <CheckCircle2 size={16} />
            <p>
              <strong>
                {hasCurrentPreview
                  ? 'Preview is ready for review'
                  : 'Your original component is preserved'}
              </strong>
              <span>
                {hasCurrentPreview
                  ? `${preview!.parts.length} closed components · ${format(preview!.relativeVolumeError * 100, 5)}% volume difference`
                  : 'Changes are applied as one undoable operation.'}
              </span>
            </p>
          </div>
          <button className="secondary" onClick={close}>
            Cancel
          </button>
          <button
            className="secondary sep-preview-button"
            disabled={!report || previewing || invalidCuts || applying}
            onClick={() => void buildPreview()}
          >
            {previewing ? <LoaderCircle size={16} className="spin" /> : <Layers size={16} />}Preview
            components
          </button>
          <button
            className="primary"
            disabled={!applicable || applying || source.locked}
            onClick={apply}
          >
            <Check size={16} />
            {applying
              ? 'Applying…'
              : `Apply${preview && preview.parts.length > 1 ? ` ${preview.parts.length} components` : ' separation'}`}
          </button>
        </footer>
      </section>
    </div>
  );
}
