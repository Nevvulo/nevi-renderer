# nevi-renderer

Image cards for Discord and Fluxer bots: a profile card, a farm plot and a plot overview, rendered
to PNG, WebP, JPEG, or animated WebP/GIF when the avatar moves.

- **Fast.** Layout and rasterising run in native code off the JS thread. A warm card takes about
  25-40 ms, and one process sustains about 100 cards/s on 4 cores without stalling the event loop.
- **Safe with user input.** Every field is validated. Image URLs go through an SSRF guard (DNS
  checked at connect time so rebinding can't slip through, every redirect re-checked, private
  networks blocked), downloads have timeouts and size caps,
  and images are decoded with pixel limits. Bad data becomes a `warnings` entry, never a crash.
- **Every script.** Latin, Cyrillic and Greek are embedded (Geist). Other scripts (CJK, Arabic,
  Hebrew, Indic, Thai, ...) load matching Noto fonts on first use. Emoji are Twemoji 17.
- **Extensible.** Cards are plain JSX plus a `normalize` step; the renderer owns images, emoji,
  fonts, formats, concurrency and timeouts.

## Install

```sh
bunx jsr add @nevulo/nevi-renderer    # or: npx jsr add / deno add jsr:@nevulo/nevi-renderer
```

Needs Node 20.9+ or Bun 1.1+ (native `sharp` and `@takumi-rs/core` binaries are installed for your
platform).

## Quick start

```ts
import { createRenderer, profileCard } from "@nevulo/nevi-renderer";

// One per process: it owns the caches and the concurrency limit.
const renderer = createRenderer();

const result = await renderer.render(
  profileCard,
  {
    displayName: member.displayName,
    roleName: member.roles.highest.name,
    roleColor: member.displayColor,
    avatarUrl: member.displayAvatarURL({ size: 256 }), // WebP and animated avatars are fine
    level: 12,
    currentXp: 2450,
    xpForNext: 5000,
    totalXp: 12345,
    balance: 5000,
    background: { type: "gradient", gradientFrom: "#1a1a2e", gradientTo: "#e94560", gradientDirection: "135deg" },
    equippedBadges: [{ emoji: "🌻", level: 2, color: "#fb8c00" }],
  },
  { animated: true }, // animated avatar -> animated WebP; static otherwise
);

await interaction.reply({ files: [{ attachment: result.buffer, name: `profile.${result.format}` }] });
if (result.warnings.length) log.warn({ warnings: result.warnings }, "profile card input");
```

For animated avatars, ask the CDN for an animated format. With discord.js the default WebP URL
works. On Fluxer, request `.webp` (or `.gif`) with `animated=true`: according to its media proxy
docs, a PNG or JPEG request with `animated=true` returns every frame stacked into one tall image,
which would show up as a slice of a sprite sheet.

The 0.x one-call helpers still work and return a PNG `Buffer`:

```ts
import { renderProfilePNG, renderFarmPNG, renderBirdsEyePNG } from "@nevulo/nevi-renderer";
const png = await renderProfilePNG(data);
```

They share a default renderer; call `configureDefaultRenderer(options)` once at startup to change
its options.

## Output

| Card | Layout size | Output at `scale: 2` |
| --- | --- | --- |
| `profileCard` | 600 x 340 | 1200 x 680 |
| `farmCard` | 600 x 400 | 1200 x 800 |
| `birdsEyeCard` | 600 x 400 | 1200 x 800 |

`render(card, input, options)` resolves to `{ buffer, format, mimeType, width, height, animated,
warnings, elapsedMs }`. Per-render options: `format` (`"png"`, `"webp"`, `"jpeg"`), `animated`,
`animatedFormat` (`"webp"` or `"gif"`), `scale`, `quality`, `signal` and `timeoutMs`.

Animated WebP is the default animated format: Discord animates it on every client and so does
Fluxer, and it is far smaller and cheaper than GIF. GIF is opt-in and palette-limited (gradients
band, colours shift). APNG is not animated by Discord.

