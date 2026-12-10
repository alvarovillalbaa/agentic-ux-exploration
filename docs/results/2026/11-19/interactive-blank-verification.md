# Interactive blank verification

Before the change, the OpenAI Agents SDK route returned HTTP 200 when the continuation added another blank. The Eve route returned HTTP 200 when a regular interactive reply contained two blanks. Both cases now return HTTP 422. An interactive reply can contain zero or one blank, an explicit blank draft requires one, and a filled answer can continue without adding a new placeholder. [Agent route](../../../../app/api/agent/route.ts) · [Provider fixture tests](../../../../test/agent.test.mjs)

The component fixture filled the draft with text containing literal dollar signs, received HTTP 422, displayed the error, and kept the exact entered detail. It retried the same request and completed the original message. All 30 package checks and the TypeScript check passed. The provider tests used scripted replies with no live calls. [Component fixture](../../../../test/continuation.test.mjs)

| Verified source | SHA-256 |
| --- | --- |
| Agent route | `0e79fb0888c97f646ee89b41caa72cdc6a81d4cd750e93df9fee9b96d303fde0` |
| Provider checks | `b2b4e8fbf7827eda9d998e929eb329dced17f55bfdf35e2b11cb76c60c27e76a` |
| Continuation checks | `040357df9316f2f22d5ce6fb71402af16b417ec4f1199fef972726450d322d4d` |
