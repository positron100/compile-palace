import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, Check } from "lucide-react";
import { getCleanLanguageName } from "@/utils/languageUtils";
import { useLiquidGlass } from "@/hooks/use-liquid-glass";
import { useReducedMotion } from "@/hooks/use-reduced-motion";

interface LanguageOption {
  id: number;
  name: string;
}

interface LanguageDropdownProps {
  options: LanguageOption[];
  value: LanguageOption;
  onChange: (option: LanguageOption) => void;
}

const MIN_LEN = 0.88;
const MAX_LEN = 1.7;
const MAX_SUB_DT = 0.003;

function pace(dt: number): { rate: number; maxLen: number } {
  if (dt < 45) return { rate: 3.4, maxLen: 1.15 };
  if (dt < 90) return { rate: 2.5, maxLen: 1.3 };
  if (dt < 170) return { rate: 1.7, maxLen: 1.45 };
  if (dt < 320) return { rate: 1.2, maxLen: 1.6 };
  return { rate: 1, maxLen: MAX_LEN };
}

function makeSpring(stiffness: number, mass: number, zeta: number) {
  return { stiffness, mass, damping: zeta * 2 * Math.sqrt(stiffness * mass) };
}

interface EdgeSpring {
  x: number;
  v: number;
  target: number;
  stiffness: number;
  mass: number;
  damping: number;
}

/**
 * Frosted-glass language selector — same trigger material/interaction as
 * every other editor control (`.cp-liquid`) and the same unfold
 * choreography as the room panel (`.cp-unfold`: scale+translate+opacity
 * from the trigger, not a plain opacity fade), instead of shadcn's Radix
 * Select. Selection logic/data are unchanged — this only replaces the
 * trigger+panel markup around the same `options`/`value`/`onChange`.
 */
