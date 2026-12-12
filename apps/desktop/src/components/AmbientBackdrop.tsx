export function AmbientBackdrop({ fixed = false }: { fixed?: boolean }) {
  return (
    <div
      aria-hidden="true"
      className={`${fixed ? "app-ambient-backdrop fixed" : "player-ambient-backdrop absolute"} pointer-events-none inset-0 z-0 overflow-hidden`}
    >
      <div className="player-ambient-orb player-ambient-orb-top" />
      <div className="player-ambient-orb player-ambient-orb-bottom" />
    </div>
  );
}
