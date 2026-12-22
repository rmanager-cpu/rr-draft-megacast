// The cold open: worried voices over church bells, Model 7 waking up, the scream.
//
//   node scripts/cold-open.mjs booth/recaps/2026-cold-open-model-7.md out.mp3
//   node scripts/cold-open.mjs <script.md> --dry
//
// The script is one speech per line, SPEAKER: text. Speakers are in coldOpen.cast
// in data/show.config.json. "Model 7" gets the monster treatment, worse each time.
//
// A real recording goes in as a line of its own, and plays in that spot:
//
//   [CLIP data/clips/audio/hearing.mp3]
//   [CLIP data/clips/audio/hearing.mp3 12.5 6]     start at 12.5s, take 6s
//
// Real people are only ever heard in real recordings. The invented voices are invented.
//
// The scream is data/audio/cache/scream.mp3, the show's own, if it is on this
// machine. If it is not, one is made with ElevenLabs sound effects and kept as
// scream-made.mp3, so it never replaces the original.

import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { loadEnv } from "./env.mjs";
import { createVoice } from "../server/booth-voice.mjs";
import { writeBells } from "./bells.mjs";
import { audibleTake, monsterGraph, MONSTER_LEAD } from "./monster.mjs";

const args = process.argv.slice(2);
const dry = args.includes("--dry");
const [scriptPath, outArg] = args.filter((a) => !a.startsWith("--"));
if (!scriptPath || !existsSync(scriptPath)) {
  console.error("usage: node scripts/cold-open.mjs <script.md> [out.mp3] [--dry]");
  process.exit(2);
}

const cfg = JSON.parse(readFileSync("data/show.config.json", "utf8"));
const co = cfg.coldOpen ?? {};
const loose = (s) => String(s).toUpperCase().replace(/[^A-Z0-9]/g, "");
const cast = new Map((co.cast ?? []).map((c) => [loose(c.name), c]));

const items = [];
for (const raw of readFileSync(scriptPath, "utf8").split(/\r?\n/)) {
  const line = raw.trim();
  const clip = line.match(/^\[CLIP\s+(\S+)(?:\s+([0-9.]+))?(?:\s+([0-9.]+))?\]$/i);
  if (clip) {
    items.push({ kind: "clip", file: clip[1], from: Number(clip[2] ?? 0), take: clip[3] ? Number(clip[3]) : null });
    continue;
  }
  const said = line.match(/^([A-Za-z][A-Za-z0-9 ]{0,20}?)\s*:\s*(.+)$/);
  if (said && cast.has(loose(said[1]))) {
    const who = cast.get(loose(said[1]));
    items.push({ kind: who.monster ? "monster" : "voice", who, text: said[2] });
  }
}
if (!items.length) {
  console.error("nothing to play. Speakers are: " + [...cast.values()].map((c) => c.name).join(", "));
  process.exit(2);
}
if (dry) {
  for (const i of items) console.log(i.kind.padEnd(8), i.kind === "clip" ? i.file : i.who.name + ": " + i.text);
  console.log(items.reduce((n, i) => n + (i.text?.length ?? 0), 0) + " characters. Nothing was rendered.");
  process.exit(0);
}

const env = loadEnv();
const voices = { ...cfg.voices };
for (const c of cast.values()) if (c.voiceId) voices["cold-" + loose(c.name)] = c.voiceId;
const voice = createVoice({ apiKey: env.ELEVENLABS_API_KEY, voices, onWarn: (w) => console.error("voice:", w) });
// A cast member can ask for another ElevenLabs model. eleven_v3 takes directions in
// square brackets, which is how somebody gets to be properly frightened.
const byModel = new Map();
function voiceFor(who) {
  if (!who.model) return voice;
  if (!byModel.has(who.model)) byModel.set(who.model, createVoice({ apiKey: env.ELEVENLABS_API_KEY, voices, modelId: who.model, onWarn: (w) => console.error("voice:", w) }));
  return byModel.get(who.model);
}
const spokenBy = new Map();
/** The line as sent: the nth direction for a voice's nth line, the last one from then on. */
function directed(it) {
  const n = spokenBy.get(it.who) ?? 0;
  spokenBy.set(it.who, n + 1);
  const d = it.who.direction;
  return d?.length ? d[Math.min(n, d.length - 1)] + " " + it.text : it.text;
}
if (!env.ELEVENLABS_API_KEY) {
  console.error("ELEVENLABS_API_KEY is not set");
  process.exit(1);
}

