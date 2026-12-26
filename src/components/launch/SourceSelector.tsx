import { AppWindow, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import styles from "./SourceSelector.module.css";

type Windows = ProcessedDesktopSource[] | "loading" | "failed";

/** Picks the window to record: one click chooses it, Esc leaves things as they were. */
export function SourceSelector() {
	const [windows, setWindows] = useState<Windows>("loading");

	const load = useCallback(async () => {
		setWindows("loading");
		try {
			setWindows(
				await window.electronAPI.getSources({
					types: ["window"],
					thumbnailSize: { width: 480, height: 300 },
					fetchWindowIcons: true,
				}),
			);
		} catch (error) {
			console.error("Could not list the windows:", error);
			setWindows("failed");
		}
	}, []);
	useEffect(() => void load(), [load]);

	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") window.close();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, []);

	const list = Array.isArray(windows) ? windows : [];
	return (
		<main className={styles.panel}>
			<header>
				<h1>Record a window</h1>
				<button type="button" aria-label="Close" title="Close" onClick={() => window.close()}>
					<X size={16} strokeWidth={1.5} aria-hidden="true" />
				</button>
			</header>
			{list.length > 0 ? (
				<ul>
					{list.map((source) => (
						<li key={source.id}>
							<button
								type="button"
								data-testid="source-selector-card"
								title={source.name}
								onClick={() => void window.electronAPI.selectSource(source)}
							>
								<span className={styles.thumb}>
									{source.thumbnail ? (
										<img src={source.thumbnail} alt="" />
									) : (
										<AppWindow size={24} strokeWidth={1.5} aria-hidden="true" />
									)}
								</span>
								<span className={styles.name}>
									{source.appIcon && <img src={source.appIcon} alt="" />}
									<span>{source.name}</span>
								</span>
							</button>
						</li>
					))}
				</ul>
			) : (
				<div className={styles.empty}>
					{windows === "loading" ? (
						<p>Looking for windows</p>
					) : (
						<>
							<p>
								{windows === "failed" ? "The windows could not be listed." : "No open windows."}
							</p>
							<button type="button" onClick={() => void load()}>
								Try again
							</button>
						</>
					)}
				</div>
			)}
		</main>
	);
}
