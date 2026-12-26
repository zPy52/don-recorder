import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useMemo, useRef, useState } from "react";
import { createId } from "@/lib/ai-edition/document/ids";
import { resolveAspectRatioValue } from "@/lib/ai-edition/document/outputFormat";
import { type HtmlEffect, htmlEffectsSchema } from "@/lib/ai-edition/htmlEffects";
import type { AxcutDocument } from "@/lib/ai-edition/schema";
import { getEditorSettings } from "@/lib/ai-edition/store/editorSettings";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import styles from "./ComponentDialog.module.css";
import type { OutputClock } from "./model";

const TABS = { html: "HTML", css: "CSS", js: "JS" } as const;
type Language = keyof typeof TABS;

const DEFAULT = {
	html: "<p>One clear sentence</p>",
	css: `p {
  display: inline-block;
  margin: 0;
  padding: 20px 28px;
  background: #0a0a0a;
  color: #fff;
  font: 500 52px/1 system-ui;
  letter-spacing: -0.02em;
}`,
	js: "",
	x: 0.05,
	y: 0.82,
	w: 0.4,
	width: 768,
	height: 92,
};

const FIELDS = {
	id: "Name",
	start: "Start",
	end: "End",
	x: "X %",
	y: "Y %",
	w: "Width %",
	width: "Canvas width",
	height: "Canvas height",
} as const;
type Field = keyof typeof FIELDS;
type Draft = Record<Language | Field, string>;

/** `1:02.5` or `62.5`, in seconds. */
export function parseTime(text: string): number {
	const parts = text.trim().split(":");
	if (!parts.every((part) => /^\d+(\.\d*)?$/.test(part))) return Number.NaN;
	return parts.reduce((total, part) => total * 60 + Number(part), 0);
}

const showTime = (sec: number) => {
	const minutes = Math.floor(sec / 60 + 1e-9);
	const rest = Number((sec - minutes * 60).toFixed(2));
	return minutes + ":" + (rest < 10 ? "0" : "") + rest;
};
const showPercent = (v: number) => String(Number((v * 100).toFixed(2)));

function draftOf(
	effect: Partial<HtmlEffect> & { startMs: number; endMs: number },
	clock: OutputClock,
) {
	return {
		id: effect.id ?? "",
		html: effect.html ?? "",
		css: effect.css ?? "",
		js: effect.js ?? "",
		start: showTime(clock.toOutput(effect.startMs / 1000)),
		end: showTime(clock.toOutput(effect.endMs / 1000)),
		x: showPercent(effect.x ?? 0),
		y: showPercent(effect.y ?? 0),
		w: showPercent(effect.w ?? 1),
		width: String(effect.width ?? 960),
		height: String(effect.height ?? 540),
	} satisfies Draft;
}

/** First problem in words, with the field it is about. */
function explain(error: { issues: { path: PropertyKey[]; message: string }[] }) {
	const { path, message } = error.issues[0];
	const field = path[path.length - 1];
	const name =
		typeof field === "string"
			? { ...FIELDS, ...TABS, startMs: "Start", endMs: "End" }[field as Field]
			: undefined;
	return (name ? name + ": " : "") + message;
}

