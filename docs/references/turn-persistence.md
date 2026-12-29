# Store a turn before sending it

React can batch multiple state updates before rendering. Effects
synchronize external state after a commit. A provider request started
inside an event handler can therefore leave the tab before an effect
saves the same action to browser storage. For an action the next tab
load must recognize, do the required storage writes before starting
the request. [React on batching](https://react.dev/learn/queueing-a-series-of-state-updates) · [React effects](https://react.dev/reference/react/useEffect)

Turn Lab keeps the submitted thread history in local storage and the
unsent composer drafts in session storage. Each branch mutation builds
on the latest in-memory branch snapshot. This lets two closely spaced
responses save independently even when the next render has yet to
show either reply. The rendered state follows the same saved snapshots.

## Reload just after Send

Suppose the main thread has an unsent draft. A child branch starts with
“Schedule a project review tomorrow” and changes the time field to
“Friday at 4” before submitting.

| Step | Child branch | Main thread |
| --- | --- | --- |
| Before Send | Prompt is a composer draft | Unsent draft |
| Before the request leaves | Prompt and reply mode are stored in history. The child composer draft is removed | Same unsent draft |
| Reload while waiting | The stored prompt offers **Retry answer** | Same unsent draft |
| Retry completes | The reply is added to the child without repeating the user message | Same unsent draft |

The retry uses the same submitted input and reply mode. It starts a new
provider attempt. Retrying a draft tool decision reuses its
recorded decision ID so the route can recover a previously settled
decision. [Tool decision recovery](../results/2026/11-18/tool-decision-recovery-verification.json)

## A rejected storage write

Turn Lab uses a small write-ahead record. Before **Send**, the record is
the submitted message. Before **Save draft** or **Decline**, it is the
approval ID together with the user's choice and a new decision ID. The
tab publishes the history change only once that write succeeds. A failed
write keeps the composer or the undecided approval available and leaves
the request unstarted.

For example, suppose local storage rejects a save decision because it is
full. The approval is still waiting, so the user can try again when
storage is available. If the next attempt saves decision `D` and the
route finishes before the browser receives the result, reloading the tab
lets it send the same approval and decision `D` again. The route returns
its retained result for that combination. The decision ID is an
idempotency key, so handing the completed request back to the route
doesn't run the tool a second time. The route retains receipts in its own
process for a bounded time.

## Reconcile the last saved draft with the submitted turn

Local and session storage update separately. The submitted turn carries
the ID of the composer snapshot still in session storage for that branch.
Reload skips a draft when a submitted turn in that branch has already
consumed its ID. The same check works after an answer has been stored.

For example, the tab saved draft `A` before the time field changed. The
tab then lost the ability to write to session storage. When the user
sends the edited prompt, local history records the new time and the ID
`A`. The tab attempts to clear session storage. If it still contains
`A` on reload, recovery offers **Retry answer** with the submitted
time and leaves the composer empty. The parent branch keeps its draft.
Typing the same words again creates a fresh ID, so the next reload can
recover that new input. Comparing text would conflate these two drafts.

Drafts saved before IDs were introduced use a stable SHA-256 of the saved
draft record and branch ID. This lets the reader identify an older draft
even when session writes fail before the first reload on the new version.
Separate tabs can still overwrite shared history if they edit from
different snapshots.
[Reload verification (archive)](../../SOURCES.md#archive-lab-docs-results-2026-11-21-turn-stale-session-draft-md)

## Reproduce the ordering check

From the Turn Lab directory, run the tests with existing dependencies.

```sh
node --test --test-name-pattern 'a submitted prompt|two replies settling|Send keeps the branch|an approval waits' test/continuation.test.mjs
node --test --test-name-pattern 'suppresses its stale session draft' test/continuation.test.mjs
```

The success tests inspect both stores before rendering or applying effects
after **Send** and settle two branches before a render. The failure tests
force local storage to reject the write. They check that edited fields
survive reload and that the real route can recover a save or decline
whose successful response was lost. The stale-draft test independently
checks both the saved ID and the legacy fingerprint while session writes
keep failing through two reloads.
[Storage ordering verification (archive)](../../SOURCES.md#archive-lab-docs-results-2026-11-20-turn-storage-ordering-md) · [Rejected-write verification (archive)](../../SOURCES.md#archive-lab-docs-results-2026-11-21-turn-storage-write-failure-md)
