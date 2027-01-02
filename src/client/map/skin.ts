export type Theme = 'day' | 'night';

/** How the map is drawn. People choose, in the settings. */
export const LOOKS = ['simple', 'detailed', 'bold'] as const;
export type Look = (typeof LOOKS)[number];

/** Everything about the map that is a matter of taste. None of it changes what there is to see of the game. */
export interface Skin {
  theme: Theme;
  look: Look;
  /** Buildings as plain shapes, which hide nothing behind them. */
  flat: boolean;
  /** Larger names. */
  large: boolean;
}
