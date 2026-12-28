// oxlint-disable effecttsgo/node-builtin-import -- makes real video files with ffmpeg.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  extractVideoFrames,
  isVideoMimeType,
  VIDEO_FRAME_COUNT,
  videoFramesOrNone,
  videoFrameTimes,
} from "./videoFrames.ts";

const hasFfmpeg = NodeChildProcess.spawnSync("ffmpeg", ["-version"]).status === 0;

describe("video frames", () => {
  it("spreads the moments over the video", () => {
    NodeAssert.deepEqual(videoFrameTimes(8, 4), [1, 3, 5, 7]);
    NodeAssert.deepEqual(videoFrameTimes(Number.NaN), [0]);
    NodeAssert.equal(isVideoMimeType("Video/MP4"), true);
    NodeAssert.equal(isVideoMimeType("image/png"), false);
  });

  it.effect("sends no pictures, without failing, for a file that isn't a video", () =>
    Effect.gen(function* () {
      const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t4-video-"));
      const path = NodePath.join(directory, "broken.mp4");
      NodeFS.writeFileSync(path, "not a video");
      NodeAssert.deepEqual(yield* videoFramesOrNone({ path, name: "broken.mp4" }), []);
    }),
  );

  it.effect.skipIf(!hasFfmpeg)("reads real JPEG pictures from a real video", () =>
    Effect.gen(function* () {
      const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t4-video-"));
      const path = NodePath.join(directory, "clip.mp4");
      const made = NodeChildProcess.spawnSync("ffmpeg", [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc=duration=4:size=1600x900:rate=10",
        path,
      ]);
      NodeAssert.equal(made.status, 0, String(made.stderr));
      const frames = yield* extractVideoFrames({ path, name: "clip.mp4" });
      NodeAssert.equal(frames.length, VIDEO_FRAME_COUNT);
      NodeAssert.equal(frames[0]!.name, "clip.mp4 at 0.3s.jpg");
      // A recording that stores no length, as browsers and screen recorders write them.
      const live = NodePath.join(directory, "live.webm");
      const recorded = NodeChildProcess.spawnSync("ffmpeg", [
        "-v",
        "error",
        "-i",
        path,
        "-c:v",
        "libvpx",
        "-live",
        "1",
        "-f",
        "webm",
        live,
      ]);
      NodeAssert.equal(recorded.status, 0, String(recorded.stderr));
      NodeAssert.equal(
        (yield* extractVideoFrames({ path: live, name: "live.webm" })).length,
        VIDEO_FRAME_COUNT,
      );
      for (const frame of frames) {
        NodeAssert.equal(NodeFS.readFileSync(frame.path).subarray(0, 3).toString("hex"), "ffd8ff");
      }
    }),
  );
});
