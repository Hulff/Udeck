import type { ActivityLogEntry, DownloadJob, DuplicateAction, DuplicateGroup, ModelStatus, PlanCard, SearchResult, Track, UdeckEngine } from "@udeck/contracts";

/** Contract-shaped mock implementation for the desktop prototype flows. */
type PrototypeEngine = Pick<UdeckEngine,
  "search" | "startDownload" | "cancelDownload" | "retryDownload" | "subscribeDownloads" | "listLibrary" | "listDuplicates" | "listActivity" |
  "undoActivity" | "planDuplicatesApply" | "applyDuplicatesPlan" | "getModelStatus" | "updateYtdlp"
> & {
  deleteDownloadJob(jobId: string): Promise<void>;
  clearDownloadLogs(): Promise<void>;
  refreshLibrary(): Promise<Track[]>;
  removeTrackFromIndex(trackId: string): Promise<void>;
};

const results: SearchResult[] = [
  { id: "r1", title: "Under Pressure (Remastered)", channel: "Queen Official", duration_sec: 248, url: "mock://under-pressure", thumbnail_url: null, similar_in_library: true, similar_track_title: "Under Pressure — Queen" },
  { id: "r2", title: "Under Pressure (Live Aid 1985)", channel: "Live Aid", duration_sec: 241, url: "mock://live-aid", thumbnail_url: null, similar_in_library: false, similar_track_title: null },
  { id: "r3", title: "Queen & David Bowie — Under Pressure", channel: "Classic Rock Archive", duration_sec: 245, url: "mock://classic-rock", thumbnail_url: null, similar_in_library: false, similar_track_title: null },
];

const library: Track[] = [
  { id: "track-dreams", path: "Music/Fleetwood Mac/Dreams.m4a", title: "Dreams", artist: "Fleetwood Mac", album: "Rumours", duration_sec: 257, bitrate_kbps: 256, codec: "AAC", file_size_bytes: 8_400_000, has_cover: true, fingerprint: "mock-fingerprint-1", is_live: false, created_at: "2026-12-04T14:32:00Z" },
  { id: "track-pressure", path: "Music/Queen/Under Pressure.opus", title: "Under Pressure", artist: "Queen, David Bowie", album: "Hot Space", duration_sec: 248, bitrate_kbps: 160, codec: "Opus", file_size_bytes: 6_200_000, has_cover: true, fingerprint: "mock-fingerprint-2", is_live: false, created_at: "2026-12-04T11:46:00Z" },
];

const duplicateGroups: DuplicateGroup[] = [{
  group_id: "mock-dreams-group", confidence_tier: "high", signals: ["title", "duration", "fingerprint"],
  copies: [
    { index: 0, track_id: "track-dreams", title: "Dreams", artist: "Fleetwood Mac", album: "Rumours", duration_sec: 257, bitrate_kbps: 256, codec: "AAC", source_bitrate_kbps: 256, file_size_bytes: 8_400_000, has_cover: true, has_complete_tags: true, fingerprint_match: true, is_live: false },
    { index: 1, track_id: null, title: "Dreams", artist: "Fleetwood Mac", album: "", duration_sec: 257, bitrate_kbps: 128, codec: "MP3", source_bitrate_kbps: 128, file_size_bytes: 4_200_000, has_cover: false, has_complete_tags: false, fingerprint_match: true, is_live: false },
  ],
  rule_winner_id: "track-dreams", rule_winner_index: 0, suggested_trash_indices: [1],
  llm_verdict: { keep_index: 0, confidence: 0.91, reason: "Higher bitrate and complete tags.", actions: [] },
}];
const duplicatePaths: Record<string, Record<number, string>> = {
  "mock-dreams-group": {
    0: "Music/Fleetwood Mac/Dreams.m4a",
    1: "Downloads/dreams-copy.mp3",
  },
};
const pendingDuplicatePlans = new Map<string, PlanCard>();
let nextMockPlanId = 1;
let nextMockJobId = 1;
const mockJobs: DownloadJob[] = [];
const downloadListeners = new Set<(job: DownloadJob) => void>();

function emitMockJob(job: DownloadJob) {
  for (const listener of downloadListeners) listener(job);
}

const activity: ActivityLogEntry[] = [
  { id: "mock-download", action: "download", targets: ["Dreams — Fleetwood Mac"], before_state: {}, created_at: "2026-12-04T14:32:00Z", expires_at: "2027-01-03T14:32:00Z", undone: false },
  { id: "mock-trash", action: "move_to_trash", targets: ["dreams-copy.mp3"], before_state: { path: "Downloads/dreams-copy.mp3" }, created_at: "2026-12-04T13:08:00Z", expires_at: "2027-01-03T13:08:00Z", undone: false },
  { id: "mock-tags", action: "write_tags", targets: ["Dreams", "Under Pressure"], before_state: {}, created_at: "2026-12-04T11:46:00Z", expires_at: "2027-01-03T11:46:00Z", undone: false },
];

const modelStatus: ModelStatus = { installed: false, loaded: false, model_name: "Qwen3 0.6B", gguf_size_mb: 378.3, ram_guard_multiplier: 2, required_free_ram_mb: 757, free_ram_mb: 0, can_load: false, target_ctx: 768, download_progress_pct: null };

