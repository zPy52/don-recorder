# Editor window

The editor is a viewer. An agent, the CLI or a text editor writes `edit.json`; the window shows
the result, plays it and exports it. It has no editing controls beyond the timeline's own
**Component** and **Track** actions.

[`src/components/viewer/Viewer.tsx`](../../src/components/viewer/Viewer.tsx) is the whole window:

| Part | File | What it does |
|---|---|---|
| Top bar | `TopBar.tsx`, `ProjectList.tsx` | Switches project, shows the state of `edit.json` (click to copy its path), Record, Export and the progress of an export. |
| Picture | `src/components/ai-edition/Preview.tsx` | The native compositor's preview. A click plays or pauses. |
| Timeline | `timeline/EditTimeline.tsx` | Draws what the document says: cuts, zooms, layouts, components and tracks. |
| Export | `ExportDialog.tsx`, `useExport.ts` | MP4 in a size and a frame rate. It runs on a snapshot of the project, so another one can be opened meanwhile. |

## Behaviour without a control

| Behaviour | File |
|---|---|
| Transport and per-project playhead | `useTransport.ts`, `useProjects.ts` |
| Keys: Space, arrows, Home, End, Cmd+Z, Cmd+E, Cmd+O | `useShortcuts.ts` |
| Reload when `edit.json` changes, and what is wrong with a broken one | `src/lib/ai-edition/store/donFiles.ts` |
| Takes that arrive from the recorder | `recordingImport.ts` |
| Save before the window closes | `useCloseGuard.ts` |
| Transcripts and missing media facts | `src/lib/ai-edition/store/useMediaBackfill.ts` |

Rare actions live in the native menu, built in `electron/main.ts`: open the example, save a
portable copy, show `edit.json` in Finder, automatic transcription, the MCP server.

A local change and an outside edit that disagree are never merged. The top bar says so and offers
**Load file**.

## Checks

`npm run test:workspace` drives the built app through all of this on synthetic media. The unit
tests sit next to each file.
