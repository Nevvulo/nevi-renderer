// Renders every built-in card under Node from a Bun-built bundle, to catch Bun-only APIs.
// Usage: bun build src/index.ts --target=node --packages=external --outdir=.node-smoke && node scripts/node-smoke.mjs
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const lib = await import(pathToFileURL(resolve(process.argv[2] ?? ".node-smoke/index.js")).href);
const renderer = new lib.NeviRenderer({ emoji: false, fonts: { fallbacks: false } });
const plot = { plotNumber: 1, totalSlots: 9, slots: [{ slotNumber: 1, state: "ready", cropEmoji: "🌽", percentComplete: 100 }] };
const cards = [
  [lib.profileCard, { displayName: "Node", roleColor: 0, roleName: "Member", avatarUrl: null, level: 3, currentXp: 10, xpForNext: 100, totalXp: 10, background: { type: "default" }, equippedBadges: [] }],
  [lib.farmCard, { plot, username: "node", totalPlots: 1 }],
  [lib.birdsEyeCard, { plots: [plot], username: "node" }],
];
for (const [card, input] of cards) {
  const result = await renderer.render(card, input);
  const png = result.buffer.subarray(0, 8).toString("hex");
  if (png !== "89504e470d0a1a0a") throw new Error(`${card.name}: not a PNG`);
  console.log(`${card.name}: ${result.width}x${result.height} in ${Math.round(result.elapsedMs)}ms`);
}