const work = join(tmpdir(), "rr-cold-" + process.pid);
mkdirSync(work, { recursive: true });
const ff = process.env.FFMPEG || "ffmpeg";
function run(a) {
  const r = spawnSync(ff, ["-y", "-loglevel", "error", ...a], { stdio: ["ignore", "inherit", "inherit"] });
  if (r.status !== 0) {
    console.error("ffmpeg failed: " + (r.error?.message ?? "see above"));
    process.exit(1);
  }
}
const lengthOf = (f) =>
  Number(spawnSync(ff.replace(/ffmpeg(\.exe)?$/i, "ffprobe$1"), ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f], { encoding: "utf8" }).stdout);

// Where each voice was "recorded". Every fragment should sound like a different room.
const ROOMS = {
  hearing: "highpass=f=180,lowpass=f=5200,aecho=0.8:0.5:60|130:0.25|0.15",
  tv: "highpass=f=320,lowpass=f=4200,acompressor=threshold=0.1:ratio=6",
  phone: "highpass=f=420,lowpass=f=2900,acrusher=bits=9:mix=0.25,volume=1.3",
  tape: "highpass=f=140,lowpass=f=3800,vibrato=f=0.8:d=0.04",
  house: "highpass=f=150,aecho=0.8:0.6:45|120|260|430:0.3|0.25|0.18|0.12",
  church: "highpass=f=110,lowpass=f=6000,aecho=0.8:0.7:110|240|410|680:0.4|0.32|0.25|0.18",
  clean: "anull",
};

// ------------------------------------------------------------ every piece, dry
let nth = 0;
for (const [n, it] of items.entries()) {
  const f = join(work, `p${n}.wav`);
  if (it.kind === "clip") {
    if (!existsSync(it.file)) {
      console.error("no such clip, skipping it: " + it.file);
      continue;
    }
    run(["-ss", String(it.from), ...(it.take ? ["-t", String(it.take)] : []), "-i", it.file, "-af", "aresample=44100,aformat=channel_layouts=mono,loudnorm=I=-18:TP=-2,aresample=44100", f]);
  } else {
    const words = directed(it);
    const one = async () => {
      const r = await voiceFor(it.who).render(words, { voice: it.who.voiceId ? "cold-" + loose(it.who.name) : it.who.voice, timeoutMs: 30000 });
      return r ? join(voice.dir, r.url.split("/").pop()) : null;
    };
    const src = it.kind === "monster" ? await audibleTake(one, ff) : await one();
    if (!src) {
      console.error("could not render " + it.who.name + ", stopping so a line is not silently lost");
      process.exit(1);
    }
    if (it.kind === "monster") {
      nth++;
      run(["-i", src, "-filter_complex", monsterGraph(nth), "-map", "[out]", "-ar", "44100", f]);
    } else {
      run(["-i", src, "-af", `aresample=44100,aformat=channel_layouts=mono,${ROOMS[it.who.room] ?? "anull"},loudnorm=I=-19:TP=-2,aresample=44100`, f]);
    }
  }
  it.out = f;
  it.len = lengthOf(f);
  process.stdout.write(".");
}
console.log("");

