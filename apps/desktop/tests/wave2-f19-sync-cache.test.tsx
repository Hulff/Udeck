import { describe, expect, it, vi } from "vitest";
import { bumpCoverVersion, getCoverVersionForUrl } from "../src/lib/media";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MobileAlbumsView } from "../src/components/mobile/MobileAlbumsView";
import type { Track } from "@udeck/contracts";

describe("F-19: cover cache-bust global bump and MobileAlbumsView sync", () => {
  it("keeps global bumpCoverVersion() effective even after per-track bumps", () => {
    const v1 = bumpCoverVersion(["track-a"]);
    expect(getCoverVersionForUrl("udeck://cover/track/track-a")).toBe(v1);
    expect(getCoverVersionForUrl("udeck://cover/track/track-b")).toBe(0);

    const v2 = bumpCoverVersion();
    expect(v2).toBeGreaterThan(v1);
    expect(getCoverVersionForUrl("udeck://cover/track/track-a")).toBe(v2);
    expect(getCoverVersionForUrl("udeck://cover/track/track-b")).toBe(v2);

    const v3 = bumpCoverVersion(["track-b"]);
    expect(getCoverVersionForUrl("udeck://cover/track/track-a")).toBe(v2);
    expect(getCoverVersionForUrl("udeck://cover/track/track-b")).toBe(v3);
  });

  it("propagates updated tracks and invalidates cover cache when saving album edit in MobileAlbumsView", async () => {
    const sampleTrack: Track = {
      id: "trk-edit-1",
      title: "Do I Wanna Know?",
      artist: "Arctic Monkeys",
      album: "AM",
      album_artist: "Arctic Monkeys",
      year: 2013,
      duration_sec: 272,
      codec: "opus",
      bitrate_kbps: 160,
      file_size_bytes: 5000000,
      has_cover: true,
      coverRef: "udeck://cover/track/trk-edit-1",
      path: "/music/am/01.opus",
      is_live: false,
      status: "present",
      created_at: 1760000000,
      labels: [],
    };
    const updatedTrack: Track = {
      ...sampleTrack,
      album: "AM (Remastered)",
    };

    const invokeMock = vi.fn(async () => updatedTrack);
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
      invoke: invokeMock,
    };

    const beforeVer = getCoverVersionForUrl("udeck://cover/track/trk-edit-1");
    const onTracksUpdated = vi.fn();
    const onRefreshLibrary = vi.fn();

    render(
      <MobileAlbumsView
        tracks={[sampleTrack]}
        onOpenActions={() => {}}
        onTracksUpdated={onTracksUpdated}
        onRefreshLibrary={onRefreshLibrary}
      />,
    );

    fireEvent.click(screen.getByTestId("mobile-album-card"));
    fireEvent.click(await screen.findByRole("button", { name: /Editar/i }));
    const albumInput = await screen.findByLabelText("Álbum");
    fireEvent.change(albumInput, { target: { value: "AM (Remastered)" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));

    await waitFor(() => {
      expect(onRefreshLibrary).toHaveBeenCalled();
      expect(onTracksUpdated).toHaveBeenCalledWith([updatedTrack]);
    });

    const afterVer = getCoverVersionForUrl("udeck://cover/track/trk-edit-1");
    expect(afterVer).toBeGreaterThan(beforeVer);

    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });
});
