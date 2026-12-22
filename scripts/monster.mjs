// What Model 7 sounds like once it is properly awake.
//
// The voice comes from ElevenLabs like everybody else's. This takes that clip and
// stacks it: the voice itself pitched down, a second one an octave under it, a
// third slightly sharp and late so it never quite agrees with itself, a whisper on
// top, and a reversed echo that arrives BEFORE the words do. That last one is the
// frightening part: you hear it breathe in the line it is about to say.
//
// level 1 is the thing talking in the booth. level 4 is the thing coming up the stairs.

import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";

const SR = 44100;

/**
 * The Demon voice sometimes comes back silent, or nearly. The bad take is then
 * cached and stays bad for good. Render, listen, and throw it away if it is empty.
 * renderOne returns a file path or null.
 */
export async function audibleTake(renderOne, ffmpeg = "ffmpeg", tries = 4) {
  let file = null;
  for (let i = 0; i < tries; i++) {
    file = await renderOne();
    if (!file) return null;
    const r = spawnSync(ffmpeg, ["-hide_banner", "-i", file, "-af", "volumedetect", "-f", "null", "-"], { encoding: "utf8" });
    const mean = Number(String(r.stderr).split("mean_volume:")[1]?.trim().split(" ")[0]);
    // No reading means no ffmpeg to ask, which is not the take's fault.
    if (!Number.isFinite(mean) || mean > -28) return file;
    console.error("a Model 7 take came back at " + mean + " dB, asking again");
    if (i < tries - 1) rmSync(file, { force: true });
  }
  return file;
}

/** An ffmpeg filter graph from [in] to [out]. Lead is the seconds of reversed echo before the words. */
export function monsterGraph(level = 1, { input = "0:a", output = "out", tempo = null, clear = 0.9 } = {}) {
  const L = Math.max(1, Math.min(4, level));
  const pitch = [0.88, 0.82, 0.77, 0.7][L - 1]; // the body
  const under = [0.3, 0.45, 0.6, 0.8][L - 1]; // the octave below
  const wrong = [0.18, 0.32, 0.45, 0.6][L - 1]; // the one that disagrees
  const breath = [0.12, 0.2, 0.3, 0.4][L - 1]; // the whisper
  const swell = [0.35, 0.6, 0.9, 1.2][L - 1]; // the reversed echo
  const drive = [1.3, 1.8, 2.6, 3.4][L - 1];
  const lead = MONSTER_LEAD;
  const p = (r, tempo = 1) => `rubberband=pitch=${r}:tempo=${tempo}:formant=shifted`;
  const slow = tempo ?? [1.18, 1.15, 1.12, 1.08][L - 1];
  return [
    // Level the take first. ElevenLabs returns some takes of this voice nearly silent,
    // and without this one of the three awakenings simply was not there.
    `[${input}]silenceremove=start_periods=1:start_threshold=-60dB,loudnorm=I=-18:TP=-2:LRA=7,aresample=${SR},aformat=sample_fmts=fltp:channel_layouts=mono,${p(1, slow)},apad=pad_dur=1.8,asplit=6[a][b][c][d][e][g]`,
    // One layer stays clear enough to understand. A threat you cannot make out is just noise.
    `[g]${p(pitch * 1.02)},highpass=f=500,lowpass=f=6500,acompressor=threshold=0.08:ratio=5:makeup=2,volume=${clear}[clear]`,
    `[a]${p(pitch)},volume=${drive},asoftclip=type=tanh,volume=0.8[body]`,
    `[b]${p(pitch / 2)},lowpass=f=420,volume=${under * 2.2}[under]`,
    `[c]${p(pitch * 1.06)},vibrato=f=5.5:d=0.25,adelay=38,volume=${wrong}[wrong]`,
    `[d]highpass=f=2600,tremolo=f=11:d=0.7,adelay=16,volume=${breath * 2}[breath]`,
    // Reverse, smear forwards, reverse back: the echo now runs up to the word.
    `[e]${p(pitch)},areverse,aecho=0.8:0.9:140|290|470|700:0.6|0.5|0.4|0.3,areverse,lowpass=f=1800,volume=${swell}[swell]`,
    `[body][clear][under][wrong][breath]amix=inputs=5:duration=longest:normalize=0,adelay=${Math.round(lead * 1000)}[words]`,
    `[swell]adelay=${Math.round((lead - 0.45) * 1000)}[pre]`,
    `[words][pre]amix=inputs=2:duration=longest:normalize=0,aecho=0.85:0.75:97|211|389|611:0.3|0.22|0.16|0.1,highpass=f=28,alimiter=limit=0.9[${output}]`,
  ].join(";");
}

/** Seconds between the start of the processed clip and the first word. */
export const MONSTER_LEAD = 0.7;
