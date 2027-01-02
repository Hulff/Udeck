import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AlbumPlanResponse, DownloadJob } from "@udeck/contracts";
import { App } from "../src/App";
import { ImportSelectionSheet } from "../src/components/mobile/ImportSelectionSheet";
import { FolderRecoveryCancelledError, MusicFolderRequiredError } from "../src/lib/musicFolderError";
import { mockEngine, type MusicFolderStatus, type PrototypeEngine } from "../src/mockEngine";

afterEach(() => {
  cleanup();
});

function validStatus(path: string, isSaf: boolean): MusicFolderStatus {
  return {
    configured: true,
    valid: true,
    path,
    suggestedPath: isSaf ? null : path,
    isSaf,
    reason: null,
    message: null,
  };
}

describe("Phase 4: Mandatory initial music folder setup and download recovery", () => {
  it("blocks clean Android install until SAF folder is picked, explains cancellation, scans, then unlocks app", async () => {
    const refreshLibrary = vi.fn(async () => []);
    const pickMusicFolder = vi
      .fn<() => Promise<string | null>>()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce("content://com.android.externalstorage.documents/tree/primary%3AMusic");

    const engine: PrototypeEngine = {
      ...mockEngine,
      getMusicFolderStatus: vi.fn(async () => ({
        configured: false,
        valid: false,
        path: null,
        suggestedPath: null,
        isSaf: true,
        reason: "not_configured",
        message: "Escolha uma pasta no dispositivo onde suas músicas serão salvas.",
      })),
      pickMusicFolder,
      refreshLibrary,
    };

    render(<App initialEngineMode="demo" engineOverride={engine} />);

    const onboarding = await screen.findByTestId("music-folder-onboarding-screen");
    expect(onboarding).toBeTruthy();
    expect(screen.getByText("Escolha sua pasta de músicas")).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Navegação principal" })).toBeNull();

    // User cancels system picker -> remains on onboarding screen with explanation
    fireEvent.click(screen.getByTestId("music-folder-pick-btn"));
    await screen.findByTestId("music-folder-cancelled-notice");
    expect(screen.getByTestId("music-folder-onboarding-screen")).toBeTruthy();
    expect(refreshLibrary).not.toHaveBeenCalled();

    // User selects valid SAF folder -> write check passed by backend, scans library, unlocks app
    fireEvent.click(screen.getByTestId("music-folder-pick-btn"));
    await waitFor(() => {
      expect(refreshLibrary).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.queryByTestId("music-folder-onboarding-screen")).toBeNull();
    });
  });

  it("suggests default folder on clean desktop install and unlocks after confirming default", async () => {
    const refreshLibrary = vi.fn(async () => []);
    const confirmMusicFolder = vi.fn(async () =>
      validStatus("/home/hugo/Music/Udeck", false),
    );

    const engine: PrototypeEngine = {
      ...mockEngine,
      getMusicFolderStatus: vi.fn(async () => ({
        configured: false,
        valid: false,
        path: null,
        suggestedPath: "/home/hugo/Music/Udeck",
        isSaf: false,
        reason: "not_configured",
        message: "Confirme a pasta padrão ou escolha onde suas músicas serão salvas.",
      })),
      confirmMusicFolder,
      pickMusicFolder: vi.fn(async () => null),
      refreshLibrary,
    };

    render(<App initialEngineMode="demo" engineOverride={engine} />);

    await screen.findByTestId("music-folder-onboarding-screen");
    expect(screen.getByTestId("music-folder-suggested-path").textContent).toBe(
      "/home/hugo/Music/Udeck",
    );

    fireEvent.click(screen.getByTestId("music-folder-confirm-default-btn"));
    await waitFor(() => {
      expect(confirmMusicFolder).toHaveBeenCalledWith(null);
      expect(refreshLibrary).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId("music-folder-onboarding-screen")).toBeNull();
    });
  });

  it("does not show onboarding screen when a valid folder is already configured", async () => {
    const getMusicFolderStatus = vi.fn(async () =>
      validStatus("/home/hugo/Music/Udeck", false),
    );
    const engine: PrototypeEngine = {
      ...mockEngine,
      getMusicFolderStatus,
    };

    render(<App initialEngineMode="demo" engineOverride={engine} />);

    await waitFor(() => {
      expect(getMusicFolderStatus).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByTestId("music-folder-onboarding-screen")).toBeNull();
    expect(screen.queryByText("Escolha sua pasta de músicas")).toBeNull();
  });

  it("recovers revoked folder permission on single retry without raw error and resumes automatically", async () => {
    const failedJob: DownloadJob = {
      job_id: "job-perm-1",
      query: "Daft Punk - Something About Us",
      source_url: "abc123",
      format: "m4a",
      status: "failed",
      progress: 0,
      progress_pct: 0,
      output_path: "",
      error_message: "Erro anterior",
      created_at: 1760000001,
    };

    const retryJob = vi
      .fn<(jobId: string) => Promise<DownloadJob>>()
      .mockRejectedValueOnce(
        new MusicFolderRequiredError(
          "permission_revoked",
          "A permissão para gravar na pasta de músicas foi revogada. Selecione a pasta novamente para continuar.",
        ),
      )
      .mockResolvedValueOnce({
        ...failedJob,
        status: "queued",
        error_message: null,
      });
    const pickMusicFolder = vi.fn(async () => "content://tree/NewMusic");
    const refreshLibrary = vi.fn(async () => []);

    const engine: PrototypeEngine = {
      ...mockEngine,
      getMusicFolderStatus: vi.fn(async () => validStatus("content://tree/OldMusic", true)),
      listDownloads: vi.fn(async () => [failedJob]),
      pickMusicFolder,
      refreshLibrary,
      retryJob,
    };

    render(<App initialEngineMode="demo" engineOverride={engine} />);

    const dlNav = await screen.findByTestId("sidebar-downloads-item");
    fireEvent.click(dlNav);

    const retryBtn = await screen.findByRole("button", { name: "Tentar novamente" });
    fireEvent.click(retryBtn);

    const recovery = await screen.findByTestId("music-folder-recovery-screen");
    expect(recovery.textContent).toContain("permissão para gravar");
    expect(screen.queryByText(/MUSIC_FOLDER_REQUIRED/)).toBeNull();

    fireEvent.click(screen.getByTestId("music-folder-pick-btn"));
    await waitFor(() => {
      expect(pickMusicFolder).toHaveBeenCalledTimes(1);
      expect(refreshLibrary).toHaveBeenCalledTimes(1);
      expect(retryJob).toHaveBeenCalledTimes(2);
    });
    expect(screen.queryByTestId("music-folder-recovery-screen")).toBeNull();
  });

  it("recovers missing folder during album confirm and resumes confirmAlbum automatically", async () => {
    const planPayload: AlbumPlanResponse = {
      plan_id: "alb-plan-1",
      title: "Discovery",
      artist: "Daft Punk",
      year: 2001,
      release_group_id: "rg-1",
      release_id: "rel-1",
      total_tracks: 1,
      audio_format: "m4a",
      tracks: [
        {
          position: 1,
          title: "One More Time",
          artist: "Daft Punk",
          duration_ms: 320000,
          selected: true,
          status: "matched",
          chosen: { candidate_id: "yt-1", title: "One More Time", artist: "Daft Punk", duration_sec: 320 },
          candidates: [],
        },
      ],
    };

    const confirmAlbum = vi
      .fn()
      .mockRejectedValueOnce(
        new MusicFolderRequiredError(
          "folder_missing",
          "A pasta de músicas configurada não foi encontrada. Escolha outra pasta para continuar.",
        ),
      )
      .mockResolvedValueOnce({
        album_batch_id: "album-alb-plan-1",
        album_title: "Discovery",
        artist: "Daft Punk",
        total_tracks: 1,
        jobs: [
          {
            job_id: "alb-1",
            query: "Daft Punk - One More Time",
            source_url: "yt-1",
            format: "m4a",
            status: "queued",
            progress: 0,
            progress_pct: 0,
            output_path: "",
            error_message: null,
            created_at: 1760000010,
          },
        ],
      });

    const pickMusicFolder = vi.fn(async () => "/home/hugo/Music/NewFolder");
    const refreshLibrary = vi.fn(async () => []);

    const getAlbumTracks = vi.fn(async () => ({
      release_group_id: "rg-1",
      release_id: "rel-1",
      title: "Discovery",
      artist: "Daft Punk",
      year: 2001,
      primary_type: "Album",
      secondary_types: [],
      tracks: [
        {
          position: 1,
          track_number: 1,
          disc: 1,
          title: "One More Time",
          artist: "Daft Punk",
          duration_ms: 320000,
          is_bonus: false,
          is_extra: false,
        },
      ],
      editions: [],
    }));
    const planAlbum = vi.fn(async () => planPayload);
    const engine: PrototypeEngine = {
      ...mockEngine,
      getMusicFolderStatus: vi.fn(async () => validStatus("/home/hugo/Music/Udeck", false)),
      parseIntent: vi.fn(async () => ({
        intent: "download_album" as const,
        slots: {
          track: null,
          album: "Discovery",
          artist: "Daft Punk",
          count: null,
          kind: null,
          include: null,
          exclude: null,
          range: null,
          tracks: null,
        },
        needs_choice: [],
        inferred_slots: [],
        source: "rules" as const,
        clarification: null,
        clarification_type: null,
        clarification_options: [],
      })),
      searchAlbums: vi.fn(async () => ({
        query: { album: "Discovery", artist: "Daft Punk" },
        candidates: [
          {
            id: "rg-1",
            title: "Discovery",
            artist: "Daft Punk",
            year: 2001,
            primary_type: "Album",
            secondary_types: [],
            score: 100,
          },
        ],
        other_candidates: [],
        artists: ["Daft Punk"],
        can_auto_pick: true,
        cached: false,
      })),
      getAlbumTracks,
      planAlbum,
      confirmAlbum,
      pickMusicFolder,
      refreshLibrary,
    };

    render(<App initialEngineMode="demo" engineOverride={engine} />);

    // Open album plan via Chat composer
    const albumChip = await screen.findByRole("button", { name: "Álbum" });
    fireEvent.click(albumChip);
    const composer = screen.getByLabelText("Mensagem");
    fireEvent.change(composer, { target: { value: "Discovery" } });
    fireEvent.submit(composer.closest("form")!);

    await waitFor(() => {
      expect(planAlbum).toHaveBeenCalledTimes(1);
    });

    const confirmAlbumBtn = await screen.findByRole("button", { name: "Confirmar" });
    fireEvent.click(confirmAlbumBtn);

    await screen.findByTestId("music-folder-recovery-screen");
    expect(screen.queryByText(/MUSIC_FOLDER_REQUIRED/)).toBeNull();
    fireEvent.click(screen.getByTestId("music-folder-pick-btn"));
    await waitFor(() => {
      expect(confirmAlbum).toHaveBeenCalledTimes(2);
    });
    expect(screen.queryByTestId("music-folder-recovery-screen")).toBeNull();
  });

  it("recovers missing folder during Chat track download and resumes startDownload automatically", async () => {
    const startDownload = vi
      .fn()
      .mockRejectedValueOnce(
        new MusicFolderRequiredError(
          "permission_revoked",
          "A permissão para gravar na pasta de músicas foi revogada. Selecione a pasta novamente para continuar.",
        ),
      )
      .mockResolvedValueOnce({
        job_id: "chat-dl-1",
        query: "Adele - Hello",
        source_url: "yt-adele",
        format: "m4a",
        status: "queued",
        progress: 0,
        progress_pct: 0,
        output_path: "",
        error_message: null,
        created_at: 1760000020,
      });

    const pickMusicFolder = vi.fn(async () => "content://tree/MusicRestored");
    const refreshLibrary = vi.fn(async () => []);

    const engine: PrototypeEngine = {
      ...mockEngine,
      getMusicFolderStatus: vi.fn(async () => validStatus("content://tree/Old", true)),
      parseIntent: vi.fn(async () => ({
        intent: "search_track" as const,
        slots: {
          track: "Hello",
          album: null,
          artist: "Adele",
          count: null,
          kind: null,
          include: null,
          exclude: null,
          range: null,
          tracks: null,
        },
        needs_choice: [],
        inferred_slots: [],
        source: "rules" as const,
        clarification: null,
        clarification_type: null,
        clarification_options: [],
      })),
      search: vi.fn(async () => [
        {
          id: "yt-adele",
          candidate_id: "yt-adele",
          title: "Adele - Hello",
          channel: "Adele - Topic",
          duration_sec: 295,
          coverRef: null,
          url: "https://youtube.com/watch?v=yt-adele",
          similar_in_library: false,
          similar_track_title: null,
          is_topic: true,
        },
      ]),
      startDownload,
      pickMusicFolder,
      refreshLibrary,
    };

    render(<App initialEngineMode="demo" engineOverride={engine} />);

    const composer = await screen.findByLabelText("Mensagem");
    fireEvent.change(composer, { target: { value: "Adele Hello" } });
    fireEvent.submit(composer.closest("form")!);

    const downloadBtns = await screen.findAllByRole("button", { name: /^Baixar$/i });
    fireEvent.click(downloadBtns[0]);

    const confirmBtn = await screen.findByRole("button", { name: "Confirmar download" });
    fireEvent.click(confirmBtn);

    await screen.findByTestId("music-folder-recovery-screen");
    fireEvent.click(screen.getByTestId("music-folder-pick-btn"));
    await waitFor(() => {
      expect(startDownload).toHaveBeenCalledTimes(2);
    });
    expect(screen.queryByTestId("music-folder-recovery-screen")).toBeNull();
  });

  it("propagates MusicFolderRequiredError and suppresses raw errors in ImportSelectionSheet when cancelled", async () => {
    const fileContent = JSON.stringify({
      version: 1,
      name: "Minha Seleção",
      tracks: [
        {
          title: "Track One",
          artist: "Artist One",
          album: "Album One",
          durationSec: 200,
          videoId: "vid-1",
        },
      ],
    });
    const onSearchTrack = vi.fn(async () => []);
    const onStartDownload = vi
      .fn()
      .mockRejectedValueOnce(new FolderRecoveryCancelledError())
      .mockResolvedValueOnce({ job_id: "j-1" });

    render(
      <ImportSelectionSheet
        open
        onClose={() => {}}
        existingTracks={[]}
        onSearchTrack={onSearchTrack}
        onStartDownload={onStartDownload}
      />,
    );

    const fileInput = screen.getByLabelText("Selecionar arquivo .udeck") as HTMLInputElement;
    const file = {
      name: "selecao.udeck",
      text: async () => fileContent,
    } as unknown as File;
    fireEvent.change(fileInput, { target: { files: [file] } });

    const downloadBtn = await screen.findByRole("button", { name: /Baixar/i });
    fireEvent.click(downloadBtn);

    await waitFor(() => {
      expect(onStartDownload).toHaveBeenCalledTimes(1);
    });
    // Must NOT fall back to search when folder recovery error/cancellation occurs
    expect(onSearchTrack).not.toHaveBeenCalled();
    expect(screen.queryByText(/Erro ao iniciar downloads/)).toBeNull();
  });
});
