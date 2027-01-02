import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { scrollFocusedFieldIntoView, useKeyboardViewport } from "../../hooks/useKeyboardViewport";
import { acquireOverlay, releaseOverlay } from "../../lib/overlayState";

export interface MobileSheetProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  subtitle?: string;
  maxHeight?: string;
  headerRight?: ReactNode;
  disableBodyScroll?: boolean;
  children: ReactNode;
  testId?: string;
}

export function MobileSheet({
  open,
  onClose,
  title,
  subtitle,
  maxHeight,
  headerRight,
  disableBodyScroll = false,
  children,
  testId = "mobile-sheet",
}: MobileSheetProps) {
  const [expanded, setExpanded] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [dragDeltaY, setDragDeltaY] = useState(0);
  const dragStartYRef = useRef<number | null>(null);
  const didDragRef = useRef(false);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const { keyboardOpen, viewportHeight, keyboardInset } = useKeyboardViewport(open);

  useEffect(() => {
    if (!keyboardOpen || typeof document === "undefined") return;
    const active = document.activeElement;
    if (bodyRef.current?.contains(active)) {
      scrollFocusedFieldIntoView(active);
    }
  }, [keyboardOpen, viewportHeight]);

  useEffect(() => {
    if (!open) {
      setExpanded(false);
      setIsDragging(false);
      setDragDeltaY(0);
      dragStartYRef.current = null;
      didDragRef.current = false;
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      }
    };
    const onForceClose = () => {
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("udeck:close-sheets", onForceClose);
    acquireOverlay();
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("udeck:close-sheets", onForceClose);
      releaseOverlay();
    };
  }, [open, onClose]);

  if (!open) return null;

  const handleDragStart = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    dragStartYRef.current = e.clientY;
    didDragRef.current = false;
    setIsDragging(true);
  };

  const handleDragMove = (e: PointerEvent<HTMLDivElement>) => {
    if (dragStartYRef.current === null) return;
    const dy = e.clientY - dragStartYRef.current;
    if (Math.abs(dy) > 6) {
      didDragRef.current = true;
    }
    setDragDeltaY(dy);
  };

  const handleDragEnd = (e: PointerEvent<HTMLDivElement>) => {
    if (dragStartYRef.current === null) return;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    const dy = dragDeltaY;
    dragStartYRef.current = null;
    setIsDragging(false);
    setDragDeltaY(0);
    if (dy < -48) {
      setExpanded(true);
    } else if (dy > 90) {
      if (expanded) {
        setExpanded(false);
      } else {
        e.preventDefault();
        e.stopPropagation();
        window.setTimeout(onClose, 0);
      }
    }
  };

  const targetHeight = expanded ? "90vh" : (maxHeight ? maxHeight.replace(/dvh\b/g, "vh") : "78vh");

  const sheetNode = (
    <div
      className="mobile-sheet-backdrop fixed inset-0 z-[70] flex items-end justify-center bg-black/65 sm:items-center sm:p-4"
      role="presentation"
      style={keyboardOpen && keyboardInset > 0 ? { paddingBottom: `${keyboardInset}px` } : undefined}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={title ?? "Opções"}
        data-testid={testId}
        data-keyboard-open={keyboardOpen ? "true" : undefined}
        onClick={(e) => e.stopPropagation()}
        className={`mobile-sheet ${keyboardOpen ? "is-keyboard-open " : ""}${isDragging ? "is-dragging " : ""}flex w-full max-w-[540px] flex-col overflow-hidden rounded-t-[16px] border-t border-border bg-surface text-text sm:rounded-[18px] sm:border sm:shadow-2xl`}
        style={{
          height: targetHeight,
          maxHeight: keyboardOpen && viewportHeight !== null ? `${viewportHeight}px` : "90vh",
          paddingBottom: keyboardOpen ? "0px" : "env(safe-area-inset-bottom)",
          transform: dragDeltaY > 0 ? `translateY(${Math.min(dragDeltaY, 240)}px)` : undefined,
          transition: isDragging ? "none" : "height 180ms ease-out, transform 160ms ease-out",
        }}
      >
        <div
          className={
            keyboardOpen
              ? "flex shrink-0 cursor-grab touch-none justify-center py-1"
              : "flex shrink-0 cursor-grab touch-none justify-center py-2.5"
          }
          onPointerDown={handleDragStart}
          onPointerMove={handleDragMove}
          onPointerUp={handleDragEnd}
          onPointerCancel={handleDragEnd}
          onClick={() => {
            if (didDragRef.current) {
              didDragRef.current = false;
              return;
            }
            setExpanded((prev) => !prev);
          }}
          role="button"
          tabIndex={0}
          aria-label={expanded ? "Reduzir altura" : "Expandir painel"}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              setExpanded((prev) => !prev);
            }
          }}
        >
          <span aria-hidden="true" className="h-1 w-9 rounded-full bg-border-strong" />
        </div>

        {(title || headerRight) && (
          <header
            data-compact={keyboardOpen ? "true" : undefined}
            className={
              keyboardOpen
                ? "is-compact flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 pb-1.5 pt-0"
                : "flex shrink-0 items-center justify-between gap-2 border-b border-border px-4 pb-2.5 pt-0.5"
            }
          >
            <div className="min-w-0 flex-1">
              {title && <h2 className="truncate text-[15px] font-semibold text-text">{title}</h2>}
              {subtitle && !keyboardOpen && <p className="truncate text-[12px] text-text-muted">{subtitle}</p>}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {headerRight}
              <button
                type="button"
                className="inline-grid h-[44px] w-[44px] place-items-center rounded-[10px] text-text-muted hover:bg-surface-raised hover:text-text"
                aria-label="Fechar"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  onClose();
                }}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
          </header>
        )}

        <div
          ref={bodyRef}
          onFocus={(e) => scrollFocusedFieldIntoView(e.target)}
          className={
            disableBodyScroll
              ? "flex min-h-0 flex-1 flex-col overflow-hidden"
              : "min-h-0 flex-1 overflow-y-auto overscroll-contain touch-pan-y"
          }
        >
          {children}
        </div>
      </section>
    </div>
  );

  if (typeof document !== "undefined" && document.body) {
    return createPortal(sheetNode, document.body);
  }
  return sheetNode;
}
