import { birdsEyeCard } from "./cards/birds-eye";
import { farmCard } from "./cards/farm";
import { profileCard } from "./cards/profile";
import { NeviRenderer, type RenderOptions, type RenderResult, type RendererOptions } from "./core/renderer";
import type { BirdsEyeData, FarmData, ProfileData } from "./types";

// Renderer
export { NeviRenderer, RenderTimeoutError } from "./core/renderer";
export type { AnimatedFormat, RenderOptions, RenderResult, RendererOptions, RendererStats, StaticFormat } from "./core/renderer";
export { QueueFullError } from "./core/limiter";
export { FetchError, isPublicAddress } from "./core/net";
export type { FetchPolicy } from "./core/net";
export type { CustomFont } from "./core/fonts";

// Building new cards
export { defineCard } from "./core/card";
export type { CardContext, CardDefinition, CardImage } from "./core/card";
export type { ImageRequest } from "./core/images";
export { theme } from "./cards/theme";
export type { Theme } from "./cards/theme";
export { CardShell, Ellipsis, Label, Layer, Legend, Pill, ProgressBar, formatNumber } from "./cards/ui";
export type { LegendItem } from "./cards/ui";
export { parseColor, ensureContrast, contrastRatio, toHex } from "./core/color";
export * as sanitize from "./core/sanitize";
export { findEmoji, isEmoji, twemojiName } from "./core/emoji";

// Built-in cards
export { profileCard, birdsEyeCard, farmCard };
export { slotPosition, plotShape, QUADRANT_ORDER } from "./cards/farm-layout";
export type { BackgroundConfig, BadgeDisplay, BirdsEyeData, FarmData, PlotData, ProfileData, SlotData, SlotState } from "./types";
export type { BadgeModel, ProfileModel } from "./cards/profile";
export type { FarmModel } from "./cards/farm";
export type { BirdsEyeModel } from "./cards/birds-eye";
export type { PlotModel, SlotModel } from "./cards/farm-model";

/** Creates a renderer. Make one per process and reuse it: it owns the caches. */
export function createRenderer(options?: RendererOptions): NeviRenderer {
  return new NeviRenderer(options);
}

let shared: NeviRenderer | undefined;
let sharedOptions: RendererOptions | undefined;

/**
 * Sets the options of the renderer behind `renderProfilePNG` and the other one-call helpers.
 * Call before the first render.
 */
export function configureDefaultRenderer(options: RendererOptions): void {
  sharedOptions = options;
  shared = undefined;
}

/** The renderer behind the one-call helpers. */
export function getDefaultRenderer(): NeviRenderer {
  return (shared ??= new NeviRenderer(sharedOptions));
}

const png = async (result: Promise<RenderResult>): Promise<Buffer> => (await result).buffer;

/** Renders a profile card as PNG (1200x680 at the default 2x scale). */
export function renderProfilePNG(data: ProfileData, options?: RenderOptions): Promise<Buffer> {
  return png(getDefaultRenderer().render(profileCard, data, { ...options, format: "png", animated: false }));
}

/** Renders a farm plot card as PNG (1200x800 at the default 2x scale). */
export function renderFarmPNG(data: FarmData, options?: RenderOptions): Promise<Buffer> {
  return png(getDefaultRenderer().render(farmCard, data, { ...options, format: "png", animated: false }));
}

/** Renders an overview of all plots as PNG (1200x800 at the default 2x scale). */
export function renderBirdsEyePNG(data: BirdsEyeData, options?: RenderOptions): Promise<Buffer> {
  return png(getDefaultRenderer().render(birdsEyeCard, data, { ...options, format: "png", animated: false }));
}

/** Renders a profile card as an SVG document. Images are left out. */
export function renderProfileSVG(data: ProfileData): Promise<string> {
  return getDefaultRenderer().renderSvg(profileCard, data);
}

export function renderFarmSVG(data: FarmData): Promise<string> {
  return getDefaultRenderer().renderSvg(farmCard, data);
}

export function renderBirdsEyeSVG(data: BirdsEyeData): Promise<string> {
  return getDefaultRenderer().renderSvg(birdsEyeCard, data);
}
