import { PositionTemplatesPanel } from './PositionTemplatesPanel';

/** Eigenständiger Verwaltungsbereich für wiederverwendbare Positionen. */
export function PositionTemplatesManagement() {
  return (
    <div className="page-root space-y-8">
      <PositionTemplatesPanel />
    </div>
  );
}
