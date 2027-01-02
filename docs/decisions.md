# Decision log

Choices made while the owner was away. Display and feature choices were voted on by 5 simulated
critics (a scalper, a part-timer, a wallet tracker, a chart trader, a cautious trader); the majority
decides. Which score goes live is settled by tests on coins it had not seen, never by a vote.
To undo everything: redeploy commit `863aa26`.

## Jan 2, 2027

| Question | Result | Choice | How to undo |
| --- | --- | --- | --- |
| Show only the best tenth (90 and up) on Alpha? | 4 yes, 1 no | Yes | Alpha filters: lower "Alpha score at least" |
| Take coins older than 3 days off Alpha? | 4 yes, 1 no | Yes, they still show on the other screens | `AGES.max` in `src/winner.js`, but the score is not tested there |
| Put the odds on each Alpha card? | 4 yes, 1 no | Yes | `alphaPart` in `public/index.html` |
| Show how long is left of the 12 tested hours? | 4 yes, 1 no | Yes, with what is left to the target and the stop from the price now | `planBox` in `public/index.html` |
| Tag 90+ coins on other screens and put them first in Best? | 4 yes, 1 no | Yes | `card` and `render` in `public/index.html` |
| Sort .786 by winner score? | 2 yes, 3 no | No. 90+ coins go first, the rest keep the setup score, as the three who said no suggested | `render` in `public/index.html` |
| Phone alert for a new top score? | 4 yes, 1 no | Yes, 90+ only, once a day per coin, and not if another screen just alerted it | `emit` in `src/scanner.js` |
| Keep "Most picks still lose" on top of Alpha? | 4 yes, 1 no | Yes | `ABOUT` in `public/index.html` |
| Which score runs Alpha? | Test | The new one: better average and fewer crashes than the first Alpha score in every group | Redeploy `863aa26` |
| Call its picks winners? | Test | No. The last small group did not confirm more winners, so the app says "Top Alpha score" and shows the odds | Texts in `public/index.html` |
| Rank the wider .786 range like the classic one? | Test | No, 12 points lower: those coins did like any other | `sweepRetrace` in `src/scanner.js` |
| Critics' fixes | Taken | .786 line says when it is read on a log chart; Results lists alerts newest first, not best first | git history |
