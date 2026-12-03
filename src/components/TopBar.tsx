import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertCircle, Bell, CheckCircle2, Loader2, Menu, PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';
import { ActionMenu, ActionMenuItem } from './ActionMenu';
import type { BackgroundTask } from '../context/FeedbackContext';

export interface TopBarNotice {
  id: string;
  label: string;
  detail: string;
  page: string;
  tone: 'warning' | 'negative' | 'neutral';
}

interface TopBarProps {
  searchSlot: ReactNode;
  searchOpen: boolean;
  isSidebarCompact: boolean;
  onToggleSidebar: () => void;
  notices: TopBarNotice[];
  backgroundTasks: BackgroundTask[];
  onDismissBackgroundTask: (id: string) => void;
  onNavigate: (page: string) => void;
  onOpenMobileMenu: () => void;
  /** Zustand des Drawers auf dem Handy, für `aria-expanded`. */
  mobileMenuOpen?: boolean;
}

const NOTICE_DOT: Record<TopBarNotice['tone'], string> = {
  warning: 'bg-amber-500',
  negative: 'bg-red-500',
  neutral: 'bg-gray-400',
};

/**
 * Kopfleiste über dem Inhaltsbereich.
 *
 * Sie trägt den Umschalter der Seitenleiste, den Seitentitel, die globale
 * Suche, die Seitenaktionen und die offenen Hinweise. Das Konto sitzt bewusst
 * dauerhaft unten in der Seitenleiste, damit die rechte Seite der Kopfleiste
 * ruhig bleibt.
 *
 * Auf schmalen Geräten sitzt hier auch der Knopf für die Seitenleiste. Vorher
 * schwebte er frei über dem Inhalt; in der Leiste kann er nichts mehr
 * verdecken.
 */
/** Beschriftungen der Seitenaktionen, die erst ab einem Breakpoint eingeblendet werden. */
const PAGE_ACTION_LABEL_SELECTOR = ['sm', 'tablet', 'md', 'lg', 'xl']
  .map(breakpoint => `.${breakpoint}\\:inline`)
  .join(', ');
const COLLAPSED_ATTRIBUTE = 'data-topbar-collapsed';

/**
 * Seitenaktionen bleiben in einer Zeile. Reicht der Platz nicht, werden
 * Beschriftungen von links nach rechts ausgeblendet; die Hauptaktion ganz
 * rechts behält ihren Text am längsten. Die Seiten rendern ihre Aktionen per
 * Portal hierher, deshalb wird auch auf Änderungen des Inhalts reagiert.
 */
function useCollapsingPageActions(slotRef: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const slot = slotRef.current;
    if (!slot) return;
    const measure = () => {
      const labels = Array.from(slot.querySelectorAll<HTMLElement>(PAGE_ACTION_LABEL_SELECTOR));
      labels.forEach(label => label.removeAttribute(COLLAPSED_ATTRIBUTE));
      const content = slot.firstElementChild as HTMLElement | null;
      if (!content) return;
      // Rechtsbündige Aktionen laufen nach links über; das erfasst
      // `scrollWidth` nicht. Gemessen wird deshalb, ob ein Knopf über den Rand ragt.
      const overflows = () => {
        const bounds = slot.getBoundingClientRect();
        return Array.from(content.querySelectorAll<HTMLElement>('button, a, select, input')).some(element => {
          const rect = element.getBoundingClientRect();
          return rect.width > 0 && (rect.left < bounds.left - 1 || rect.right > bounds.right + 1);
        });
      };
      for (const label of labels) {
        if (!overflows()) break;
        label.setAttribute(COLLAPSED_ATTRIBUTE, '');
      }
    };
    // Direkt messen statt per requestAnimationFrame: Beobachter-Callbacks
    // laufen nach dem Layout, und verdeckte Fenster liefern keine Frames.
    const schedule = () => measure();
    measure();
    const resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    resizeObserver?.observe(slot);
    if (slot.parentElement) resizeObserver?.observe(slot.parentElement);
    // Eigene Attributänderungen lösen keinen neuen Lauf aus; beobachtet
    // werden nur neue Inhalte und geänderte Texte der Seite.
    const mutationObserver = new MutationObserver(schedule);
    mutationObserver.observe(slot, { childList: true, subtree: true, characterData: true });
    return () => {
      resizeObserver?.disconnect();
      mutationObserver.disconnect();
    };
  }, [slotRef]);
}

