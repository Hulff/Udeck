import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage, DownloadJob, ReviewAction } from "@udeck/contracts";
import { App } from "../src/App";
import { ChatMessageList } from "../src/components/ChatMessageList";
import { DownloadQueuePanel } from "../src/components/DownloadQueuePanel";
import { ReviewJobCard } from "../src/components/ReviewJobCard";
import { HttpEngine } from "../src/engine/httpEngine";
import {
  autoResolveMockTrack,
  mockEngine,
  resetMockDownloads,
  seedMockNeedsReviewJob,
  type PrototypeEngine,
} from "../src/mockEngine";

function makeDoneBatchJobs(count: number, batchId: string, chatId: string | null = null): DownloadJob[] {
  return Array.from({ length: count }, (_, idx) => {
    const trackNum = idx + 1;
    return {
      job_id: `job-done-${batchId}-${trackNum}`,
      query: `Buffy Sainte-Marie - Track ${trackNum}`,
      source_url: "",
      format: "m4a",
      status: "done",
      stage: "done",
      progress_pct: 100,
      progress: 100,
      album_batch_id: batchId,
      batchId,
      chatId,
      attempt: 1,
      album_title: "Power in the Blood",
      album_artist: "Buffy Sainte-Marie",
      track_number: trackNum,
      disc_number: 1,
      output_path: `Music/Track-${trackNum}.m4a`,
      error_message: null,
      errorMessage: null,
      errorCode: null,
      created_at: new Date(1760000000000 + idx * 1000).toISOString(),
    };
  });
}

function assertNoUrlOrVideoIdLeak(value: unknown, label: string) {
  const serialized = typeof value === "string" ? value : JSON.stringify(value);
  expect(serialized, `${label} must not contain http/youtube URLs`).not.toMatch(/https?:\/\/|youtube\.com|youtu\.be/i);
  expect(serialized, `${label} must not contain videoId`).not.toMatch(/videoId/i);
}

beforeEach(() => {
  window.localStorage.clear();
  window.history.replaceState({}, "", "/chat");
  Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true });
  resetMockDownloads();
});

