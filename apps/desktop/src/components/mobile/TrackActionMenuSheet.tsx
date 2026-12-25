import type { Track } from "@udeck/contracts";
import {
  Heart,
  Image as ImageIcon,
  ListPlus,
  Pencil,
  Play,
  RefreshCw,
  Sparkles,
  Trash2,
} from "lucide-react";
import { ActionMenuItem, ActionMenuSection } from "./ActionMenu";
import { MobileSheet } from "./MobileSheet";

export interface TrackActionMenuSheetProps {
  track: Track | null;
  isFavorite: boolean;
  onClose: () => void;
  onEnqueueTracks?: (trackIds: string[], mode: "next" | "end") => void;
  onToggleFavorite: (trackId: string) => void;
  onEditTags: (track: Track) => void;
  onEditClassification?: (track: Track) => void;
  onNormalize: (track: Track) => void;
  onChangeCover?: (track: Track) => void;
  onReplaceTrack?: (track: Track) => void;
  onRequestRemoveMissing?: (track: Track) => void;
  onRequestTrashTracks?: (tracks: Track[]) => void;
}

export function TrackActionMenuSheet({
  track,
  isFavorite,
  onClose,
  onEnqueueTracks,
  onToggleFavorite,
  onEditTags,
  onEditClassification,
  onNormalize,
  onChangeCover,
  onReplaceTrack,
  onRequestRemoveMissing,
  onRequestTrashTracks,
}: TrackActionMenuSheetProps) {
  const isMissing = track?.status === "missing";

  return (
    <MobileSheet
      open={Boolean(track)}
      onClose={onClose}
      title={track?.title}
      subtitle={track?.artist || "Artista desconhecido"}
      testId="track-action-menu-sheet"
    >
      {track && (
        <div className="flex flex-col pb-2">
          {onEnqueueTracks && !isMissing && (
            <ActionMenuSection title="Reprodução">
              <ActionMenuItem
                icon={<Play size={18} />}
                label="Tocar a seguir"
                description="Entra logo após a atual"
                testId="track-menu-play-next"
                onClick={() => {
                  onEnqueueTracks([track.id], "next");
                  onClose();
                }}
              />
              <ActionMenuItem
                icon={<ListPlus size={18} />}
                label="Adicionar à fila"
                description="Vai para o fim"
                testId="track-menu-add-queue"
                onClick={() => {
                  onEnqueueTracks([track.id], "end");
                  onClose();
                }}
              />
            </ActionMenuSection>
          )}

          <ActionMenuSection
            title="Organização"
            className={onEnqueueTracks && !isMissing ? "border-t border-border" : undefined}
          >
            <ActionMenuItem
              icon={<Heart size={18} className={isFavorite ? "fill-current text-accent" : undefined} />}
              label={isFavorite ? "Desfavoritar" : "Favoritar"}
              description="Marca nos favoritos (só biblioteca)"
              testId="track-menu-favorite"
              onClick={() => {
                onToggleFavorite(track.id);
                onClose();
              }}
            />
            <ActionMenuItem
              icon={<Pencil size={18} />}
              label="Editar informações"
              description="Título, artistas, álbum, ano, faixa, disco"
              testId="track-menu-edit-tags"
              onClick={() => {
                const target = track;
                onClose();
                onEditTags(target);
              }}
            />
            {onEditClassification && (
              <ActionMenuItem
                icon={<Sparkles size={18} />}
                label="Classificação e etiquetas"
                description="Gênero e etiquetas (só biblioteca)"
                testId="track-menu-edit-classification"
                onClick={() => {
                  const target = track;
                  onClose();
                  onEditClassification(target);
                }}
              />
            )}
            <ActionMenuItem
              icon={<Sparkles size={18} />}
              label="Normalizar"
              description="Corrige nomes, com prévia (altera o arquivo)"
              infoText="Limpa ruídos do título (ex.: Official Audio, numeração), sugere ajustes e mostra comparação antes/depois antes de gravar no arquivo."
              testId="track-menu-normalize"
              onClick={() => {
                const target = track;
                onClose();
                onNormalize(target);
              }}
            />
            {onChangeCover && !isMissing && (
              <ActionMenuItem
                icon={<ImageIcon size={18} />}
                label="Alterar capa"
                description="Online ou do aparelho (altera o arquivo)"
                testId="track-menu-change-cover"
                onClick={() => {
                  const target = track;
                  onClose();
                  onChangeCover(target);
                }}
              />
            )}
          </ActionMenuSection>

          {onReplaceTrack && !isMissing && (
            <ActionMenuSection title="Arquivo" className="border-t border-border">
              <ActionMenuItem
                icon={<RefreshCw size={18} />}
                label="Sincronizar"
                description="Escolhe e baixa uma nova versão, que substitui a atual"
                infoText="Abre a busca para você escolher e baixar uma nova versão da faixa. Após validar o novo arquivo, a versão antiga vai para a lixeira (.trash), mantendo favorito, etiquetas e posição na fila."
                testId="track-menu-sync"
                onClick={() => {
                  const target = track;
                  onClose();
                  onReplaceTrack(target);
                }}
              />
            </ActionMenuSection>
          )}

          {(isMissing || onRequestTrashTracks) && (
            <div className="mt-1 border-t border-border pt-1">
              <ActionMenuItem
                icon={<Trash2 size={18} />}
                label="Excluir"
                description={isMissing ? "Remove da biblioteca" : "Envia para a lixeira"}
                variant="danger"
                testId="track-menu-delete"
                onClick={() => {
                  const target = track;
                  onClose();
                  if (isMissing) {
                    onRequestRemoveMissing?.(target);
                  } else {
                    onRequestTrashTracks?.([target]);
                  }
                }}
              />
            </div>
          )}
        </div>
      )}
    </MobileSheet>
  );
}
