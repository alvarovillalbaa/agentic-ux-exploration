# Wording provenance in branch revisions

**Use my wording** requires an exact excerpt from an eligible user source in
the request. A message's role tells the agent how the message participates in
the conversation. The `sources` list records which text is eligible for
verbatim reuse. A user can submit a prompt prefilled from an assistant answer,
so its conversation role and wording provenance can differ.

Selecting assistant text and choosing **Branch from here** prefills a prompt
with that quotation. Submitting it records an empty `sources` list. A revision
keeps that exclusion while the derived draft remains in the composer. Clearing
the composer and writing a fresh prompt starts a new source. On reload, Turn
Lab restores the draft's classification. It can also recover the exclusion
for an older, untouched revision from its linked parent prompt.

## Worked example

The user writes “Keep the garden entrance clear.” The assistant replies
“The path has copper signs.” The user selects the reply and creates a branch.

| Action | Prompt text | Eligible wording in the new prompt |
| --- | --- | --- |
| Send the branch prefill | A follow-up quoting “The path has copper signs.” | None |
| Revise, append “Add a short checklist,” reload, and send | The same prefill followed by the request for a checklist | None. The app keeps the mixed-origin prompt out of the source list. |
| Clear the revision and write a fresh prompt | Put one notice beside the garden gate. | Put one notice beside the garden gate. |

The original garden-entrance instruction remains eligible while it fits in
the recent context. The temporary wording candidate must occur verbatim in
an eligible source. A separate check rejects text already present in an
assistant reply. Provenance answers where the wording came from. The reuse
check answers whether it has already appeared in the answer.

If a stored revision lost its origin information before this change, Turn
Lab uses its recorded source list. It can recover earlier exclusions where
the saved revision retains the parent prompt link and the restored-draft flag.

## Reproduce the checks

From Turn Lab, run the component fixture and request-handler check using the
existing dependencies.

```sh
node --test --test-name-pattern 'a revised assistant excerpt|Use my wording accepts' \
  test/continuation.test.mjs test/agent.test.mjs
```

The component fixture follows Branch, Revise, reload, Send, and Continue.
It reads the actual serialized requests. The callback fixture checks the
same source boundary at Eve's compiled workflow and Gateway request.
[Compiled callback recipe](https://github.com/alvarovillalbaa/multi-agent-architectures/blob/bd60977c6873dd5c5c7a69b87a8a490220cbcd14/README.md#verify-compiled-callbacks) · [Lab verification record (archive)](../../SOURCES.md#archive-lab-docs-results-2026-11-20-turn-wording-provenance-md)
