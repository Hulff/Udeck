import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Track } from "@udeck/contracts";
import { TrackTagEditorDrawer } from "../src/components/TrackTagEditorDrawer";
import { MobileSheet } from "../src/components/mobile/MobileSheet";

function makeTrack(id = "track-1"): Track {
  return {
    id,
    path: `Music/Artist/${id}.m4a`,
    title: "Test Track",
    artist: "Test Artist",
    album: "Test Album",
    album_artist: "Test Artist",
    albumArtist: "Test Artist",
    track_number: 1,
    trackNumber: 1,
    year: 2024,
    genre: "Rock",
    labels: [],
    tagsComplete: true,
    duration_sec: 210,
    bitrate_kbps: 256,
    codec: "AAC",
    file_size_bytes: 6_000_000,
    has_cover: false,
    fingerprint: "fp-1",
    is_live: false,
    created_at: "2026-12-04T12:00:00Z",
    updated_at: "2026-12-04T12:00:00Z",
  } as Track;
}

function mockMobileMatchMedia() {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query.includes("767px"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function createMockVisualViewport(initialHeight = 844, initialOffsetTop = 0) {
  const listeners = new Map<string, Set<() => void>>();
  const viewport = {
    height: initialHeight,
    width: 390,
    offsetTop: initialOffsetTop,
    offsetLeft: 0,
    pageTop: 0,
    pageLeft: 0,
    scale: 1,
    addEventListener: (type: string, cb: () => void) => {
      const set = listeners.get(type) ?? new Set();
      set.add(cb);
      listeners.set(type, set);
    },
    removeEventListener: (type: string, cb: () => void) => {
      listeners.get(type)?.delete(cb);
    },
    emit(type: "resize" | "scroll") {
      for (const cb of listeners.get(type) ?? []) {
        cb();
      }
    },
  };
  Object.defineProperty(window, "visualViewport", {
    configurable: true,
    writable: true,
    value: viewport,
  });
  return viewport;
}

describe("Mobile keyboard layout for TrackTagEditorDrawer and MobileSheet (Bug #13)", () => {
  const originalInnerHeight = window.innerHeight;
  const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;

  beforeEach(() => {
    mockMobileMatchMedia();
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      writable: true,
      value: 844,
    });
  });

  afterEach(() => {
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      writable: true,
      value: originalInnerHeight,
    });
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      writable: true,
      value: undefined,
    });
    HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
    vi.restoreAllMocks();
  });

  it("adapts TrackTagEditorDrawer maxHeight and bottom offset when visualViewport shrinks", () => {
    const vv = createMockVisualViewport(844, 0);
    render(
      <TrackTagEditorDrawer
        tracks={[makeTrack()]}
        suggestMetadata={vi.fn().mockResolvedValue([])}
        onClose={vi.fn()}
        onSaveSingle={vi.fn()}
        onRequestBulkConfirm={vi.fn()}
      />,
    );

    const drawerContent = document.querySelector('[data-slot="drawer-content"]') as HTMLElement;
    expect(drawerContent).not.toBeNull();
    expect(drawerContent.getAttribute("data-keyboard-open")).not.toBe("true");

    act(() => {
      vv.height = 480;
      vv.offsetTop = 20;
      vv.emit("resize");
    });

    expect(drawerContent.getAttribute("data-keyboard-open")).toBe("true");
    expect(drawerContent.style.maxHeight).toBe("480px");
    // keyboardInset = 844 - (480 + 20) = 344px
    expect(drawerContent.style.bottom).toBe("344px");

    act(() => {
      vv.height = 844;
      vv.offsetTop = 0;
      vv.emit("resize");
    });

    expect(drawerContent.getAttribute("data-keyboard-open")).not.toBe("true");
    expect(drawerContent.style.maxHeight).toBe("");
    expect(drawerContent.style.bottom).toBe("");
  });

  it("switches TrackTagEditorDrawer header and footer to compact mode when keyboard is open", () => {
    const vv = createMockVisualViewport(844, 0);
    render(
      <TrackTagEditorDrawer
        tracks={[makeTrack()]}
        suggestMetadata={vi.fn().mockResolvedValue([])}
        onClose={vi.fn()}
        onSaveSingle={vi.fn()}
        onRequestBulkConfirm={vi.fn()}
      />,
    );

    const header = document.querySelector('[data-slot="drawer-header"]') as HTMLElement;
    const footer = document.querySelector('[data-slot="drawer-footer"]') as HTMLElement;
    expect(header).not.toBeNull();
    expect(footer).not.toBeNull();
    expect(header.getAttribute("data-compact")).not.toBe("true");
    expect(footer.getAttribute("data-compact")).not.toBe("true");
    expect(screen.getByText("Music/Artist/track-1.m4a")).toBeVisible();

    act(() => {
      vv.height = 460;
      vv.offsetTop = 0;
      vv.emit("resize");
    });

    expect(header.getAttribute("data-compact")).toBe("true");
    expect(footer.getAttribute("data-compact")).toBe("true");
    expect(screen.queryByText("Music/Artist/track-1.m4a")).toBeNull();

    act(() => {
      vv.height = 844;
      vv.emit("resize");
    });

    expect(header.getAttribute("data-compact")).not.toBe("true");
    expect(footer.getAttribute("data-compact")).not.toBe("true");
    expect(screen.getByText("Music/Artist/track-1.m4a")).toBeVisible();
  });

  it("scrolls any focused input field into center view (including Tab/Next navigation)", () => {
    const vv = createMockVisualViewport(480, 0);
    const scrollIntoViewMock = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollIntoViewMock;

    render(
      <TrackTagEditorDrawer
        tracks={[makeTrack()]}
        suggestMetadata={vi.fn().mockResolvedValue([])}
        onClose={vi.fn()}
        onSaveSingle={vi.fn()}
        onRequestBulkConfirm={vi.fn()}
      />,
    );

    const titleInput = screen.getByLabelText("Título") as HTMLInputElement;
    const albumInput = screen.getByLabelText("Álbum") as HTMLInputElement;

    act(() => {
      titleInput.focus();
      fireEvent.focusIn(titleInput);
    });

    expect(scrollIntoViewMock).toHaveBeenCalledWith({ block: "center" });

    scrollIntoViewMock.mockClear();
    act(() => {
      albumInput.focus();
      fireEvent.focusIn(albumInput);
    });

    expect(scrollIntoViewMock).toHaveBeenCalledWith({ block: "center" });
    expect(scrollIntoViewMock.mock.instances[0]).toBe(albumInput);
    expect(vv.height).toBe(480);
  });

  it("adapts MobileSheet height, compact header, and focused input scroll when keyboard opens", () => {
    const vv = createMockVisualViewport(844, 0);
    const scrollIntoViewMock = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollIntoViewMock;

    render(
      <MobileSheet open={true} onClose={vi.fn()} title="Editar" subtitle="Subtítulo">
        <input aria-label="Campo teste" />
      </MobileSheet>,
    );

    const sheet = screen.getByTestId("mobile-sheet");
    const backdrop = sheet.parentElement as HTMLElement;
    expect(sheet.style.height).toBe("78vh");
    expect(sheet.style.maxHeight).toBe("90vh");

    act(() => {
      vv.height = 460;
      vv.offsetTop = 10;
      vv.emit("resize");
    });

    expect(sheet.getAttribute("data-keyboard-open")).toBe("true");
    expect(sheet.style.maxHeight).toBe("460px");
    // keyboardInset = 844 - (460 + 10) = 374px
    expect(backdrop.style.paddingBottom).toBe("374px");
    const header = sheet.querySelector("header") as HTMLElement;
    expect(header.getAttribute("data-compact")).toBe("true");
    expect(screen.queryByText("Subtítulo")).toBeNull();

    const input = screen.getByLabelText("Campo teste");
    act(() => {
      input.focus();
      fireEvent.focusIn(input);
    });

    expect(scrollIntoViewMock).toHaveBeenCalledWith({ block: "center" });
  });
});
