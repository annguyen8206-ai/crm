// Scan box: works with a handheld USB / Bluetooth scanner (it types the code and
// presses Enter) and with the phone / laptop camera.
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ScanBarcode, Camera, X } from 'lucide-react';
import { findProductByCode, type Scannable } from './barcode';

export function ScanInput<T extends Scannable & { name: string }>({
  products, onProduct, notify, placeholder = 'Quét mã vạch hoặc gõ mã / SKU rồi Enter', autoFocus, id = 'scan-input',
}: {
  products: T[]; onProduct: (p: T, code: string) => void; notify: (m: string) => void;
  placeholder?: string; autoFocus?: boolean; id?: string;
}) {
  const [code, setCode] = useState('');
  const [camera, setCamera] = useState(false);
  const [flash, setFlash] = useState<{ ok: boolean; text: string } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const handle = (raw: string) => {
    const c = raw.trim();
    if (!c) return false;
    const p = findProductByCode(products, c);
    if (!p) {
      setFlash({ ok: false, text: `Không tìm thấy sản phẩm có mã ${c}` });
      notify(`Không tìm thấy sản phẩm có mã ${c}`);
      buzz(false);
      return false;
    }
    onProduct(p, c);
    setFlash({ ok: true, text: `+1 ${p.name}` });
    buzz(true);
    return true;
  };

  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 2500);
    return () => clearTimeout(t);
  }, [flash]);

  return (
    <div className="space-y-1">
      <div className="flex gap-2">
        <div className="relative flex-1 min-w-0">
          <ScanBarcode className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
          <input
            id={id}
            ref={inputRef}
            autoFocus={autoFocus}
            value={code}
            onChange={e => setCode(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' || e.key === 'Tab') {
                if (!code.trim()) return;
                e.preventDefault();
                handle(code);
                setCode('');
              }
            }}
            placeholder={placeholder}
            aria-label="Quét mã vạch"
            autoComplete="off" autoCapitalize="characters" spellCheck={false} enterKeyHint="done"
            className="w-full border border-slate-300 rounded-xl pl-9 pr-3 py-2.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-teal-500"
          />
        </div>
        <button type="button" onClick={() => setCamera(true)}
          className="shrink-0 inline-flex items-center gap-1.5 px-3 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
          aria-label="Quét bằng camera">
          <Camera className="w-4 h-4" /><span className="hidden sm:inline">Camera</span>
        </button>
      </div>
      {flash && <div role="status" className={`text-xs font-semibold ${flash.ok ? 'text-emerald-700' : 'text-rose-600'}`}>{flash.text}</div>}
      {camera && <CameraScanner onCode={c => handle(c)} onClose={() => { setCamera(false); inputRef.current?.focus(); }} />}
    </div>
  );
}

function buzz(ok: boolean) {
  try { navigator.vibrate?.(ok ? 60 : [80, 60, 80]); } catch { /* not supported */ }
}

/**
 * Full-screen camera scanner. Keeps scanning so a whole carton can be scanned in
 * one go; the same code is ignored for 1.5 s so one barcode counts once.
 */
export function CameraScanner({ onCode, onClose }: { onCode: (code: string) => boolean; onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [last, setLast] = useState<{ code: string; ok: boolean } | null>(null);
  const [count, setCount] = useState(0);
  const recent = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const onCodeRef = useRef(onCode);
  onCodeRef.current = onCode;

  useEffect(() => {
    let stop: (() => void) | undefined;
    let cancelled = false;
    (async () => {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        setError('Trình duyệt không cho dùng camera ở trang này. Cần mở CRM qua https://.');
        return;
      }
      try {
        const { BrowserMultiFormatReader } = await import('@zxing/browser');
        const reader = new BrowserMultiFormatReader(undefined, { delayBetweenScanAttempts: 120 });
        const controls = await reader.decodeFromConstraints(
          { video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } },
          videoRef.current!,
          result => {
            if (!result) return;
            const code = result.getText();
            const now = Date.now();
            if (code === recent.current.code && now - recent.current.at < 1500) return;
            recent.current = { code, at: now };
            const ok = onCodeRef.current(code);
            setLast({ code, ok });
            if (ok) setCount(c => c + 1);
          },
        );
        if (cancelled) controls.stop(); else stop = () => controls.stop();
      } catch (e: any) {
        const name = e?.name || '';
        setError(name === 'NotAllowedError'
          ? 'Chưa cho phép dùng camera. Bấm biểu tượng ổ khoá trên thanh địa chỉ › cho phép Camera, rồi mở lại.'
          : name === 'NotFoundError' ? 'Không tìm thấy camera trên thiết bị này.'
          : `Không mở được camera: ${e?.message || e}`);
      }
    })();
    return () => { cancelled = true; stop?.(); };
  }, []);

  useEffect(() => {
    // Capture phase + stop: Escape closes only the camera, not the form underneath.
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); onClose(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  return createPortal(
    <div className="fixed inset-0 z-[90] bg-black/90 flex flex-col" onMouseDown={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Quét mã vạch bằng camera"
      style={{ paddingTop: 'env(safe-area-inset-top, 0px)', paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}>
      <div className="flex items-center justify-between px-4 py-3 text-white">
        <div className="text-sm font-semibold">Đưa mã vạch vào khung · đã quét {count}</div>
        <button type="button" onClick={onClose} className="inline-flex items-center gap-1 rounded-lg bg-white/15 px-3 py-2 text-sm font-semibold cursor-pointer" aria-label="Đóng camera">
          <X className="w-4 h-4" /> Xong
        </button>
      </div>
      <div className="relative flex-1 min-h-0 flex items-center justify-center">
        {error ? (
          <p className="text-white text-sm max-w-sm px-6 text-center">{error}</p>
        ) : (
          <>
            <video ref={videoRef} className="w-full h-full object-cover" muted playsInline />
            <div className="pointer-events-none absolute inset-x-8 top-1/2 -translate-y-1/2 h-40 border-2 border-white/80 rounded-2xl" aria-hidden="true">
              <div className="absolute inset-x-4 top-1/2 h-0.5 bg-rose-500/80" />
            </div>
          </>
        )}
      </div>
      <div className="px-4 py-3 min-h-12 text-center text-sm font-semibold">
        {last && <span className={last.ok ? 'text-emerald-300' : 'text-rose-300'}>{last.ok ? `Đã thêm · ${last.code}` : `Không có sản phẩm mã ${last.code}`}</span>}
      </div>
    </div>,
    document.body,
  );
}
