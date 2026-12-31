# Side Prompts: architecture & maintenance

Side Prompts is an engine ([engines.md](engines.md)): the user keeps a library of their own prompts, runs one by hand over a range of turns, reviews the answer and saves it to the chat. `{{side::name}}` prints it. Nothing runs on its own.

## Pieces

| Piece | Where |
|---|---|
| Pure model: names, `/sideprompt` argument, range, which answer is in force | [`shared/side-prompts.ts`](../shared/side-prompts.ts) |
| Library and on/off switch (`sidePrompts`, `sidePromptsEnabled`) | the `featurePrompts` settings blob |
| Saved answers, per chat | `side_prompt_results` table, RPC in [`db.ts`](../server/db.ts), sync scope `sidePrompts` |
| Request shape | [`sidePromptService.ts`](../src/lib/services/sidePromptService.ts) |
| Run, review and save | [`sidePrompts.svelte.ts`](../src/lib/stores/sidePrompts.svelte.ts), [`SidePromptDialog.svelte`](../src/lib/components/chat/SidePromptDialog.svelte) |
| Open chat's answers, for macros and meters | [`sidePromptResults.svelte.ts`](../src/lib/stores/sidePromptResults.svelte.ts) |
| Library editor | [`SidePromptLibrary.svelte`](../src/lib/components/settings/SidePromptLibrary.svelte) |

## The command

`/sideprompt name 1-60`; alias `/side`. `20-` reads to the end, `12` reads one turn, no range reads everything. Numbers are the turn numbers shown in the transcript (1-based); `0` counts as 1, and a range past the end is clamped. A bare `/sideprompt` opens the library in Settings, unless an answer is waiting for review in this chat, which it reopens. The chat menu opens the dialog, where saved answers are read and edited.

## The request

The prompt is the `system` message; the range, minus turns hidden from the prompt, is the `user` message, the texts alone with a blank line between them and no speaker or range headers. Turns covered by a saved memory are sent as originals. The roleplay preset, lorebooks and author's notes are not consulted: engine macros written in the prompt are the only other input. `{{previous}}` is a call-site key holding the answer in force, or `(none yet)`. The call routes to the `side-prompts` connection with that connection's sampling.

A run shows in a strip above the composer ([`SidePromptPanel.svelte`](../src/lib/components/chat/SidePromptPanel.svelte)), where it can be stopped or retried; the dialog opens by itself once the answer is ready to review.

## Writing by hand

The pencil beside the run button in the dialog (**Write by hand**) skips the request. It opens the review editor on the answer in force (empty when there is none), anchored like a run over the same range, and saves the same way. It works with the engine off, since nothing is sent. Closing the dialog without changing the text drops the draft.

## Which answer prints

An answer is anchored on the last turn of its range and on that turn's response version. `activeSideResults` picks, per prompt, the newest answer whose anchor is on the path being sent, so a swipe or a branch never prints an answer read from the other one, and regenerating a reply reads the answer from before it. Saving again up to the same response replaces that answer; answers anchored elsewhere are kept. Editing an anchor turn's text does not retire its answer.

Resolution runs against the raw path, never the memory-substituted one, in three places that must agree: `prompt-builder.ts` (db rows, the real send), `promptTokens.svelte.ts` and `PromptBuilderView.svelte` (the meters) and `live-macro-context.ts`.

Answers reference prompts by id, so a rename keeps them; the macro in the preset has to be renamed with it. Deleting a prompt leaves its rows inert. Switching the engine off stops runs; saved answers keep printing, as saved memories do. Duplicating or branching a chat copies the answers whose anchor was copied.
