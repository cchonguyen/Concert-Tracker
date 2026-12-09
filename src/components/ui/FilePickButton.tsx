import { useId } from 'react';
import { buttonClass } from './Button';

interface Props {
  label: string; // what the file is, shown above the button ("Tour CSV file")
  accept?: string;
  fileName?: string | null; // the picked file's name, shown beside the button
  onPick: (file: File | undefined) => void;
}

// A file picker that looks like a Button ("Choose file"), with the picked file's name beside it. The native input
// stays in the page, visually hidden, so the label opens it by click or keyboard.
export function FilePickButton({ label, accept, fileName, onPick }: Props) {
  const id = useId();
  return (
    <div className="block text-sm">
      <span className="text-text-muted">{label}</span>
      <div className="mt-1 flex flex-wrap items-center gap-2">
        <input
          id={id}
          type="file"
          accept={accept}
          className="peer sr-only"
          onChange={(e) => {
            onPick(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        <label htmlFor={id} className={buttonClass('secondary', 'cursor-pointer peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-accent')}>
          {fileName ? 'Choose another file' : 'Choose file'}
        </label>
        <span className="min-w-0 truncate text-text-muted">{fileName || 'No file chosen'}</span>
      </div>
    </div>
  );
}