export function LanguageDropdown({ options, value, onChange }: LanguageDropdownProps) {
  const [open, setOpen] = useState(false);
  const selectedIndex = Math.max(0, options.findIndex((o) => o.id === value.id));
  const [activeIndex, setActiveIndex] = useState(selectedIndex);
  const rootRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const indicatorRef = useRef<HTMLSpanElement>(null);
  const liquid = useLiquidGlass<HTMLButtonElement>({ strength: 4 });
  const reduce = useReducedMotion();

  const springRef = useRef<{
    lo: EdgeSpring;
    hi: EdgeSpring;
    base: number;
    maxLen: number;
    leadingHi: boolean;
    lastRetarget: number;
    placed: boolean;
    rafId: number;
    lastTime: number;
  }>({
    lo: { x: 0, v: 0, target: 0, stiffness: 520, mass: 0.7, damping: 38 },
    hi: { x: 0, v: 0, target: 0, stiffness: 520, mass: 0.7, damping: 38 },
    base: 36,
    maxLen: MAX_LEN,
    leadingHi: true,
    lastRetarget: 0,
    placed: false,
    rafId: 0,
    lastTime: 0,
  });

  // Click-outside + Escape to close — the one bit of behavior a native
  // <select>/Radix would have given for free.
  useEffect(() => {
    if (!open) return;
    const onDocPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // Same fix as the click handler below: blur whatever option/control
        // currently has focus before hiding its ancestor, or aria-hidden
        // lands on an element that still holds focus (ARIA violation).
        (document.activeElement as HTMLElement | null)?.blur();
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onDocPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onDocPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  // Dual-spring vertical liquid indicator: leading edge is stiffer than
  // trailing edge, so the highlight stretches across the gap and settles
  // smoothly into the hovered/focused option.
  useLayoutEffect(() => {
    const state = springRef.current;
    const box = trackRef.current;
    const indicator = indicatorRef.current;

    const stopRaf = () => {
      if (state.rafId) {
        cancelAnimationFrame(state.rafId);
        state.rafId = 0;
      }
    };

    if (!open || !box || !indicator) {
      stopRaf();
      state.placed = false;
      return;
    }

    const applyDom = () => {
      const b = Math.max(state.base, 1);
      const raw = state.hi.x - state.lo.x;
      const len = Math.min(Math.max(raw, b * MIN_LEN), b * state.maxLen);
      const room = Math.max(0, box.offsetHeight - len);
      const st = state.leadingHi ? state.hi.x - len : state.lo.x;
      const top = Math.min(Math.max(st, 0), room);
      const squash = 1 - Math.min(0.1, Math.max(0, (len - b) / b) * 0.22);
      indicator.style.transform = `translate3d(0, ${top.toFixed(2)}px, 0) scaleX(${squash.toFixed(4)})`;
      indicator.style.height = `${len.toFixed(2)}px`;
    };

    const readSlot = () => {
      const el = box.querySelector<HTMLElement>('[data-active="true"]');
      if (!el) return null;
      return { top: el.offsetTop, height: el.offsetHeight };
    };

    const snapToSlot = (s: { top: number; height: number }) => {
      stopRaf();
      state.lo.x = state.lo.target = s.top;
      state.hi.x = state.hi.target = s.top + s.height;
      state.lo.v = 0;
      state.hi.v = 0;
      state.base = s.height;
      state.placed = true;
      applyDom();
    };

    const s = readSlot();
    if (!s) return;

    const isFinePointer = typeof window !== "undefined" && window.matchMedia?.("(pointer: fine)").matches;
    if (!state.placed || reduce || !isFinePointer) {
      snapToSlot(s);
    } else {
      const centreNow = (state.lo.x + state.hi.x) / 2;
      const centreTo = s.top + s.height / 2;
      const forward = centreTo > centreNow;
      state.leadingHi = forward;
      state.base = s.height;

      const now = performance.now();
      const { rate, maxLen: cap } = pace(now - state.lastRetarget);
      state.lastRetarget = now;
      state.maxLen = cap;

      const reach = Math.min(3, 1 + Math.abs(centreTo - centreNow) / (Math.max(s.height, 1) * 2.5));
      const k = rate * reach;
      const lead = makeSpring(520 * k, 0.7, 1);
      const trail = makeSpring(150 * k, 1, 0.92);

      const loParams = forward ? trail : lead;
      const hiParams = forward ? lead : trail;
      state.lo.target = s.top;
      state.lo.stiffness = loParams.stiffness;
      state.lo.mass = loParams.mass;
      state.lo.damping = loParams.damping;

      state.hi.target = s.top + s.height;
      state.hi.stiffness = hiParams.stiffness;
      state.hi.mass = hiParams.mass;
      state.hi.damping = hiParams.damping;

      if (!state.rafId) {
        state.lastTime = performance.now();
        const tick = (t: number) => {
          const dt = Math.min((t - state.lastTime) / 1000, 0.05);
          state.lastTime = t;

          const steps = Math.max(1, Math.ceil(dt / MAX_SUB_DT));
          const h = dt / steps;
          for (let i = 0; i < steps; i++) {
            const aLo = (-state.lo.stiffness * (state.lo.x - state.lo.target) - state.lo.damping * state.lo.v) / state.lo.mass;
            state.lo.v += aLo * h;
            state.lo.x += state.lo.v * h;

            const aHi = (-state.hi.stiffness * (state.hi.x - state.hi.target) - state.hi.damping * state.hi.v) / state.hi.mass;
            state.hi.v += aHi * h;
            state.hi.x += state.hi.v * h;
          }

          const settled =
            Math.abs(state.lo.x - state.lo.target) < 0.05 &&
            Math.abs(state.lo.v) < 0.05 &&
            Math.abs(state.hi.x - state.hi.target) < 0.05 &&
            Math.abs(state.hi.v) < 0.05;

          if (settled) {
            state.lo.x = state.lo.target;
            state.lo.v = 0;
            state.hi.x = state.hi.target;
            state.hi.v = 0;
            state.rafId = 0;
            applyDom();
            return;
          }

          applyDom();
          state.rafId = requestAnimationFrame(tick);
        };
        state.rafId = requestAnimationFrame(tick);
      }
    }
  }, [open, activeIndex, reduce]);

  useEffect(() => {
    if (!open) return;
    const box = trackRef.current;
    const indicator = indicatorRef.current;
    if (!box || !indicator) return;

    let prevW = box.offsetWidth;
    let prevH = box.offsetHeight;
    const ro = new ResizeObserver(() => {
      if (box.offsetWidth === prevW && box.offsetHeight === prevH) return;
      prevW = box.offsetWidth;
      prevH = box.offsetHeight;

      const el = box.querySelector<HTMLElement>('[data-active="true"]');
      if (!el) return;
      const state = springRef.current;
      if (state.rafId) {
        cancelAnimationFrame(state.rafId);
        state.rafId = 0;
      }
      state.lo.x = state.lo.target = el.offsetTop;
      state.hi.x = state.hi.target = el.offsetTop + el.offsetHeight;
      state.lo.v = 0;
      state.hi.v = 0;
      state.base = el.offsetHeight;
      state.placed = true;
      indicator.style.transform = `translate3d(0, ${el.offsetTop.toFixed(2)}px, 0) scaleX(1)`;
      indicator.style.height = `${el.offsetHeight.toFixed(2)}px`;
    });
    ro.observe(box);
    return () => ro.disconnect();
  }, [open]);

  useEffect(() => {
    const state = springRef.current;
    return () => {
      if (state.rafId) {
        cancelAnimationFrame(state.rafId);
        state.rafId = 0;
      }
    };
  }, []);

  return (
    <div className="editor-lang" ref={rootRef}>
      <button
        ref={liquid.ref}
        type="button"
        onMouseMove={liquid.onMouseMove}
        onMouseLeave={liquid.onMouseLeave}
        className="cp-liquid editor-lang__trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() =>
          setOpen((v) => {
            if (!v) setActiveIndex(selectedIndex);
            return !v;
          })
        }
      >
        <span className="truncate">{getCleanLanguageName(value.name)}</span>
        <ChevronDown size={14} className="editor-lang__chevron opacity-60" />
      </button>

      <div className="editor-lang__panel cp-unfold" data-open={open} role="listbox" aria-hidden={!open}>
        <div className="editor-lang__track" ref={trackRef}>
          <span ref={indicatorRef} aria-hidden="true" className="editor-lang__indicator" />
          {options.map((opt, i) => {
            const selected = opt.id === value.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="option"
                aria-selected={selected}
                tabIndex={open ? 0 : -1}
                className="editor-lang__option"
                data-selected={selected}
                data-active={activeIndex === i ? "true" : undefined}
                onPointerEnter={(e) => {
                  if (e.pointerType === "mouse") setActiveIndex(i);
                }}
                onFocus={() => setActiveIndex(i)}
                onClick={(e) => {
                  // The clicked option retains focus for this instant — hiding
                  // its ancestor (aria-hidden below, once `open` flips false)
                  // while it's still focused is an ARIA violation, so blur
                  // first, same fix as OutputDrawer's close button.
                  e.currentTarget.blur();
                  onChange(opt);
                  setOpen(false);
                }}
              >
                <span className="truncate">{getCleanLanguageName(opt.name)}</span>
                {selected && <Check size={14} className="shrink-0" />}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
