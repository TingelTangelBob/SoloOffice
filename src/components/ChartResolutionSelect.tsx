import { RESOLUTION_LABELS, RESOLUTION_UNIT, type ChartResolution, type ChartResolutionPreference } from '../utils/dashboardTimeSeries';

const PLURAL: Record<ChartResolution, string> = { month: 'Monate', quarter: 'Quartale', year: 'Jahre' };

/** Auswahl der Zeitauflösung (Monate, Quartale, Jahre). Bei „Automatisch“ steht die gewählte Stufe in Klammern. */
export function ChartResolutionSelect({ value, resolved, onChange, id, className = '' }: {
  value: ChartResolutionPreference;
  resolved: ChartResolution;
  onChange: (value: ChartResolutionPreference) => void;
  id: string;
  className?: string;
}) {
  return (
    <div className={`flex items-center gap-1.5 ${className}`}>
      <label htmlFor={id} className="sr-only">Zeitauflösung des Diagramms</label>
      <select id={id} value={value} onChange={event => onChange(event.target.value as ChartResolutionPreference)}
        title={`Ein Punkt je ${RESOLUTION_UNIT[resolved]}`} className="form-input form-input-compact w-auto py-1 text-xs">
        {(['auto', 'month', 'quarter', 'year'] as const).map(option => (
          <option key={option} value={option}>{option === 'auto' ? `${RESOLUTION_LABELS.auto} (${PLURAL[resolved]})` : RESOLUTION_LABELS[option]}</option>
        ))}
      </select>
    </div>
  );
}
