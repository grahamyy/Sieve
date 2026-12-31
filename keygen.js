import { keyLink } from './src/keylink.js';

console.log(`
1. Open this link and create your API key:

   ${keyLink()}

   Leave trading / swap permission OFF.

2. Copy .env.example to .env and paste the key after GMGN_API_KEY=
`);