describe("Download review (needs_review) Stage 3", () => {
  it("shows a post-download MusicBrainz duration mismatch", () => {
    const job: DownloadJob = {
      job_id: "job-duration-mismatch",
      query: "Artist - Temporary Track",
      source_url: "",
      format: "m4a",
      status: "done",
      stage: "done",
      progress_pct: 100,
      progress: 100,
      musicbrainz_release_group_id: "release-group-test",
      musicbrainz_release_id: "release-test",
      musicbrainz_recording_id: "recording-test",
      musicbrainz_duration_ms: 180_000,
      musicbrainz_duration_sec: 196,
      musicbrainz_duration_match: false,
      output_path: "",
      error_message: null,
      created_at: new Date(1760000000000).toISOString(),
    };

    render(
      <DownloadQueuePanel
        jobs={[job]}
        busy={false}
        hasOpenPlan={false}
        jobActionId={null}
        variant="rail"
        onClearLogs={() => undefined}
        onCancelJob={() => undefined}
        onRequestCancelBatch={() => undefined}
        onCopyText={() => undefined}
      />,
    );

    expect(screen.getByRole("status")).toHaveTextContent(
      "Duração diferente do MusicBrainz: catálogo 3:00; arquivo 3:16.",
    );
  });

  it("keeps Downloads panel read-only, shows Revisar: 1 (not Falhas: 1), amber Precisa de revisão, sanitized Ver detalhes, and Ir para o chat scrolls to card", async () => {
    const batchId = "batch-power-blood";
    const doneJobs = makeDoneBatchJobs(11, batchId);
    const reviewJob: DownloadJob = {
      job_id: "job-review-12",
      query: "Buffy Sainte-Marie - Power in the Blood",
      source_url: "",
      format: "m4a",
      status: "needs_review",
      stage: "needs_review",
      progress_pct: 0,
      progress: null,
      album_batch_id: batchId,
      batchId,
      chatId: null,
      attempt: 1,
      album_title: "Power in the Blood",
      album_artist: "Buffy Sainte-Marie",
      track_number: 12,
      disc_number: 1,
      reviewReason: "duration_mismatch",
      reviewMessage: "A duração das opções encontradas difere da faixa esperada.",
      staleCandidates: false,
      needs_review_candidates: [
        {
          id: "cand_alpha_1",
          title: "Power in the Blood (Extended)",
          artist: "Buffy Sainte-Marie",
          durationSec: 390,
          similarity: 0.89,
        },
        {
          id: "cand_alpha_2",
          title: "Power in the Blood (Radio Edit)",
          artist: "Buffy Sainte-Marie",
          durationSec: 155,
          similarity: 0.84,
        },
        {
          id: "cand_alpha_3",
          title: "Power in the Blood (Live Session)",
          artist: "Buffy Sainte-Marie",
          durationSec: 310,
          similarity: 0.8,
        },
      ],
      log_tail: [
        "NEEDS_REVIEW: score=0.41 query=Power in the Blood",
        "yt-dlp probe https://youtube.com/watch?v=abc12345678 /home/hulff/Music/temp.m4a",
      ],
      output_path: "",
      error_message: "NEEDS_REVIEW: score=0.41",
      created_at: new Date(1760000015000).toISOString(),
    };

    const jobs = [...doneJobs, reviewJob];
    const scrollIntoViewMock = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      writable: true,
      value: scrollIntoViewMock,
    });

    const engine: PrototypeEngine = {
      ...mockEngine,
      subscribeDownloads: (cb) => {
        jobs.forEach(cb);
        return () => {};
      },
    };

    render(<App initialEngineMode="demo" engineOverride={engine} />);

    const rail = await screen.findByTestId("downloads-rail");
    expect(within(rail).getByTestId(`batch-counters-${batchId}`)).toHaveTextContent("Revisar: 1");
    expect(within(rail).getByTestId(`batch-counters-${batchId}`)).not.toHaveTextContent(/Falhas:/i);

    const reviewCardInRail = within(rail).getByTestId("download-job-job-review-12");
    expect(within(reviewCardInRail).getByText("Precisa de revisão")).toBeInTheDocument();
    expect(within(reviewCardInRail).getByText("Precisa de revisão")).toHaveClass("needs_review");
    expect(within(reviewCardInRail).getByText("A duração das opções encontradas difere da faixa esperada.")).toBeInTheDocument();

    // Must never leak raw NEEDS_REVIEW: score=... or URLs/paths in visible UI before expanding details
    expect(rail.textContent).not.toMatch(/NEEDS_REVIEW:\s*score=/i);
    expect(rail.textContent).not.toMatch(/https?:\/\/|youtube\.com|youtu\.be|\/home\/hulff/i);

    // Strictly read-only in Downloads panel: no candidate picker, no retry, no delete buttons
    expect(within(rail).queryByRole("button", { name: /Escolher/i })).not.toBeInTheDocument();
    expect(within(rail).queryByRole("button", { name: /Tentar novamente/i })).not.toBeInTheDocument();
    expect(within(rail).queryByRole("button", { name: /^Apagar/i })).not.toBeInTheDocument();

    // Expand "Ver detalhes" -> raw diagnostic lines live ONLY here and are sanitized of URLs & paths
    const detailsToggle = within(reviewCardInRail).getByRole("button", { name: /Ver detalhes/i });
    expect(detailsToggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(detailsToggle);
    expect(detailsToggle).toHaveAttribute("aria-expanded", "true");
    expect(within(reviewCardInRail).getByText(/NEEDS_REVIEW: score=0\.41/)).toBeInTheDocument();
    assertNoUrlOrVideoIdLeak(reviewCardInRail.textContent, "Sanitized details panel");
    expect(reviewCardInRail.textContent).not.toContain("/home/hulff/Music/temp.m4a");

    // Switch to Library page and click "Ir para o chat" -> navigates back to chat and scrolls to card
    fireEvent.click(screen.getByRole("button", { name: /Biblioteca/i }));
    await waitFor(() => expect(screen.queryByTestId(`batch-outcome-${batchId}`)).not.toBeInTheDocument());

    fireEvent.click(within(reviewCardInRail).getByRole("button", { name: "Ir para o chat" }));
    const outcomeCard = await screen.findByTestId(`batch-outcome-${batchId}`);
    expect(outcomeCard).toBeInTheDocument();
    await waitFor(() => expect(scrollIntoViewMock).toHaveBeenCalled());
  });

  it("handles duration_mismatch and ambiguous chat review actions: none_of_these, refine, pick, skip, and staleCandidates retry", async () => {
    const chat = await mockEngine.createChat({ title: "Power in the Blood", firstMessage: "baixar Power in the Blood" });
    const batchId = "batch-mock-review";
    const listeners = new Set<(job: DownloadJob) => void>();

    const initialDone = makeDoneBatchJobs(11, batchId, chat.id);
    const seeded = seedMockNeedsReviewJob({
      jobId: "job-12-review",
      query: "Power in the Blood",
      batchId,
      chatId: chat.id,
      albumTitle: "Power in the Blood",
      albumArtist: "Buffy Sainte-Marie",
      trackNumber: 12,
      reviewReason: "duration_mismatch",
    });

    const resolveSpy = vi.fn(async (jobId: string, action: ReviewAction) => {
      const updated = await mockEngine.resolveReview(jobId, action);
      for (const l of listeners) l(updated);
      return updated;
    });

    const engine: PrototypeEngine = {
      ...mockEngine,
      subscribeDownloads: (cb) => {
        listeners.add(cb);
        initialDone.forEach(cb);
        cb(seeded);
        const unsubMock = mockEngine.subscribeDownloads((j) => {
          if (j.job_id === seeded.job_id) cb(j);
        });
        return () => {
          listeners.delete(cb);
          unsubMock();
        };
      },
      resolveReview: resolveSpy,
    };

    window.history.replaceState({}, "", `/chat/${encodeURIComponent(chat.id)}`);
    render(<App initialEngineMode="demo" engineOverride={engine} />);

    const outcomeCard = await screen.findByTestId(`batch-outcome-${batchId}`);
    expect(outcomeCard).toHaveTextContent("11 de 12 baixadas. 1 precisa de revisão: Power in the Blood.");

    // 3 candidate cards rendered with opaque cand_ IDs
    const candidateEls = within(outcomeCard).getAllByTestId(/^review-candidate-cand_/);
    expect(candidateEls).toHaveLength(3);
    assertNoUrlOrVideoIdLeak(seeded, "Seeded needs_review job");

    // 1. "Nenhum destes" -> calls resolveReview({ type: "none_of_these" }) and replaces candidates
    const firstCandId = candidateEls[0].getAttribute("data-candidate-id")!;
    fireEvent.click(within(outcomeCard).getByRole("button", { name: "Nenhum destes" }));
    await waitFor(() => expect(resolveSpy).toHaveBeenCalledWith("job-12-review", { type: "none_of_these" }));
    await waitFor(() => {
      const updatedCands = within(outcomeCard).getAllByTestId(/^review-candidate-cand_/);
      expect(updatedCands[0].getAttribute("data-candidate-id")).not.toBe(firstCandId);
    });

    // 2. "Buscar com outro termo" -> prefilled input submits resolveReview({ type: "refine", query })
    fireEvent.click(within(outcomeCard).getByRole("button", { name: /Buscar com outro termo/i }));
    const refineInput = within(outcomeCard).getByLabelText("Termo de busca refinado") as HTMLInputElement;
    expect(refineInput.value).toBe("Power in the Blood");
    fireEvent.change(refineInput, { target: { value: "ambiguous Power in the Blood" } });
    fireEvent.submit(refineInput.closest("form")!);

    await waitFor(() =>
      expect(resolveSpy).toHaveBeenCalledWith("job-12-review", {
        type: "refine",
        query: "ambiguous Power in the Blood",
      }),
    );

    // Job transitioned to ambiguous with 3 close candidates
    await waitFor(() => {
      expect(outcomeCard).toHaveTextContent("Encontramos mais de uma opção parecida. Escolha qual baixar.");
    });

    // 3. Simulate staleCandidates = true (e.g. after API restart) -> shows "As opções anteriores expiraram." + "Buscar de novo"
    act(() => {
      seedMockNeedsReviewJob({
        jobId: "job-12-review",
        query: "ambiguous Power in the Blood",
        batchId,
        chatId: chat.id,
        albumTitle: "Power in the Blood",
        albumArtist: "Buffy Sainte-Marie",
        trackNumber: 12,
        reviewReason: "ambiguous",
        staleCandidates: true,
      });
    });

    expect(await within(outcomeCard).findByText("As opções anteriores expiraram.")).toBeInTheDocument();
    fireEvent.click(within(outcomeCard).getByRole("button", { name: "Buscar de novo" }));
    await waitFor(() => expect(resolveSpy).toHaveBeenCalledWith("job-12-review", { type: "retry" }));
    const refreshedCands = await within(outcomeCard).findAllByTestId(/^review-candidate-cand_/);
    expect(refreshedCands).toHaveLength(3);

    // 4. Click "Escolher" on candidate -> calls resolveReview({ type: "pick", candidateId }) and completes to 12/12
    const chosenCandId = refreshedCands[0].getAttribute("data-candidate-id")!;
    const pickButtons = within(outcomeCard).getAllByRole("button", { name: /Escolher/i });
    fireEvent.click(pickButtons[0]);

    await waitFor(() =>
      expect(resolveSpy).toHaveBeenCalledWith("job-12-review", {
        type: "pick",
        candidateId: chosenCandId,
      }),
    );

    await waitFor(() => {
      expect(outcomeCard).toHaveTextContent("12 de 12 baixadas.");
    });

    // Assert NO ChatEvent contains URL or videoId
    const eventsRes = await mockEngine.listChatEvents(chat.id);
    assertNoUrlOrVideoIdLeak(eventsRes.items, "Chat events after review");
    expect(eventsRes.items.some((e) => e.type === "review_required")).toBe(true);
    expect(eventsRes.items.some((e) => e.type === "none_of_these")).toBe(true);
    expect(eventsRes.items.some((e) => e.type === "search_refined")).toBe(true);
    expect(eventsRes.items.some((e) => e.type === "candidate_selected")).toBe(true);
  });

  it("handles skip action in chat review and updates batch header to ignorada", async () => {
    const batchId = "batch-skip-review";
    const initialDone = makeDoneBatchJobs(11, batchId);
    const seeded = seedMockNeedsReviewJob({
      jobId: "job-skip-review-12",
      query: "Track 12 Sem Opção",
      batchId,
      reviewReason: "no_confident_match",
    });

    const engine: PrototypeEngine = {
      ...mockEngine,
      subscribeDownloads: (cb) => {
        initialDone.forEach(cb);
        cb(seeded);
        return mockEngine.subscribeDownloads((j) => {
          if (j.job_id === seeded.job_id) cb(j);
        });
      },
    };

    render(<App initialEngineMode="demo" engineOverride={engine} />);

    const outcomeCard = await screen.findByTestId(`batch-outcome-${batchId}`);
    expect(outcomeCard).toHaveTextContent("11 de 12 baixadas. 1 precisa de revisão: Track 12 Sem Opção.");
    fireEvent.click(within(outcomeCard).getByRole("button", { name: "Ignorar" }));

    await waitFor(() => {
      expect(outcomeCard).toHaveTextContent("11 de 12 baixadas (1 ignorada).");
    });
  });

  it("handles already_in_library actions: Manter a existente, Baixar mesmo assim, and Buscar outra versão", async () => {
    const chat = await mockEngine.createChat({ title: "Dreams", firstMessage: "Dreams" });
    const resolveCalls: Array<{ jobId: string; action: ReviewAction }> = [];

    const seeded1 = seedMockNeedsReviewJob({
      jobId: "job-lib-1",
      query: "Fleetwood Mac - Dreams",
      chatId: chat.id,
      reviewReason: "already_in_library",
      existingTrackId: "track-dreams",
    });

    const resolveSpy = vi.fn(async (jobId: string, action: ReviewAction) => {
      resolveCalls.push({ jobId, action });
      return mockEngine.resolveReview(jobId, action);
    });

    const engine: PrototypeEngine = {
      ...mockEngine,
      resolveReview: resolveSpy,
    };

    window.history.replaceState({}, "", `/chat/${encodeURIComponent(chat.id)}`);
    render(<App initialEngineMode="demo" engineOverride={engine} />);

    const reviewCard1 = await screen.findByTestId("review-job-job-lib-1");
    expect(within(reviewCard1).getByText("Essa faixa já existe na sua biblioteca.")).toBeInTheDocument();
    expect(within(reviewCard1).getByRole("button", { name: "Manter a existente" })).toBeInTheDocument();
    expect(within(reviewCard1).getByRole("button", { name: "Baixar mesmo assim" })).toBeInTheDocument();
    expect(within(reviewCard1).getByRole("button", { name: "Buscar outra versão" })).toBeInTheDocument();

    // Action 1: Manter a existente -> keep_existing
    fireEvent.click(within(reviewCard1).getByRole("button", { name: "Manter a existente" }));
    await waitFor(() => expect(resolveSpy).toHaveBeenCalledWith("job-lib-1", { type: "keep_existing" }));
    await waitFor(() => {
      expect(screen.getByTestId("single-review-job-lib-1")).toHaveTextContent("Ignorada: Fleetwood Mac - Dreams.");
    });

    // Seed second already_in_library job and test Baixar mesmo assim
    act(() => {
      seedMockNeedsReviewJob({
        jobId: "job-lib-2",
        query: "Queen - Under Pressure",
        chatId: chat.id,
        reviewReason: "already_in_library",
        existingTrackId: "track-pressure",
      });
    });

    const reviewCard2 = await screen.findByTestId("review-job-job-lib-2");
    fireEvent.click(within(reviewCard2).getByRole("button", { name: "Baixar mesmo assim" }));
    await waitFor(() => expect(resolveSpy).toHaveBeenCalledWith("job-lib-2", { type: "download_anyway" }));
    await waitFor(() => {
      expect(screen.getByTestId("single-review-job-lib-2")).toHaveTextContent("Concluído: Queen - Under Pressure.");
    });

    // Seed third already_in_library job and test Buscar outra versão -> refine
    act(() => {
      seedMockNeedsReviewJob({
        jobId: "job-lib-3",
        query: "Fleetwood Mac - Dreams",
        chatId: chat.id,
        reviewReason: "already_in_library",
      });
    });

    const reviewCard3 = await screen.findByTestId("review-job-job-lib-3");
    fireEvent.click(within(reviewCard3).getByRole("button", { name: "Buscar outra versão" }));
    const queryInput = within(reviewCard3).getByLabelText("Termo de busca refinado") as HTMLInputElement;
    expect(queryInput.value).toBe("Fleetwood Mac - Dreams");
    fireEvent.change(queryInput, { target: { value: "Fleetwood Mac - Dreams Live 1997" } });
    fireEvent.submit(queryInput.closest("form")!);

    await waitFor(() =>
      expect(resolveSpy).toHaveBeenCalledWith("job-lib-3", {
        type: "refine",
        query: "Fleetwood Mac - Dreams Live 1997",
      }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("single-review-job-lib-3")).toHaveTextContent(
        "Concluído: Fleetwood Mac - Dreams Live 1997.",
      );
    });

    expect(seeded1.source_url).toBe("");
    const eventsRes = await mockEngine.listChatEvents(chat.id);
    assertNoUrlOrVideoIdLeak(eventsRes.items, "already_in_library chat events");
  });

  it("re-renders batch needs_review header and review card cleanly on reload", async () => {
    const chat = await mockEngine.createChat({ title: "Reload Review", firstMessage: "Power in the Blood" });
    const batchId = "batch-reload-review";
    const doneJobs = makeDoneBatchJobs(10, batchId, chat.id);
    const reviewJob1 = seedMockNeedsReviewJob({
      jobId: "job-reload-11",
      query: "Power in the Blood",
      batchId,
      chatId: chat.id,
      trackNumber: 11,
      reviewReason: "duration_mismatch",
    });
    const reviewJob2 = seedMockNeedsReviewJob({
      jobId: "job-reload-12",
      query: "ambiguous second track",
      batchId,
      chatId: chat.id,
      trackNumber: 12,
      reviewReason: "ambiguous",
    });

    const engine: PrototypeEngine = {
      ...mockEngine,
      subscribeDownloads: (cb) => {
        doneJobs.forEach(cb);
        cb(reviewJob1);
        cb(reviewJob2);
        return () => {};
      },
    };

    window.history.replaceState({}, "", `/chat/${encodeURIComponent(chat.id)}`);
    const { unmount } = render(<App initialEngineMode="demo" engineOverride={engine} />);

    const firstRenderOutcome = await screen.findByTestId(`batch-outcome-${batchId}`);
    expect(firstRenderOutcome).toHaveTextContent("10 de 12 baixadas. 2 precisam de revisão.");
    expect(within(firstRenderOutcome).getByTestId("review-job-job-reload-11")).toBeInTheDocument();
    expect(within(firstRenderOutcome).getByTestId("review-job-job-reload-12")).toBeInTheDocument();

    unmount();

    // Reload at same /chat/:id
    window.history.replaceState({}, "", `/chat/${encodeURIComponent(chat.id)}`);
    render(<App initialEngineMode="demo" engineOverride={engine} />);

    const reloadedOutcome = await screen.findByTestId(`batch-outcome-${batchId}`);
    expect(reloadedOutcome).toHaveTextContent("10 de 12 baixadas. 2 precisam de revisão.");
    expect(screen.getAllByTestId(`batch-outcome-${batchId}`)).toHaveLength(1);
    expect(within(reloadedOutcome).getByTestId("review-job-job-reload-11")).toBeInTheDocument();
    expect(within(reloadedOutcome).getByTestId("review-job-job-reload-12")).toBeInTheDocument();
  });

  it("autoResolveMockTrack deterministically detects already_in_library, ambiguous, duration_mismatch, and no_confident_match without URLs", () => {
    const libMatch = autoResolveMockTrack("already in library");
    expect(libMatch.matched).toBe(false);
    expect(libMatch.reviewReason).toBe("already_in_library");

    const ambigMatch = autoResolveMockTrack("ambiguous track");
    expect(ambigMatch.matched).toBe(false);
    expect(ambigMatch.reviewReason).toBe("ambiguous");
    expect(ambigMatch.candidates).toHaveLength(3);
    assertNoUrlOrVideoIdLeak(ambigMatch, "ambigMatch");

    const durMatch = autoResolveMockTrack("power in the blood", { expectedDurationSec: 240 });
    expect(durMatch.matched).toBe(false);
    expect(durMatch.reviewReason).toBe("duration_mismatch");
    assertNoUrlOrVideoIdLeak(durMatch, "durMatch");

    const lowMatch = autoResolveMockTrack("no confident match");
    expect(lowMatch.matched).toBe(false);
    expect(lowMatch.reviewReason).toBe("no_confident_match");
    assertNoUrlOrVideoIdLeak(lowMatch, "lowMatch");
  });

  it("calls POST /api/jobs/:id/resolve on HttpEngine.resolveReview", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          job_id: "job-http-1",
          query: "Power in the Blood",
          source_url: "",
          format: "m4a",
          status: "queued",
          progress_pct: 0,
          output_path: "",
          error_message: null,
          created_at: 1760000000,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const http = new HttpEngine({ baseUrl: "/local-api", fetch: fetchMock as unknown as typeof fetch });
    const res = await http.resolveReview("job-http-1", { type: "pick", candidateId: "cand_1" });
    expect(res.status).toBe("queued");
    expect(fetchMock).toHaveBeenCalledWith(
      "/local-api/api/jobs/job-http-1/resolve",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ type: "pick", candidateId: "cand_1" }),
      }),
    );
  });

  it("renders ReviewJobCard immediately while batch is running and resolves without clearing or blocking remaining tracks", async () => {
    const chat = await mockEngine.createChat({ title: "Non-blocking batch", firstMessage: "baixar álbum" });
    const batchId = "batch-running-review-1";
    const listeners = new Set<(job: DownloadJob) => void>();
    const emitJob = (job: DownloadJob) => {
      for (const listener of listeners) listener(job);
    };

    const track1Downloading: DownloadJob = {
      job_id: "job-nb-1",
      query: "Artist - Track 1",
      source_url: "",
      format: "m4a",
      status: "downloading",
      stage: "downloading",
      progress_pct: 45,
      progress: 45,
      album_batch_id: batchId,
      batchId,
      chatId: chat.id,
      attempt: 1,
      album_title: "Non-blocking Album",
      album_artist: "Artist",
      track_number: 1,
      disc_number: 1,
      output_path: "",
      error_message: null,
      created_at: new Date(1760000001000).toISOString(),
    };
    const track2Review = seedMockNeedsReviewJob({
      jobId: "job-nb-2",
      query: "Artist - Track 2",
      batchId,
      chatId: chat.id,
      albumTitle: "Non-blocking Album",
      albumArtist: "Artist",
      trackNumber: 2,
      reviewReason: "ambiguous",
    });
    const track3Queued: DownloadJob = {
      job_id: "job-nb-3",
      query: "Artist - Track 3",
      source_url: "",
      format: "m4a",
      status: "queued",
      stage: "queued",
      progress_pct: 0,
      progress: 0,
      album_batch_id: batchId,
      batchId,
      chatId: chat.id,
      attempt: 1,
      album_title: "Non-blocking Album",
      album_artist: "Artist",
      track_number: 3,
      disc_number: 1,
      output_path: "",
      error_message: null,
      created_at: new Date(1760000003000).toISOString(),
    };

    const resolveSpy = vi.fn(async (jobId: string, action: ReviewAction) => {
      const queuedAgain: DownloadJob = {
        ...track2Review,
        job_id: jobId,
        status: "queued",
        stage: "queued",
        attempt: 2,
        reviewReason: null,
        reviewMessage: null,
        needs_review_candidates: null,
      };
      emitJob(queuedAgain);
      return queuedAgain;
    });

    const engine: PrototypeEngine = {
      ...mockEngine,
      subscribeDownloads: (cb) => {
        listeners.add(cb);
        cb(track1Downloading);
        cb(track2Review);
        cb(track3Queued);
        return () => {
          listeners.delete(cb);
        };
      },
      resolveReview: resolveSpy,
    };

    window.history.replaceState({}, "", `/chat/${encodeURIComponent(chat.id)}`);
    render(<App initialEngineMode="demo" engineOverride={engine} />);

    // Review card appears immediately while Track 1 is still downloading and Track 3 is queued
    const outcomeCard = await screen.findByTestId(`batch-outcome-${batchId}`);
    expect(outcomeCard).toHaveTextContent(
      "0 de 3 baixadas · 1 precisa de revisão (Artist - Track 2) enquanto as demais continuam",
    );
    expect(within(outcomeCard).getByTestId("review-job-job-nb-2")).toBeInTheDocument();
    expect(within(outcomeCard).queryByRole("button", { name: "Tocar" })).not.toBeInTheDocument();

    // Track 1 completes while Track 3 starts downloading and Track 2 is still awaiting review
    act(() => {
      emitJob({ ...track1Downloading, status: "done", stage: "done", progress_pct: 100, progress: 100, output_path: "Music/Track1.m4a" });
      emitJob({ ...track3Queued, status: "downloading", stage: "downloading", progress_pct: 20, progress: 20 });
    });

    await waitFor(() => {
      expect(outcomeCard).toHaveTextContent(
        "1 de 3 baixadas · 1 precisa de revisão (Artist - Track 2) enquanto as demais continuam",
      );
    });
    expect(screen.getAllByTestId(`batch-outcome-${batchId}`)).toHaveLength(1);

    // Resolve Track 2 while Track 3 is still downloading -> batch card remains running in place
    const pickBtn = within(outcomeCard).getAllByRole("button", { name: /Escolher/i })[0];
    fireEvent.click(pickBtn);

    await waitFor(() => {
      expect(resolveSpy).toHaveBeenCalledWith("job-nb-2", {
        type: "pick",
        candidateId: track2Review.needs_review_candidates![0].id,
      });
    });

    await waitFor(() => {
      expect(outcomeCard).toHaveTextContent("1 de 3 baixadas. Baixando faixas restantes…");
    });
    expect(within(outcomeCard).queryByTestId("review-job-job-nb-2")).not.toBeInTheDocument();
    expect(screen.getAllByTestId(`batch-outcome-${batchId}`)).toHaveLength(1);

    // Finish Track 2 and Track 3 -> batch completes cleanly
    act(() => {
      emitJob({ ...track2Review, status: "done", stage: "done", progress_pct: 100, progress: 100, needs_review_candidates: null, output_path: "Music/Track2.m4a" });
      emitJob({ ...track3Queued, status: "done", stage: "done", progress_pct: 100, progress: 100, output_path: "Music/Track3.m4a" });
    });

    await waitFor(() => {
      expect(outcomeCard).toHaveTextContent("3 de 3 baixadas.");
    });
  });

  it("updates multiple needs_review tracks in place during a running batch without duplicate messages and isolates per-job resolving state", async () => {
    const chat = await mockEngine.createChat({ title: "Multi non-blocking", firstMessage: "baixar álbum" });
    const batchId = "batch-running-multi-review";
    const listeners = new Set<(job: DownloadJob) => void>();
    const emitJob = (job: DownloadJob) => {
      for (const listener of listeners) listener(job);
    };

    const track1Downloading: DownloadJob = {
      job_id: "job-nbm-1",
      query: "Artist - Track 1",
      source_url: "",
      format: "m4a",
      status: "downloading",
      stage: "downloading",
      progress_pct: 50,
      progress: 50,
      album_batch_id: batchId,
      batchId,
      chatId: chat.id,
      attempt: 1,
      album_title: "Multi Review Album",
      album_artist: "Artist",
      track_number: 1,
      disc_number: 1,
      output_path: "",
      error_message: null,
      created_at: new Date(1760000011000).toISOString(),
    };
    const track2Review = seedMockNeedsReviewJob({
      jobId: "job-nbm-2",
      query: "Artist - Track 2",
      batchId,
      chatId: chat.id,
      albumTitle: "Multi Review Album",
      albumArtist: "Artist",
      trackNumber: 2,
      reviewReason: "ambiguous",
    });
    const track3Queued: DownloadJob = {
      job_id: "job-nbm-3",
      query: "Artist - Track 3",
      source_url: "",
      format: "m4a",
      status: "queued",
      stage: "queued",
      progress_pct: 0,
      progress: 0,
      album_batch_id: batchId,
      batchId,
      chatId: chat.id,
      attempt: 1,
      album_title: "Multi Review Album",
      album_artist: "Artist",
      track_number: 3,
      disc_number: 1,
      output_path: "",
      error_message: null,
      created_at: new Date(1760000013000).toISOString(),
    };

    let releaseFirstResolve!: (job: DownloadJob) => void;
    const firstResolvePromise = new Promise<DownloadJob>((resolve) => {
      releaseFirstResolve = resolve;
    });
    const resolveCalls: string[] = [];

    const engine: PrototypeEngine = {
      ...mockEngine,
      subscribeDownloads: (cb) => {
        listeners.add(cb);
        cb(track1Downloading);
        cb(track2Review);
        cb(track3Queued);
        return () => {
          listeners.delete(cb);
        };
      },
      resolveReview: vi.fn((jobId: string) => {
        resolveCalls.push(jobId);
        if (jobId === "job-nbm-2") {
          return firstResolvePromise;
        }
        return Promise.resolve({
          ...track3Queued,
          job_id: jobId,
          status: "skipped",
          stage: "skipped",
          needs_review_candidates: null,
        });
      }),
    };

    window.history.replaceState({}, "", `/chat/${encodeURIComponent(chat.id)}`);
    render(<App initialEngineMode="demo" engineOverride={engine} />);

    const outcomeCard = await screen.findByTestId(`batch-outcome-${batchId}`);
    expect(outcomeCard).toHaveTextContent(
      "0 de 3 baixadas · 1 precisa de revisão (Artist - Track 2) enquanto as demais continuam",
    );

    // Track 3 transitions to needs_review while Track 1 is still downloading
    const track3Review = seedMockNeedsReviewJob({
      jobId: "job-nbm-3",
      query: "Artist - Track 3",
      batchId,
      chatId: chat.id,
      albumTitle: "Multi Review Album",
      albumArtist: "Artist",
      trackNumber: 3,
      reviewReason: "no_confident_match",
    });
    act(() => {
      emitJob(track3Review);
    });

    await waitFor(() => {
      expect(outcomeCard).toHaveTextContent("0 de 3 baixadas · 2 precisam de revisão enquanto as demais continuam");
    });
    expect(screen.getAllByTestId(`batch-outcome-${batchId}`)).toHaveLength(1);
    const card2 = within(outcomeCard).getByTestId("review-job-job-nbm-2");
    const card3 = within(outcomeCard).getByTestId("review-job-job-nbm-3");

    // Start resolving card 2 (in flight) -> card 2 buttons become disabled, sibling card 3 stays interactive
    fireEvent.click(within(card2).getByRole("button", { name: "Ignorar" }));

    await waitFor(() => {
      expect(within(card2).getByRole("button", { name: "Ignorar" })).toBeDisabled();
    });
    expect(within(card3).getByRole("button", { name: "Ignorar" })).not.toBeDisabled();

    // Resolving sibling card 3 works immediately even while card 2 is still in flight
    fireEvent.click(within(card3).getByRole("button", { name: "Ignorar" }));
    await waitFor(() => {
      expect(resolveCalls).toEqual(["job-nbm-2", "job-nbm-3"]);
    });

    // Complete first resolve while Track 1 is still downloading
    await act(async () => {
      releaseFirstResolve({
        ...track2Review,
        status: "skipped",
        stage: "skipped",
        needs_review_candidates: null,
      });
      await firstResolvePromise;
    });

    await waitFor(() => {
      expect(outcomeCard).toHaveTextContent("0 de 3 baixadas. Baixando faixas restantes…");
    });
    expect(screen.getAllByTestId(`batch-outcome-${batchId}`)).toHaveLength(1);
  });

  it("renders CoverImage in ReviewJobCard candidates and DownloadQueuePanel items with clean SVG fallback", () => {
    const validCoverDataUri =
      "data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20width='10'%20height='10'/%3E";

    const reviewJob: DownloadJob = {
      job_id: "job-cov-review",
      query: "Artist - Cover Review",
      source_url: "",
      format: "m4a",
      status: "needs_review",
      stage: "needs_review",
      progress_pct: 0,
      progress: null,
      reviewReason: "ambiguous",
      reviewMessage: "Encontramos mais de uma opção parecida. Escolha qual baixar.",
      coverRef: validCoverDataUri,
      needs_review_candidates: [
        {
          id: "cand_cov_1",
          title: "Option With Cover",
          artist: "Artist",
          durationSec: 200,
          similarity: 0.91,
          coverRef: validCoverDataUri,
        },
        {
          id: "cand_cov_2",
          title: "Option Without Cover",
          artist: "Artist",
          durationSec: 202,
          similarity: 0.85,
          coverRef: null,
        },
      ],
      output_path: "",
      error_message: null,
      created_at: new Date(1760000020000).toISOString(),
    };

    const queueJobNoCover: DownloadJob = {
      job_id: "job-cov-queue-fallback",
      query: "Artist - Queue Fallback",
      source_url: "",
      format: "opus",
      status: "downloading",
      stage: "downloading",
      progress_pct: 42,
      progress: 42,
      coverRef: null,
      output_path: "",
      error_message: null,
      created_at: new Date(1760000021000).toISOString(),
    };

    render(
      <div>
        <ReviewJobCard
          job={reviewJob}
          busy={false}
          onResolveReview={() => undefined}
        />
        <DownloadQueuePanel
          jobs={[reviewJob, queueJobNoCover]}
          busy={false}
          hasOpenPlan={false}
          jobActionId={null}
          variant="rail"
          onClearLogs={() => undefined}
          onCancelJob={() => undefined}
          onRequestCancelBatch={() => undefined}
          onCopyText={() => undefined}
        />
      </div>,
    );

    const cand1Card = screen.getByTestId("review-candidate-cand_cov_1");
    const cand1Img = cand1Card.querySelector("img");
    expect(cand1Img).not.toBeNull();
    expect(cand1Img?.getAttribute("src")).toBe(validCoverDataUri);

    const cand2Card = screen.getByTestId("review-candidate-cand_cov_2");
    expect(cand2Card.querySelector("img")).toBeNull();
    expect(cand2Card.querySelector("svg")).not.toBeNull();

    // Firing error on candidate image switches cleanly to SVG fallback
    fireEvent.error(cand1Img!);
    expect(cand1Card.querySelector("img")).toBeNull();
    expect(cand1Card.querySelector("svg")).not.toBeNull();

    const queueWithCover = screen.getByTestId("download-job-job-cov-review");
    const queueImg = queueWithCover.querySelector("img");
    expect(queueImg).not.toBeNull();
    expect(queueImg?.getAttribute("src")).toBe(validCoverDataUri);

    const queueWithoutCover = screen.getByTestId("download-job-job-cov-queue-fallback");
    expect(queueWithoutCover.querySelector("img")).toBeNull();
    expect(queueWithoutCover.querySelector("svg")).not.toBeNull();
  });

  it("renders CoverImage in ChatMessageList search results with clean SVG fallback", () => {
    const validCoverDataUri =
      "data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20width='10'%20height='10'/%3E";
    const noop = () => undefined;

    const messages: ChatMessage[] = [
      {
        id: "msg-search-cov",
        role: "app",
        requestId: "req-search-cov",
        mode: "track",
        query: "Queen Under Pressure",
        normalizedQuery: "queen under pressure",
        text: "Encontrei estas opções.",
        timestamp: 1760000030000,
        status: "pending",
        results: [
          {
            id: "dQw4w9WgXcQ",
            candidate_id: "cand_chat_1",
            title: "Result With Cover",
            channel: "Official",
            duration_sec: 212,
            url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            thumbnail_url: null,
            coverRef: validCoverDataUri,
            similar_in_library: false,
            similar_track_title: null,
          },
          {
            id: "AbCdEfGhI_1",
            candidate_id: "cand_chat_2",
            title: "Result Without Cover",
            channel: "Official",
            duration_sec: 215,
            url: "https://www.youtube.com/watch?v=AbCdEfGhI_1",
            thumbnail_url: null,
            coverRef: null,
            similar_in_library: false,
            similar_track_title: null,
          },
        ],
      },
    ];

    render(
      <ChatMessageList
        messages={messages}
        busy={false}
        expandedCommands={{}}
        onRetrySearch={noop}
        onShowAnyway={noop}
        onDownloadResult={noop}
        onReopenMessage={noop}
        onRetryLive={noop}
        onSelectAlbumArtist={noop}
        onToggleOtherAlbumTypes={noop}
        onSelectAlbumCandidate={noop}
        onUpdateEmptyAlbumArtist={noop}
        onRetryEmptyAlbumSearch={noop}
        onSelectArtistCandidate={noop}
        onSelectLatestChoice={noop}
      />,
    );

    const cards = document.querySelectorAll(".result-card");
    expect(cards).toHaveLength(2);
    const firstImg = cards[0].querySelector("img");
    expect(firstImg).not.toBeNull();
    expect(firstImg?.getAttribute("src")).toBe(validCoverDataUri);

    expect(cards[1].querySelector("img")).toBeNull();
    expect(cards[1].querySelector("svg")).not.toBeNull();

    fireEvent.error(firstImg!);
    expect(cards[0].querySelector("img")).toBeNull();
    expect(cards[0].querySelector("svg")).not.toBeNull();
  });
});
