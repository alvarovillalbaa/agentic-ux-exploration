# Turn Lab interaction reference follow-up

| Reference reviewed | Interaction brought into Turn Lab |
| --- | --- |
| Bruce Liu’s [Feedforward demo](https://demos.liubruce.me/intra-turn/app.html) | A pause while composing can reveal a short assumption above the message. Editing or submitting supersedes the pending suggestion. |
| Bruce Liu’s [Leaving Blanks demo](https://demos.liubruce.me/intra-turn/blanks.html) | When an answer needs an essential detail, an editable blank appears in the answer. Filling it extends that same assistant message. |
| Ronith’s [Dynamic prompt field recording](https://x.com/ronithhh/status/1894538136161849588) | Writing a supported intent reveals editable event, task, comparison or plan details while preserving the text input. The request uses the edited details. |
| Jordan Singer’s [scroll to generate recording](https://x.com/jsngr/status/1855747547161092533) | The dotted end marker signals where a new scroll gesture can request another section. The test covers scroll intent, wheel momentum, touch and a composer obscuring the marker. |
| [Slashspace branching overview](https://www.slashspace.ai/features/branching) | Forking an answer creates a child conversation to its right. A link on the parent answer reopens the branch, and nested forks extend the horizontal layout. |

Both X recordings were recovered through the posts’ public embeds. The browser carousel has five explorations. A real OpenAI Agents SDK interruption now puts approval beside the tool request in any exploration. The lab tool saves the exact approved draft in the current conversation. Approval and decline resolve the paused run, and the decision can be applied once. Existing shared review links still open their requested review. The Eve research actor remains a text-only route in this app.

Twenty-one project tests and the targeted TypeScript check passed. A live OpenAI HTTP check paused for approval, resumed once, and returned the exact approved draft. A separate live check generated an inline blank and continued the filled reply. Desktop Safari rendered the current carousel and switched explorations. Browser input verification stopped after Safari automation failed to focus the composer reliably. The component tests exercised the edited fields, cancellation of stale feedforward, filling the reply, and the right-hand branch with an inline approval.
