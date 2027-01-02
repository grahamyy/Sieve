// The Alpha scorecard. Every number here comes from the backtest (see lab/README.md): each
// step a coin's number falls in earns or costs points. Nothing was set by feel.
import { MARKET } from './marketcard.js';

// Chart points, fitted on 1,824 past entries (1,420 coins, Nov 16 to Dec 14, 2026) on top of
// the market points. good = reached +50% before -30% within a day. crash = halved in a day.
// Each entry: the number, where its steps begin, the points for each step.
const CHART = {
  good: [
    ['retrace', [0.0096047, 0.27394, 0.56621, 0.84852], [0.02, -0.09, 0, 0.04, 0.03]],
    ['ret4', [-0.13141, 0.0067269, 0.054066, 0.30615], [0.1, -0.21, -0.18, 0.21, 0.06]],
    ['volNow', [0.13475, 0.32121, 0.66807, 1.3428], [-0.04, -0.02, 0.05, -0.04, 0.05]],
    ['squeeze', [0.14626, 0.29288, 0.47644, 0.80719], [0.02, 0.02, 0.01, -0.01, 0.02]],
    ['swing', [0.039311, 0.08294, 0.14457, 0.29299], [-0.25, -0.11, 0.11, 0.15, 0.1]],
    ['higherLow', [-0.0026453, 0.038781, 0.20919, 1.2592], [-0.04, -0.04, -0.09, 0.01, 0.16]],
    ['worst', [-0.56047, -0.35228, -0.18461, -0.018358], [0.12, 0.15, -0.05, -0.04, -0.18]],
    ['turnover', [0.5, 1.4444, 6, 19.298], [-0.12, -0.16, 0.09, 0.09, 0.05]],
    ['liq', [12000, 20000, 48000, 230000], [0.08, 0.01, -0.01, 0.02, -0.1]],
    ['buyShare', [0.50516, 0.57143, 0.625, 0.83978], [0.04, 0.07, -0.04, 0.15, -0.21]],
  ],
  crash: [
    ['retrace', [0.0096047, 0.27394, 0.56621, 0.84852], [-0.01, 0.02, 0.03, 0.02, -0.06]],
    ['ret4', [-0.13141, 0.0067269, 0.054066, 0.30615], [-0.1, -0.05, -0.01, 0.06, 0.1]],
    ['volNow', [0.13475, 0.32121, 0.66807, 1.3428], [-0.04, 0.17, -0.03, 0.04, -0.13]],
    ['squeeze', [0.14626, 0.29288, 0.47644, 0.80719], [-0.03, 0.12, 0.09, 0, -0.2]],
    ['swing', [0.039311, 0.08294, 0.14457, 0.29299], [-0.03, -0.02, 0, 0.02, 0.03]],
    ['higherLow', [-0.0026453, 0.038781, 0.20919, 1.2592], [-0.17, -0.11, 0.1, 0.04, 0.11]],
    ['worst', [-0.56047, -0.35228, -0.18461, -0.018358], [0.08, -0.02, -0.06, 0.02, -0.03]],
    ['turnover', [0.5, 1.4444, 6, 19.298], [-0.04, 0, -0.14, -0.02, 0.03]],
    ['liq', [12000, 20000, 48000, 230000], [0.13, 0.02, -0.13, -0.11, 0.09]],
    ['buyShare', [0.50516, 0.57143, 0.625, 0.83978], [0.03, -0.04, -0.01, 0.03, -0.01]],
  ],
};

export const MODEL = {
  ready: true,
  target: 0.5, stop: 0.3, hours: 24,
  market: MARKET, chart: CHART, mix: 1,
  // Total points at every 5% of those coins, lowest to highest: turns points into 0-100.
  scale: [-2.88, -1.7, -1.3, -0.97, -0.67, -0.42, -0.24, -0.07, 0.11, 0.31, 0.48, 0.64, 0.85, 1.04, 1.25, 1.48, 1.71, 1.93, 2.19, 2.56, 4.35],
  // How each named chart setup did on the same coins: how many, and how often the target came first.
  setups: {
    pullback: { n: 142, hit: 0.317 }, base: { n: 288, hit: 0.135 }, trendDip: { n: 132, hit: 0.167 }, breakout: { n: 72, hit: 0.278 },
    chase: { n: 366, hit: 0.333 }, painted: { n: 106, hit: 0.142 }, falling: { n: 116, hit: 0.345 },
  },
  bands: [], base: null,
};
