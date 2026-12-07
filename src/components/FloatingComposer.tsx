import {
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { GripHorizontal, RotateCcw, Sparkles } from 'lucide-react';

type Point = { x: number; y: number };
const preference = 'dabhand-composer-position-v1';
const inset = 10;
const clamp = (n: number, max: number) => Math.min(Math.max(0, n), max);

function readPosition(): Point | null {
  try {
    const saved = JSON.parse(localStorage.getItem(preference) ?? 'null');
    if (
      saved &&
      [saved.x, saved.y].every(
        (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1,
      )
    )
      return saved;
  } catch {
    // A corrupt or unavailable preference only affects panel position.
  }
  return null;
}

export function FloatingComposer({
  scene,
  children,
}: {
  scene: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}) {
  const panel = useRef<HTMLElement>(null);
  const [anchor, setAnchor] = useState(readPosition);
  const anchorRef = useRef(anchor);
  const [at, setAt] = useState<Point | null>(null);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ id: number; origin: Point; mouse: Point; initial: Point | null } | null>(
    null,
  );

  function bounds() {
    const element = panel.current;
    const parent = element?.parentElement;
    if (!element || !parent) return null;
    const parentRect = parent.getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    return {
      parentRect,
      rect,
      x: Math.max(0, parent.clientWidth - rect.width - 2 * inset),
      y: Math.max(0, parent.clientHeight - rect.height - 2 * inset),
    };
  }

  function updateAnchor(next: Point | null, save: boolean) {
    anchorRef.current = next;
    setAnchor(next);
    if (save) {
      try {
        if (next) localStorage.setItem(preference, JSON.stringify(next));
        else localStorage.removeItem(preference);
      } catch {
        // The panel remains movable without persistent storage.
      }
    }
  }

  useLayoutEffect(() => {
    function place() {
      const b = bounds();
      if (!b) return;
      const view = scene.current?.getBoundingClientRect() ?? b.parentRect;
      const current = anchorRef.current;
      const x = current
        ? inset + b.x * current.x
        : view.left - b.parentRect.left + (view.width - b.rect.width) / 2;
      const y = current
        ? inset + b.y * current.y
        : view.bottom - b.parentRect.top - b.rect.height - 54;
      const next = { x: inset + clamp(x - inset, b.x), y: inset + clamp(y - inset, b.y) };
      setAt((before) => (before?.x === next.x && before.y === next.y ? before : next));
    }
    place();
    const observer = new ResizeObserver(place);
    if (panel.current) observer.observe(panel.current);
    if (panel.current?.parentElement) observer.observe(panel.current.parentElement);
    if (scene.current) observer.observe(scene.current);
    return () => observer.disconnect();
  }, [anchor, scene]);

  function move(x: number, y: number, save: boolean) {
    const b = bounds();
    if (!b) return;
    updateAnchor(
      { x: b.x ? clamp(x - inset, b.x) / b.x : 0, y: b.y ? clamp(y - inset, b.y) / b.y : 0 },
      save,
    );
  }

  function start(event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || !event.isPrimary || !at || drag.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      id: event.pointerId,
      origin: at,
      mouse: { x: event.clientX, y: event.clientY },
      initial: anchorRef.current,
    };
    setDragging(true);
  }

  function finish(event: PointerEvent<HTMLButtonElement>, cancelled: boolean) {
    const active = drag.current;
    if (!active || event.pointerId !== active.id) return;
    drag.current = null;
    setDragging(false);
    if (cancelled) updateAnchor(active.initial, false);
    else if (anchorRef.current !== active.initial) updateAnchor(anchorRef.current, true);
  }

  return (
    <section
      ref={panel}
      className="ai-composer floating-composer"
      aria-label="Create a model"
      style={{ left: at?.x ?? inset, top: at?.y ?? inset, visibility: at ? undefined : 'hidden' }}
    >
      <div className="composer-titlebar">
        <button
          type="button"
          className="composer-move"
          aria-label="Move Create a model panel"
          title="Drag to move. Arrow keys move the panel when focused."
          data-dragging={dragging}
          onPointerDown={start}
          onPointerMove={(event) => {
            const active = drag.current;
            if (!active || active.id !== event.pointerId) return;
            move(
              active.origin.x + event.clientX - active.mouse.x,
              active.origin.y + event.clientY - active.mouse.y,
              false,
            );
          }}
          onPointerUp={(event) => finish(event, false)}
          onPointerCancel={(event) => finish(event, true)}
          onLostPointerCapture={(event) => finish(event, true)}
          onKeyDown={(event) => {
            if (!at) return;
            const directions: Record<string, Point> = {
              ArrowLeft: { x: -1, y: 0 },
              ArrowRight: { x: 1, y: 0 },
              ArrowUp: { x: 0, y: -1 },
              ArrowDown: { x: 0, y: 1 },
            };
            const direction = directions[event.key];
            if (!direction) return;
            event.preventDefault();
            event.stopPropagation();
            const step = event.shiftKey ? 40 : 12;
            move(at.x + direction.x * step, at.y + direction.y * step, true);
          }}
        >
          <GripHorizontal size={17} aria-hidden="true" />
          <Sparkles size={15} aria-hidden="true" /> <strong>Create a model</strong>
        </button>
        <button
          type="button"
          className="composer-reset"
          title="Reset panel position"
          aria-label="Reset panel position"
          onClick={() => updateAnchor(null, true)}
        >
          <RotateCcw size={15} aria-hidden="true" />
        </button>
      </div>
      <div className="composer-content">{children}</div>
    </section>
  );
}