With `animated: true`, the avatar animates. A GIF background animates only when it opts in with
`background.animated: true`, since full-card animations are big: an animated background costs
roughly 3 to 12 CPU-seconds per render (fps x duration full frames), so rate-limit it per user. An animation over
`animation.maxBytes` (8 MiB by default, under Discord's 10 MiB limit for servers without boosts)
comes back as a still PNG with a warning, so an upload never fails. Animated output and JPEG put
the rounded corners on a `matte` colour (Discord's dark theme by default), because those formats
lose transparency.

## Renderer options

```ts
createRenderer({
  scale: 2,               // output pixels per layout pixel
  concurrency: 4,         // renders at once (default: CPU cores)
  maxQueue: 256,          // waiting renders before render() rejects with QueueFullError
  timeoutMs: 15_000,      // per render, downloads included; rejects with RenderTimeoutError
  images: {
    allowedHosts: ["cdn.discordapp.com", "media.discordapp.net", "*.fluxer.app"], // optional allowlist
    timeoutMs: 5_000,
    maxBytes: 10 * 1024 * 1024,
    maxInputPixels: 25_000_000,
    cacheBytes: 64 * 1024 * 1024,
  },
  emoji: { baseUrl: "https://cdn.jsdelivr.net/gh/jdecked/twemoji@17.0.3/assets/svg/" }, // or false
  fonts: { cacheDir: "/var/cache/nevi-fonts", custom: [] },
  animation: { format: "webp", fps: 15, maxDurationMs: 4_000, maxBytes: 8 * 1024 * 1024 },
  matte: "#313338",       // behind the rounded corners in JPEG and animated output
});
```

`renderer.stats()` reports running and queued renders, totals and cache sizes, for your metrics.

### Behind an egress proxy

The built-in downloader connects directly, so it can check DNS answers at connect time. If your
host must go through an HTTP proxy, pass a `fetch` that uses it (Bun's global `fetch` honours
`HTTPS_PROXY`) as `images.fetch`, `emoji.fetch` and `fonts.fetch`. A custom fetch still gets the
private-network check before each request; the proxy is then responsible for rebinding.

### Fonts and offline use

Fallback fonts are fetched from jsDelivr the first time a card needs that script, then kept in
memory (and in `fonts.cacheDir` across restarts, if set). For an air-gapped host, set
`fonts: { fallbacks: false, custom: [{ name: "Noto Sans JP", data: bytes }] }` and
`emoji: false`, or point `emoji.baseUrl` at your own Twemoji mirror.

Decorative combining marks (Zalgo text) are dropped unless the primary font draws both the letter
and the mark, because a mixed-font cluster breaks text fallback for the rest of the line. For the
same reason, any character no font covers (and any emoji whose image failed to load) is left out
with a `text: dropped ...` warning rather than drawn as a box.

## Writing a card

```tsx
import { CardShell, Ellipsis, defineCard, sanitize, theme } from "@nevulo/nevi-renderer";

interface Input { name: string; streak: number }

export const streakCard = defineCard({
  name: "streak",
  width: 400,
  height: 160,
  // Turn untrusted input into something safe to lay out. Never throw; report through `warn`.
  normalize: (input: Input, warn) => ({
    name: sanitize.text(input.name, 32, "Unknown", "name", warn),
    streak: sanitize.integer(input.streak, 0, 0, 100_000, "streak", warn),
  }),
  render: (model) => (
    <CardShell width={400} height={160} background={{ background: theme.color.profileBase, padding: 24, gap: 8 }}>
      <Ellipsis style={{ fontSize: 28, fontWeight: 700, color: theme.color.text }}>{model.name}</Ellipsis>
      <div style={{ fontSize: 48 }}>🔥 {model.streak}</div>
    </CardShell>
  ),
});

const { buffer } = await renderer.render(streakCard, { name: "nevulo", streak: 42 });
```

Cards that draw images declare them in `images(model)` and read them back with
`context.image(key)`; the renderer downloads, validates and resizes them before layout.

## Migrating from 0.x

- **Renderer.** satori and resvg are gone; cards render through takumi. Output sizes are
  unchanged and the one-call PNG helpers keep their signatures.
- **SVG helpers** (`renderProfileSVG` and friends) still exist but leave images out; prefer PNG.
- **The React components** `ProfileCard`, `FarmCard` and `BirdsEyeCard` are no longer exported.
  Render `profileCard`, `farmCard` or `birdsEyeCard` through a renderer instead.
- **Types are wider, not narrower.** `roleColor` accepts Discord colour integers (as numbers or
  digit strings; hex without `#` needs a letter, so `"ff0000"` still works), `avatarUrl` and
  `cropImage` accept `null`, `progress` is optional, badges can carry `imageUrl` or custom emoji
  markup, and profiles take optional `rank` and `currencySymbol`.
- **Private networks are blocked.** Image URLs that resolve to loopback, private, link-local or
  CGNAT addresses fail with a warning. If you serve images from your own network, set
  `images.allowPrivateNetwork: true` (or better, `images.allowedHosts`).
- **Nothing throws on bad data.** Values are clamped and reported in `result.warnings`. Render
  errors are now limited to timeouts (`RenderTimeoutError`), a full queue (`QueueFullError`) and
  aborts.
- **Farm cards look the same as 0.x.** Bad data is dropped with a warning instead of drawn
  (slots outside the plot, duplicate slots, sprinklers on quadrants the plot does not have). Long
  names end in an ellipsis instead of running under the pill, the overview shows at most ten
  cards (the last reading "+N more"), and SVG crop images are not supported.
- **Runtime.** Node 20.9+ or Bun 1.1+.

## Development

```sh
bun install
bun run typecheck
bun test                 # unit, render and golden-image tests, no network
bun run test:update      # re-bless golden images after an intended visual change
bun run samples          # write sample cards to tests/output/
NEVI_NETWORK_TESTS=1 bun test tests/network.test.ts   # real fonts and Twemoji from the CDN
```

`scripts/gen-fonts.py` regenerates the embedded Geist data and the fallback font manifest
(`pip install fonttools`).

Releases publish to JSR when a `vX.Y.Z` tag matching `jsr.json` is pushed, after CI passes.

## License

MIT. Geist and Noto fonts are under the SIL Open Font License 1.1 (`fonts/OFL.txt`).
