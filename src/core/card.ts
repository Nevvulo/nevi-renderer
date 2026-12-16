import type { ReactElement } from "react";
import type { ImageRequest } from "./images";
import type { Warn } from "./sanitize";

/** An image a card can draw, resolved by the renderer before layout. */
export interface CardImage {
  /** Pass to `<img src>`. */
  src: string;
  animated: boolean;
}

export interface CardContext {
  /** The image a card requested under `key`, or null if it is missing or failed to load. */
  image(key: string): CardImage | null;
  /** Whether this render produces an animation. */
  animated: boolean;
}

/**
 * A card type. Adding a new card means writing one of these and registering it; the renderer
 * handles validation hooks, images, emoji, fonts, scaling, output formats and concurrency.
 */
export interface CardDefinition<Input, Model> {
  name: string;
  /** Layout size in CSS pixels; the output is this times the render scale. */
  width: number | ((model: Model) => number);
  height: number | ((model: Model) => number);
  /** Turns untrusted input into a model that is safe to lay out. Must not throw on bad data. */
  normalize(input: Input, warn: Warn): Model;
  /** The images the card draws, by key. */
  images?(model: Model): Record<string, ImageRequest>;
  render(model: Model, context: CardContext): ReactElement;
  /**
   * How emoji inside text are placed. Each is drawn as a 1em image; the defaults suit most text.
   * @default { margin: "0 0.05em", verticalAlign: "-0.1em" }
   */
  emojiStyle?: { margin?: string; verticalAlign?: string };
}

export function defineCard<Input, Model>(definition: CardDefinition<Input, Model>): CardDefinition<Input, Model> {
  return definition;
}
