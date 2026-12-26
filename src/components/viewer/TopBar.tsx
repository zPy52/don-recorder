import { useEffect, useState } from "react";
import type { AxcutDocument } from "@/lib/ai-edition/schema";
import { FILE_CONFLICT } from "@/lib/ai-edition/store/donFiles";
import { useRenderingComponents } from "@/native/nativeCompositorStore";
import { ProjectList } from "./ProjectList";
import type { ExportJob } from "./useExport";
import type { useProjects } from "./useProjects";
import styles from "./Viewer.module.css";

interface TopBarProps {
	document: AxcutDocument | null;
	fileError: string;
	projects: ReturnType<typeof useProjects>;
	job: ExportJob | null;
	onCancelExport: () => void;
	onExport: () => void;
	canExport: boolean;
}

export function TopBar({
	document,
	fileError,
	projects,
	job,
	onCancelExport,
	onExport,
	canExport,
}: TopBarProps) {
	const rendering = useRenderingComponents();
	return (
		<header className={styles.bar}>
			<ProjectList document={document} projects={projects} />
			{document && (
				<FileStatus
					key={document.project.id}
					projectId={document.project.id}
					error={fileError}
					onReload={projects.reload}
				/>
			)}
			<div className={styles.actions}>
				{rendering && (
					<span className={styles.quiet} role="status">
						Rendering components
					</span>
				)}
				{job && (
					<div
						className={styles.job}
						role="progressbar"
						aria-label={`Exporting ${job.title}`}
						aria-valuenow={job.percent}
						aria-valuemin={0}
						aria-valuemax={100}
						title={`Exporting ${job.title}`}
					>
						<span>Exporting {job.percent}%</span>
						<button type="button" onClick={onCancelExport}>
							Cancel
						</button>
					</div>
				)}
				{document && document.assets.length > 0 && (
					<>
						<button
							type="button"
							className="pill"
							title="Show the recorder"
							onClick={() => void window.electronAPI?.switchToHud()}
						>
							Record
						</button>
						<button
							type="button"
							className="pill pill-solid"
							onClick={onExport}
							disabled={!canExport || job !== null}
						>
							Export
						</button>
					</>
				)}
			</div>
			{job && (
				<div className={styles.progress} style={{ transform: `scaleX(${job.percent / 100})` }} />
			)}
		</header>
	);
}

/** `edit.json` and whether the window shows what is in it. A click copies its path. */
function FileStatus({
	projectId,
	error,
	onReload,
}: {
	projectId: string;
	error: string;
	onReload: () => void;
}) {
	const [copied, setCopied] = useState(false);
	useEffect(() => {
		if (!copied) return;
		const timer = window.setTimeout(() => setCopied(false), 1600);
		return () => window.clearTimeout(timer);
	}, [copied]);

	const copy = async () => {
		const path = await window.electronAPI?.donEdit?.(projectId, "path");
		if (typeof path !== "string") return;
		await window.electronAPI?.copyToClipboard?.(path);
		setCopied(true);
	};

	const conflict = error === FILE_CONFLICT;
	const problem = conflict ? error : error && `edit.json is not valid: ${error}`;
	return (
		<div className={styles.file} data-state={error ? "error" : "ok"}>
			<button
				type="button"
				onClick={() => void copy()}
				title={problem || "Copy the path of edit.json"}
			>
				<i aria-hidden="true" />
				<span role="status">{copied ? "Path copied" : problem || "edit.json"}</span>
			</button>
			{conflict && (
				<button type="button" className={styles.link} onClick={onReload}>
					Load file
				</button>
			)}
		</div>
	);
}
