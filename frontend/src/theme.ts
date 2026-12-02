import type { TextStyle, ViewStyle } from 'react-native';

export const colors = {
  background: '#F5F5F8',
  surface: '#FFFFFF',
  surfaceAlt: '#FFD4E8',
  text: '#19171D',
  heading: '#000000',
  muted: '#59556F',
  border: '#39363F',
  hairline: '#D6D8F0',
  primary: '#D41432',
  onPrimary: '#FFFFFF',
  blue: '#2445F5',
  lime: '#E5FF55',
  periwinkle: '#DCE3FF',
  purple: '#F2DFFF',
  green: '#E8F7B7',
  good: '#176144',
  okay: '#805400',
  bad: '#B21845',
  masthead: '#19171D',
  mastheadText: '#FFFFFF',
  media: '#19171D',
  scrim: 'rgba(25,23,29,0.72)',
  accent: '#D41432',
  accentSoft: '#2445F5',
  pill: '#DCE3FF',
  pillText: '#19171D',
};

export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32, xxxl: 40 };
export const radius = { sm: 4, md: 6, lg: 10, pill: 8 };
export const ink = { borderWidth: 2, borderColor: colors.border, borderRadius: radius.sm } satisfies ViewStyle;
export const editorial = {
  ...ink,
  borderTopRightRadius: 12,
  borderBottomRightRadius: 5,
  borderBottomLeftRadius: 10,
} satisfies ViewStyle;
export const fontFiles = {
  Bangers: require('../assets/fonts/Bangers-Regular.ttf'),
  ComicNeue: require('../assets/fonts/ComicNeue-Regular.ttf'),
  ComicNeueBold: require('../assets/fonts/ComicNeue-Bold.ttf'),
};
export const type = {
  body: { fontFamily: 'ComicNeue', color: colors.text, fontSize: 16, lineHeight: 24 },
  bold: { fontFamily: 'ComicNeueBold', color: colors.text, fontSize: 16, lineHeight: 24 },
  display: { fontFamily: 'Bangers', color: colors.heading, paddingRight: 4, letterSpacing: 0.7 },
  title: { fontFamily: 'Bangers', color: colors.heading, fontSize: 32, lineHeight: 38, paddingRight: 4, letterSpacing: 0.7 },
  section: { fontFamily: 'Bangers', color: colors.heading, fontSize: 24, lineHeight: 30, paddingRight: 4, letterSpacing: 0.5 },
  /** Cover headline (YOUR NEXT / MOVE.) and its compact size. */
  cover: { fontFamily: 'Bangers', color: colors.heading, fontSize: 44, lineHeight: 46, paddingRight: 4, letterSpacing: 0.7 },
  compactCover: { fontFamily: 'Bangers', color: colors.heading, fontSize: 32, lineHeight: 34, paddingRight: 4, letterSpacing: 0.6 },
  label: { fontFamily: 'ComicNeueBold', color: colors.text, fontSize: 14, lineHeight: 20 },
  caption: { fontFamily: 'ComicNeue', color: colors.muted, fontSize: 12, lineHeight: 18 },
} satisfies Record<string, TextStyle>;

export const lessonColors = {
  background: colors.background,
  surface: colors.surface,
  border: colors.border,
  text: colors.text,
  secondary: colors.muted,
  muted: colors.muted,
  accent: colors.primary,
  selected: colors.green,
  track: colors.hairline,
  upcoming: colors.muted,
};

export function scoreColor(score: number): string {
  if (score >= 85) return colors.good;
  if (score >= 70) return colors.okay;
  return colors.bad;
}
