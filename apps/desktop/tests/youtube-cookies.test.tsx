import { describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { DownloadJob, YtdlpCookiesStatus } from "@udeck/contracts";
import { App } from "../src/App";
import { mockEngine } from "../src/mockEngine";
import { DownloadQueuePanel } from "../src/components/DownloadQueuePanel";
import { YouTubeCookiesSection } from "../src/components/YouTubeCookiesSection";
import {
  isYoutubeAuthError,
  retryAllAuthFailedJobs,
  YOUTUBE_AUTH_FRIENDLY_MESSAGE,
} from "../src/lib/youtubeErrors";

const REPORTED_ANDROID_ERROR =
  "Download error: IllegalStateException: ERROR: [youtube] E3REgu9_efE: Please sign in (YoutubeDLException: WARNING: [youtube] YouTube said: ERROR - Precondition check failed. WARNING: [youtube] HTTP Error 400: Bad Request. Retrying (1/3)... WARNING: [youtube] YouTube said: ERROR - Precondition check failed. WARNING: [youtube] HTTP Error 400: Bad Request. Retrying (2/3)... WARNING: [youtube] YouTube said: ERROR - Precondition check failed. WARNING: [youtube] HTTP Error 400: Bad Request. Retrying (3/3)... WARNING: [youtube] YouTube said: ERROR - Precondition check failed. WARNING: [youtube] Unable to download API page: HTTP Error 400: Bad Request (caused by <HTTPError 400: Bad Request>) ERROR: [youtube] E3REgu9_efE: Please sign in )";

const VALID_NETSCAPE_COOKIES = [
  "# Netscape HTTP Cookie File",
  ".youtube.com\tTRUE\t/\tTRUE\t1799999999\tPREF\tf6=400",
  "#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t1799999999\tLOGIN_INFO\tabc123",
].join("\n");

describe("YouTube auth error detection and cookies setup UI", () => {
  it("detects the reported Android Precondition/Please sign in error as a YouTube auth error", () => {
    expect(isYoutubeAuthError(REPORTED_ANDROID_ERROR)).toBe(true);
    expect(isYoutubeAuthError("Sign in to confirm you’re not a bot")).toBe(true);
    expect(isYoutubeAuthError("Network timeout while fetching metadata")).toBe(false);
    expect(isYoutubeAuthError(null)).toBe(false);
  });

  it("shows friendly auth guidance and a Configurar cookies CTA in DownloadQueuePanel", () => {
    const onOpenCookiesSettings = vi.fn();
    const job: DownloadJob = {
      job_id: "job-yt-auth-1",
      query: "Artist - Song",
      format: "m4a",
      status: "failed",
      progress: 0,
      progress_pct: 0,
      error_message: REPORTED_ANDROID_ERROR,
      log_tail: [REPORTED_ANDROID_ERROR],
    };

    render(
      <DownloadQueuePanel
        jobs={[job]}
        busy={false}
        hasOpenPlan={false}
        jobActionId={null}
        variant="rail"
        onClearLogs={vi.fn()}
        onCancelJob={vi.fn()}
        onRequestCancelBatch={vi.fn()}
        onCopyText={vi.fn()}
        onOpenCookiesSettings={onOpenCookiesSettings}
      />,
    );

    expect(screen.getByText(YOUTUBE_AUTH_FRIENDLY_MESSAGE)).toBeTruthy();
    const cta = screen.getByRole("button", { name: "Configurar cookies" });
    fireEvent.click(cta);
    expect(onOpenCookiesSettings).toHaveBeenCalledTimes(1);
  });

  it("renders status, step-by-step guide, paste-save validation, file picker, and clear action in YouTubeCookiesSection", async () => {
    const onPickFile = vi.fn().mockResolvedValue(undefined);
    const onClear = vi.fn().mockResolvedValue(undefined);
    const onSaveContent = vi
      .fn()
      .mockRejectedValueOnce(new Error("Formato inválido"))
      .mockResolvedValueOnce(undefined);
    const onToggleGuide = vi.fn();

    const unconfigured: YtdlpCookiesStatus = {
      configured: false,
      entryCount: 0,
      updatedAtMs: null,
    };

    const { rerender } = render(
      <YouTubeCookiesSection
        status={unconfigured}
        busy={false}
        guideOpen={true}
        onToggleGuide={onToggleGuide}
        onPickFile={onPickFile}
        onSaveContent={onSaveContent}
        onClear={onClear}
      />,
    );

    expect(screen.getByTestId("youtube-cookies-status-badge").textContent).toBe("Não configurado");
    expect(screen.getByTestId("youtube-cookies-guide").textContent).toContain("Get cookies.txt LOCALLY");

    fireEvent.click(screen.getByRole("button", { name: /Importar cookies\.txt/i }));
    expect(onPickFile).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Colar conteúdo" }));
    const textarea = screen.getByTestId("youtube-cookies-textarea");

    fireEvent.change(textarea, { target: { value: "not-valid-cookies" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar cookies" }));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("Formato inválido");
    });

    fireEvent.change(textarea, { target: { value: VALID_NETSCAPE_COOKIES } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar cookies" }));
    await waitFor(() => {
      expect(onSaveContent).toHaveBeenCalledWith(VALID_NETSCAPE_COOKIES);
    });

    rerender(
      <YouTubeCookiesSection
        status={{ configured: true, entryCount: 2, updatedAtMs: 1_760_000_000_000 }}
        busy={false}
        guideOpen={false}
        onToggleGuide={onToggleGuide}
        onPickFile={onPickFile}
        onSaveContent={onSaveContent}
        onClear={onClear}
      />,
    );

    expect(screen.getByTestId("youtube-cookies-status-badge").textContent).toBe(
      "Configurado (2 entradas)",
    );
    fireEvent.click(screen.getByRole("button", { name: /Remover cookies/i }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it("renders Conectar YouTube e retentar CTA on auth errors in DownloadQueuePanel", () => {
    const onConnectYoutubeAndRetry = vi.fn();
    const onOpenCookiesSettings = vi.fn();
    const job: DownloadJob = {
      job_id: "job-yt-auth-2",
      query: "Artist - Song",
      format: "m4a",
      status: "failed",
      progress: 0,
      progress_pct: 0,
      error_message: REPORTED_ANDROID_ERROR,
      log_tail: [REPORTED_ANDROID_ERROR],
    };

    render(
      <DownloadQueuePanel
        jobs={[job]}
        busy={false}
        hasOpenPlan={false}
        jobActionId={null}
        variant="rail"
        onClearLogs={vi.fn()}
        onCancelJob={vi.fn()}
        onRequestCancelBatch={vi.fn()}
        onCopyText={vi.fn()}
        onOpenCookiesSettings={onOpenCookiesSettings}
        onConnectYoutubeAndRetry={onConnectYoutubeAndRetry}
      />,
    );

    const connectBtn = screen.getByRole("button", { name: "Conectar YouTube e retentar" });
    fireEvent.click(connectBtn);
    expect(onConnectYoutubeAndRetry).toHaveBeenCalledWith(job);
    expect(screen.getByRole("button", { name: "Configurar cookies" })).toBeTruthy();
  });

  it("renders auto-connect controls in YouTubeCookiesSection for both mobile and desktop", async () => {
    const onConnectAuto = vi.fn().mockResolvedValue(undefined);

    const { rerender } = render(
      <YouTubeCookiesSection
        status={{ configured: false, entryCount: 0, updatedAtMs: null }}
        busy={false}
        guideOpen={false}
        isMobile={true}
        onToggleGuide={vi.fn()}
        onPickFile={vi.fn().mockResolvedValue(undefined)}
        onSaveContent={vi.fn().mockResolvedValue(undefined)}
        onClear={vi.fn().mockResolvedValue(undefined)}
        onConnectAuto={onConnectAuto}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Conectar YouTube automaticamente/i }));
    expect(onConnectAuto).toHaveBeenCalledWith(undefined);

    rerender(
      <YouTubeCookiesSection
        status={{ configured: false, entryCount: 0, updatedAtMs: null }}
        busy={false}
        guideOpen={false}
        isMobile={false}
        onToggleGuide={vi.fn()}
        onPickFile={vi.fn().mockResolvedValue(undefined)}
        onSaveContent={vi.fn().mockResolvedValue(undefined)}
        onClear={vi.fn().mockResolvedValue(undefined)}
        onConnectAuto={onConnectAuto}
      />,
    );

    fireEvent.change(screen.getByLabelText("Navegador para extrair cookies"), {
      target: { value: "chrome" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Extrair do navegador/i }));
    expect(onConnectAuto).toHaveBeenCalledWith("chrome");
  });

  it("retryAllAuthFailedJobs retries all auth-failed jobs when login succeeds and retries none when cancelled", async () => {
    const retryJob = vi.fn().mockResolvedValue(undefined);
    const jobs: DownloadJob[] = [
      {
        job_id: "auth-1",
        query: "Track 1",
        format: "m4a",
        status: "failed",
        progress: 0,
        progress_pct: 0,
        error_message: REPORTED_ANDROID_ERROR,
      },
      {
        job_id: "net-2",
        query: "Track 2",
        format: "m4a",
        status: "failed",
        progress: 0,
        progress_pct: 0,
        error_message: "Network timeout",
      },
      {
        job_id: "auth-3",
        query: "Track 3",
        format: "m4a",
        status: "error",
        progress: 0,
        progress_pct: 0,
        error_message: "Sign in to confirm you're not a bot",
      },
    ];

    const cancelledCount = await retryAllAuthFailedJobs(
      jobs,
      { configured: false, entryCount: 0, updatedAtMs: null, cancelled: true },
      retryJob,
    );
    expect(cancelledCount).toBe(0);
    expect(retryJob).not.toHaveBeenCalled();

    const retriedCount = await retryAllAuthFailedJobs(
      jobs,
      { configured: true, entryCount: 4, updatedAtMs: Date.now(), cancelled: false },
      retryJob,
    );
    expect(retriedCount).toBe(2);
    expect(retryJob).toHaveBeenCalledTimes(2);
    expect(retryJob).toHaveBeenNthCalledWith(1, "auth-1");
    expect(retryJob).toHaveBeenNthCalledWith(2, "auth-3");
  });

  it("bug-2: auto-connecting YouTube cookies in Settings retries auth-failed downloads", async () => {
    const failedAuthJob: DownloadJob = {
      job_id: "job-auth-fail-1",
      query: "Artist - Song",
      format: "m4a",
      status: "failed",
      progress: 0,
      progress_pct: 0,
      error_message: REPORTED_ANDROID_ERROR,
    };

    const retryJobSpy = vi.fn().mockResolvedValue({
      ...failedAuthJob,
      status: "completed",
      progress: 100,
      progress_pct: 100,
      error_message: undefined,
    });
    const connectSpy = vi.fn().mockResolvedValue({
      configured: true,
      entryCount: 5,
      updatedAtMs: Date.now(),
      cancelled: false,
    });

    const engine = {
      ...mockEngine,
      subscribeDownloads: vi.fn((cb: (job: DownloadJob) => void) => {
        cb(failedAuthJob);
        return () => {};
      }),
      retryJob: retryJobSpy,
      connectYoutubeCookies: connectSpy,
      getYtdlpCookiesStatus: vi.fn().mockResolvedValue({
        configured: false,
        entryCount: 0,
        updatedAtMs: null,
      }),
    };

    render(<App initialEngineMode="demo" engineOverride={engine} />);

    fireEvent.click(screen.getByRole("button", { name: "Configurações" }));
    const extractBtn = await screen.findByRole("button", { name: /Extrair do navegador/i });
    fireEvent.click(extractBtn);

    await waitFor(() => {
      expect(connectSpy).toHaveBeenCalledTimes(1);
      expect(retryJobSpy).toHaveBeenCalledWith("job-auth-fail-1");
    });
  });

  it("warns when saved cookies lack YouTube auth tokens and updates job status to queued immediately on reconnect", async () => {
    render(
      <YouTubeCookiesSection
        status={{ configured: true, entryCount: 36, updatedAtMs: 1_760_000_000_000, hasAuthCookies: false }}
        busy={false}
        guideOpen={false}
        onToggleGuide={vi.fn()}
        onPickFile={vi.fn().mockResolvedValue(undefined)}
        onSaveContent={vi.fn().mockResolvedValue(undefined)}
        onClear={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    expect(screen.getByTestId("youtube-cookies-status-badge").textContent).toBe("Incompleto (36 entradas)");
    expect(screen.getByTestId("youtube-cookies-incomplete-warning")).toBeInTheDocument();

    cleanup();

    const failedAuthJob: DownloadJob = {
      job_id: "job-auth-immediate-1",
      query: "Artist - Song",
      format: "m4a",
      status: "failed",
      progress: 0,
      progress_pct: 0,
      error_message: REPORTED_ANDROID_ERROR,
    };

    let resolveRetry!: (job: DownloadJob) => void;
    const retryPromise = new Promise<DownloadJob>((resolve) => {
      resolveRetry = resolve;
    });
    const retryJobSpy = vi.fn().mockReturnValue(retryPromise);
    const connectSpy = vi.fn().mockResolvedValue({
      configured: true,
      entryCount: 10,
      updatedAtMs: Date.now(),
      cancelled: false,
      hasAuthCookies: true,
    });

    const engine = {
      ...mockEngine,
      subscribeDownloads: vi.fn((cb: (job: DownloadJob) => void) => {
        cb(failedAuthJob);
        return () => {};
      }),
      retryJob: retryJobSpy,
      connectYoutubeCookies: connectSpy,
      getYtdlpCookiesStatus: vi.fn().mockResolvedValue({
        configured: true,
        entryCount: 36,
        updatedAtMs: Date.now(),
        hasAuthCookies: false,
      }),
    };

    render(<App initialEngineMode="demo" engineOverride={engine} />);
    fireEvent.click(screen.getByRole("button", { name: "Configurações" }));
    fireEvent.click(await screen.findByRole("button", { name: /Extrair do navegador/i }));

    await waitFor(() => {
      expect(retryJobSpy).toHaveBeenCalledWith("job-auth-immediate-1");
    });

    fireEvent.click(screen.getByRole("button", { name: /Downloads/i }));
    const jobCard = await screen.findByTestId("download-job-job-auth-immediate-1");
    expect(jobCard).toHaveTextContent("Na fila");
    expect(jobCard).not.toHaveTextContent("Falhou");

    resolveRetry({
      ...failedAuthJob,
      status: "done",
      progress: 100,
      progress_pct: 100,
      error_message: undefined,
    });

    await waitFor(() => {
      expect(screen.getByTestId("completed-downloads-section")).toHaveTextContent("Concluído");
    });
  });

  it("renders session check states (Funcionando / Recusado / Não foi possível testar) and preserves paste error when already configured", async () => {
    const onSaveContent = vi.fn().mockRejectedValue(new Error("Sem login do YouTube: faltam LOGIN_INFO e SAPISID."));
    const onTestSession = vi.fn().mockResolvedValue(undefined);

    const { rerender } = render(
      <YouTubeCookiesSection
        status={{
          configured: true,
          entryCount: 4,
          updatedAtMs: 1_760_000_000_000,
          hasAuthCookies: true,
          sessionCheckStatus: "working",
        }}
        busy={false}
        guideOpen={false}
        onToggleGuide={vi.fn()}
        onPickFile={vi.fn().mockResolvedValue(undefined)}
        onSaveContent={onSaveContent}
        onClear={vi.fn().mockResolvedValue(undefined)}
        onTestSession={onTestSession}
      />,
    );

    expect(screen.getByTestId("youtube-cookies-session-status")).toHaveTextContent("Funcionando");
    fireEvent.click(screen.getByRole("button", { name: "Testar sessão" }));
    expect(onTestSession).toHaveBeenCalledTimes(1);

    // Pasting invalid cookies while configured=true must keep showing the exact error
    fireEvent.click(screen.getByRole("button", { name: "Colar conteúdo" }));
    fireEvent.change(screen.getByTestId("youtube-cookies-textarea"), { target: { value: "invalid" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar cookies" }));
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("Sem login do YouTube");
    });

    rerender(
      <YouTubeCookiesSection
        status={{
          configured: true,
          entryCount: 4,
          updatedAtMs: 1_760_000_000_000,
          hasAuthCookies: true,
          sessionCheckStatus: "rejected",
          sessionCheckMessage: "Please sign in",
        }}
        busy={false}
        guideOpen={false}
        onToggleGuide={vi.fn()}
        onPickFile={vi.fn().mockResolvedValue(undefined)}
        onSaveContent={onSaveContent}
        onClear={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    expect(screen.getByTestId("youtube-cookies-session-status")).toHaveTextContent("Cookies recusados pelo YouTube");
    expect(screen.getByText("Please sign in")).toBeInTheDocument();

    rerender(
      <YouTubeCookiesSection
        status={{
          configured: true,
          entryCount: 4,
          updatedAtMs: 1_760_000_000_000,
          hasAuthCookies: true,
          sessionCheckStatus: "ytdlp_error",
          sessionCheckMessage: "n challenge solving failed",
        }}
        busy={false}
        guideOpen={false}
        onToggleGuide={vi.fn()}
        onPickFile={vi.fn().mockResolvedValue(undefined)}
        onSaveContent={onSaveContent}
        onClear={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    expect(screen.getByTestId("youtube-cookies-session-status")).toHaveTextContent("Falha do yt-dlp");
    expect(screen.getByText("n challenge solving failed")).toBeInTheDocument();

    rerender(
      <YouTubeCookiesSection
        status={{
          configured: true,
          entryCount: 4,
          updatedAtMs: 1_760_000_000_000,
          hasAuthCookies: true,
          sessionCheckStatus: "untestable",
          sessionCheckMessage: "Tempo limite excedido",
        }}
        busy={false}
        guideOpen={false}
        onToggleGuide={vi.fn()}
        onPickFile={vi.fn().mockResolvedValue(undefined)}
        onSaveContent={onSaveContent}
        onClear={vi.fn().mockResolvedValue(undefined)}
      />,
    );
    expect(screen.getByTestId("youtube-cookies-session-status")).toHaveTextContent("Não foi possível testar");
  });

  it("connecting from one failed download tests session and retries all auth-failed tracks, skipping rejected sessions", async () => {
    const jobs: DownloadJob[] = [
      {
        job_id: "auth-a",
        query: "Artist - Track A",
        format: "m4a",
        status: "failed",
        progress: 0,
        progress_pct: 0,
        error_message: REPORTED_ANDROID_ERROR,
      },
      {
        job_id: "auth-b",
        query: "Artist - Track B",
        format: "m4a",
        status: "failed",
        progress: 0,
        progress_pct: 0,
        error_message: "Sign in to confirm you're not a bot",
      },
      {
        job_id: "net-c",
        query: "Artist - Track C",
        format: "m4a",
        status: "failed",
        progress: 0,
        progress_pct: 0,
        error_message: "Network timeout",
      },
      {
        job_id: "auth-d",
        query: "Artist - Track D",
        format: "m4a",
        status: "error",
        progress: 0,
        progress_pct: 0,
        log_tail: ["ERROR: [youtube] xyz: Please sign in"],
      },
    ];

    const retryJobSpy = vi.fn(async (jobId: string) => ({
      ...jobs.find((j) => j.job_id === jobId)!,
      status: "done" as const,
      progress: 100,
      progress_pct: 100,
      error_message: null,
    }));
    const connectSpy = vi.fn().mockResolvedValue({
      configured: true,
      entryCount: 6,
      updatedAtMs: Date.now(),
      cancelled: false,
      hasAuthCookies: true,
    });
    const testSpy = vi
      .fn()
      .mockResolvedValueOnce({
        configured: true,
        entryCount: 6,
        updatedAtMs: Date.now(),
        hasAuthCookies: true,
        sessionCheckStatus: "rejected",
        sessionCheckMessage: "Please sign in",
      })
      .mockResolvedValueOnce({
        configured: true,
        entryCount: 6,
        updatedAtMs: Date.now(),
        hasAuthCookies: true,
        sessionCheckStatus: "working",
        sessionCheckMessage: null,
      });

    const engine = {
      ...mockEngine,
      subscribeDownloads: vi.fn((cb: (job: DownloadJob) => void) => {
        jobs.forEach(cb);
        return () => {};
      }),
      retryJob: retryJobSpy,
      connectYoutubeCookies: connectSpy,
      testYtdlpCookies: testSpy,
    };

    render(<App initialEngineMode="demo" engineOverride={engine} />);
    fireEvent.click(screen.getAllByRole("button", { name: /Downloads/i })[0]);

    const connectBtns = await screen.findAllByRole("button", { name: "Conectar YouTube e retentar" });
    // First attempt: yt-dlp test returns rejected -> must NOT retry any job
    fireEvent.click(connectBtns[0]);
    await waitFor(() => {
      expect(testSpy).toHaveBeenCalledTimes(1);
    });
    expect(retryJobSpy).not.toHaveBeenCalled();

    // Second attempt: yt-dlp test returns working -> must retry clicked job + other 2 auth-failed jobs (3 total, skipping net-c)
    fireEvent.click(connectBtns[0]);
    await waitFor(() => {
      expect(testSpy).toHaveBeenCalledTimes(2);
      expect(retryJobSpy).toHaveBeenCalledTimes(3);
    });
    expect(retryJobSpy).toHaveBeenCalledWith("auth-a");
    expect(retryJobSpy).toHaveBeenCalledWith("auth-b");
    expect(retryJobSpy).toHaveBeenCalledWith("auth-d");
    expect(retryJobSpy).not.toHaveBeenCalledWith("net-c");
  });
});
