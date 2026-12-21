import {
	Check,
	Copy,
	FileJson2,
	Film,
	FolderArchive,
	FolderOpen,
	PanelLeftClose,
	PanelLeftOpen,
	Plus,
	Search,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { flushProject } from "@/lib/ai-edition/store/dawnFiles";
import type { AiEditionProjectSummary } from "@/native/contracts";
import styles from "./Library.module.css";

interface Props {
	items: AiEditionProjectSummary[];
	id: string | null;
	dirty: boolean;
	error: string;
	collapsed: boolean;
	onToggle: () => void;
	onNew: () => void;
	onOpen: () => void;
	onSelect: (id: string) => void;
	onReload: () => void;
}

export function Library({
	items,
	id,
	dirty,
	error,
	collapsed,
	onToggle,
	onNew,
	onOpen,
	onSelect,
	onReload,
}: Props) {
	const [query, setQuery] = useState("");
	const [packing, setPacking] = useState(false);
	async function saveCopy() {
		if (!id || !window.electronAPI?.dawnEdit || packing) return;
		setPacking(true);
		try {
			if (!(await flushProject())) throw new Error("Save or reload your current edits first.");
			const saved = await window.electronAPI.dawnEdit(id, "pack");
			if (saved) toast.success("Saved a copy with media", { description: saved });
		} catch (error) {
			toast.error("Could not save a portable copy", { description: String(error) });
		} finally {
			setPacking(false);
		}
	}
	const shown = items.filter((item) =>
		item.title.toLowerCase().includes(query.trim().toLowerCase()),
	);
	async function copyPath() {
		if (!id || !window.electronAPI?.dawnEdit) return;
		try {
			await navigator.clipboard.writeText(await window.electronAPI.dawnEdit(id, "path"));
			toast.success("Copied the edit file path");
		} catch {
			toast.error("Could not copy the path");
		}
	}
	return (
		<aside className={styles.library} aria-label="Recording library" data-compact={collapsed}>
			<header>
				<button
					type="button"
					title={collapsed ? "Show recordings" : "Collapse recordings"}
					onClick={onToggle}
				>
					{collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
				</button>
				{!collapsed && <strong>Library</strong>}
				<button type="button" title="New project" onClick={onNew}>
					<Plus />
				</button>
				<button type="button" title="Open or manage projects" onClick={onOpen}>
					<FolderOpen />
				</button>
			</header>
			{!collapsed && (
				<>
					<label>
						<Search />
						<input
							placeholder="Find a project"
							value={query}
							onChange={(event) => setQuery(event.target.value)}
						/>
					</label>
					<nav aria-label="Projects">
						{shown.length === 0 && (
							<p>{query ? "No matches" : "Your recordings will appear here."}</p>
						)}
						{shown.map((item) => (
							<button
								type="button"
								key={item.id}
								aria-current={item.id === id}
								title={item.title}
								onClick={() => onSelect(item.id)}
							>
								<Film />
								<span>
									{item.title}
									<small>
										{new Date(item.updatedAt).toLocaleDateString(undefined, {
											month: "short",
											day: "numeric",
										})}{" "}
										· {item.assetCount} {item.assetCount === 1 ? "asset" : "assets"}
									</small>
								</span>
							</button>
						))}
					</nav>
				</>
			)}
			{id && (
				<footer>
					{!collapsed &&
						(error ? (
							<div role="alert" title={error}>
								<p>{error}</p>
								{dirty && (
									<button type="button" onClick={onReload}>
										Load disk version
									</button>
								)}
							</div>
						) : (
							<small>
								{!dirty && <Check />}
								{packing ? "Saving a copy…" : dirty ? "Unsaved edits" : "Saved locally"}
							</small>
						))}
					<button
						type="button"
						onClick={() => void window.electronAPI?.dawnEdit?.(id, "reveal")}
						title={error || "Reveal edit file"}
					>
						<FileJson2 />
						{!collapsed && "edit.json"}
					</button>
					<button type="button" title="Copy edit file path" onClick={() => void copyPath()}>
						<Copy />
					</button>
					<button
						type="button"
						disabled={packing || Boolean(error)}
						title="Save a portable copy with media"
						onClick={() => void saveCopy()}
					>
						<FolderArchive />
					</button>
				</footer>
			)}
		</aside>
	);
}
