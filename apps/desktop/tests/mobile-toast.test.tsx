import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Toaster } from "../src/components/Toaster";
import { PlayerPod } from "../src/components/mobile/PlayerPod";
import { notify } from "../src/lib/notify";

function setViewport(width: number, height = 844) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: width,
  });
  Object.defineProperty(window, "innerHeight", {
    configurable: true,
    writable: true,
    value: height,
  });
  window.dispatchEvent(new Event("resize"));
}

function clearAllToasts() {
  let active: string[] = [];
  const unsub = notify.subscribe((items) => {
    active = items.map((item) => item.id);
  });
  unsub();
  for (const id of active) {
    notify.dismiss(id);
  }
}

describe("Mobile compact toast (Bug #16)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setViewport(390, 844);
    clearAllToasts();
  });

  afterEach(() => {
    clearAllToasts();
    cleanup();
    vi.useRealTimers();
    document.documentElement.classList.remove("has-floating-player", "has-mobile-toast");
    window.localStorage.clear();
  });

  it("renders a compact bottom bar above mobile nav with icon, truncated 1-line text, and inline Desfazer action", () => {
    render(<Toaster />);
    const onUndo = vi.fn();

    act(() => {
      notify.success({
        title: "Faixa removida da playlist com nome muito longo para testar truncamento",
        retryLabel: "Desfazer",
        onRetry: onUndo,
      });
    });

    const region = document.querySelector(".toast-region") as HTMLElement | null;
    expect(region).not.toBeNull();
    expect(region).toHaveAttribute("data-mobile", "true");
    expect(region?.style.bottom).toContain("var(--mobile-nav-h");

    const card = region?.querySelector(".toast-card") as HTMLElement | null;
    expect(card).not.toBeNull();
    expect(card?.querySelector(".toast-icon")).not.toBeNull();

    const title = screen.getByText("Faixa removida da playlist com nome muito longo para testar truncamento");
    expect(title).toHaveClass("truncate");

    const undoBtn = screen.getByRole("button", { name: "Desfazer" });
    expect(undoBtn).toBeInTheDocument();
    fireEvent.click(undoBtn);
    expect(onUndo).toHaveBeenCalledTimes(1);
  });

  it("auto-dismisses in ~3s for normal toasts, ~5s for Desfazer toasts, and persists for error toasts", () => {
    render(<Toaster />);

    act(() => {
      notify.success({ title: "Salvo na fila" });
    });
    expect(screen.getByText("Salvo na fila")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(2900);
    });
    expect(screen.getByText("Salvo na fila")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.queryByText("Salvo na fila")).toBeNull();

    act(() => {
      notify.success({
        title: "Edição aplicada",
        retryLabel: "Desfazer",
        onRetry: vi.fn(),
      });
    });
    expect(screen.getByText("Edição aplicada")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(4500);
    });
    expect(screen.getByText("Edição aplicada")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(screen.queryByText("Edição aplicada")).toBeNull();

    act(() => {
      notify.error({ title: "Falha ao baixar faixa" });
    });
    expect(screen.getByText("Falha ao baixar faixa")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(15000);
    });
    expect(screen.getByText("Falha ao baixar faixa")).toBeInTheDocument();
  });

  it("supports swipe-to-dismiss gesture on mobile", () => {
    render(<Toaster />);

    act(() => {
      notify.info({ title: "Arraste para dispensar" });
    });

    const card = document.querySelector(".toast-card") as HTMLElement;
    expect(card).not.toBeNull();

    fireEvent.pointerDown(card, { pointerId: 1, clientX: 200, clientY: 740 });
    fireEvent.pointerMove(card, { pointerId: 1, clientX: 290, clientY: 742 });
    fireEvent.pointerUp(card, { pointerId: 1, clientX: 290, clientY: 742 });

    expect(screen.queryByText("Arraste para dispensar")).toBeNull();
  });

  it("shows only one toast at a time on mobile, replacing the previous one", () => {
    render(<Toaster />);

    act(() => {
      notify.info({ title: "Primeiro aviso" });
      notify.success({ title: "Segundo aviso" });
    });

    expect(screen.queryByText("Primeiro aviso")).toBeNull();
    expect(screen.getByText("Segundo aviso")).toBeInTheDocument();
    expect(document.querySelectorAll(".toast-card")).toHaveLength(1);
  });

  it("lifts PlayerPod bubble while a toast is visible so the toast never covers it", () => {
    const noop = vi.fn();
    render(
      <>
        <PlayerPod
          title="Dreams"
          artist="Fleetwood Mac"
          isPlaying={false}
          queueCount={2}
          onTogglePlayPause={noop}
          onPrev={noop}
          onNext={noop}
          onExpand={noop}
          onOpenQueue={noop}
        />
        <Toaster />
      </>,
    );

    const getPodY = () => {
      const transform = screen.getByTestId("pod-bubble").style.transform;
      const match = /translate3d\([^,]+,\s*([0-9.-]+)px/.exec(transform);
      return match ? Number(match[1]) : 0;
    };

    const yWithoutToast = getPodY();

    act(() => {
      notify.success({ title: "Adicionada à fila" });
    });

    const yWithToast = getPodY();
    expect(yWithToast).toBeLessThan(yWithoutToast);

    act(() => {
      vi.advanceTimersByTime(3100);
    });

    expect(getPodY()).toBe(yWithoutToast);
  });

  it("lifts toast above keyboard when visualViewport shrinks without covering focused input", () => {
    const listeners = new Map<string, Set<() => void>>();
    const mockViewport = {
      height: 844,
      offsetTop: 0,
      addEventListener: (type: string, cb: () => void) => {
        const set = listeners.get(type) ?? new Set();
        set.add(cb);
        listeners.set(type, set);
      },
      removeEventListener: (type: string, cb: () => void) => {
        listeners.get(type)?.delete(cb);
      },
    };
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      writable: true,
      value: mockViewport,
    });

    const input = document.createElement("input");
    input.getBoundingClientRect = () =>
      ({
        top: 470,
        bottom: 510,
        left: 16,
        right: 374,
        width: 358,
        height: 40,
        x: 16,
        y: 470,
        toJSON: () => ({}),
      }) as DOMRect;
    document.body.appendChild(input);
    input.focus();

    try {
      render(<Toaster />);

      act(() => {
        notify.info({ title: "Mensagem copiada" });
      });

      act(() => {
        mockViewport.height = 520;
        for (const cb of listeners.get("resize") ?? []) cb();
      });

      const region = document.querySelector(".toast-region") as HTMLElement;
      expect(region).not.toBeNull();
      const bottomPx = Number.parseFloat(region.style.bottom);
      // Keyboard inset is 844 - 520 = 324px; input top is 470 (844 - 470 = 374px from bottom).
      // Toast bottom must be at least above the focused input (374 + 8 = 382px) and above keyboard.
      expect(bottomPx).toBeGreaterThanOrEqual(382);
    } finally {
      input.remove();
      Object.defineProperty(window, "visualViewport", {
        configurable: true,
        writable: true,
        value: undefined,
      });
    }
  });
});
