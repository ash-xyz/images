// `bun run dev`: serves src/ at http://localhost:8000, rebuilt on every load.

import { build } from "./build";
import { serve } from "./serve";

const out = `${import.meta.dir}/.cache/dev`;
const { url } = serve(out, { port: 8000, before: (path) => (path === "/" ? build(out, { dev: true }) : undefined) });
console.log(`${url}`);