export function TopBar({
  searchSlot,
  searchOpen,
  isSidebarCompact,
  onToggleSidebar,
  notices,
  backgroundTasks,
  onDismissBackgroundTask,
  onNavigate,
  onOpenMobileMenu,
  mobileMenuOpen = false,
}: TopBarProps) {
  const noticeCount = notices.length + backgroundTasks.length;
  const latestBackgroundTask = backgroundTasks[backgroundTasks.length - 1] || null;
  const hasRunningTask = backgroundTasks.some(task => task.status === 'running');
  const [startingTaskId, setStartingTaskId] = useState<string | null>(null);
  const [completedTaskId, setCompletedTaskId] = useState<string | null>(null);
  const pageActionsRef = useRef<HTMLDivElement>(null);
  const seenTaskIds = useRef(new Set<string>());
  const previousTaskStatuses = useRef(new Map<string, BackgroundTask['status']>());
  const startPulseTimer = useRef<number | null>(null);
  const completionPulseTimer = useRef<number | null>(null);

  useEffect(() => {
    const taskId = latestBackgroundTask?.id;
    if (!taskId || seenTaskIds.current.has(taskId)) return;

    seenTaskIds.current.add(taskId);
    setStartingTaskId(taskId);
    if (startPulseTimer.current !== null) window.clearTimeout(startPulseTimer.current);
    startPulseTimer.current = window.setTimeout(() => {
      setStartingTaskId(null);
      startPulseTimer.current = null;
    }, 900);
  }, [latestBackgroundTask?.id]);

  useEffect(() => {
    const previousStatuses = previousTaskStatuses.current;
    const completedTask = backgroundTasks.find(task => (
      previousStatuses.get(task.id) === 'running' && task.status !== 'running'
    ));
    previousTaskStatuses.current = new Map(backgroundTasks.map(task => [task.id, task.status]));

    if (!completedTask) return;
    setCompletedTaskId(completedTask.id);
    if (completionPulseTimer.current !== null) window.clearTimeout(completionPulseTimer.current);
    completionPulseTimer.current = window.setTimeout(() => {
      setCompletedTaskId(null);
      completionPulseTimer.current = null;
    }, 1000);
  }, [backgroundTasks]);

  useCollapsingPageActions(pageActionsRef);

  useEffect(() => () => {
    if (startPulseTimer.current !== null) window.clearTimeout(startPulseTimer.current);
    if (completionPulseTimer.current !== null) window.clearTimeout(completionPulseTimer.current);
  }, []);

  /* Die rechte Spalte hat keine Mindestbreite aus ihrem Inhalt (`minmax(0,1fr)`):
     Sonst wüchse sie mit den beschrifteten Seitenaktionen über den Bildschirm.
     Reicht der Platz nicht, blenden `useCollapsingPageActions` die
     Beschriftungen aus; die Hauptaktion behält ihren Text am längsten. */
  return (
    <header className={`topbar-shell sticky top-0 z-30 grid h-14 shrink-0 grid-cols-[minmax(4.5rem,1fr)_auto_minmax(0,max-content)] sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 border-b border-gray-200 bg-white px-3 lg:gap-4 lg:px-6 ${searchOpen ? 'topbar-search-mode' : ''}`}>
      <div className="flex min-w-0 items-center gap-1">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label="Menü öffnen"
          aria-expanded={mobileMenuOpen}
          aria-controls="app-sidebar"
          className="topbar-icon-button -ml-1 shrink-0 lg:hidden"
        >
          <Menu className="h-5 w-5" />
        </button>

        <button
          type="button"
          onClick={onToggleSidebar}
          aria-pressed={isSidebarCompact}
          aria-label={isSidebarCompact ? 'Seitenleiste ausklappen' : 'Seitenleiste einklappen'}
          title={isSidebarCompact ? 'Seitenleiste ausklappen' : 'Seitenleiste einklappen'}
          className="topbar-icon-button sidebar-toggle -ml-1 hidden shrink-0 lg:inline-flex"
        >
          {isSidebarCompact
            ? <PanelLeftOpen className="h-[1.125rem] w-[1.125rem]" />
            : <PanelLeftClose className="h-[1.125rem] w-[1.125rem]" />}
        </button>

        {/* Auf dem Handy nimmt der Titel den Platz, den die (dort nur als
            Symbole gezeigten) Seitenaktionen übrig lassen. */}
        <div id="topbar-page-title" className="min-w-0 flex-1 truncate" aria-live="polite" />
      </div>

      {/* Die Suche sitzt ab „sm“ exakt in der Mitte der Leiste: links und rechts
          teilen sich gleich breite Spalten (1fr), unabhängig von Titel und Aktionen.
          Sie ist auf dem Desktop bewusst kompakter und
          wird auf kleinen Geräten von ihrem Symbol aus aufgeklappt. */}
      <div className="topbar-search-slot shrink-0">{searchSlot}</div>

      <div className="topbar-actions-group flex min-w-0 items-center justify-end gap-0.5 sm:gap-1 lg:gap-2">
        <div ref={pageActionsRef} id="topbar-page-actions" className="topbar-page-actions-slot min-w-0 max-w-full" />

        {/* Dezente Abtrennung zwischen Seitenaktionen und Hinweisen. */}
        <span className="mx-0.5 hidden h-5 w-px shrink-0 bg-gray-200 sm:mx-1 sm:block" aria-hidden="true" />

        <ActionMenu
          ariaLabel={noticeCount > 0 ? `Hinweise (${noticeCount})` : 'Hinweise'}
          title="Hinweise"
          menuClassName="topbar-notice-menu w-[min(22rem,calc(100vw-1.5rem))] min-w-0"
          triggerClassName={`topbar-icon-button relative ${startingTaskId ? 'topbar-notice-start-pulse' : ''} ${completedTaskId ? 'topbar-notice-complete-pulse' : ''}`}
          autoOpenSignal={latestBackgroundTask?.id ?? null}
          icon={
            <>
              <Bell className="h-[1.125rem] w-[1.125rem]" />
              {noticeCount > 0 && (
                <span
                  className={`topbar-badge ${hasRunningTask ? 'topbar-badge-running' : ''}`}
                  aria-hidden="true"
                />
              )}
            </>
          }
        >
          <p className="px-3 pb-1 pt-2 text-xs font-medium text-gray-500">
            {noticeCount > 0 ? 'Offene Hinweise' : 'Hinweise'}
          </p>
          {backgroundTasks.map((task) => {
            const TaskIcon = task.status === 'running'
              ? Loader2
              : task.status === 'success'
                ? CheckCircle2
                : AlertCircle;
            return (
              <div key={task.id} className={`topbar-background-task ${completedTaskId === task.id ? 'topbar-task-complete-pulse' : ''}`}>
                <div className="flex min-w-0 items-start gap-2">
                  <TaskIcon className={`mt-0.5 h-4 w-4 shrink-0 ${task.status === 'error' ? 'text-red-500' : task.status === 'success' ? 'text-green-500' : 'text-primary-custom'} ${task.status === 'running' ? 'animate-spin' : ''} ${completedTaskId === task.id ? 'topbar-task-complete-icon' : ''}`} aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-gray-900">{task.title}</p>
                    <p className="mt-0.5 break-words text-xs text-gray-500">{task.detail}</p>
                    {task.progress != null && (
                      <div className="topbar-task-progress mt-2" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={task.progress}>
                        <span style={{ width: `${task.progress}%` }} />
                      </div>
                    )}
                    {task.status !== 'running' && task.page && (
                      <button type="button" className="mt-2 text-xs font-medium text-primary-custom hover:underline" onClick={() => onNavigate(task.page || 'invoices')}>
                        Rechnungen öffnen
                      </button>
                    )}
                  </div>
                  <button type="button" className="topbar-task-dismiss" aria-label="Hinweis schließen" title="Hinweis schließen" onClick={(event) => { event.stopPropagation(); onDismissBackgroundTask(task.id); }}>
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            );
          })}
          {notices.length > 0 ? (
            notices.map((notice) => (
              <ActionMenuItem
                key={notice.id}
                icon={<span className={`block h-2 w-2 rounded-full ${NOTICE_DOT[notice.tone]}`} />}
                multiline
                onClick={() => onNavigate(notice.page)}
              >
                <span className="block truncate font-medium text-gray-900">{notice.label}</span>
                <span className="block truncate text-xs text-gray-500">{notice.detail}</span>
              </ActionMenuItem>
            ))
          ) : backgroundTasks.length === 0 ? (
            <p className="px-3 pb-2 pt-1 text-sm text-gray-500">Keine offenen Hinweise.</p>
          ) : null}
        </ActionMenu>
      </div>
    </header>
  );
}
