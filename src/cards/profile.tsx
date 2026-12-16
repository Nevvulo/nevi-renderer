/** @jsxImportSource react */
import type { ReactElement } from "react";
import { defineCard, type CardContext, type CardDefinition } from "../core/card";
import { ensureContrast, parseColor, rgba, toHex, type Rgba } from "../core/color";
import { discordEmojiUrl, finite, imageUrl, integer, list, text, textDirection, type Warn } from "../core/sanitize";
import { asEmoji, isEmoji } from "../core/emoji";
import type { ProfileData } from "../types";
import { resolveBackground, type ResolvedBackground } from "./background";
import { theme } from "./theme";
import { CardShell, Ellipsis, Label, Layer, Pill, ProgressBar, formatNumber } from "./ui";

export const PROFILE_WIDTH = 600;
export const PROFILE_HEIGHT = 340;
const AVATAR = 76;
const MAX_BADGES = 8;
/** Badges read from input; more is almost certainly a bug upstream. */
const MAX_BADGE_INPUT = 256;
const BADGE = 44;

export interface BadgeModel {
  kind: "emoji" | "image" | "text";
  value: string;
  url: string | null;
  level: number;
  color: string;
}

export interface ProfileModel {
  name: string;
  nameColor: string;
  role: string;
  avatarUrl: string | null;
  initials: string;
  accent: Rgba;
  level: number;
  currentXp: number;
  xpForNext: number;
  totalXp: number;
  progress: number;
  balance: number | null;
  currency: string;
  rank: number | null;
  background: ResolvedBackground;
  badges: BadgeModel[];
  hiddenBadges: number;
}

const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

function rankOf(input: unknown, warn: Warn): number | null {
  if (input === undefined || input === null) return null;
  const rank = finite(input, 0, -1e9, 1e9, "rank", warn);
  return rank >= 1 ? Math.trunc(rank) : null;
}

function normalizeProfile(input: ProfileData, warn: Warn): ProfileModel {
  const data = (input ?? {}) as Partial<ProfileData>;
  const background = resolveBackground(data.background, { from: theme.color.profileFrom, to: theme.color.profileTo }, warn);

  const name = text(data.displayName, 32, "Unknown", "displayName", warn);
  const role = text(data.roleName, 40, "", "roleName", warn);

  // Discord uses colour 0 for "no role colour".
  const parsedRole = parseColor(data.roleColor);
  if (data.roleColor !== undefined && data.roleColor !== null && data.roleColor !== "" && !parsedRole) warn("roleColor: not a colour, ignored");
  const hasRoleColor = parsedRole !== null && (parsedRole.r | parsedRole.g | parsedRole.b) !== 0;
  const accent = hasRoleColor ? { ...parsedRole!, a: 1 } : parseColor(theme.color.accent)!;
  const nameColor = hasRoleColor ? toHex(ensureContrast(accent, background.approx, 4.5)) : theme.color.text;

  const currentXp = finite(data.currentXp, 0, 0, 1e15, "currentXp", warn);
  const xpForNext = finite(data.xpForNext, 0, 0, 1e15, "xpForNext", warn);
  const derived = xpForNext > 0 ? currentXp / xpForNext : 0;
  const progress = data.progress === undefined ? Math.min(1, derived) : finite(data.progress, Math.min(1, derived), 0, 1, "progress", warn);

  const badgesIn = list<ProfileData["equippedBadges"][number]>(data.equippedBadges, MAX_BADGE_INPUT, "equippedBadges", warn);
  const badges: BadgeModel[] = [];
  // Every badge is validated so "+N" counts only real badges that did not fit; only the first
  // MAX_BADGES are kept.
  let hiddenBadges = 0;
  const push = (badge: BadgeModel): void => {
    if (badges.length < MAX_BADGES) badges.push(badge);
    else hiddenBadges++;
  };
  const report = warn;
  const quiet: Warn = () => {};
  for (const [i, raw] of badgesIn.entries()) {
    // Badges past the visible ones only feed the count; their problems are not worth reporting.
    const warn = badges.length < MAX_BADGES ? report : quiet;
    if (!raw || typeof raw !== "object") {
      warn(`equippedBadges[${i}]: not an object`);
      continue;
    }
    const color = parseColor(raw.color);
    const level = integer(raw.level, 0, 0, 5, `equippedBadges[${i}].level`, warn);
    // Pips, borders and text badges must stay visible on the card: lift dark colours.
    const colorHex = toHex(ensureContrast(color ? { ...color, a: 1 } : accent, background.approx, 3));
    const explicit = imageUrl(raw.imageUrl, `equippedBadges[${i}].imageUrl`, warn);
    const emojiText = typeof raw.emoji === "string" ? raw.emoji.trim() : "";
    const custom = emojiText ? discordEmojiUrl(emojiText) : null;
    if (explicit || custom) {
      push({ kind: "image", value: "", url: explicit ?? custom, level, color: colorHex });
      continue;
    }
    const value = asEmoji(text(emojiText, 3, "", `equippedBadges[${i}].emoji`, warn));
    if (!value) {
      warn(`equippedBadges[${i}]: no emoji or image`);
      continue;
    }
    const first = segmenter.segment(value)[Symbol.iterator]().next().value?.segment ?? value;
    push({ kind: isEmoji(first) ? "emoji" : "text", value: isEmoji(first) ? first : value, url: null, level, color: colorHex });
  }

  // Initials skip decoration and punctuation: "~*Nev*~" gets "N", not "~".
  let firstGrapheme = "?";
  for (const { segment } of segmenter.segment(name)) {
    if (/[\p{L}\p{N}]/u.test(segment) || isEmoji(segment)) {
      firstGrapheme = segment;
      break;
    }
  }

  return {
    name,
    nameColor,
    role,
    avatarUrl: imageUrl(data.avatarUrl, "avatarUrl", warn),
    initials: firstGrapheme.toLocaleUpperCase(),
    accent,
    level: integer(data.level, 0, 0, 1e9, "level", warn),
    currentXp,
    xpForNext,
    totalXp: finite(data.totalXp, 0, 0, 1e15, "totalXp", warn),
    progress,
    balance: data.balance === undefined || data.balance === null ? null : finite(data.balance, 0, -1e15, 1e15, "balance", warn),
    currency: text(data.currencySymbol, 4, "z", "currencySymbol", warn),
    // 0 or negative ("unranked", a findIndex miss) hides the stat rather than showing #1.
    rank: rankOf(data.rank, warn),
    background,
    badges,
    hiddenBadges,
  };
}

