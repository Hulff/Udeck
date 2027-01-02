import fs from "node:fs";
import path from "node:path";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { MobileBottomNav } from "../src/components/mobile/MobileBottomNav";
import { MobileLibraryControls } from "../src/components/mobile/MobileLibraryControls";
import { MobileSheet } from "../src/components/mobile/MobileSheet";
import { mockEngine } from "../src/mockEngine";

const SRC_DIR = path.resolve(__dirname, "../src");
const stylesCss = fs.readFileSync(path.join(SRC_DIR, "styles.css"), "utf8");
const themeCss = fs.readFileSync(path.join(SRC_DIR, "udeck-theme.css"), "utf8");
const mobileCss = fs.readFileSync(path.join(SRC_DIR, "mobile-ui.css"), "utf8");

describe("Drawer and tab selector transitions", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("defines smooth transform/opacity drawer keyframes and avoids fill-mode forwards on .mobile-sheet", () => {
    for (const keyframe of [
      "udeck-backdrop-in",
      "udeck-backdrop-out",
      "udeck-drawer-in-right",
      "udeck-drawer-out-right",
      "udeck-drawer-in-left",
      "udeck-drawer-out-left",
      "udeck-drawer-in-top",
      "udeck-drawer-out-top",
      "udeck-sheet-in-up",
      "udeck-sheet-out-down",
      "udeck-sheet-in-scale",
    ]) {
      expect(stylesCss).toContain(`@keyframes ${keyframe}`);
    }

    expect(stylesCss).toMatch(/\.downloads-drawer-backdrop[\s\S]*animation:\s*udeck-backdrop-in\s+180ms/);
    expect(stylesCss).toMatch(/\.downloads-drawer[\s\S]*animation:\s*udeck-drawer-in-right\s+200ms/);
    expect(stylesCss).toMatch(/\.tag-editor-drawer[\s\S]*animation:\s*udeck-drawer-in-right\s+200ms/);
    expect(stylesCss).toMatch(/\.mobile-sheet-backdrop[\s\S]*animation:\s*udeck-backdrop-in\s+180ms/);

    const mobileSheetRule = stylesCss.match(/\.mobile-sheet\s*\{([^}]*)\}/);
    expect(mobileSheetRule).not.toBeNull();
    expect(mobileSheetRule?.[1]).toMatch(/animation:\s*udeck-sheet-in-up\s+200ms[^;]*backwards/);
    expect(mobileSheetRule?.[1]).not.toMatch(/animation:[^;]*(forwards|both)/);
    expect(mobileSheetRule?.[1]).not.toContain("backdrop-filter");

    expect(stylesCss).toMatch(/\.mobile-sheet\.is-dragging\s*\{[^}]*animation:\s*none;/);
    expect(stylesCss).toMatch(/@media\s*\(min-width:\s*640px\)\s*\{[\s\S]*\.mobile-sheet\s*\{[^}]*animation-name:\s*udeck-sheet-in-scale;/);

    expect(stylesCss).toContain('[data-slot="drawer-overlay"][data-state="open"]');
    expect(stylesCss).toContain('[data-slot="drawer-overlay"][data-state="closed"]');
    expect(stylesCss).toContain('[data-slot="drawer-content"][data-vaul-drawer-direction="bottom"][data-state="open"]');
    expect(stylesCss).toContain('[data-slot="drawer-content"][data-vaul-drawer-direction="bottom"][data-state="closed"]');
    expect(stylesCss).toContain('[data-slot="drawer-content"][data-vaul-drawer-direction="right"][data-state="open"]');
    expect(stylesCss).toContain('[data-slot="drawer-content"][data-vaul-drawer-direction="right"][data-state="closed"]');
    expect(stylesCss).toContain('[data-slot="drawer-content"][data-vaul-drawer-direction="left"][data-state="open"]');
    expect(stylesCss).toContain('[data-slot="drawer-content"][data-vaul-drawer-direction="top"][data-state="open"]');
  });

  it("defines 160–220ms color transitions on desktop and mobile tab selector CSS classes", () => {
    expect(stylesCss).toMatch(/\.nav-item\s*\{[^}]*background-color\s+180ms/);
    expect(stylesCss).toMatch(/\.nav-item\s+svg\s*\{[^}]*transition:\s*color\s+180ms/);
    expect(stylesCss).toMatch(/\.nav-item\s+small\s*\{[^}]*transition:[^}]*color\s+180ms/);
    expect(themeCss).toMatch(/\.nav-item::before\s*\{[^}]*transition:[^}]*opacity\s+180ms[^}]*transform\s+180ms/);
    expect(themeCss).toMatch(/\.nav-item\.active::before\s*\{[^}]*opacity:\s*1/);
    expect(stylesCss).toMatch(/\.library-view-segment\s*\{[^}]*background-color\s+180ms[^}]*color\s+180ms/);
    expect(mobileCss).toMatch(/\.mobile-seg-tab\s*\{[^}]*background-color\s+180ms[^}]*color\s+180ms/);
  });

  it("disables drawer animations and tab transitions under prefers-reduced-motion: reduce", () => {
    expect(stylesCss).toMatch(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*\.downloads-drawer[\s\S]*\.mobile-sheet[\s\S]*\[data-slot="drawer-content"\][\s\S]*animation:\s*none\s*!important/,
    );
    expect(themeCss).toMatch(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*\.nav-item::before[\s\S]*\.library-view-segment/,
    );
    const mobileReducedMatch = mobileCss.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*)\}\s*$/);
    expect(mobileReducedMatch).not.toBeNull();
    expect(mobileReducedMatch?.[1]).toContain(".mobile-seg-tab");
    expect(mobileReducedMatch?.[1]).toContain(".mobile-bottom-nav button");
    expect(mobileReducedMatch?.[1]).toContain(".mobile-bottom-nav [data-tab-indicator]");
    expect(mobileReducedMatch?.[1]).toContain("transition: none !important;");
    expect(mobileReducedMatch?.[1]).toContain("animation: none !important;");
  });

  it("MobileBottomNav applies transition-colors and keeps persistent animated indicator bars", () => {
    const { rerender } = render(<MobileBottomNav activeTab="chat" onSelect={vi.fn()} />);
    const nav = screen.getByTestId("mobile-bottom-nav");
    const chatBtn = within(nav).getByRole("button", { name: "Chat" });
    const libraryBtn = within(nav).getByRole("button", { name: "Biblioteca" });

    expect(chatBtn.className).toContain("transition-colors");
    expect(chatBtn.className).toContain("duration-200");
    expect(libraryBtn.className).toContain("transition-colors");
    expect(libraryBtn.className).toContain("duration-200");

    const chatIndicator = nav.querySelector('[data-tab-indicator="chat"]');
    const libIndicator = nav.querySelector('[data-tab-indicator="library"]');
    expect(chatIndicator).toHaveAttribute("data-active", "true");
    expect(libIndicator).toHaveAttribute("data-active", "false");
    expect(chatIndicator?.className).toContain("duration-200");

    rerender(<MobileBottomNav activeTab="library" onSelect={vi.fn()} />);
    expect(nav.querySelector('[data-tab-indicator="chat"]')).toHaveAttribute("data-active", "false");
    expect(nav.querySelector('[data-tab-indicator="library"]')).toHaveAttribute("data-active", "true");
  });

  it("MobileLibraryControls applies transition-colors and duration-200 to selector pills", () => {
    render(
      <MobileLibraryControls
        searchDraft=""
        onSearchChange={vi.fn()}
        activeGroupCount={0}
        onOpenFilters={vi.fn()}
        sortLabel="Recentes"
        onOpenSort={vi.fn()}
        viewMode="list"
        onViewModeChange={vi.fn()}
        incompleteCount={2}
        onClickIncompleteTags={vi.fn()}
        summaryText="10 faixas"
        loading={false}
        canPlayFiltered={false}
        collapsed={false}
        onToggleSelectionMode={vi.fn()}
        selectedCount={0}
        onEditSelected={vi.fn()}
        onClearSelected={vi.fn()}
        onOpenImportSelection={vi.fn()}
      />,
    );

    for (const label of ["Filtros", "Recentes", "Lista", "Álbuns", "Artistas", "Grade", "Selecionar", "2 tags", "Importar .udeck"]) {
      const btn = screen.getByRole("button", { name: new RegExp(label) });
      expect(btn.className).toContain("transition-colors");
      expect(btn.className).toContain("duration-200");
    }
  });

  it("MobileSheet marks is-dragging while dragging the handle and clears it on pointerup", () => {
    render(
      <MobileSheet open={true} onClose={vi.fn()} title="Teste sheet">
        <div>Conteúdo</div>
      </MobileSheet>,
    );

    const sheet = screen.getByTestId("mobile-sheet");
    expect(sheet.className).not.toContain("is-dragging");

    const handle = screen.getByRole("button", { name: "Expandir painel" });
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientY: 100 });
    expect(sheet.className).toContain("is-dragging");

    fireEvent.pointerUp(handle, { pointerId: 1, clientY: 100 });
    expect(sheet.className).not.toContain("is-dragging");
  });

  it("App Organizar tablist applies transition-colors and duration-200 to tab buttons", async () => {
    render(<App initialEngineMode="demo" engineOverride={{ ...mockEngine }} />);
    const navBtn = screen.getByRole("button", { name: /Organizar/i });
    fireEvent.click(navBtn);

    const tablist = await screen.findByRole("tablist", { name: "Organizar biblioteca" });
    const tabs = within(tablist).getAllByRole("tab");
    expect(tabs.length).toBeGreaterThanOrEqual(3);
    for (const tab of tabs) {
      expect(tab.className).toContain("transition-colors");
      expect(tab.className).toContain("duration-200");
    }
  });
});
