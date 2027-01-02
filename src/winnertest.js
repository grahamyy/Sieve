// How the Alpha score did on coins it had never seen (see docs/winner.md): coins launched Dec 18 to
// 27, both late groups together. n = picks, hit = up 50% before down 30%, x2 = doubled at some point,
// crash = down by half or more 12 hours later, net = average result of the exit rule after 4% costs.
export const TEST = {
  all: { n: 533, hit: 0.251, x2: 0.174, crash: 0.276, net: -0.056 },
  picks: { n: 126, hit: 0.349, x2: 0.206, crash: 0.103, net: 0.003 },
  bands: [
    { name: '90 and up', n: 126, hit: 0.349, crash: 0.103, net: 0.003 },
    { name: '80 and up', n: 208, hit: 0.332, crash: 0.159, net: -0.031 },
    { name: '50 and up', n: 324, hit: 0.302, crash: 0.241, net: -0.065 },
  ],
  about: 'Learned from 929 coins launched before Dec 18, then tried on 274 later ones it had never seen, dead coins included. Each was bought 15 minutes after the score and sold at +50%, at −30%, or after 12 hours, less 4% in costs.',
  notes: [
    'What held up: fewer collapses in every group, and more coins that gained 50% first in three groups of four.',
    'What did not: in the smallest group (23 picks) it found no more winners than chance. And the average pick only about broke even, so a high score is no promise.',
    'Real coins decide from here: see Running test on the Results tab.',
    'Your safety limits were not part of this test, because past holder lists cannot be fetched.',
  ],
};
