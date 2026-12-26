import { lazy, Suspense, useEffect, useState } from "react";
import "./styles/fonts.css";
import "./styles/design-tokens.css";
import { installBrowserShims } from "./native/browserShim";

installBrowserShims();

import { CaptureFrame } from "./components/launch/CaptureFrame";
import { CountdownOverlay } from "./components/launch/CountdownOverlay.tsx";
import { FloatingCameraPreview } from "./components/launch/FloatingCameraPreview";
import { LaunchWindow } from "./components/launch/LaunchWindow";
import { NotesWindow } from "./components/launch/NotesWindow.tsx";
import { SourceSelector } from "./components/launch/SourceSelector";
import { PermissionsWindow } from "./components/permissions/PermissionsWindow";
import { Toaster } from "./components/ui/sonner";
import { TooltipProvider } from "./components/ui/tooltip";
import { loadAllCustomFonts } from "./lib/customFonts";
import { registerTextFontFaces } from "./lib/textFonts";

const Viewer = lazy(() => import("./components/viewer/Viewer"));
const CliExportRunner = lazy(() => import("./cli/CliExportRunner"));
const CliRecordRunner = lazy(() => import("./cli/CliRecordRunner"));
const CliSourcesRunner = lazy(() => import("./cli/CliSourcesRunner"));
const CliCaptionsRunner = lazy(() => import("./cli/CliCaptionsRunner"));
export default function App() {
	const [windowType, setWindowType] = useState(
		() => new URLSearchParams(window.location.search).get("windowType") || "",
	);
	const showNotes = new URLSearchParams(window.location.search).get("showNotes") === "true";

	useEffect(() => {
		const type = new URLSearchParams(window.location.search).get("windowType") || "";
		if (type !== windowType) {
			setWindowType(type);
		}

		if (
			[
				"hud-overlay",
				"capture-frame",
				"source-selector",
				"countdown-overlay",
				"camera-preview",
			].includes(type)
		) {
			document.body.style.background = "transparent";
			document.documentElement.style.background = "transparent";
			document.getElementById("root")?.style.setProperty("background", "transparent");
		}

		// HUD is a fixed-size BrowserWindow; pin the document shell and hide overflow
		// so the renderer can't introduce scrollbars (see issue #305).
		if (type === "hud-overlay" || type === "camera-preview") {
			document.documentElement.style.height = "100%";
			document.documentElement.style.overflow = "hidden";
			document.body.style.height = "100%";
			document.body.style.margin = "0";
			document.body.style.overflow = "hidden";
			const root = document.getElementById("root");
			root?.style.setProperty("height", "100%");
			root?.style.setProperty("min-height", "0");
			root?.style.setProperty("overflow", "hidden");
		}
	}, [windowType]);

	useEffect(() => {
		// Load custom fonts on app initialization
		loadAllCustomFonts().catch((error) => {
			console.error("Failed to load custom fonts:", error);
		});
		registerTextFontFaces();
	}, []);

	const content = (() => {
		switch (windowType) {
			case "hud-overlay":
				return (
					<LaunchWindow
						isCompactHud={new URLSearchParams(window.location.search).get("hudWayland") === "1"}
					/>
				);
			case "camera-preview":
				return <FloatingCameraPreview />;
			case "capture-frame":
				return <CaptureFrame />;
			case "source-selector":
				return <SourceSelector />;
			case "countdown-overlay":
				return <CountdownOverlay />;
			case "permissions":
				return <PermissionsWindow />;
			case "cli-export":
				return (
					<Suspense fallback={null}>
						<CliExportRunner />
					</Suspense>
				);
			case "cli-record":
				return (
					<Suspense fallback={null}>
						<CliRecordRunner />
					</Suspense>
				);
			case "cli-sources":
				return (
					<Suspense fallback={null}>
						<CliSourcesRunner />
					</Suspense>
				);
			case "cli-captions":
				return (
					<Suspense fallback={null}>
						<CliCaptionsRunner />
					</Suspense>
				);
			case "editor":
				return (
					<Suspense fallback={null}>
						<Viewer />
					</Suspense>
				);
			default:
				return <h1>Don Recorder</h1>;
		}
	})();

	return (
		<TooltipProvider>
			{showNotes ? <NotesWindow /> : content}
			{/* The HUD mounts its own, placed clear of the bar (LaunchWindow). */}
			{windowType !== "hud-overlay" && (
				// Under the top bar in the editor, clear of the timeline.
				<Toaster {...(windowType === "editor" && { position: "top-right", offset: 56 })} />
			)}
		</TooltipProvider>
	);
}
