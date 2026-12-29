# Turn Lab

## Personal site integration

The [portfolio integration](https://github.com/alvarovillalbaa/avillalba/blob/674d9e7b675830e0f631bf1c51be20ae8e323f97/experiments/turn-lab/README.md) at `/turn-lab` has its own [text-only handler](https://github.com/alvarovillalbaa/avillalba/blob/674d9e7b675830e0f631bf1c51be20ae8e323f97/portfolio_chat/turn_lab.py). The site sends visitor-initiated requests and keeps approval choices on the page. That code lives in the portfolio repository. Its presence does not verify a deployment.

This standalone package retains its own providers, draft previews and review links. Run `node --test test/*.test.mjs` here for the local contracts. Check the [site tests](https://github.com/alvarovillalbaa/avillalba/blob/674d9e7b675830e0f631bf1c51be20ae8e323f97/tests/turn-lab.node.mjs) separately when changing that integration. Keep credentials and review links private.

Turn Lab is a chat carousel for agent interaction patterns. Use the side arrows to switch between the combined conversation, intra-turn interaction, dynamic prompts, scroll continuation, branching, human review, and prompt revision. The toolbar names the current exploration. Chat threads persist in browser storage. [Reference review and verification](docs/results/2026/11-18/native-chat-interactions.md)

```sh
npm ci
npm run dev -- --provider-env="$HOME/.config/gen-3660/provider.env"
```

Open [localhost:3000](http://localhost:3000) for live chat. Archived HTML fixtures accept only the requests scripted for their test. Use `localhost` for human review because Next.js normalizes the server’s loopback IP before checking the request origin. The OpenAI option uses the Agents SDK and defaults to `gpt-6.2-sol`, the model used in the live wording check. For Eve over Vercel AI Gateway, set `EVE_RESEARCH_URL` to the shared research agent. `EVE_RESEARCH_MODEL` defaults to `google/gemini-4-hydrogen`. An authenticated HTTPS endpoint can use `EVE_RESEARCH_TOKEN`. Verify current model availability when selecting providers. Turn Lab excludes Astra, Fable, and GPT‑4.1 mini. [Research Eve setup](https://github.com/alvarovillalbaa/multi-agent-architectures/blob/bd60977c6873dd5c5c7a69b87a8a490220cbcd14/README.md)

In the intra-turn exploration, a short pause while typing can surface an assumption before Send. If an essential detail is missing from a reply, fill the blank directly in the answer and continue the same turn. In the dynamic prompt exploration, try “Schedule a project review tomorrow” or “Compare gravel and mulch”. Editable fields appear above the input as Turn Lab recognizes the request. Scroll down to the dotted end marker to continue a reply. A new scroll gesture can request another section.

In **All interactions**, editing a prompt field refreshes the before-send preview. Preview and Send share the field values and any command instructions. [Combined preview verification](docs/results/2026/11-19/combined-feedforward-verification.md)

Press **Enter** to send or **Shift+Enter** for a new line. Select **Branch from here** to open a child conversation to the right. Selecting text in the answer first pre-fills a follow-up. The parent stays visible, and its branch link reopens the child. If an edit to the message changes an inferred field, the field uses the new inference. [Draft verification](docs/results/2026/11-19/branch-draft-input-verification.json)

Reloading the same tab restores the selected thread, exploration, agent, and each thread's unsent text, field edits, and unfinished answer details. A recovered draft stays idle until you edit it or select **Send**. A shared review link opens the reviewer panel without loading the editor draft. [Reload verification](docs/results/2026/11-19/branch-tab-reload-verification.json)

If a request fails or you cancel it, select **Retry answer** on the last unanswered prompt. The retry uses the submitted text, including edited fields, and the original reply mode. You can switch agents before retrying. The prompt stays in the thread once, and any new text in the composer stays available for a later turn. [Retry verification](docs/results/2026/11-19/unanswered-prompt-retry-verification.json)

Turn Lab saves the submitted prompt before starting the request. A reload
can offer the same retry even if session storage could not clear the
submitted draft. [Storage ordering and worked example](docs/references/turn-persistence.md)

On **All interactions** or **Revise a prompt**, select **Revise prompt** beneath a user message. Turn Lab opens a branch with that message in the composer. When you send the edited prompt, the agent gets the conversation up to that point and the new prompt. The parent keeps its messages and any active request. Use the revision link on the original prompt to reopen the new thread. [Prompt revision verification](docs/results/2026/11-19/prompt-revision-verification.json)

You can send a message in a branch while its parent is still generating. Waiting indicators, errors, and replies belong to the thread that started the request. The cancel button acts on the selected thread. The server still caps active provider turns at four. [Branch request verification](docs/results/2026/11-18/branch-request-verification.json)

Long conversations keep their full history. Each generation sends the most recent messages that fit, up to 50 messages and 64,000 UTF-8 bytes.

Select **Use my wording** before continuing to reuse an unused excerpt verbatim from a recent prompt. Turn Lab checks the excerpt against the entire thread before adding it. If the wording you want is outside the recent context, include it in a new message.
[How revisions preserve wording provenance](docs/references/wording-provenance.md)

In any exploration, choose OpenAI or Eve and ask the agent to save a specific draft. The `save_workspace_draft` tool pauses the agent and displays the exact text to approve or decline. Approval resumes the same turn and adds the approved wording to the conversation. Declining resumes the turn without saving it. For Eve, build the shared research agent with the draft tool included. [Eve draft approval verification](docs/results/2026/11-19/eve-draft-approval-verification.json)

If the connection drops while a decision is being recorded, reopen the conversation and retry the same decision from its card. The app records your choice before sending it. A running Turn Lab server can recover up to 64 recent decisions for up to ten minutes after completion. [Tool decision recovery verification](docs/results/2026/11-18/tool-decision-recovery-verification.json)

On **All interactions** or **Human review**, select **Review answer** beside a completed reply to see the exact draft and choose a review mode. **Blocking** waits for your decision. **Undo countdown** saves after 12 seconds unless you undo it. **Cross-user** creates a review link for a separate browser session. **Auto** saves immediately. Pending reviews keep running while the panel is closed or you explore another slide or branch. Approved answers appear under **Saved drafts** when the review panel is open. [Dedicated slide verification](docs/results/2026/11-19/human-review-slide-verification.json)

With Node 24 or newer, `node --test test/*.test.mjs` checks the approval interruption, dynamic fields, inline blanks, split branches, continuation, and provider routes. Previously shared draft-review links still open the requested review in the conversation. [Current offline suite (archive)](SOURCES.md#archive-lab-docs-results-2026-11-21-standalone-node-source-suites-md)

The native loopback check ran sandboxed Chrome against the Next.js development server. It exercised dynamic prompts, feedforward, a filled blank, continuation, branching, all four review modes, and approval recovery after a dropped response and page reload. The local provider fixtures exercised the OpenAI Agents SDK and Eve session client. [Native HTTP verification](docs/results/2026/11-19/native-http-verification.json)

The current Turn Lab handler also ran through a temporary compiled Eve build. The scripted Gateway transport verified that the preview and interactive reply both received the edited time. Malformed interactive replies and blank completions returned HTTP 422. The filled draft completed on retry, and both approved and declined draft tool requests replayed their recorded decisions. [Compiled Eve interaction verification](docs/results/2026/11-19/compiled-eve-interaction-verification.json)

## Earlier verification

The OpenAI route recorded three live in-process calls. A later live Eve check returned a preview, fillable draft, reply, and continuation through the compiled agent. The open-ended continuation added unsupported details after a prompt revision. Using **Use my wording** on the same conversation, live GPT-6.2 Sol and Eve each returned the exact queue rule. The earlier continuation failed the new excerpt check, the separate-reviewer flow saved the accepted excerpt once, and Safari verified the new control with captured route responses. [OpenAI route receipt](docs/results/2026/11-17/openai-route.json) · [Eve route verification](docs/results/2026/11-18/eve-route-verification.md) · [Wording verification](docs/results/2026/11-18/grounded-continuation.json)

The local callback check exercised this app’s request handler, the installed Eve client, and the built Eve session and workflow routes together. Scripted Gateway replies yielded HTTP 200 for the supplied excerpt and HTTP 422 for an unsupported continuation. Ten package tests passed. Hosted Eve callbacks remain pending. [Callback verification (archive)](SOURCES.md#archive-multi-agent-architectures-docs-results-2026-11-18-eve-callback-middleware-verification-json)

The current local middleware check exercised the Gemini 4 Hydrogen selection with scripted Gateway replies. An exact continuation and a valid blank draft returned HTTP 200. An unsupported continuation and a two-blank template returned HTTP 422. The component fixture verified the literal fill text in both the preview and the request. Nineteen package tests and the TypeScript check passed. [Blank draft verification](docs/results/2026/11-18/blank-draft-verification.json)

An offline Safari check exercised two levels of branching in the bundled React app. It verified independent drafts, parent navigation, scoped history, and routing an in-flight reply to its originating branch. A selected assistant excerpt stayed out of the user’s wording sources. [Branch verification](docs/results/2026/11-18/branch-draft-verification.json)

A follow-up reached 63 messages in a stored branch. In Safari, the reply used 50 of 61 messages, preserved the full branch, and a later continuation rejected an excerpt already used outside the request. The actual local agent handler accepted a bounded request with a simulated Eve peer. Twelve package tests and the TypeScript check passed. [Long-branch verification](docs/results/2026/11-18/long-branch-verification.json)

A local component fixture reopened Turn Lab with empty tab storage and the same requester cookie. It recovered a completed undo countdown and a separate reviewer's approval, then switched between two outstanding requests. Approval added one saved draft, cancellation added none, and another fresh tab loaded all three approved drafts. Fourteen package tests and the targeted TypeScript check passed. [Review recovery verification](docs/results/2026/11-18/review-recovery-verification.json)

The continuation regression exercised a scrolling key, fresh wheel gestures, a touch swipe, and the **Continue reading** button on the same thread. Repeated keys, wheel momentum, and continued touches from the same swipe started no additional requests. Fifteen package tests and the targeted TypeScript check passed. [Continuous scroll verification](docs/results/2026/11-18/continuous-scroll-verification.json)

Safari rendered the scroll-continuation build with scripted replies. **Send** produced one opening reply. Two native Page Down events produced one continuation each, and **Continue reading** produced the third. Each continuation included the previous reply in its request. [Native Safari verification](docs/results/2026/11-18/native-scroll-verification.json)

[GEN-3660](https://app.notion.com/p/41ba1ee8bd0680e3889dcc61a28a0df5) · [AI Elements](https://elements.ai-sdk.dev/) · [shadcn/ui](https://ui.shadcn.com/) · [Slashspace branching](https://www.slashspace.ai/)

[References](REFERENCES.md) · [Sources](SOURCES.md) · [Evidence limits](GAPS.md)
