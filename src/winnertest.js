// How the winner score did on coins it had never seen (see docs/winner.md).
// n = picks, hit = up 50% before down 30%, x2 = doubled at some point, crash = ended 12 hours
// down by half or more, net = average result of the exit rule after 4% costs.
export const TEST = {
  all: { n: 469, hit: 0.22, x2: 0.139, crash: 0.343, net: -0.146 },
  picks: { n: 93, hit: 0.355, x2: 0.237, crash: 0.183, net: -0.004 },
  bands: [
    { name: '90 and up', n: 93, hit: 0.355, crash: 0.183, net: -0.004 },
    { name: '80 and up', n: 161, hit: 0.323, crash: 0.199, net: -0.045 },
    { name: '50 and up', n: 277, hit: 0.321, crash: 0.271, net: -0.048 },
  ],
  about: 'First check, on coins from Dec 8 to 17. The final test, on later coins, is running.',
  notes: ['Your safety limits were not part of this test, because past holder lists cannot be fetched.'],
};
