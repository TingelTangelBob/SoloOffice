import { type DragEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { UploadCloud } from 'lucide-react';

interface FileDropZoneProps {
  onFiles: (files: File[]) => void;
  disabled?: boolean;
  /** Überschrift der Ablagefläche, z. B. „Belege hier ablegen“. */
  title: string;
  hint?: string;
  className?: string;
  children: ReactNode;
}

function carriesFiles(event: { dataTransfer: DataTransfer | null }) {
  return Array.from(event.dataTransfer?.types ?? []).includes('Files');
}

/**
 * Umschließt einen Bereich und nimmt per Drag and Drop abgelegte Dateien an.
 * Beim Darüberziehen zeigt eine Fläche das Ziel an; die Dateien selbst prüft
 * der Aufrufer (Typ, Größe, Fehlermeldungen).
 */
export function FileDropZone({ onFiles, disabled = false, title, hint, className = '', children }: FileDropZoneProps) {
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);

  // Dateien außerhalb der Fläche dürfen den Browser nicht zum Öffnen der Datei verleiten.
  useEffect(() => {
    if (disabled) return undefined;
    const keepPage = (event: globalThis.DragEvent) => { if (carriesFiles(event)) event.preventDefault(); };
    window.addEventListener('dragover', keepPage);
    window.addEventListener('drop', keepPage);
    return () => {
      window.removeEventListener('dragover', keepPage);
      window.removeEventListener('drop', keepPage);
    };
  }, [disabled]);

  const reset = () => { depth.current = 0; setDragging(false); };

  const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (disabled || !carriesFiles(event)) return;
    event.preventDefault();
    depth.current += 1;
    setDragging(true);
  };
  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (disabled || !carriesFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  };
  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (disabled || !carriesFiles(event)) return;
    depth.current = Math.max(0, depth.current - 1);
    if (depth.current === 0) setDragging(false);
  };
  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    if (disabled || !carriesFiles(event)) return;
    event.preventDefault();
    reset();
    const files = Array.from(event.dataTransfer.files);
    if (files.length) onFiles(files);
  };

  return (
    <div
      className={`relative ${className}`}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {children}
      {dragging && (
        <div className="file-drop-overlay" role="presentation">
          <UploadCloud className="h-8 w-8" aria-hidden="true" />
          <p className="text-base font-semibold">{title}</p>
          {hint && <p className="text-sm opacity-80">{hint}</p>}
        </div>
      )}
    </div>
  );
}
