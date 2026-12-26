import * as Popover from "@radix-ui/react-popover";
import { ChevronDown, FolderOpen } from "lucide-react";
import { useState } from "react";
import type { AxcutDocument } from "@/lib/ai-edition/schema";
import type { AiEditionProjectSummary } from "@/native/contracts";
import type { useProjects } from "./useProjects";
import styles from "./Viewer.module.css";

/** Fewer projects than this are found faster by eye. */
const SEARCH_FROM = 9;

const dayFormat = new Intl.DateTimeFormat("en", { month: "short", day: "numeric" });
const yearFormat = new Intl.DateTimeFormat("en", {
	month: "short",
	day: "numeric",
	year: "numeric",
});

export function formatDay(iso: string, now = new Date()): string {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return "";
	return (date.getFullYear() === now.getFullYear() ? dayFormat : yearFormat).format(date);
}

/** `m:ss`, or `h:mm:ss` from an hour on. */
export function formatLength(sec: number | undefined): string {
	if (!sec) return "";
	const total = Math.round(sec);
	const pad = (n: number) => String(n).padStart(2, "0");
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	return hours ? `${hours}:${pad(minutes)}:${pad(total % 60)}` : `${minutes}:${pad(total % 60)}`;
}

export function ProjectList({
	document,
	projects: { projects, refresh, open, browse },
}: {
	document: AxcutDocument | null;
	projects: Pick<ReturnType<typeof useProjects>, "projects" | "refresh" | "open" | "browse">;
}) {
	const [shown, setShown] = useState(false);
	const [query, setQuery] = useState("");
	const needle = query.trim().toLowerCase();
	const rows = needle
		? projects.filter((project) => project.title.toLowerCase().includes(needle))
		: projects;
	const pick = (action: () => void) => {
		setShown(false);
		action();
	};
	return (
		<Popover.Root
			open={shown}
			onOpenChange={(next) => {
				setShown(next);
				setQuery("");
				if (next) void refresh();
			}}
		>
			<Popover.Trigger className={styles.title} title="Projects">
				<span>{document?.project.title ?? "Projects"}</span>
				<ChevronDown size={16} strokeWidth={1.5} aria-hidden="true" />
			</Popover.Trigger>
			<Popover.Portal>
				<Popover.Content
					className={styles.list}
					align="start"
					sideOffset={6}
					collisionPadding={12}
					aria-label="Projects"
				>
					{projects.length >= SEARCH_FROM && (
						<input
							type="search"
							value={query}
							onChange={(event) => setQuery(event.target.value)}
							placeholder="Find a project"
							aria-label="Find a project"
						/>
					)}
					<ul>
						{rows.map((project) => (
							<Row
								key={project.id}
								project={project}
								current={project.id === document?.project.id}
								onOpen={() => pick(() => void open(project.id))}
							/>
						))}
						{rows.length === 0 && (
							<li className={styles.none}>{needle ? "No match" : "No projects yet"}</li>
						)}
					</ul>
					<button
						type="button"
						className={styles.openFile}
						onClick={() => pick(() => void browse())}
					>
						Open file…
						<kbd>⌘O</kbd>
					</button>
				</Popover.Content>
			</Popover.Portal>
		</Popover.Root>
	);
}

function Row({
	project,
	current,
	onOpen,
}: {
	project: AiEditionProjectSummary;
	current: boolean;
	onOpen: () => void;
}) {
	return (
		<li className={styles.row}>
			<button type="button" aria-current={current || undefined} onClick={onOpen}>
				<span>{project.title}</span>
				<time dateTime={project.updatedAt}>{formatDay(project.updatedAt)}</time>
				<small>{formatLength(project.durationSec)}</small>
			</button>
			<button
				type="button"
				aria-label={`Show ${project.title} in Finder`}
				title="Show in Finder"
				onClick={() => void window.electronAPI?.donEdit?.(project.id, "reveal")}
			>
				<FolderOpen size={16} strokeWidth={1.5} />
			</button>
		</li>
	);
}
