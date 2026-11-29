// Reusable hardware-style controls: fader, knob, momentary/toggle buttons.
import { capturePointer } from './hooks.ts';
import { useCallback, useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';

interface FaderProps {
  value: number; // in [min, max]
  min?: number;
  max?: number;
  onChange: (v: number) => void;
  orientation?: 'vertical' | 'horizontal';
  defaultValue?: number; // double-click resets
  invert?: boolean; // vertical pitch faders: + at the bottom, like CDJs
  label?: string;
  className?: string;
  step?: number;
  centerDetent?: boolean;
}

/** Hardware-style fader. Relative dragging (grab anywhere), keyboard and double-click reset. */
export function Fader({
  value,
  min = 0,
  max = 1,
  onChange,
  orientation = 'vertical',
  defaultValue,
  invert = false,
  label,
  className = '',
  step,
  centerDetent,
}: FaderProps) {
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<{ start: number; startValue: number } | null>(null);
  const vertical = orientation === 'vertical';
  const norm = (value - min) / (max - min);
  const pos = vertical ? (invert ? norm : 1 - norm) : norm; // 0..1 from top/left

  const clamp = (v: number) => Math.min(max, Math.max(min, v));
  const fromPointer = useCallback(
    (e: PointerEvent) => {
      const r = track.current!.getBoundingClientRect();
      const along = vertical ? (e.clientY - r.top) / r.height : (e.clientX - r.left) / r.width;
      const n = vertical ? (invert ? along : 1 - along) : along;
      return min + Math.min(1, Math.max(0, n)) * (max - min);
    },
    [vertical, invert, min, max],
  );

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    capturePointer(e.target as Element, e.pointerId);
    const onCap = (e.target as HTMLElement).classList.contains('fader-cap');
    if (!onCap) onChange(clamp(fromPointer(e)));
    drag.current = { start: vertical ? e.clientY : e.clientX, startValue: onCap ? value : fromPointer(e) };
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const r = track.current!.getBoundingClientRect();
    const fine = e.shiftKey ? 0.1 : 1;
    const delta = ((vertical ? e.clientY : e.clientX) - drag.current.start) / (vertical ? r.height : r.width);
    const dir = vertical ? (invert ? 1 : -1) : 1;
    let v = clamp(drag.current.startValue + delta * dir * (max - min) * fine);
    if (centerDetent && Math.abs(v - (min + max) / 2) < (max - min) * 0.01) v = (min + max) / 2;
    onChange(v);
  };
  const onPointerUp = () => (drag.current = null);
  const onKeyDown = (e: KeyboardEvent) => {
    const s = step ?? (max - min) / 100;
    const k = e.shiftKey ? 0.1 : 1;
    let d = 0;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') d = s * k;
    if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') d = -s * k;
    if (vertical && invert) d = -d;
    if (d) {
      e.preventDefault();
      onChange(clamp(value + d));
    }
    if (e.key === 'Home' && defaultValue !== undefined) onChange(defaultValue);
  };

  return (
    <div
      ref={track}
      className={`fader ${vertical ? 'fader-v' : 'fader-h'} ${className}`}
      role="slider"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={Number(value.toFixed(4))}
      aria-orientation={orientation}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={() => defaultValue !== undefined && onChange(defaultValue)}
      onKeyDown={onKeyDown}
    >
      <div className="fader-slot" />
      {centerDetent && <div className="fader-center" />}
      <div className="fader-cap" style={vertical ? { top: `${pos * 100}%` } : { left: `${pos * 100}%` }} />
    </div>
  );
}

interface KnobProps {
  value: number;
  min?: number;
  max?: number;
  defaultValue?: number;
  onChange: (v: number) => void;
  label: string;
  display?: string;
  size?: number;
  bipolar?: boolean; // arc drawn from the centre (EQ, filter)
  automated?: boolean; // value currently driven by engine automation
  dim?: boolean; // e.g. band killed
  className?: string;
}

