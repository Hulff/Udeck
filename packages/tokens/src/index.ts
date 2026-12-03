import tokensData from './tokens.json' assert { type: 'json' };

export const tokens = tokensData as const;

export type UdeckTokens = typeof tokens;
