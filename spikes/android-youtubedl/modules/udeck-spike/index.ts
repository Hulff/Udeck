import { requireNativeModule } from 'expo-modules-core';

const NativeModule = requireNativeModule('UdeckSpike');

export async function initAndUpdateYoutubeDL(): Promise<{ status: string; elapsedMs: number }> {
  return await NativeModule.initAndUpdateYoutubeDL();
}

export async function downloadM4aWithTags(url: string, outputDir: string): Promise<{ exitCode: number; outputDir: string; elapsedMs: number; stdoutTail: string }> {
  return await NativeModule.downloadM4aWithTags(url, outputDir);
}

export async function moveToSafTrash(treeUri: string, sourceFileUri: string): Promise<{ mode: string; trashUri: string; steps: string[] }> {
  return await NativeModule.moveToSafTrash(treeUri, sourceFileUri);
}