// ------------------------------------------------------------------ the timing
// Fragments crowd each other more as it goes: the gaps shrink and then overlap.
const placed = items.filter((i) => i.out);
let t = co.leadSeconds ?? 3.5;
const cues = [];
placed.forEach((it, n) => {
  const through = n / Math.max(1, placed.length - 1);
  if (it.kind === "monster") {
    cues.push({ ...it, at: t - 0.2 });
    // The next voice comes in over its tail, not after it.
    t += MONSTER_LEAD + Math.max(1.6, it.len - MONSTER_LEAD - 2.2);
  } else {
    cues.push({ ...it, at: t });
    // Alone and asking a question: let the silence answer before anything else does.
    t += it.len + (it.who?.room === "house" ? 0.7 : 0.55 - 0.8 * through);
  }
});
const screamAt = cues.at(-1).kind === "monster" ? cues.at(-1).at + cues.at(-1).len - 1.6 : t;

// ------------------------------------------------------------------ the scream
let scream = join("data", "audio", "cache", "scream.mp3");
if (!existsSync(scream)) {
  scream = join("data", "audio", "cache", "scream-made.mp3");
  if (!existsSync(scream)) {
    const r = await fetch("https://api.elevenlabs.io/v1/sound-generation", {
      method: "POST",
      headers: { "xi-api-key": env.ELEVENLABS_API_KEY, "content-type": "application/json" },
      body: JSON.stringify({ text: co.screamPrompt ?? "a single terrified human scream, sudden, horror film", duration_seconds: 3.5, prompt_influence: 0.6 }),
    });
    if (r.ok) writeFileSync(scream, Buffer.from(await r.arrayBuffer()));
    else {
      console.error("scream: HTTP " + r.status + " " + (await r.text()).slice(0, 200));
      scream = null;
    }
  }
}
const screamLen = scream ? Math.min(4, lengthOf(scream)) : 0;

// --------------------------------------------------------------------- the mix
const bed = join(work, "bells.wav");
writeBells(bed, screamAt + 2);
const inputs = ["-i", bed];
const f = [
  // The bells sink in pitch very slightly under the voices and stop dead at the scream.
  `[0:a]atrim=0:${screamAt.toFixed(3)},volume='0.55+0.5*t/${screamAt.toFixed(3)}':eval=frame[bed]`,
];
cues.forEach((c, n) => {
  inputs.push("-i", c.out);
  f.push(`[${n + 1}:a]volume=${c.kind === "monster" ? 1.7 : 0.95},atrim=0:${Math.max(0.1, screamAt - c.at).toFixed(3)},adelay=${Math.round(c.at * 1000)}[c${n}]`);
});
let mix = "[bed]" + cues.map((_, n) => `[c${n}]`).join("");
let count = cues.length + 1;
if (scream) {
  inputs.push("-i", scream);
  // A hard cut at the end, not a fade. The silence afterwards is part of it.
  f.push(`[${cues.length + 1}:a]aresample=44100,aformat=channel_layouts=mono,atrim=0:${screamLen},volume=1.6,alimiter=limit=0.97,adelay=${Math.round(screamAt * 1000)}[scr]`);
  mix += "[scr]";
  count++;
}
f.push(`${mix}amix=inputs=${count}:duration=longest:normalize=0,alimiter=limit=0.95,apad=pad_dur=1.2[out]`);
const out = resolve(outArg ?? "out/cold-open.mp3");
mkdirSync(dirname(out), { recursive: true });
run([...inputs, "-filter_complex", f.join(";"), "-map", "[out]", "-ar", "44100", "-b:a", "128k", out]);
rmSync(work, { recursive: true, force: true });
for (const c of cues) console.log(c.at.toFixed(1).padStart(6) + "s  " + (c.kind === "clip" ? "CLIP " + c.file : c.who.name + ": " + c.text));
console.log(screamAt.toFixed(1).padStart(6) + "s  SCREAM " + (scream ?? "(none)"));
console.log(`wrote ${out}, ${lengthOf(out).toFixed(1)}s`);
