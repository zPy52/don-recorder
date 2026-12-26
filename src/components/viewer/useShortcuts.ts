import { useEffect, useRef } from "react";
import { FRAME_DURATION_SEC } from "@/lib/frameStep";
import type { Transport } from "./useTransport";

export interface ShortcutActions {
	transport: Transport;
	exportVideo: () => void;
	openFile: () => void;
}

/** A field, a dialog or the project list has the keyboard. */
function isBusy(target: EventTarget | null): boolean {
	if (document.querySelector('[aria-modal="true"]')) return true;
	return (
		target instanceof HTMLElement &&
		target.closest("input, textarea, select, [contenteditable], [role=dialog]") !== null
	);
}

/** The window's keys. Undo and redo are `useUndoRedoShortcuts`. */
export function useShortcuts(actions: ShortcutActions): void {
	const latest = useRef(actions);
	latest.current = actions;
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.defaultPrevented || isBusy(event.target)) return;
			const { transport, exportVideo, openFile } = latest.current;
			const run = (action: () => void) => {
				event.preventDefault();
				action();
			};
			if (event.metaKey || event.ctrlKey) {
				if (event.altKey || event.shiftKey) return;
				const key = event.key.toLowerCase();
				if (key === "e") run(exportVideo);
				else if (key === "o") run(openFile);
				return;
			}
			if (event.altKey) return;
			const stepSec = event.shiftKey ? 1 : FRAME_DURATION_SEC;
			if (event.key === " ") run(() => !event.repeat && transport.toggle());
			else if (event.key === "ArrowLeft") run(() => transport.step(-stepSec));
			else if (event.key === "ArrowRight") run(() => transport.step(stepSec));
			else if (event.key === "Home") run(() => transport.seek(0));
			else if (event.key === "End") run(transport.toEnd);
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, []);
}
