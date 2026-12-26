import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { flushProject } from "@/lib/ai-edition/store/donFiles";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";

/** Saves a pending change before the window closes. If it does not save, a second close drops it. */
export function useCloseGuard(): void {
	const dirty = useProjectStore((s) => s.dirty);
	const warned = useRef(false);
	useEffect(() => {
		if (!dirty) warned.current = false;
		window.electronAPI?.setHasUnsavedChanges(dirty);
	}, [dirty]);
	useEffect(
		() =>
			window.electronAPI?.onRequestCloseConfirm?.(() => {
				void (async () => {
					const saved = warned.current || (await flushProject().catch(() => false));
					window.electronAPI.sendCloseConfirmResponse(saved);
					if (saved) return;
					warned.current = true;
					toast.error("Your last change could not be saved", {
						id: "unsaved",
						description: "Close again to drop it.",
					});
				})();
			}),
		[],
	);
}
