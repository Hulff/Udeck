import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Track } from "@udeck/contracts";
import { TrackClassificationSheet } from "../src/components/mobile/TrackClassificationSheet";

afterEach(() => {
  cleanup();
});

const baseTrack: Track = {
  id: "tr-1",
  title: "Dreams",
  artist: "Fleetwood Mac",
  album: "Rumours",
  year: 1977,
  duration_sec: 257,
  format: "flac",
  bitrate_kbps: 1000,
  file_size_bytes: 25_000_000,
  path: "/music/dreams.flac",
  genre: "Rock",
  labels: ["Favoritas"],
};

describe("TrackClassificationSheet suggestions", () => {
  it("shows clickable existing genre and label suggestions excluding already selected values", () => {
    const onSave = vi.fn(async () => {});
    render(
      <TrackClassificationSheet
        track={baseTrack}
        existingGenres={["Rock", "Indie", "MPB"]}
        existingLabels={["Favoritas", "Viagem", "Noturna"]}
        onClose={vi.fn()}
        onSave={onSave}
      />,
    );

    // Already selected genre/label should not appear as suggestion chips
    expect(screen.queryByTestId("genre-suggestion-rock")).not.toBeInTheDocument();
    expect(screen.queryByTestId("label-suggestion-favoritas")).not.toBeInTheDocument();

    const indieBtn = screen.getByTestId("genre-suggestion-indie");
    const viagemBtn = screen.getByTestId("label-suggestion-viagem");
    expect(indieBtn).toBeInTheDocument();
    expect(viagemBtn).toBeInTheDocument();

    fireEvent.click(indieBtn);
    expect(screen.getByLabelText("Gênero")).toHaveValue("Indie");
    expect(screen.queryByTestId("genre-suggestion-indie")).not.toBeInTheDocument();
    expect(screen.getByTestId("genre-suggestion-rock")).toBeInTheDocument();

    fireEvent.click(viagemBtn);
    expect(screen.queryByTestId("label-suggestion-viagem")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remover etiqueta Viagem" })).toBeInTheDocument();
  });
});
