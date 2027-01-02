// The Alpha scorecard. Filled in from the backtest (see lab/README.md): every step a number
// falls in earns or costs points. Nothing here was set by feel.
import { MARKET } from './marketcard.js';

export const MODEL = { ready: false, target: 0.5, stop: 0.3, hours: 24, market: MARKET, chart: { good: [], crash: [] }, mix: 1, scale: [], bands: [], base: null };