function Avatar({ model, ctx }: { model: ProfileModel; ctx: CardContext }): ReactElement {
  const image = ctx.image("avatar");
  const ring = toHex(model.accent);
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        width: AVATAR,
        height: AVATAR,
        borderRadius: AVATAR / 2,
        padding: 3,
        backgroundImage: `linear-gradient(135deg, ${ring}, ${rgba(model.accent, 0.35)})`,
      }}
    >
      {image ? (
        <img src={image.src} width={AVATAR - 6} height={AVATAR - 6} style={{ width: AVATAR - 6, height: AVATAR - 6, borderRadius: (AVATAR - 6) / 2, objectFit: "cover" }} />
      ) : (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            width: AVATAR - 6,
            height: AVATAR - 6,
            borderRadius: (AVATAR - 6) / 2,
            backgroundColor: theme.color.profileBase,
            color: theme.color.text,
            fontSize: 30,
            fontWeight: 700,
          }}
        >
          {model.initials}
        </div>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }): ReactElement {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
      <Label>{label}</Label>
      <span style={{ fontSize: theme.size.stat, fontWeight: 700, color: "#ececf1" }}>{value}</span>
    </div>
  );
}

function Badge({ badge, src }: { badge: BadgeModel; src: string | null }): ReactElement {
  const pips = Array.from({ length: 5 }, (_, i) => i < badge.level);
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 5 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          width: BADGE,
          height: BADGE,
          borderRadius: 10,
          backgroundColor: theme.color.panel,
          border: `1px solid ${badge.color}55`,
        }}
      >
        {badge.kind === "image" && src ? (
          <img src={src} width={26} height={26} style={{ width: 26, height: 26 }} />
        ) : badge.kind === "image" ? (
          <span style={{ fontSize: 16, color: theme.color.textFaint }}>?</span>
        ) : (
          <span style={{ fontSize: badge.kind === "emoji" ? 24 : 13, fontWeight: 700, color: badge.color, lineHeight: 1 }}>{badge.value}</span>
        )}
      </div>
      {badge.level > 0 ? (
        <div style={{ display: "flex", gap: 2 }}>
          {pips.map((on, i) => (
            <div key={i} style={{ display: "flex", width: 6, height: 3, borderRadius: 1.5, backgroundColor: on ? badge.color : "rgba(255, 255, 255, 0.14)" }} />
          ))}
        </div>
      ) : (
        <div style={{ display: "flex", height: 3 }} />
      )}
    </div>
  );
}

