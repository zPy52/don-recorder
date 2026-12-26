import { useMemo } from "react";
import { type EditorSettingsSnapshot, getEditorSettings } from "./editorSettings";
import { useProjectStore } from "./projectStore";

/** The open project's look, read from its document. */
export function useEditorSettings(): { settings: EditorSettingsSnapshot } {
	const document = useProjectStore((s) => s.document);
	return { settings: useMemo(() => getEditorSettings(document), [document]) };
}
