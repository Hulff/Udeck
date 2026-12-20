import { memo } from "react";

export interface WakeShieldProps {
  active: boolean;
  onWake: () => void;
}

export const WakeShield = memo(function WakeShield({ active, onWake }: WakeShieldProps) {
  if (!active) return null;

  return (
    <div
      data-testid="wake-shield"
      aria-label="Tocar para mostrar controles"
      className="fixed inset-0 z-[75] bg-transparent"
      onPointerDown={(e) => {
        e.stopPropagation();
        e.preventDefault();
        onWake();
      }}
      onClick={(e) => {
        e.stopPropagation();
        e.preventDefault();
      }}
    />
  );
});