export function ComponentDialog({
	id,
	clock,
	save,
	onClose,
	onSaved,
}: {
	/** Null for a new one. */
	id: string | null;
	clock: OutputClock;
	/** Wraps the write, so the timeline knows it is not the agent's. */
	save<T>(write: () => Promise<T>): Promise<T>;
	onClose(): void;
	onSaved(id: string | null): void;
}) {
	// The component as it was opened. The agent may rewrite the file meanwhile.
	const [original] = useState(() =>
		useProjectStore.getState().document?.htmlEffects?.find((effect) => effect.id === id),
	);
	const [initial] = useState<Draft>(() => {
		if (original) return draftOf(original, clock);
		const startSec = useProjectStore.getState().currentTimeSec;
		const from = clock.toOutput(startSec);
		const endSec = clock.toRuler(Math.min(clock.durationSec, from + 3));
		const begin =
			endSec - startSec > 0.2 ? startSec : clock.toRuler(Math.max(0, clock.durationSec - 3));
		return draftOf(
			{
				...DEFAULT,
				id: createId("component").slice(0, 14),
				startMs: Math.round(begin * 1000),
				endMs: Math.round(endSec * 1000),
			},
			clock,
		);
	});
	const [draft, setDraft] = useState(initial);
	const [tab, setTab] = useState<Language>("html");
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const [leaving, setLeaving] = useState(false);
	const code = useRef<HTMLTextAreaElement>(null);
	const dirty = (Object.keys(draft) as (keyof Draft)[]).some((key) => draft[key] !== initial[key]);
	const set = (key: keyof Draft, value: string) => {
		setDraft((now) => ({ ...now, [key]: value }));
		setError("");
		setLeaving(false);
	};

	useEffect(() => useProjectStore.getState().setPlaying(false), []);

	/** Untouched times keep their exact place, even inside a cut. */
	const rulerMs = (key: "start" | "end") => {
		const known = key === "start" ? original?.startMs : original?.endMs;
		if (known !== undefined && draft[key] === initial[key]) return known;
		return Math.round(clock.toRuler(parseTime(draft[key])) * 1000);
	};
	const effect = () => ({
		...original,
		id: draft.id.trim(),
		html: draft.html,
		css: draft.css || undefined,
		js: draft.js || undefined,
		startMs: rulerMs("start"),
		endMs: rulerMs("end"),
		x: Number(draft.x) / 100,
		y: Number(draft.y) / 100,
		w: Number(draft.w) / 100,
		width: Number(draft.width),
		height: Number(draft.height),
	});

	async function write(change: (effects: HtmlEffect[]) => unknown[], next: string | null) {
		const { document, saveDocument } = useProjectStore.getState();
		if (!document) return;
		const effects = document.htmlEffects ?? [];
		if (original && JSON.stringify(effects.find((e) => e.id === id)) !== JSON.stringify(original)) {
			setError("This component changed in edit.json. Copy your code, then open it again.");
			return;
		}
		const parsed = htmlEffectsSchema.safeParse(change(effects));
		if (!parsed.success) {
			setError(explain(parsed.error));
			return;
		}
		setBusy(true);
		const updated: AxcutDocument = { ...document, htmlEffects: parsed.data };
		const saved = await save(() =>
			saveDocument(updated, { history: true, protectLiveEdits: true }),
		);
		setBusy(false);
		if (!saved) {
			setError("Could not save. Check that edit.json is valid, then try again.");
			return;
		}
		onSaved(next);
		onClose();
	}

	const apply = () => {
		const next = effect();
		if (!next.id) return setError("Give it a name.");
		const effects = useProjectStore.getState().document?.htmlEffects ?? [];
		if (next.id !== id && effects.some((e) => e.id === next.id))
			return setError("There is already a component called " + next.id + ".");
		if (Number.isNaN(next.startMs) || Number.isNaN(next.endMs))
			return setError("Write times like 1:02.5.");
		if (next.endMs <= next.startMs) return setError("The end must come after the start.");
		void write(
			(all) => (original ? all.map((e) => (e.id === id ? next : e)) : [...all, next]),
			next.id,
		);
	};
	const field = (key: Field, span = 2) => (
		<label className={styles.field} style={{ gridColumn: "span " + span }}>
			<span>{FIELDS[key]}</span>
			<input
				value={draft[key]}
				onChange={(event) => set(key, event.target.value)}
				spellCheck={false}
			/>
		</label>
	);

	return (
		<Dialog.Root open onOpenChange={(open) => !open && onClose()}>
			<Dialog.Portal>
				<Dialog.Overlay className={styles.overlay} />
				<Dialog.Content
					className={styles.dialog}
					aria-modal="true"
					aria-describedby={undefined}
					onOpenAutoFocus={(event) => {
						event.preventDefault();
						code.current?.focus();
					}}
					onInteractOutside={(event) => event.preventDefault()}
					onEscapeKeyDown={(event) => {
						if (!dirty || leaving) return;
						event.preventDefault();
						setLeaving(true);
					}}
					onKeyDown={(event) => {
						// Portals bubble through React, and the timeline has its own keys.
						event.stopPropagation();
						if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !busy) apply();
					}}
					onPointerDown={(event) => event.stopPropagation()}
				>
					<Dialog.Title className={styles.title}>
						{original ? "Edit component" : "New component"}
					</Dialog.Title>
					<div className={styles.columns}>
						<div className={styles.code}>
							<div role="tablist" aria-label="Language" className={styles.tabs}>
								{(Object.keys(TABS) as Language[]).map((language) => (
									<button
										key={language}
										type="button"
										role="tab"
										aria-selected={language === tab}
										onClick={() => setTab(language)}
									>
										{TABS[language]}
									</button>
								))}
							</div>
							<textarea
								key={tab}
								ref={code}
								aria-label={TABS[tab]}
								value={draft[tab]}
								onChange={(event) => set(tab, event.target.value)}
								placeholder={
									tab === "js" ? "return html.replace('0', Math.round(progress * 100))" : undefined
								}
								spellCheck={false}
							/>
						</div>
						<div className={styles.side}>
							<Preview draft={draft} />
							<div className={styles.fields}>
								{field("id", 6)}
								{field("start", 3)}
								{field("end", 3)}
								{field("x")}
								{field("y")}
								{field("w")}
								{field("width", 3)}
								{field("height", 3)}
							</div>
						</div>
					</div>
					<div className={styles.footer}>
						{original && (
							<button
								type="button"
								className={styles.delete}
								disabled={busy}
								onClick={() => void write((all) => all.filter((e) => e.id !== id), null)}
							>
								Delete
							</button>
						)}
						<span role="alert" className={styles.error}>
							{error || (leaving ? "Press Esc again to discard your changes." : "")}
						</span>
						<button type="button" onClick={onClose} disabled={busy}>
							Cancel
						</button>
						<button type="button" className={styles.save} onClick={apply} disabled={busy}>
							Save
						</button>
					</div>
				</Dialog.Content>
			</Dialog.Portal>
		</Dialog.Root>
	);
}