/** Rotary knob: vertical drag, wheel, keyboard, double-click reset. */
export function Knob({ value, min = 0, max = 1, defaultValue, onChange, label, display, size = 40, bipolar, automated, dim, className = '' }: KnobProps) {
  const drag = useRef<{ y: number; v: number } | null>(null);
  const n = (value - min) / (max - min);
  const angle = -135 + n * 270;
  const clamp = (v: number) => Math.min(max, Math.max(min, v));
  return (
    <div className={`knob-wrap ${automated ? 'is-auto' : ''} ${dim ? 'is-dim' : ''} ${className}`}>
      <div
        className="knob"
        style={{ width: size, height: size }}
        role="slider"
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={Number(value.toFixed(4))}
        tabIndex={0}
        onPointerDown={(e) => {
          capturePointer(e.target as Element, e.pointerId);
          drag.current = { y: e.clientY, v: value };
        }}
        onPointerMove={(e) => {
          if (!drag.current) return;
          const k = e.shiftKey ? 0.1 : 1;
          onChange(clamp(drag.current.v + ((drag.current.y - e.clientY) / 160) * (max - min) * k));
        }}
        onPointerUp={() => (drag.current = null)}
        onDoubleClick={() => defaultValue !== undefined && onChange(defaultValue)}
        onWheel={(e) => onChange(clamp(value - Math.sign(e.deltaY) * (max - min) * 0.02))}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowRight') onChange(clamp(value + (max - min) / 50));
          if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') onChange(clamp(value - (max - min) / 50));
        }}
      >
        <svg viewBox="0 0 40 40" width={size} height={size} aria-hidden>
          <path d={arcPath(20, 20, 17, -135, 135)} className="knob-track" />
          {bipolar ? (
            <path d={angle >= 0 ? arcPath(20, 20, 17, 0, angle) : arcPath(20, 20, 17, angle, 0)} className="knob-value" />
          ) : (
            <path d={arcPath(20, 20, 17, -135, angle)} className="knob-value" />
          )}
          <circle cx="20" cy="20" r="12.5" className="knob-body" />
          <line x1="20" y1="20" x2={20 + 10 * Math.sin((angle * Math.PI) / 180)} y2={20 - 10 * Math.cos((angle * Math.PI) / 180)} className="knob-pointer" />
        </svg>
      </div>
      <div className="knob-label">{label}</div>
      {display && <div className="knob-display">{display}</div>}
    </div>
  );
}

function arcPath(cx: number, cy: number, r: number, a0: number, a1: number): string {
  const p = (a: number) => [cx + r * Math.sin((a * Math.PI) / 180), cy - r * Math.cos((a * Math.PI) / 180)];
  const [x0, y0] = p(a0);
  const [x1, y1] = p(Math.max(a0 + 0.01, a1));
  const large = a1 - a0 > 180 ? 1 : 0;
  return `M ${x0} ${y0} A ${r} ${r} 0 ${large} 1 ${x1} ${y1}`;
}

interface ButtonProps {
  children: ReactNode;
  onPress?: () => void; // pointer down (DJ buttons act on press, not click)
  onRelease?: () => void;
  active?: boolean;
  disabled?: boolean;
  className?: string;
  title?: string;
  style?: React.CSSProperties;
  onContextMenu?: () => void;
}

/** Momentary hardware button: fires on pointer-down (zero click latency) and release. */
export function PadButton({ children, onPress, onRelease, active, disabled, className = '', title, style, onContextMenu }: ButtonProps) {
  const held = useRef(false);
  return (
    <button
      type="button"
      className={`pad ${active ? 'is-active' : ''} ${className}`}
      disabled={disabled}
      title={title}
      style={style}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        capturePointer(e.target as Element, e.pointerId);
        held.current = true;
        onPress?.();
      }}
      onPointerUp={() => {
        if (held.current) onRelease?.();
        held.current = false;
      }}
      onPointerCancel={() => {
        if (held.current) onRelease?.();
        held.current = false;
      }}
      onKeyDown={(e) => {
        if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
          e.preventDefault();
          onPress?.();
        }
      }}
      onKeyUp={(e) => {
        if (e.key === 'Enter' || e.key === ' ') onRelease?.();
      }}
      onContextMenu={(e) => {
        if (onContextMenu) {
          e.preventDefault();
          onContextMenu();
        }
      }}
    >
      {children}
    </button>
  );
}
