import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { YouTubeEmbedPreview } from "../src/components/YouTubeEmbedPreview";

describe("YouTube audio preview errors", () => {
  it("shows safe age restriction guidance and keeps the video fallback available", async () => {
    const audioError =
      "O YouTube exige confirmação de idade para esta faixa. Verifique no YouTube se a conta configurada no Udeck consegue reproduzi-la. As configurações de cookies são carregadas quando o Udeck inicia; reinicie o app após atualizá-las.";

    render(
      <YouTubeEmbedPreview
        candidateId="candidate-age-gated"
        getCandidateAudioPreview={vi.fn(async () => {
          throw new Error(audioError);
        })}
        getCandidateEmbed={vi.fn(async () => ({
          embed_url: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?rel=0",
        }))}
      />,
    );

    expect(await screen.findByTestId("candidate-audio-error")).toHaveTextContent(audioError);
    fireEvent.click(screen.getByRole("button", { name: "Ver vídeo no YouTube" }));
    expect(await screen.findByTitle("Prévia no YouTube")).toBeInTheDocument();
  });

  it("uses compact audio panel and result spacing hooks", async () => {
    vi.stubGlobal("URL", {
      createObjectURL: vi.fn(() => "blob:preview"),
      revokeObjectURL: vi.fn(),
    });
    const { container } = render(
      <YouTubeEmbedPreview
        candidateId="candidate-compact"
        getCandidateAudioPreview={vi.fn(async () => new Blob(["audio"]))}
      />,
    );

    await waitFor(() => {
      expect(container.querySelector(".youtube-embed-preview")).toBeInTheDocument();
      expect(container.querySelector(".youtube-audio-preview-panel")).toBeInTheDocument();
    });
    expect(screen.getByRole("slider", { name: "Progresso da prévia de áudio" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tocar prévia" })).toBeInTheDocument();
    vi.unstubAllGlobals();
  });
});