/** Markup and styles in place on the frame, in a page that can run nothing and load nothing. */
function Preview({ draft }: { draft: Draft }) {
	const [aspect] = useState(() => {
		const { document } = useProjectStore.getState();
		return resolveAspectRatioValue(document, getEditorSettings(document).aspectRatio);
	});
	const frame = useRef<HTMLDivElement>(null);
	const [frameWidth, setFrameWidth] = useState(0);
	useEffect(() => {
		const el = frame.current;
		if (!el) return;
		const observer = new ResizeObserver(() => setFrameWidth(el.clientWidth));
		observer.observe(el);
		return () => observer.disconnect();
	}, []);
	const [code, setCode] = useState({ html: draft.html, css: draft.css });
	useEffect(() => {
		const timer = window.setTimeout(() => setCode({ html: draft.html, css: draft.css }), 250);
		return () => window.clearTimeout(timer);
	}, [draft.html, draft.css]);
	const page = useMemo(
		() =>
			"<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'\">" +
			"<style>html,body{margin:0;overflow:hidden;background:transparent}body{font-family:system-ui;color:white}*{box-sizing:border-box}" +
			code.css.replace(/<\/style/gi, "") +
			"</style>" +
			code.html,
		[code],
	);
	const width = Number(draft.width) || 1;
	const height = Number(draft.height) || 1;
	const scale = ((Number(draft.w) / 100) * frameWidth) / width || 0;
	return (
		<div>
			<div ref={frame} className={styles.frame} style={{ aspectRatio: aspect }}>
				<iframe
					title="Preview"
					sandbox=""
					srcDoc={page}
					tabIndex={-1}
					style={{
						width,
						height,
						left: (Number(draft.x) || 0) + "%",
						top: (Number(draft.y) || 0) + "%",
						transform: "scale(" + scale + ")",
					}}
				/>
			</div>
			{draft.js.trim() && <p className={styles.note}>JS runs after saving, not in this preview.</p>}
		</div>
	);
}
