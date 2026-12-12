import React, { useEffect, useState } from 'react';
import { AtSign, CheckCircle2, AlertCircle, Loader2 } from 'lucide-react';
import { normalizeHandle, validateHandle } from '../shared/handles';
import { isHandleAvailable } from '../services/firestoreService';

export type HandleStatus = 'idle' | 'checking' | 'available' | 'taken' | 'invalid';

interface HandlePickerProps {
  value: string;
  onChange: (handle: string) => void;
  onStatusChange?: (status: HandleStatus) => void;
  myUid?: string;
  label?: string;
}

/** Text field for choosing a /u/<handle>, with live format and availability checks. */
export const HandlePicker: React.FC<HandlePickerProps> = ({
  value,
  onChange,
  onStatusChange,
  myUid,
  label = 'Your profile handle',
}) => {
  const [status, setStatus] = useState<HandleStatus>('idle');
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    const handle = normalizeHandle(value);
    if (!handle) {
      setStatus('idle');
      setMessage(null);
      return;
    }
    const invalid = validateHandle(handle);
    if (invalid) {
      setStatus('invalid');
      setMessage(invalid);
      return;
    }
    let cancelled = false;
    setStatus('checking');
    setMessage(null);
    const timer = setTimeout(() => {
      isHandleAvailable(handle, myUid)
        .then((free) => {
          if (cancelled) return;
          setStatus(free ? 'available' : 'taken');
          setMessage(free ? null : 'That handle is taken. Try another.');
        })
        .catch(() => {
          if (!cancelled) setStatus('idle');
        });
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [value, myUid]);

  useEffect(() => {
    onStatusChange?.(status);
  }, [status, onStatusChange]);

  const origin = typeof window !== 'undefined' ? window.location.host : 'goboard';

  return (
    <div>
      <label className="block text-xs font-semibold text-neutral-700 dark:text-neutral-300 mb-1.5">{label}</label>
      <div
        className={`flex items-center rounded-xl border bg-white dark:bg-neutral-900 focus-within:ring-2 focus-within:ring-gouni-primary/20 transition ${
          status === 'invalid' || status === 'taken'
            ? 'border-red-400'
            : status === 'available'
            ? 'border-emerald-400'
            : 'border-neutral-200 dark:border-neutral-800'
        }`}
      >
        <span className="pl-4 pr-1 text-sm text-neutral-400 select-none flex items-center gap-0.5">
          <AtSign className="w-3.5 h-3.5" />
        </span>
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value.toLowerCase().replace(/\s+/g, '_'))}
          maxLength={21}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder="e.g. chinaza_okafor"
          className="flex-1 min-w-0 py-3 pr-2 bg-transparent text-sm outline-none text-neutral-900 dark:text-white placeholder:text-neutral-400"
        />
        <span className="pr-4">
          {status === 'checking' && <Loader2 className="w-4 h-4 animate-spin text-neutral-400" />}
          {status === 'available' && <CheckCircle2 className="w-4 h-4 text-emerald-500" />}
          {(status === 'taken' || status === 'invalid') && <AlertCircle className="w-4 h-4 text-red-500" />}
        </span>
      </div>
      <p className={`text-[11px] mt-1.5 ${message ? 'text-red-600 dark:text-red-400' : 'text-neutral-400'}`}>
        {message || `Your page will be ${origin}/u/${normalizeHandle(value) || 'handle'} once you save. You can't change it after that.`}
      </p>
    </div>
  );
};
