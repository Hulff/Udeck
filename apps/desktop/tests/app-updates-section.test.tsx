import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { AppUpdatesSection } from "../src/components/AppUpdatesSection";
import { mockEngine, type PrototypePlaybackEngine } from "../src/mockEngine";
import type {
  AppUpdateCheckResult,
  AppUpdateProgress,
  AppUpdateSettings,
  AvailableAppUpdate,
} from "../src/lib/updaterNotes";

afterEach(() => {
  cleanup();
});

function StatefulUpdaterHarness({
  engine,
  initialSettings,
  initialUpdate = null,
}: {
  engine: PrototypePlaybackEngine;
  initialSettings: AppUpdateSettings;
  initialUpdate?: AvailableAppUpdate | null;
}) {
  const [settings, setSettings] = useState<AppUpdateSettings | null>(initialSettings);
  const [availableUpdate, setAvailableUpdate] = useState<AvailableAppUpdate | null>(initialUpdate);
  return (
    <AppUpdatesSection
      engine={engine}
      settings={settings}
      availableUpdate={availableUpdate}
      onSettingsChange={setSettings}
      onAvailableUpdateChange={setAvailableUpdate}
    />
  );
}

function createUpdaterTestFixture(options?: {
  settings?: Partial<AppUpdateSettings>;
  checkResult?: Partial<AppUpdateCheckResult>;
  installImpl?: (update: AvailableAppUpdate) => Promise<{
    status: "installed" | "installer_opened" | "permission_required" | "opened_release_page" | "cancelled";
    message: string;
    releasePageUrl: string;
  }>;
}) {
  let settingsState: AppUpdateSettings = {
    currentVersion: "4.7.0",
    includePrereleases: false,
    lastCheckedAt: null,
    shouldAutoCheck: false,
    cachedReleases: [
      {
        version: "4.6.0",
        date: "2026-12-31",
        notes: "### Novidades\n- Lançamento anterior em cache offline.",
        isPrerelease: false,
      },
    ],
    platformInstallMode: "tauri_updater",
    ...options?.settings,
  };

  let progressListener: ((progress: AppUpdateProgress) => void) | null = null;

  const getAppUpdateSettings = vi.fn(async () => settingsState);
  const setAppUpdateIncludePrereleases = vi.fn(async (include: boolean) => {
    settingsState = { ...settingsState, includePrereleases: include };
    return settingsState;
  });
  const checkAppUpdates = vi.fn(async (): Promise<AppUpdateCheckResult> => ({
    currentVersion: settingsState.currentVersion,
    channel: settingsState.includePrereleases ? "prerelease" : "stable",
    update: null,
    checkedAt: 1_767_320_000,
    cachedReleases: settingsState.cachedReleases,
    error: null,
    ...options?.checkResult,
  }));
  const installAppUpdate = vi.fn(
    options?.installImpl ??
      (async (update: AvailableAppUpdate) => ({
        status: "installed" as const,
        message: "Atualização instalada.",
        releasePageUrl: update.releasePageUrl,
      })),
  );
  const cancelAppUpdate = vi.fn(async () => {});
  const subscribeAppUpdateProgress = vi.fn((cb: (p: AppUpdateProgress) => void) => {
    progressListener = cb;
    return () => {
      if (progressListener === cb) progressListener = null;
    };
  });

  const engine: PrototypePlaybackEngine = {
    ...mockEngine,
    getAppUpdateSettings,
    setAppUpdateIncludePrereleases,
    checkAppUpdates,
    installAppUpdate,
    cancelAppUpdate,
    subscribeAppUpdateProgress,
  };

  return {
    engine,
    getAppUpdateSettings,
    setAppUpdateIncludePrereleases,
    checkAppUpdates,
    installAppUpdate,
    cancelAppUpdate,
    emitProgress: (progress: AppUpdateProgress) => progressListener?.(progress),
  };
}

