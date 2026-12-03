import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/** Wartezeit bis zur ersten Kurzinfo. Die Browser-Kurzinfo (`title`) braucht dafür mehrere Sekunden. */
const SHOW_DELAY_MS = 350;
/** Direkt nach einer Kurzinfo erscheint die nächste fast sofort, etwa beim Wechsel zwischen Symbolen einer Zeile. */
const WARM_DELAY_MS = 60;
const WARM_WINDOW_MS = 700;
const GAP = 8;
const VIEWPORT_PADDING = 8;
const SKIP_TAGS = new Set(['IFRAME', 'OBJECT', 'EMBED', 'LINK', 'STYLE', 'SCRIPT', 'HTML', 'BODY', 'TITLE']);

/** Nächstes Element mit Kurzinfo: erst `title`, dann ein bereits übernommenes `data-tip`. */
function findSource(start: EventTarget | null): HTMLElement | null {
  let node = start instanceof Element ? start : null;
  while (node && node !== document.body) {
    if (node instanceof HTMLElement && !SKIP_TAGS.has(node.tagName)) {
      if (node.getAttribute('title')?.trim() || node.getAttribute('data-tip')?.trim()) return node;
    }
    node = node.parentElement;
  }
  return null;
}

/**
 * Übernimmt den `title` in `data-tip`, damit die träge Browser-Kurzinfo nicht
 * erscheint. Symbolschaltflächen ohne Text behalten den Text als `aria-label`.
 */
function adoptTitle(element: HTMLElement): string {
  const title = element.getAttribute('title')?.trim();
  if (title) {
    if (!element.hasAttribute('aria-label') && !element.hasAttribute('aria-labelledby') && !element.textContent?.trim()) {
      element.setAttribute('aria-label', title);
    }
    element.setAttribute('data-tip', title);
    element.removeAttribute('title');
  }
  return element.getAttribute('data-tip')?.trim() ?? '';
}

/**
 * Einheitliche, schnelle Kurzinfo für alle Elemente mit `title`.
 * Einmal im App-Rahmen eingebunden; keine Änderung an einzelnen Stellen nötig.
 */
export function GlobalTooltip() {
  const [tip, setTip] = useState<{ text: string; rect: DOMRect } | null>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<HTMLElement | null>(null);
  const timerRef = useRef<number | undefined>(undefined);
  const visibleRef = useRef(false);
  const lastHiddenAt = useRef(0);

  useEffect(() => {
    // Auf Touch-Geräten gibt es keine Kurzinfo beim Darüberfahren.
    if (typeof window === 'undefined' || !window.matchMedia('(hover: hover)').matches) return undefined;

    const hide = () => {
      window.clearTimeout(timerRef.current);
      if (visibleRef.current) lastHiddenAt.current = Date.now();
      visibleRef.current = false;
      anchorRef.current = null;
      setTip(null);
      setPosition(null);
    };

    const schedule = (target: EventTarget | null) => {
      const source = findSource(target);
      if (!source) {
        if (anchorRef.current) hide();
        return;
      }
      if (source === anchorRef.current) return;
      hide();
      const text = adoptTitle(source);
      if (!text) return;
      anchorRef.current = source;
      const warm = Date.now() - lastHiddenAt.current < WARM_WINDOW_MS;
      timerRef.current = window.setTimeout(() => {
        if (anchorRef.current !== source || !source.isConnected) return;
        visibleRef.current = true;
        setTip({ text: source.getAttribute('data-tip')?.trim() || text, rect: source.getBoundingClientRect() });
      }, warm ? WARM_DELAY_MS : SHOW_DELAY_MS);
    };

    const onOver = (event: MouseEvent) => schedule(event.target);
    const onOut = (event: MouseEvent) => { if (!event.relatedTarget) hide(); };
    const onFocusIn = (event: FocusEvent) => {
      // Nur bei Tastaturbedienung, nicht nach einem Mausklick.
      if (event.target instanceof HTMLElement && event.target.matches(':focus-visible')) schedule(event.target);
    };
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') hide(); };

    document.addEventListener('mouseover', onOver, true);
    document.addEventListener('mouseout', onOut, true);
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('focusout', hide, true);
    document.addEventListener('mousedown', hide, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('blur', hide);
    return () => {
      window.clearTimeout(timerRef.current);
      document.removeEventListener('mouseover', onOver, true);
      document.removeEventListener('mouseout', onOut, true);
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('focusout', hide, true);
      document.removeEventListener('mousedown', hide, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('blur', hide);
    };
  }, []);

  useLayoutEffect(() => {
    const bubble = bubbleRef.current;
    if (!tip || !bubble) return;
    const { rect } = tip;
    const width = bubble.offsetWidth;
    const height = bubble.offsetHeight;
    const left = Math.min(
      Math.max(VIEWPORT_PADDING, rect.left + rect.width / 2 - width / 2),
      Math.max(VIEWPORT_PADDING, window.innerWidth - width - VIEWPORT_PADDING),
    );
    const above = rect.top - GAP - height;
    // Oberhalb des Auslösers, unten nur dann, wenn oben kein Platz ist.
    const top = above >= VIEWPORT_PADDING ? above : rect.bottom + GAP;
    setPosition({ left, top });
  }, [tip]);

  const portalTarget = typeof document !== 'undefined' ? document.getElementById('app-shell') || document.body : null;
  if (!tip || !portalTarget) return null;
  return createPortal(
    <div
      ref={bubbleRef}
      role="tooltip"
      className="floating-tooltip global-tooltip"
      data-open={position ? 'true' : 'false'}
      style={{ left: position?.left ?? 0, top: position?.top ?? 0 }}
    >
      {tip.text}
    </div>,
    portalTarget,
  );
}
