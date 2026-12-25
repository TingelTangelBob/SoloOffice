import { useEffect, useMemo, useState } from 'react';
import { addDays } from '../../backend/shared/courses/index.js';
import { coursesApi, type CourseSessionView } from '../services/coursesApi';
import type { CalendarEvent } from '../types';
import { useExtensions } from './useExtensions';

/** Kurstermine rund um den angezeigten Tag, nur lesend. Ohne die Erweiterung leer. */
export function useCourseCalendarEvents(anchorMonth: string): CalendarEvent[] {
  const { isActive } = useExtensions();
  const active = isActive('courses');
  const [sessions, setSessions] = useState<CourseSessionView[]>([]);
  useEffect(() => {
    let current = true;
    if (!active) { setSessions([]); return undefined; }
    // Ein Monat plus Rand deckt Monats-, Wochen- und Tagesansicht ab.
    coursesApi.sessions(addDays(`${anchorMonth}-01`, -14), addDays(`${anchorMonth}-01`, 45))
      .then(result => { if (current) setSessions(result); }).catch(() => { if (current) setSessions([]); });
    return () => { current = false; };
  }, [active, anchorMonth]);
  return useMemo(() => sessions.filter(session => session.status === 'planned').map(session => ({
    id: `course-${session.groupId}-${session.date}`, eventType: 'course' as const, title: [session.startTime, session.groupName].filter(Boolean).join(' '),
    startDate: session.date, endDate: session.date, startTime: session.startTime ?? undefined, notes: session.location, createdAt: new Date(`${session.date}T00:00:00`),
  })), [sessions]);
}
