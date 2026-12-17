import { z } from "zod";

export const FolderPickerModeSchema = z.enum(["native", "saf"]);
export type FolderPickerMode = z.infer<typeof FolderPickerModeSchema>;

export const MprisOverrideModeSchema = z.enum(["auto", "force_on", "force_off"]);
export type MprisOverrideMode = z.infer<typeof MprisOverrideModeSchema>;

export const RuntimeCapabilitiesSchema = z.object({
  llm: z.boolean(),
  externalMpd: z.boolean(),
  mprisOverride: z.boolean(),
  ytdlpUpdate: z.boolean(),
  folderPicker: FolderPickerModeSchema,
});

export type RuntimeCapabilities = z.infer<typeof RuntimeCapabilitiesSchema>;

export const DEFAULT_DESKTOP_CAPABILITIES: RuntimeCapabilities = {
  llm: true,
  externalMpd: false,
  mprisOverride: false,
  ytdlpUpdate: true,
  folderPicker: "native",
};

export const DEFAULT_ANDROID_CAPABILITIES: RuntimeCapabilities = {
  llm: false,
  externalMpd: false,
  mprisOverride: false,
  ytdlpUpdate: true,
  folderPicker: "saf",
};
