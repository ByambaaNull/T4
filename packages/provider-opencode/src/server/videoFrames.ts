// oxlint-disable effecttsgo/node-builtin-import -- ffmpeg runs in a plain Promise so one AbortSignal bounds the whole video.
/**
 * Turns an attached video into still pictures, for models that read images but not video.
 * Uses the machine's own ffmpeg; without it the prompt still names the video's saved path.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const VIDEO_FRAME_COUNT = 8;
const FRAME_MAX_WIDTH = 1024;
/** For the whole video: the message waits for its pictures. */
const TIME_LIMIT_MS = 60_000;
// A media file can point at other files or URLs; only the attachment itself may be read.
const LOCAL_ONLY = ["-protocol_whitelist", "file"] as const;

export interface VideoFrame {
  readonly path: string;
  readonly name: string;
}

export class VideoFramesError extends Schema.TaggedError<VideoFramesError>()("VideoFramesError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export function isVideoMimeType(mimeType: string): boolean {
  return mimeType.trim().toLowerCase().startsWith("video/");
}

/** Windows looks for a program in `cwd` before PATH, so `cwd` must never be a project folder. */
function run(
  command: string,
  args: ReadonlyArray<string>,
  options: { readonly signal: AbortSignal; readonly cwd: string },
): Promise<string> {
  return new Promise((resolve, reject) => {
    NodeChildProcess.execFile(
      command,
      [...args],
      { ...options, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
}

/** Evenly spaced moments, each in the middle of its slice, so black first frames are avoided. */
export function videoFrameTimes(durationSeconds: number, count = VIDEO_FRAME_COUNT): number[] {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return [0];
  return Array.from({ length: count }, (_, index) => ((index + 0.5) * durationSeconds) / count);
}

async function videoDuration(
  path: string,
  options: { readonly signal: AbortSignal; readonly cwd: string },
): Promise<number> {
  const probe = (...entries: ReadonlyArray<string>) =>
    run("ffprobe", ["-v", "error", ...LOCAL_ONLY, ...entries, "-of", "csv=p=0", path], options);
  const stored = Number.parseFloat(await probe("-show_entries", "format=duration"));
  if (Number.isFinite(stored)) return stored;
  // Browser and screen recordings often store no length; the last picture's time gives it.
  const times = await probe("-select_streams", "v:0", "-show_entries", "packet=pts_time");
  return times
    .split("\n")
    .map((line) => Number.parseFloat(line))
    .reduce((last, time) => (time > last ? time : last), 0);
}

export const extractVideoFrames = Effect.fn("extractVideoFrames")(function* (input: {
  readonly path: string;
  readonly name: string;
}) {
  return yield* Effect.tryPromise({
    try: async (interrupted): Promise<ReadonlyArray<VideoFrame>> => {
      const signal = AbortSignal.any([interrupted, AbortSignal.timeout(TIME_LIMIT_MS)]);
      const stat = await NodeFSP.stat(input.path);
      const key = NodeCrypto.createHash("sha256")
        .update(`${input.path}\n${stat.size}\n${stat.mtimeMs}`)
        .digest("hex")
        .slice(0, 24);
      const directory = NodePath.join(NodeOS.tmpdir(), "t4-video-frames", key);
      await NodeFSP.mkdir(directory, { recursive: true });
      const options = { signal, cwd: directory };
      const duration = await videoDuration(input.path, options);
      const frames: Array<VideoFrame> = [];
      for (const [index, seconds] of videoFrameTimes(duration).entries()) {
        const framePath = NodePath.join(directory, `frame-${index + 1}.jpg`);
        const saved = () =>
          NodeFSP.stat(framePath).then(
            (file) => file.size > 0,
            () => false,
          );
        if (!(await saved())) {
          // Renamed once whole, so a stopped ffmpeg never leaves half a picture to be reused.
          const partial = NodePath.join(directory, `${NodeCrypto.randomUUID()}.jpg`);
          await run(
            "ffmpeg",
            [
              "-v",
              "error",
              "-y",
              ...LOCAL_ONLY,
              "-ss",
              seconds.toFixed(3),
              "-i",
              input.path,
              "-frames:v",
              "1",
              "-vf",
              `scale='min(${FRAME_MAX_WIDTH},iw)':-2`,
              "-q:v",
              "4",
              partial,
            ],
            options,
          );
          await NodeFSP.rename(partial, framePath).catch((error: NodeJS.ErrnoException) => {
            // Seeking past the last picture succeeds without writing a file.
            if (error.code !== "ENOENT") throw error;
          });
        }
        if (await saved()) {
          frames.push({ path: framePath, name: `${input.name} at ${seconds.toFixed(1)}s.jpg` });
        }
      }
      if (frames.length === 0) throw new Error("ffmpeg produced no pictures");
      return frames;
    },
    catch: (cause) =>
      new VideoFramesError({ message: `Couldn't read pictures from ${input.name}.`, cause }),
  });
});

/** The frames, or none with a logged reason: a video must never block the message itself. */
export const videoFramesOrNone = (input: { readonly path: string; readonly name: string }) =>
  extractVideoFrames(input).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Sending a video by its path only; is ffmpeg installed?", {
        video: input.name,
        cause: error.cause,
      }).pipe(Effect.as([] as ReadonlyArray<VideoFrame>)),
    ),
  );
