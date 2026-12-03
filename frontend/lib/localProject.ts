import { captureAudioFromVideo } from './audioCapture';
import { createAudioProject, type ProjectRecord } from './projects';
import type { TransferProgress } from './uploadRequest';

export type LocalProjectStage = 'extracting' | 'uploading-audio';

/** Keeps the source video local and creates the project by uploading extracted audio only. */
export async function createProjectFromLocalFile(
  video: File,
  language: string,
  style: string,
  onStage: (stage: LocalProjectStage, progress: number, transfer?: TransferProgress) => void,
): Promise<ProjectRecord> {
  let audio: File;
  try {
    audio = (await captureAudioFromVideo(video, ({ progress }) => onStage('extracting', progress))).file;
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'The browser could not extract audio.';
    throw new Error(`Audio extraction failed. The video was not uploaded. ${reason}`);
  }

  return createAudioProject(video, audio, language, style, (progress) => onStage('uploading-audio', progress.percent, progress));
}
