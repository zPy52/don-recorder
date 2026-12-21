import { CodeXml, Plus } from "lucide-react";
import { useState } from "react";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle,
	DialogTrigger,
} from "@/components/ui/dialog";
import { htmlEffectsSchema } from "@/lib/ai-edition/htmlEffects";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import agenda from "../../../../examples/agenda.json";

const tabs = { html: "HTML", css: "CSS", js: "JavaScript" };
type Language = keyof typeof tabs;
export function HtmlEffects({ effectId }: { effectId?: string }) {
	const doc = useProjectStore((s) => s.document);
	const [open, setOpen] = useState(false);
	const [draft, setDraft] = useState("");
	const [language, setLanguage] = useState<Language>("html");
	const [code, setCode] = useState({ html: "", css: "", js: "" });
	const [error, setError] = useState("");
	const [version, setVersion] = useState(0);
	const [busy, setBusy] = useState(false);
	function begin(value: boolean) {
		if (value) {
			const state = useProjectStore.getState();
			state.setPlaying(false);
			setVersion(state.revision);
			const effects = state.document?.htmlEffects ?? [];
			const effect = effects.find((e) => e.id === effectId);
			if (effectId && !effect) return;
			if (effect) {
				setLanguage("html");
				setCode({ html: effect.html, css: effect.css ?? "", js: effect.js ?? "" });
			} else setDraft(JSON.stringify(effects, null, 2));
			setError("");
		}
		setOpen(value);
	}
	function add() {
		try {
			const effects = htmlEffectsSchema.parse(JSON.parse(draft));
			const startMs = Math.round(useProjectStore.getState().currentTimeSec * 1000);
			setDraft(
				JSON.stringify(
					[
						...effects,
						{
							...agenda,
							id: "list-" + crypto.randomUUID().slice(0, 8),
							startMs,
							endMs: startMs + 3500,
						},
					],
					null,
					2,
				),
			);
			setError("");
		} catch (e) {
			setError(String(e));
		}
	}
	async function apply() {
		try {
			const state = useProjectStore.getState();
			if (!state.document || state.revision !== version || state.dirty)
				throw new Error("The project changed. Copy your draft and reopen this dialog.");
			const htmlEffects = htmlEffectsSchema.parse(
				effectId
					? state.document.htmlEffects?.map((e) => (e.id === effectId ? { ...e, ...code } : e))
					: JSON.parse(draft),
			);
			setBusy(true);
			if (
				await state.saveDocument(
					{ ...state.document, htmlEffects },
					{ history: true, protectLiveEdits: true },
				)
			)
				setOpen(false);
			else setError("Could not save your effects. Check the project file.");
		} catch (e) {
			setError(String(e));
		} finally {
			setBusy(false);
		}
	}
	const button =
		"flex items-center justify-center gap-2 rounded-lg border border-[var(--border)] px-3 py-2 text-xs hover:bg-[var(--surface-2)] disabled:opacity-50";
	return (
		<Dialog open={open} onOpenChange={begin}>
			<DialogTrigger className={button} disabled={!doc}>
				<CodeXml size={16} />{" "}
				{effectId ? "Edit code" : "HTML effects · " + (doc?.htmlEffects?.length ?? 0)}
			</DialogTrigger>
			<DialogContent className="max-w-2xl bg-[var(--bg)]">
				<DialogTitle className="truncate">{effectId ?? "HTML effects"}</DialogTitle>
				<DialogDescription className="text-sm text-[var(--muted)]">
					{effectId
						? "CSS animations start at this graphic’s first frame."
						: "Edit the htmlEffects array in edit.json. Times use milliseconds on the editor ruler."}{" "}
					JavaScript returns HTML for each frame using localMs, progress and html.
				</DialogDescription>
				{effectId && (
					<div role="group" aria-label="Code language" className="flex gap-2">
						{(Object.keys(tabs) as Language[]).map((lang) => (
							<button
								key={lang}
								type="button"
								className={button + " aria-pressed:bg-[var(--surface-2)]"}
								aria-pressed={lang === language}
								onClick={() => setLanguage(lang)}
							>
								{tabs[lang]}
							</button>
						))}
					</div>
				)}
				<textarea
					key={language}
					aria-label={effectId ? tabs[language] + " source" : "HTML effect definitions"}
					value={effectId ? code[language] : draft}
					onChange={(e) =>
						effectId ? setCode({ ...code, [language]: e.target.value }) : setDraft(e.target.value)
					}
					spellCheck={false}
					className="h-[45vh] resize-none rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-4 font-mono text-xs leading-5"
				/>
				{error && (
					<pre
						role="alert"
						className="max-h-24 overflow-auto whitespace-pre-wrap text-xs text-[var(--danger)]"
					>
						{error}
					</pre>
				)}
				<div className="flex items-center gap-2">
					{!effectId && (
						<button type="button" className={button} onClick={add} disabled={busy}>
							<Plus size={14} />
							List at playhead
						</button>
					)}
					<button
						type="button"
						className={button + " ml-auto"}
						onClick={() => setOpen(false)}
						disabled={busy}
					>
						Cancel
					</button>
					<button
						type="button"
						className={button + " bg-[var(--accent)] text-black hover:opacity-80"}
						onClick={() => void apply()}
						disabled={busy}
					>
						{effectId ? "Apply code" : "Apply effects"}
					</button>
				</div>
			</DialogContent>
		</Dialog>
	);
}
