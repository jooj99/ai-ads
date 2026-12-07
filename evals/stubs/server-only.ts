// Outside Next.js nothing sets the "react-server" condition, so the real
// `server-only` package would throw on import. The eval runner is server-side
// by definition; this empty module stands in for it (see evals/tsconfig.json).
export {};
