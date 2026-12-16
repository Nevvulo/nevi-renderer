// Input types. Every field is validated at render time (see each card's `normalize`), so values
// that come from users or a database can be passed through as they are.

export interface BackgroundConfig {
  type: "solid" | "gradient" | "image" | "default";
  /** `#rgb`, `#rrggbb`, `rgb()`/`hsl()`, or a Discord colour integer. */
  color?: string | number;
  gradientFrom?: string | number;
  gradientTo?: string | number;
  /** `to right`, `to bottom right`, ..., or an angle such as `135deg`. */
  gradientDirection?: string;
  /** http(s) URL or base64 `data:image/...` URI (PNG, JPEG, GIF, WebP or AVIF). */
  imageUrl?: string | null;
  /**
   * Let an animated `imageUrl` animate when rendering with `animated: true`. Off by default:
   * full-card animations are large and slow to encode.
   */
  animated?: boolean;
}

export interface BadgeDisplay {
  /** A Unicode emoji, or Discord custom emoji markup such as `<:name:123456789012345678>`. */
  emoji: string;
  /** 0-5, shown as pips under the badge. */
  level: number;
  color: string | number;
  /** Optional image drawn instead of `emoji`. */
  imageUrl?: string | null;
  name?: string;
}

export interface ProfileData {
  displayName: string;
  /** Discord role colour; `#000000` or `0` means "no colour", as in Discord. */
  roleColor: string | number;
  roleName: string;
  /** Avatar URL. WebP, AVIF and animated GIF avatars are supported; null draws initials. */
  avatarUrl: string | null;
  level: number;
  currentXp: number;
  xpForNext: number;
  totalXp: number;
  /** 0-1. Computed from `currentXp / xpForNext` when left out. */
  progress?: number;
  background: BackgroundConfig;
  equippedBadges: BadgeDisplay[];
  balance?: number;
  /** Leaderboard position, shown when given. */
  rank?: number;
  /** Suffix for the balance. @default "z" */
  currencySymbol?: string;
}

export type SlotState = "empty" | "growing" | "ready";

export interface SlotData {
  slotNumber: number;
  state: SlotState;
  cropEmoji?: string;
  /** Image URL or base64 data URI, drawn instead of the emoji. */
  cropImage?: string | null;
  cropName?: string;
  /** 0-100 */
  percentComplete: number;
}

export interface PlotData {
  plotNumber: number;
  slots: SlotData[];
  /** 0-36 */
  totalSlots: number;
  /** Quadrants (1-9, in fill order) that have a sprinkler. */
  sprinklerPositions?: number[];
}

export interface FarmData {
  plot: PlotData;
  username: string;
  totalPlots: number;
  /** @deprecated Legacy flat shape; use `plot`. */
  slots?: SlotData[];
  /** @deprecated Legacy flat shape; use `plot`. */
  totalSlots?: number;
}

export interface BirdsEyeData {
  plots: PlotData[];
  username: string;
}
