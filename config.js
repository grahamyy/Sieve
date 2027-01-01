// Every threshold lives here. Ratios are 0-1 (0.05 = 5%).
export const CONFIG = {
  safety: {
    maxSingleHolder: 0.05,      // any one wallet (pools and burn wallets ignored)
    maxTop10: 0.30,
    maxBundlerVolume: 0.30,     // share of volume from bundle bots
    maxBundlerHold: 0.10,       // supply still held by bundle wallets
    maxClusterHold: 0.10,       // supply held by wallets sharing one funder
    minClusterSize: 3,
    blockZeroSeconds: 2,        // "block zero" = bought this soon after creation
    maxBlockZeroTotal: 0.10,    // supply bought in that window, all wallets
    maxBlockZeroSingle: 0.05,   // supply bought in that window, one wallet
    maxFreshRate: 0.25,         // share of holders that are brand new wallets
    maxFreshHold: 0.15,         // supply held by brand new wallets
    maxRugRatio: 0.30,
    maxRatTrader: 0.20,
    maxInsiderHold: 0.15,
    maxDevHold: 0.05,
    maxSellTax: 0.05,
    minLiquidityUsd: 10_000,    // skipped while still on the bonding curve
  },
  smart: {
    windowMin: 36 * 60,         // look at buys from the last 36 hours
    minWallets: 1,              // smart wallets still holding (phone alerts need 2)
    minBuyUsd: 100,
    minHoldFraction: 0.8,       // kept at least 80% of what they bought
    minHeldMin: 5,              // and have held it at least this long
    maxMarketCap: 2_000_000,
  },
  retrace: {
    level: 0.786,
    zoneLow: 0.74,              // signal when the retrace is inside this zone
    zoneHigh: 0.84,
    minPumpMultiple: 2,         // high must be at least 2x the low before it
    minVolume24h: 5_000,        // below this a coin is ignored
    highVolume24h: 50_000,      // this and up is highlighted and listed first
    volumeSplit: 20_000,        // quiet coins are searched in two bands around this
    quietRecheckMin: 10,        // recheck quiet coins less often to save requests
    maxVolumeVsPeak: 0.35,      // last hour's volume vs. the busiest hour
    minMarketCap: 30_000,
    maxMarketCap: 5_000_000,
    lookbackHours: 48,
    resolution: '15m',
  },
  fresh: {
    minMarketCap: 8_000,
    maxMarketCap: 100_000,
    maxAgeMin: 180,
    minVolume1h: 15_000,
    minSwaps1h: 150,
    minHolders: 100,
    minBuyShare: 0.52,          // buys / (buys + sells)
  },
  check: {},                    // the Check tab has no scan filters, only safety limits
  timing: {                     // seconds between sweeps
    smart: 15,
    fresh: 30,
    retrace: 180,
    wallets: 120,
    backfill: 900,
    outcomes: 120,
  },
};

// Every screen gets its own copy of the safety limits above, so changing one screen's
// filters leaves the others alone.
export const PAGES = ['smart', 'retrace', 'fresh', 'check'];
for (const page of PAGES) CONFIG[page].safety = { ...CONFIG.safety };

export const EXAMPLE_WINNERS = [
  '6tnF34oy1V414TLG5ESR7k1JpfVVgtUe2BgCVFh2rKgR',
  '4jPVfKpDNzZ9WrVrPoDBAGPsVcu8zbkN2WUw5GiCpump',
  '3umHFkiMHyphCkLxtbf8Aabie8r5hxn86QeBAovTpump',
  'D4CzGsZgusVj2K8R1its5H8WWdo9mazbDwBc6qvsmfun',
  '4YQ4sjcFKdBDX6oJrfUkgDeeDuR4n8mCexSFfRyzpump',
];
