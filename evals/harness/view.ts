import path from "node:path";

import { writeViewer } from "./viewer";

/** npm run eval:view — rebuild evals/runs/index.html from the runs on disk. */
const out = writeViewer();
console.log(`Viewer: ${path.relative(process.cwd(), out)} (open it in a browser)`);
