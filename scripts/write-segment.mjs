// Have the booth's writer write a segment from a brief.
//
//   npm run write -- booth/briefs/2026-playoffs-final-four.md
//   npm run write -- booth/briefs/2026-playoffs-final-four.md --seconds 240
//   npm run write -- booth/briefs/x.md out.md
//   npm run write -- booth/briefs/x.md --prompt p.txt    the prompt, to a file; calls nothing
//   npm run write -- booth/briefs/x.md --take reply.txt  file a reply to that prompt as the script
//
// A brief is a plain file: the owner's guidelines for the segment, then the
// facts it may use. The writer gets that, the bible, the lore and the cast's
// personas, and nothing else. What comes back is written to booth/recaps/ under
// the same name, in the format `npm run recap` renders:
//
//   npm run write -- booth/briefs/x.md      read booth/recaps/x.md, change the brief, run again
//   npm run recap -- booth/recaps/x.md      render it in the show's voices
//
// Nobody edits the script by hand unless they want to. To change what the booth
// says, change the brief, the bible or the lore and write it again.
//
// Uses ANTHROPIC_API_KEY if set, otherwise OPENAI_API_KEY, exactly as the show does.

import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { loadEnv } from "./env.mjs";
import { createWriter } from "../server/booth-writer.mjs";

const args = process.argv.slice(2);
const flag = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
};
const positional = args.filter((a, i) => !a.startsWith("--") && !["--seconds", "--prompt", "--take"].includes(args[i - 1]));
const briefPath = positional[0];
if (!briefPath || !existsSync(briefPath)) {
  console.error("usage: node scripts/write-segment.mjs <brief.md> [out.md] [--seconds 300]");
  process.exit(2);
}
const outPath = positional[1] ?? join("booth", "recaps", basename(briefPath));
const seconds = Number(flag("--seconds", 300));

const env = loadEnv();
const read = (p) => (existsSync(p) ? readFileSync(p, "utf8") : "");
const cfg = JSON.parse(readFileSync("data/show.config.json", "utf8"));
const cast = (cfg.finale?.cast ?? []).filter((c) => c?.name && c?.voice);
if (!cast.length) {
  console.error("data/show.config.json has no finale.cast, so there is nobody to write for");
  process.exit(2);
}

const writer = createWriter({
  apiKey: env.ANTHROPIC_API_KEY,
  openaiKey: env.OPENAI_API_KEY,
  openaiModel: env.OPENAI_MODEL || undefined,
  bible: [read("data/bible.md"), read("data/lore.md")].filter(Boolean).join("\n\n---\n\n"),
  onWarn: (m) => console.error(m),
  onInfo: (m) => console.error(m),
});
const ask = {
  brief: read(briefPath),
  cast: cast.map((c) => String(cfg.personas?.[c.persona ?? c.voice] ?? "").trim()).filter(Boolean).join("\n\n"),
  speakers: cast.map((c) => c.name.toUpperCase()),
  seconds,
};

// --prompt <file> writes the exact prompt the writer would be sent and calls nothing.
// --take <file> files a reply to that prompt as the script. Together they are the
// way to get a segment written on a machine that has no writer key.
const promptOut = flag("--prompt", null);
if (promptOut) {
  const { system, user } = writer.segmentPrompt(ask);
  writeFileSync(promptOut, "=== SYSTEM ===\n" + system + "\n\n=== USER ===\n" + user + "\n");
  console.log("prompt written to " + promptOut + ". Nothing was sent.");
  process.exit(0);
}
const take = flag("--take", null);

if (!take && !writer.available) {
  console.error("no ANTHROPIC_API_KEY or OPENAI_API_KEY in .env, so there is no writer. Nothing was written.");
  process.exit(1);
}

if (!take) console.log(`writing about ${seconds} seconds from ${briefPath} (${env.ANTHROPIC_API_KEY ? "Anthropic" : "OpenAI"})...`);
const text = take ? read(take) : await writer.segment(ask);
if (!text) {
  console.error("the writer returned nothing. Nothing was written.");
  process.exit(1);
}

// One blank line between speeches, which is how the recaps on disk are laid out.
const body = text
  .split(/\r?\n/)
  .map((l) => l.trim())
  .filter(Boolean)
  .join("\n\n");
const header = `# ${basename(briefPath).replace(/\.md$/, "")}\n\nWritten by the booth's writer from ${briefPath}. Read it before rendering it.\n\n`;
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, header + body + "\n");
console.log("\n" + body + "\n");
console.log(`saved to ${outPath}. Render it with: npm run recap -- ${outPath}`);
