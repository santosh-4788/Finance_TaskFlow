import { FileSpreadsheet } from 'lucide-react';
import { useState } from 'react';
import { API_BASE, qs } from '../lib/api';
import { Button, useUi } from './ui';

/** "Download" button for a Projects & Tasks view: exports exactly what the view shows, as Excel. */
export function ViewDownload({ view, params, label = 'Download', className }: { view: string; params: Record<string, unknown>; label?: string; className?: string }) {
  const { toast } = useUi();
  const [busy, setBusy] = useState(false);
  const go = () => {
    setBusy(true);
    const a = document.createElement('a');
    a.href = `${API_BASE}/projects/view-export.xlsx${qs({ view, ...params })}`;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast.info('Preparing your Excel file…');
    setTimeout(() => setBusy(false), 1200);
  };
  return (
    <Button size="sm" className={className} loading={busy} onClick={go} title="Download this view as Excel (with the current filters)">
      <FileSpreadsheet className="size-4" />{label}
    </Button>
  );
}
