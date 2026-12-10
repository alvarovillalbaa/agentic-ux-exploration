# Chat carousel redesign

The Safari tab that showed “Unexpected fixture agent request” was a saved HTML test harness, with a mocked agent response for specific scripted inputs. It rejected an ordinary greeting. The tab now points to the interactive Next.js app at [localhost:3000](http://localhost:3000).

The conversation and composer replace the visible title and tab row. Two side arrows cycle through the six explorations. The composer cues change with the interaction, review opens on demand, and branch navigation uses a thread picker. A continuation request still needs a deliberate scroll gesture with its control visible above the composer.

Safari verified the empty chat, both side arrows, the retained conversation when switching slides, and two live OpenAI replies submitted with Enter. The second reply also verified the documented launcher after restarting the server. The targeted TypeScript check and all 19 project tests passed. The live checks covered local desktop Safari and the OpenAI route.

Storage Guard measured 16.8 GiB free against a 31 GiB requirement. The standing LAB exception covered a loopback-only preview with existing dependencies and a 1 GiB allocation. The initial preview process stopped. The handoff keeps one local server running with a 55 MiB Next.js cache at the final check. [Storage authorization](../../../../../lab/docs/runbooks/lab-storage-exceptions.md)