export const mockEngine: PrototypeEngine = {
  async search(query) {
    await Promise.resolve();
    return results.map((result) => ({ ...result, title: result.title.replace("Under Pressure", query.trim() || "Under Pressure") }));
  },
  async startDownload(input) {
    await Promise.resolve();
    const createdAt = new Date().toISOString();
    activity.unshift({ id: `mock-download-${activity.length}`, action: "download", targets: [input.title ?? input.query], before_state: {}, created_at: createdAt, expires_at: new Date(Date.now() + 30 * 86400_000).toISOString(), undone: false });
    const shouldDemonstrateFailure = input.query.toLocaleLowerCase("pt-BR").includes("falha simulada");
    const job: DownloadJob = {
      job_id: `mock-job-${nextMockJobId++}`,
      query: input.query,
      source_url: input.source_url,
      format: input.format ?? "m4a",
      status: shouldDemonstrateFailure ? "error" : "queued",
      progress_pct: 0,
      output_path: `Music/${input.title ?? input.query}`,
      error_message: shouldDemonstrateFailure ? "Falha simulada para demonstrar a nova tentativa." : null,
      created_at: createdAt,
    };
    mockJobs.unshift(job);
    emitMockJob(job);
    return job;
  },
  async cancelDownload(jobId) {
    const job = mockJobs.find((item) => item.job_id === jobId);
    if (!job) throw new Error("Unknown mock download job");
    const canceled = { ...job, status: "canceled" as const, error_message: "Canceled in demo" };
    mockJobs[mockJobs.indexOf(job)] = canceled;
    emitMockJob(canceled);
    return canceled;
  },
  async retryDownload(jobId) {
    const job = mockJobs.find((item) => item.job_id === jobId);
    if (!job) throw new Error("Unknown mock download job");
    const retry: DownloadJob = { ...job, job_id: `mock-job-${nextMockJobId++}`, status: "queued", progress_pct: 0, output_path: "", error_message: null, created_at: new Date().toISOString() };
    mockJobs.unshift(retry);
    emitMockJob(retry);
    return retry;
  },
  async deleteDownloadJob(jobId) {
    const index = mockJobs.findIndex((item) => item.job_id === jobId && ["done", "error", "canceled"].includes(item.status));
    if (index >= 0) mockJobs.splice(index, 1);
  },
  async clearDownloadLogs() {
    for (let i = mockJobs.length - 1; i >= 0; i -= 1) {
      if (["done", "error", "canceled"].includes(mockJobs[i].status)) mockJobs.splice(i, 1);
    }
  },
  subscribeDownloads(onEvent) {
    downloadListeners.add(onEvent);
    mockJobs.forEach(onEvent);
    return () => { downloadListeners.delete(onEvent); };
  },
  async listLibrary(query = "") {
    return library.filter((track) => `${track.title} ${track.artist} ${track.album}`.toLowerCase().includes(query.toLowerCase()));
  },
  async refreshLibrary() {
    return [...library];
  },
  async removeTrackFromIndex(trackId) {
    const index = library.findIndex((item) => item.id === trackId);
    if (index >= 0) library.splice(index, 1);
  },
  async listDuplicates() { return duplicateGroups; },
  async listActivity() { return [...activity]; },
  async undoActivity(activityId) {
    const index = activity.findIndex((item) => item.id === activityId && !item.undone);
    const entry = activity[index];
    if (!entry) throw new Error("Unknown mock activity ID");
    const undoneEntry = { ...entry, undone: true };
    activity[index] = undoneEntry;
    return undoneEntry;
  },
  async planDuplicatesApply(groupId, actions: DuplicateAction[]): Promise<PlanCard> {
    const paths = duplicatePaths[groupId];
    if (!paths) throw new Error(`Unknown mock duplicate group: ${groupId}`);
    const items = actions.map((action) => {
      const path = paths[action.target_index];
      if (!path) throw new Error(`Unknown mock duplicate index: ${action.target_index}`);
      return path;
    });
    const plan: PlanCard = { plan_id: `mock-plan-${groupId}-${nextMockPlanId++}`, kind: "duplicates_apply", title: "Mover para .trash", items, expires_at: "2026-12-04T15:00:00Z" };
    pendingDuplicatePlans.set(plan.plan_id, plan);
    return plan;
  },
  async applyDuplicatesPlan(planId): Promise<ActivityLogEntry> {
    const plan = pendingDuplicatePlans.get(planId);
    if (!plan || plan.kind !== "duplicates_apply") throw new Error("Unknown mock duplicate plan");
    const createdAt = new Date().toISOString();
    const entry: ActivityLogEntry = { id: `mock-trash-${activity.length}`, action: "move_to_trash", targets: plan.items, before_state: { paths: plan.items }, created_at: createdAt, expires_at: new Date(Date.now() + 30 * 86400_000).toISOString(), undone: false };
    activity.unshift(entry);
    pendingDuplicatePlans.delete(planId);
    return entry;
  },
  async getModelStatus() { return modelStatus; },
  async updateYtdlp() { return { command: "yt-dlp --update", output_lines: ["Atualização simulada."], exit_code: 0 }; },
};