describe("AppUpdatesSection & in-app updater UI", () => {
  it("shows installed version, check button, and accessible prerelease switch with 44px touch targets", async () => {
    const fixture = createUpdaterTestFixture();
    const initialSettings = await fixture.getAppUpdateSettings();

    render(<StatefulUpdaterHarness engine={fixture.engine} initialSettings={initialSettings} />);

    expect(screen.getByTestId("updater-installed-version")).toHaveTextContent(/4\.7\.0/);

    const checkBtn = screen.getByRole("button", { name: /Verificar atualização/i });
    expect(checkBtn.className).toMatch(/min-h-\[44px\]/);

    const channelSwitch = screen.getByRole("switch", { name: /Receber versões de teste/i });
    expect(channelSwitch).toHaveAttribute("aria-checked", "false");
    expect(channelSwitch.className).toMatch(/min-h-\[44px\]/);

    fireEvent.click(channelSwitch);
    await waitFor(() => {
      expect(fixture.setAppUpdateIncludePrereleases).toHaveBeenCalledWith(true);
    });
  });

  it("renders update notes safely as plain text without HTML injection and requires explicit confirmation before install", async () => {
    const update: AvailableAppUpdate = {
      version: "4.7.1",
      currentVersion: "4.7.0",
      date: "2027-01-03",
      notes: "### Novidades\n- Corrige falha <script>window.__xss=1</script> e <b>tags HTML</b>.",
      isPrerelease: true,
      installMode: "tauri_updater",
      downloadUrl: "https://example.com/latest.json",
      sha256: null,
      releasePageUrl: "https://github.com/Hulff/Udeck/releases/tag/v4.7.1",
    };

    const fixture = createUpdaterTestFixture({
      checkResult: { update },
    });
    const initialSettings = await fixture.getAppUpdateSettings();

    const { container } = render(
      <StatefulUpdaterHarness engine={fixture.engine} initialSettings={initialSettings} />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Verificar atualização/i }));

    const updateCard = await screen.findByTestId("updater-available-card");
    expect(within(updateCard).getByText(/4\.7\.1/)).toBeInTheDocument();
    expect(within(updateCard).getByText(/2027-01-03|03\/01\/2027/)).toBeInTheDocument();
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
    expect(
      within(updateCard).getByText(/<script>window\.__xss=1<\/script>/),
    ).toBeInTheDocument();

    // Clicking "Atualizar" opens confirmation prompt and does NOT start installation yet
    fireEvent.click(within(updateCard).getByRole("button", { name: /^Atualizar$/i }));
    expect(fixture.installAppUpdate).not.toHaveBeenCalled();

    const confirmBtn = within(updateCard).getByRole("button", { name: /Confirmar atualização/i });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(fixture.installAppUpdate).toHaveBeenCalledWith(update);
    });
  });

  it("shows download progress with cancel button and allows retry on failure", async () => {
    const update: AvailableAppUpdate = {
      version: "4.7.1",
      currentVersion: "4.7.0",
      date: "2027-01-03",
      notes: "### Correções\n- Estabilidade no atualizador.",
      isPrerelease: true,
      installMode: "android_apk",
      downloadUrl: "https://github.com/Hulff/Udeck/releases/download/v4.7.1/udeck.apk",
      sha256: "a".repeat(64),
      releasePageUrl: "https://github.com/Hulff/Udeck/releases/tag/v4.7.1",
    };

    let rejectDownload!: (err: Error) => void;
    let callCount = 0;
    const fixture = createUpdaterTestFixture({
      installImpl: () => {
        callCount += 1;
        if (callCount === 1) {
          return new Promise((_, reject) => {
            rejectDownload = reject;
          });
        }
        return Promise.resolve({
          status: "installer_opened",
          message: "Instalador do sistema aberto.",
          releasePageUrl: update.releasePageUrl,
        });
      },
    });
    const initialSettings = await fixture.getAppUpdateSettings();

    render(
      <StatefulUpdaterHarness
        engine={fixture.engine}
        initialSettings={initialSettings}
        initialUpdate={update}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Atualizar$/i }));
    fireEvent.click(screen.getByRole("button", { name: /Confirmar atualização/i }));

    await waitFor(() => {
      expect(fixture.installAppUpdate).toHaveBeenCalledTimes(1);
    });

    fixture.emitProgress({ stage: "downloading", downloaded: 50, total: 100, percent: 50 });
    expect(await screen.findByText(/50%/)).toBeInTheDocument();

    const cancelBtn = screen.getByRole("button", { name: /^Cancelar$/i });
    fireEvent.click(cancelBtn);
    await waitFor(() => {
      expect(fixture.cancelAppUpdate).toHaveBeenCalledTimes(1);
    });

    rejectDownload(new Error("Tempo limite excedido ao baixar"));
    expect(await screen.findByText(/Tempo limite excedido ao baixar/)).toBeInTheDocument();

    const retryBtn = screen.getByRole("button", { name: /Tentar de novo/i });
    fireEvent.click(retryBtn);
    await waitFor(() => {
      expect(fixture.installAppUpdate).toHaveBeenCalledTimes(2);
    });
  });

  it("displays offline Novidades even when update check fails with network or rate-limit error", async () => {
    const fixture = createUpdaterTestFixture({
      checkResult: {
        update: null,
        error: "Limite de consultas do GitHub atingido. Tente novamente mais tarde.",
      },
    });
    const initialSettings = await fixture.getAppUpdateSettings();

    render(<StatefulUpdaterHarness engine={fixture.engine} initialSettings={initialSettings} />);

    fireEvent.click(screen.getByRole("button", { name: /Verificar atualização/i }));
    expect(
      await screen.findByText(/Limite de consultas do GitHub atingido/i),
    ).toBeInTheDocument();

    // Cached release notes + bundled CHANGELOG notes stay readable offline under Novidades
    const whatsNew = screen.getByTestId("updater-whats-new");
    expect(within(whatsNew).getByText("Novidades", { selector: "strong" })).toBeInTheDocument();
    expect(
      within(whatsNew).getByText(/Lançamento anterior em cache offline/i),
    ).toBeInTheDocument();
    expect(within(whatsNew).getByText(/v4\.7\.0/)).toBeInTheDocument();
  });

  it("runs silent daily startup check in App and shows a discrete badge in Configurações when an update is available", async () => {
    const update: AvailableAppUpdate = {
      version: "4.7.1",
      currentVersion: "4.7.0",
      date: "2027-01-03",
      notes: "### Melhorias\n- Atualiza de 4.7.0 para 4.7.1.",
      isPrerelease: false,
      installMode: "tauri_updater",
      downloadUrl: "https://example.com/latest.json",
      sha256: null,
      releasePageUrl: "https://github.com/Hulff/Udeck/releases/tag/v4.7.1",
    };

    const fixture = createUpdaterTestFixture({
      settings: { shouldAutoCheck: true },
      checkResult: { update },
    });

    render(<App initialEngineMode="demo" engineOverride={fixture.engine} />);

    await waitFor(() => {
      expect(fixture.checkAppUpdates).toHaveBeenCalledWith({ autoCheck: true });
    });

    const settingsNav = screen.getByRole("button", { name: "Configurações" });
    expect(
      settingsNav.querySelector('[data-testid="settings-update-badge"]') ??
        screen.queryByTestId("settings-update-badge"),
    ).not.toBeNull();
  });
});