function ProfileCardView({ model, ctx }: { model: ProfileModel; ctx: CardContext }): ReactElement {
  const bgImage = ctx.image("background");
  // Never show 100% (or a full bar's worth of rounding) before the level is actually complete.
  const pct = model.progress >= 1 ? 100 : Math.min(99, Math.floor(model.progress * 100));
  const fill = `linear-gradient(90deg, ${toHex(ensureContrast(model.accent, model.background.approx, 2))}, ${theme.color.accentText})`;

  return (
    <CardShell width={PROFILE_WIDTH} height={PROFILE_HEIGHT} background={bgImage ? { backgroundColor: theme.color.profileBase } : model.background.style}>
      {bgImage && (
        <img
          src={bgImage.src}
          width={PROFILE_WIDTH}
          height={PROFILE_HEIGHT}
          style={{ position: "absolute", top: 0, left: 0, width: PROFILE_WIDTH, height: PROFILE_HEIGHT, objectFit: "cover" }}
        />
      )}
      {(bgImage || !model.background.imageUrl) && model.background.scrim && <Layer style={{ backgroundImage: model.background.scrim.startsWith("linear") ? model.background.scrim : undefined, backgroundColor: model.background.scrim.startsWith("linear") ? undefined : model.background.scrim }} />}

      <div style={{ display: "flex", flexDirection: "column", flexGrow: 1, padding: "26px 30px 22px", position: "relative" }}>
        {/* Identity */}
        <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
          <Avatar model={model} ctx={ctx} />
          <div style={{ display: "flex", flexDirection: "column", flexGrow: 1, flexShrink: 1, minWidth: 0, gap: 6 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
              <Ellipsis style={{ flexShrink: 1, fontSize: 24, fontWeight: 700, color: model.nameColor, lineHeight: 1.2, direction: textDirection(model.name), textAlign: "left" }}>{model.name}</Ellipsis>
              <Pill background={theme.color.accentSoft} border={theme.color.accentBorder} color={theme.color.accentText}>
                LVL {formatNumber(model.level)}
              </Pill>
            </div>
            {model.role && (
              <Ellipsis style={{ fontSize: theme.size.small, fontWeight: 600, letterSpacing: 0.6, textTransform: "uppercase", color: theme.color.textMuted, direction: textDirection(model.role), textAlign: "left" }}>
                {model.role}
              </Ellipsis>
            )}
          </div>
          {model.rank !== null && (
            <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", flexShrink: 0 }}>
              <Label>Rank</Label>
              <span style={{ fontSize: 28, fontWeight: 700, color: theme.color.text }}>#{formatNumber(model.rank)}</span>
            </div>
          )}
        </div>

        {/* XP */}
        <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 22 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end" }}>
            <Label>Experience</Label>
            <span style={{ fontSize: theme.size.small, fontWeight: 500, color: theme.color.textMuted }}>
              {formatNumber(model.currentXp)} / {formatNumber(model.xpForNext)} XP · {pct}%
            </span>
          </div>
          <ProgressBar value={model.progress} height={12} fill={fill} />
        </div>

        {/* Stats */}
        <div style={{ display: "flex", gap: 44, marginTop: 18 }}>
          <Stat label="Total XP" value={formatNumber(model.totalXp)} />
          {model.balance !== null && <Stat label="Balance" value={`${formatNumber(model.balance)} ${model.currency}`} />}
        </div>

        {/* Badges */}
        <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: "auto" }}>
          <Label>Badges</Label>
          {model.badges.length === 0 ? (
            <span style={{ fontSize: theme.size.small, color: theme.color.textGhost }}>No badges equipped yet</span>
          ) : (
            <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
              {model.badges.map((badge, i) => (
                <Badge key={i} badge={badge} src={ctx.image(`badge${i}`)?.src ?? null} />
              ))}
              {model.hiddenBadges > 0 && (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    width: BADGE,
                    height: BADGE,
                    borderRadius: 10,
                    border: `1px dashed ${theme.color.border}`,
                    color: theme.color.textMuted,
                    fontSize: 13,
                    fontWeight: 600,
                  }}
                >
                  +{model.hiddenBadges}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </CardShell>
  );
}

export const profileCard: CardDefinition<ProfileData, ProfileModel> = defineCard<ProfileData, ProfileModel>({
  name: "profile",
  width: PROFILE_WIDTH,
  height: PROFILE_HEIGHT,
  normalize: normalizeProfile,
  images(model) {
    const images: Record<string, { url: string | null; width: number; height: number; fit: "cover" | "contain"; animated: boolean }> = {
      avatar: { url: model.avatarUrl, width: AVATAR - 6, height: AVATAR - 6, fit: "cover", animated: true },
      background: { url: model.background.imageUrl, width: PROFILE_WIDTH, height: PROFILE_HEIGHT, fit: "cover", animated: model.background.animated },
    };
    model.badges.forEach((badge, i) => {
      if (badge.kind === "image") images[`badge${i}`] = { url: badge.url, width: 26, height: 26, fit: "contain", animated: true };
    });
    return images;
  },
  render: (model, ctx) => <ProfileCardView model={model} ctx={ctx} />,
});
