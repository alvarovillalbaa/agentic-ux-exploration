# Combined feedforward and editable prompt fields

The combined view now uses the same composed draft for the before-send preview and the submitted turn. A local component check changed the review time from tomorrow at 3 to Friday at 4 while the preview was running. Before the change, that request kept running. The updated view cancelled it, ignored its late reply, and requested a preview with the edited time after the debounce. The subsequent Send request had identical conversation messages. A second check verified that a `/plan` preview received the same instruction as Send. [Composer](../../../../app/page.tsx) · [Component check](../../../../test/continuation.test.mjs)

All 31 Turn Lab checks and the TypeScript check passed. The tests used scripted replies. Hosted Eve verification remains open.

| Verified source | SHA-256 |
| --- | --- |
| Composer | `2e2637d92b2129074984016b5a042b52e32d8c35fa05da901efe4e473177fd6b` |
| Component checks | `8846953105e1691f9ba80afa693fbc133858fe17143c89a28c7b20a520893ec3` |
