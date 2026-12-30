import fs from "node:fs";
import path from "node:path";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Track } from "@udeck/contracts";
import { App } from "../src/App";
import { TrackCoverSheet } from "../src/features/covers/TrackCoverSheet";
import { resolveSafeCoverUrl } from "../src/lib/media";
import * as tauriBridge from "../src/lib/tauriBridge";

function makeTrack(overrides: Partial<Track> = {}): Track {
  return {
    id: "t-1",
    path: "/music/diwk.m4a",
    title: "Do I Wanna Know?",
    artist: "Arctic Monkeys",
    album: "AM",
    album_artist: "Arctic Monkeys",
    track_number: 1,
    disc_number: 1,
    year: 2013,
    genre: "Indie Rock",
    labels: ["favorita"],
    duration_sec: 272,
    bitrate_kbps: 256,
    codec: "m4a",
    file_size_bytes: 5000000,
    has_cover: true,
    coverRef: "udeck://cover/track/t-1",
    is_live: false,
    status: "present",
    created_at: 0,
    ...overrides,
  };
}

describe("Mobile Bug #5: Alterar capa flow", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it("normalizes local/asset cover URLs via convertFileSrc and allows required cover domains in CSP img-src", () => {
    (window as unknown as { __TAURI_INTERNALS__?: { convertFileSrc?: (p: string) => string } }).__TAURI_INTERNALS__ = {
      convertFileSrc: (filePath: string) => `http://asset.localhost/${encodeURIComponent(filePath)}`,
    };

    expect(resolveSafeCoverUrl("asset://localhost/storage/emulated/0/cover.jpg")).toBe(
      "asset://localhost/storage/emulated/0/cover.jpg",
    );
    expect(resolveSafeCoverUrl("http://asset.localhost/cover.jpg")).toBe(
      "http://asset.localhost/cover.jpg",
    );
    expect(resolveSafeCoverUrl("https://asset.localhost/cover.jpg")).toBe(
      "https://asset.localhost/cover.jpg",
    );
    expect(resolveSafeCoverUrl("/storage/emulated/0/Music/cover.jpg")).toBe(
      "http://asset.localhost/%2Fstorage%2Femulated%2F0%2FMusic%2Fcover.jpg",
    );

    const tauriConfPath = path.resolve(import.meta.dirname, "../src-tauri/tauri.conf.json");
    const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, "utf8")) as {
      app?: { security?: { csp?: string } };
    };
    const csp = tauriConf.app?.security?.csp ?? "";
    const imgSrcMatch = csp.match(/img-src\s+([^;]+)/i);
    const imgSrc = imgSrcMatch?.[1] ?? "";

    expect(imgSrc).toContain("asset:");
    expect(imgSrc).toContain("http://asset.localhost");
    expect(imgSrc).toContain("https://asset.localhost");
    expect(imgSrc).toContain("https://*.mzstatic.com");
    expect(imgSrc).toContain("https://*.dzcdn.net");
  });

  it("confirmation step shows full before & after including cover and track metadata (title, artist, album)", async () => {
    render(
      <TrackCoverSheet
        track={makeTrack()}
        suggestedCoverUrl="https://coverartarchive.org/release-group/rg-am/front-250"
        suggestedCoverLabel="AM (Deluxe)"
        onClose={vi.fn()}
      />,
    );

    const preview = await screen.findByTestId("cover-sheet-preview");
    expect(preview).toHaveTextContent("Antes");
    expect(preview).toHaveTextContent("Depois");
    expect(preview).toHaveTextContent("Do I Wanna Know?");
    expect(preview).toHaveTextContent("Arctic Monkeys");
    expect(preview).toHaveTextContent("AM");
  });

  it("disables Salvar capa until preview image loads cleanly and keeps it disabled on error", async () => {
    render(
      <TrackCoverSheet
        track={makeTrack()}
        suggestedCoverUrl="https://coverartarchive.org/release-group/rg-am/front-250"
        suggestedCoverLabel="AM"
        onClose={vi.fn()}
      />,
    );

    const saveBtn = await screen.findByTestId("cover-sheet-save-btn");
    const previewImg = screen.getByTestId("cover-sheet-preview-img");

    // Disabled before image has loaded cleanly
    expect(saveBtn).toBeDisabled();

    // Error keeps it disabled and shows an alert
    fireEvent.error(previewImg);
    expect(saveBtn).toBeDisabled();
    expect(screen.getByRole("alert")).toBeInTheDocument();

    // Clean load enables it
    fireEvent.load(previewImg);
    expect(saveBtn).toBeEnabled();
  });

  it("clicking Voltar from preview after search returns to search step, and Voltar from search returns to main cover menu", async () => {
    vi.spyOn(tauriBridge, "tauriInvoke").mockImplementation(async (cmd) => {
      if (cmd === "search_cover_candidates") {
        return [
          {
            id: "cand-1",
            source: "itunes",
            preview_url: "https://is1-ssl.mzstatic.com/image/thumb/100x100.jpg",
            full_url: "https://is1-ssl.mzstatic.com/image/thumb/1000x1000.jpg",
            width: 1000,
            height: 1000,
            album_title: "AM",
            artist_name: "Arctic Monkeys",
            score: 100,
          },
        ];
      }
      return {};
    });

    render(<TrackCoverSheet track={makeTrack()} onClose={vi.fn()} />);

    fireEvent.click(screen.getByTestId("cover-sheet-search-online-btn"));
    const candidateCard = await screen.findByTestId("cover-candidate-card");
    fireEvent.click(candidateCard);
    fireEvent.click(screen.getByRole("button", { name: /Usar capa/i }));

    expect(await screen.findByTestId("cover-sheet-preview")).toBeInTheDocument();

    // Voltar from preview goes back to search step, not main
    fireEvent.click(screen.getByRole("button", { name: /Voltar/i }));
    expect(await screen.findByText("Buscar capa")).toBeInTheDocument();

    // Voltar from search returns to main cover edit menu
    fireEvent.click(screen.getByRole("button", { name: /Voltar/i }));
    expect(await screen.findByTestId("cover-sheet-search-online-btn")).toBeInTheDocument();
  });

  it("popstate back while an overlay sheet is open closes the sheet instead of navigating to initial Chat screen", async () => {
    window.history.replaceState({ page: "library" }, "", "/library");
    render(<App />);

    // Navigate to library
    const libraryBtns = await screen.findAllByRole("button", { name: /Biblioteca/i });
    fireEvent.click(libraryBtns[0]);

    await waitFor(() => {
      expect(screen.queryByPlaceholderText(/Peça uma música/i)).toBeNull();
    });

    // Simulate an open sheet/overlay (e.g. TrackCoverSheet) and hardware back (popstate)
    const onForceClose = vi.fn();
    window.addEventListener("udeck:close-sheets", onForceClose);
    const { acquireOverlay, releaseOverlay } = await import("../src/lib/overlayState");
    acquireOverlay();

    try {
      await act(async () => {
        window.dispatchEvent(new PopStateEvent("popstate"));
      });
      expect(onForceClose).toHaveBeenCalledTimes(1);
      // Should NOT have navigated back to initial Chat screen
      expect(screen.queryByPlaceholderText(/Peça uma música/i)).toBeNull();
    } finally {
      releaseOverlay();
      window.removeEventListener("udeck:close-sheets", onForceClose);
    }
  });
});
