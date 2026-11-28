import clsx from 'clsx';
import { Bold, Italic, List, ListOrdered } from 'lucide-react';
import { useEffect, useRef } from 'react';

/** Minimal rich-text field (bold / italic / lists). The server re-sanitises everything on save. */
export function RichEditor({ value, onChange, placeholder, label }: { value: string; onChange: (html: string) => void; placeholder?: string; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current && ref.current.innerHTML !== value) ref.current.innerHTML = value; // only when changed externally (e.g. loading a draft)
  }, [value]);
  const cmd = (c: string) => { ref.current?.focus(); document.execCommand(c); onChange(ref.current!.innerHTML); };
  const Btn = ({ c, l, children }: { c: string; l: string; children: React.ReactNode }) => (
    <button type="button" aria-label={l} title={l} onMouseDown={(e) => e.preventDefault()} onClick={() => cmd(c)} className="rounded-md p-1.5 text-muted hover:bg-surface-2 hover:text-ink">{children}</button>
  );
  return (
    <div className="rounded-lg border border-line bg-surface focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/25">
      <div className="flex gap-0.5 border-b border-line px-1.5 py-1" role="toolbar" aria-label={`${label} formatting`}>
        <Btn c="bold" l="Bold"><Bold className="size-4" /></Btn>
        <Btn c="italic" l="Italic"><Italic className="size-4" /></Btn>
        <Btn c="insertUnorderedList" l="Bulleted list"><List className="size-4" /></Btn>
        <Btn c="insertOrderedList" l="Numbered list"><ListOrdered className="size-4" /></Btn>
      </div>
      <div
        ref={ref} contentEditable suppressContentEditableWarning role="textbox" aria-multiline aria-label={label} data-placeholder={placeholder}
        onInput={() => onChange(ref.current!.innerHTML)}
        onPaste={(e) => { e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text/plain')); }} // plain-text paste: no foreign markup
        className={clsx('editor prose-tf min-h-[96px] px-3 py-2 outline-none')}
      />
    </div>
  );
}
