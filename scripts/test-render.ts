// Renders each built-in card with sample data into tests/output/ for a quick visual check.
//
//   bun scripts/test-render.ts            real Twemoji and fallback fonts from jsDelivr
//   bun scripts/test-render.ts --offline  stubbed network: fixture images and emoji, no downloads
//
// Avatars and backgrounds come from tests/fixtures either way (as data: URIs online).
import { mkdirSync, readFileSync } from "node:fs";
import { birdsEyeCard, farmCard, NeviRenderer, profileCard, type CardDefinition, type RenderOptions } from "../src";
import { hermetic, IMG } from "../tests/helpers";
import * as sample from "../tests/samples";

const offline = process.argv.includes("--offline");
const out = new URL("../tests/output/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });

const fixtures = new URL("../tests/fixtures/", import.meta.url).pathname;
const dataUri = (file: string, type: string) => `data:${type};base64,${readFileSync(fixtures + file).toString("base64")}`;
const img = (file: string, type: string) => (offline ? `${IMG}${file}` : dataUri(file, type));

const renderer = new NeviRenderer(offline ? hermetic().options : {});

const profile = (overrides: Parameters<typeof sample.profile>[1] = {}) =>
  sample.profile(IMG, { avatarUrl: img("avatar.png", "image/png"), ...overrides });

// biome-ignore lint: heterogeneous card table
const jobs: Array<[name: string, card: CardDefinition<any, any>, input: unknown, options?: RenderOptions]> = [
  ["profile", profileCard, profile()],
  [
    "profile-gradient",
    profileCard,
    profile({ background: { type: "gradient", gradientFrom: "#1a1a2e", gradientTo: "#e94560", gradientDirection: "to bottom right" } }),
  ],
  ["profile-image-bg", profileCard, profile({ background: { type: "image", imageUrl: img("background.jpg", "image/jpeg") } })],
  ["profile-animated", profileCard, profile({ avatarUrl: img("anim.gif", "image/gif") }), { animated: true }],
  ["farm-4", farmCard, sample.farm(4)],
  ["farm-16", farmCard, sample.farm(16, { plot: sample.plot(1, 16, [1, 4]) })],
  ["farm-36", farmCard, sample.farm(36, { plot: sample.plot(1, 36, [1, 5, 9]) })],
  ["birds-eye-6", birdsEyeCard, sample.birdsEye(6)],
  ["birds-eye-18", birdsEyeCard, sample.birdsEye(18)],
];

for (const [name, card, input, options] of jobs) {
  const result = await renderer.render(card, input, { timeoutMs: 60_000, ...options });
  const file = `${out}${name}.${result.format}`;
  await Bun.write(file, result.buffer);
  const kb = (result.buffer.byteLength / 1024).toFixed(0);
  console.log(`${name.padEnd(18)} ${result.width}x${result.height} ${result.format.padEnd(4)} ${kb.padStart(4)} KB ${result.elapsedMs.toFixed(0).padStart(5)} ms -> ${file}`);
  for (const warning of result.warnings) console.log(`  warning: ${warning}`);
}
