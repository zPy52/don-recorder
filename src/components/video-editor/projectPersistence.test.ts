import { describe, expect, it } from "vitest";
import { migrateProjectDataToAxcutDocument } from "@/lib/ai-edition/document/migrate";
import { getEditorSettings } from "@/lib/ai-edition/store/editorSettings";
import { DEFAULT_CURSOR_THEME_ID } from "@/lib/cursor/cursorThemes";
import { DEFAULT_WALLPAPER } from "@/lib/wallpaper";
import {
	createProjectData,
	createProjectSnapshot,
	hasProjectUnsavedChanges,
	normalizeProjectEditor,
	PROJECT_VERSION,
	type ProjectEditorState,
	resolveProjectMedia,
	validateProjectData,
} from "./projectPersistence";

describe("projectPersistence media compatibility", () => {
	it("accepts legacy projects with a single videoPath", () => {
		const project = {
			version: 1,
			videoPath: "/tmp/screen.webm",
			editor: {},
		};

		expect(validateProjectData(project)).toBe(true);
		expect(resolveProjectMedia(project)).toEqual({
			screenVideoPath: "/tmp/screen.webm",
		});
	});

	it("creates version 2 projects with explicit media", () => {
		const project = createProjectData(
			{
				screenVideoPath: "/tmp/screen.webm",
				webcamVideoPath: "/tmp/webcam.webm",
			},
			{
				wallpaper: "/wallpapers/wallpaper1.jpg",
				shadowIntensity: 0,
				backgroundBlur: 0,
				motionBlurAmount: 0,
				depthOfField: true,
				borderRadius: 0,
				padding: 50,
				cropRegion: { x: 0, y: 0, width: 1, height: 1 },
				zoomRegions: [],
				cameraFullscreenRegions: [],
				autoZoomEnabled: true,
				autoFocusAll: false,
				trimRegions: [],
				speedRegions: [],
				annotationRegions: [],
				aspectRatio: "16:9",
				webcamLayoutPreset: "picture-in-picture",
				webcamMaskShape: "circle",
				webcamMirrored: true,
				webcamReactiveZoom: false,
				webcamSizePreset: 25,
				webcamPosition: null,
				exportQuality: "good",
				exportFormat: "mp4",
				gifFrameRate: 15,
				gifLoop: true,
				gifSizePreset: "medium",
				cursorTheme: DEFAULT_CURSOR_THEME_ID,
			},
		);

		expect(project.version).toBe(PROJECT_VERSION);
		expect(project.media).toEqual({
			screenVideoPath: "/tmp/screen.webm",
			webcamVideoPath: "/tmp/webcam.webm",
		});
		expect(validateProjectData(project)).toBe(true);
	});

	it("passes cursor tuning keys through so the CLI export can read them", () => {
		const editor = normalizeProjectEditor({
			cursorSize: 0.3,
			cursorSmoothing: 0.5,
			cursorMotionBlur: 0.1,
			cursorClickBounce: 1.5,
		});
		expect(editor).toMatchObject({
			cursorSize: 0.3,
			cursorSmoothing: 0.5,
			cursorMotionBlur: 0.1,
			cursorClickBounce: 1.5,
		});
	});

	it("passes the format fill choice through, and leaves it unset when absent", () => {
		expect(normalizeProjectEditor({ formatFollowCursor: true }).formatFollowCursor).toBe(true);
		expect(normalizeProjectEditor({ formatFollowCursor: false }).formatFollowCursor).toBe(false);
		expect("formatFollowCursor" in normalizeProjectEditor({})).toBe(false);
	});

	it("omits cursor tuning keys that are absent or malformed", () => {
		const editor = normalizeProjectEditor({
			cursorSize: Number.NaN,
			cursorClickBounce: "big" as never,
		});
		expect("cursorSize" in editor).toBe(false);
		expect("cursorSmoothing" in editor).toBe(false);
		expect("cursorMotionBlur" in editor).toBe(false);
		expect("cursorClickBounce" in editor).toBe(false);
	});

	it("omits a frame or frame theme it does not know", () => {
		const editor = normalizeProjectEditor({ frame: "holo-visor", frameTheme: "neon" } as never);
		expect("frame" in editor).toBe(false);
		expect("frameTheme" in editor).toBe(false);
	});

	it("normalizes webcam mask shape values safely", () => {
		expect(normalizeProjectEditor({ webcamMaskShape: "rounded" }).webcamMaskShape).toBe("rounded");
		expect(
			normalizeProjectEditor({ webcamMaskShape: "not-a-real-shape" as never }).webcamMaskShape,
		).toBe("rectangle");
	});

	it("normalizes webcam mirroring safely", () => {
		expect(normalizeProjectEditor({ webcamMirrored: true }).webcamMirrored).toBe(true);
		expect(normalizeProjectEditor({ webcamMirrored: false }).webcamMirrored).toBe(false);
		expect(normalizeProjectEditor({ webcamMirrored: "yes" as never }).webcamMirrored).toBe(false);
	});

	it("normalizes blur region type and mosaic block size safely", () => {
		const editor = normalizeProjectEditor({
			annotationRegions: [
				{
					id: "annotation-1",
					startMs: 0,
					endMs: 500,
					type: "blur",
					content: "",
					position: { x: 10, y: 10 },
					size: { width: 20, height: 20 },
					style: {
						color: "#fff",
						backgroundColor: "transparent",
						fontSize: 32,
						fontFamily: "Inter",
						fontWeight: "bold",
						fontStyle: "normal",
						textDecoration: "none",
						textAlign: "center",
					},
					zIndex: 1,
					blurData: {
						type: "mosaic",
						shape: "rectangle",
						color: "black",
						intensity: 999,
						blockSize: 999,
					},
				},
				{
					id: "annotation-2",
					startMs: 0,
					endMs: 500,
					type: "blur",
					content: "",
					position: { x: 10, y: 10 },
					size: { width: 20, height: 20 },
					style: {
						color: "#fff",
						backgroundColor: "transparent",
						fontSize: 32,
						fontFamily: "Inter",
						fontWeight: "bold",
						fontStyle: "normal",
						textDecoration: "none",
						textAlign: "center",
					},
					zIndex: 2,
					blurData: {
						type: "invalid" as never,
						shape: "rectangle",
						color: "invalid" as never,
						intensity: 10,
						blockSize: 0,
					},
				},
			],
		});

		expect(editor.annotationRegions[0].blurData?.type).toBe("mosaic");
		expect(editor.annotationRegions[0].blurData?.color).toBe("black");
		expect(editor.annotationRegions[0].blurData?.intensity).toBe(40);
		expect(editor.annotationRegions[0].blurData?.blockSize).toBe(48);
		expect(editor.annotationRegions[1].blurData?.type).toBe("mosaic");
		expect(editor.annotationRegions[1].blurData?.color).toBe("white");
		expect(editor.annotationRegions[1].blurData?.blockSize).toBe(4);
	});

	it("reads the retired iso camera as Left, which kept its look", () => {
		const zoom = { startMs: 0, endMs: 1000, depth: 3 as const, focus: { cx: 0.5, cy: 0.5 } };
		const [iso, unknown] = normalizeProjectEditor({
			zoomRegions: [
				{ ...zoom, id: "iso", rotationPreset: "iso" as never },
				{ ...zoom, id: "unknown", rotationPreset: "swing-clicks" as never },
			],
		}).zoomRegions;
		expect(iso.rotationPreset).toBe("left");
		expect("rotationPreset" in unknown).toBe(false);
	});

	it("accepts the dual frame webcam layout preset", () => {
		expect(normalizeProjectEditor({ webcamLayoutPreset: "dual-frame" }).webcamLayoutPreset).toBe(
			"dual-frame",
		);
	});

	it("falls back from dual frame to picture in picture for portrait aspect ratios", () => {
		expect(
			normalizeProjectEditor({
				aspectRatio: "9:16",
				webcamLayoutPreset: "dual-frame",
			}).webcamLayoutPreset,
		).toBe("picture-in-picture");
	});

	it("clears webcamPosition when the normalized preset is not picture in picture", () => {
		expect(
			normalizeProjectEditor({
				webcamLayoutPreset: "dual-frame",
				webcamPosition: { cx: 0.2, cy: 0.8 },
			}).webcamPosition,
		).toBeNull();
	});
});

it("creates stable snapshots for identical project state", () => {
	const media = {
		screenVideoPath: "/tmp/screen.webm",
		webcamVideoPath: "/tmp/webcam.webm",
	};
	const editor = normalizeProjectEditor({
		wallpaper: "/wallpapers/wallpaper1.jpg",
		shadowIntensity: 0,
		backgroundBlur: 0,
		motionBlurAmount: 0,
		depthOfField: true,
		borderRadius: 0,
		padding: 50,
		cropRegion: { x: 0, y: 0, width: 1, height: 1 },
		zoomRegions: [],
		trimRegions: [],
		speedRegions: [],
		annotationRegions: [],
		aspectRatio: "16:9",
		webcamLayoutPreset: "picture-in-picture",
		webcamMaskShape: "circle",
		exportQuality: "good",
		exportFormat: "mp4",
		gifFrameRate: 15,
		gifLoop: true,
		gifSizePreset: "medium",
	});

	expect(createProjectSnapshot(media, editor)).toBe(createProjectSnapshot(media, editor));
});

it("detects unsaved changes from differing snapshots", () => {
	expect(hasProjectUnsavedChanges(null, null)).toBe(false);
	expect(hasProjectUnsavedChanges("same", "same")).toBe(false);
	expect(hasProjectUnsavedChanges("current", "baseline")).toBe(true);
});

describe("wallpaper", () => {
	it("keeps a colour or the user's own image, and reads older builds' backgrounds as black", () => {
		const read = (wallpaper: string) => normalizeProjectEditor({ wallpaper }).wallpaper;
		expect(read("#1a1a2e")).toBe("#1a1a2e");
		expect(read("data:image/png;base64,AAA")).toBe("data:image/png;base64,AAA");
		expect(read("file:///home/user/Pictures/wallpapers/wallpaper1.jpg")).toBe(
			"/home/user/Pictures/wallpapers/wallpaper1.jpg",
		);
		expect(read("/wallpapers/wallpaper2.jpg")).toBe(DEFAULT_WALLPAPER);
		expect(read("linear-gradient(90deg, red, blue)")).toBe(DEFAULT_WALLPAPER);
	});
});

// The CLI export's own path: normalize the v2 editor, migrate it into `legacyEditor`, then read
// it back the way the editor and the scene builder do. A key dropped on the way is a frame the
// project asks for and the export does not draw.
describe("recording frame through the CLI export path", () => {
	const migrate = (editor: Partial<ProjectEditorState>) =>
		migrateProjectDataToAxcutDocument({
			version: PROJECT_VERSION,
			media: { screenVideoPath: "/tmp/screen.mp4" },
			editor: normalizeProjectEditor(editor),
		});

	it("carries the frame and its theme into legacyEditor", () => {
		for (const frame of ["window", "laptop", "phone", "monitor"] as const) {
			const doc = migrate({ frame, frameTheme: "dark" });
			expect(doc.legacyEditor).toMatchObject({ frame, frameTheme: "dark" });
			expect(getEditorSettings(doc)).toMatchObject({ frame, frameTheme: "dark" });
		}
	});

	it("keeps the old window-light / window-dark for the editor to split", () => {
		const doc = migrate({ frame: "window-dark" });
		expect(doc.legacyEditor?.frame).toBe("window-dark");
		expect(getEditorSettings(doc)).toMatchObject({ frame: "window", frameTheme: "dark" });
	});

	it("exports no frame when the project names none, or one this build does not know", () => {
		expect(getEditorSettings(migrate({})).frame).toBe("none");
		expect(getEditorSettings(migrate({ frame: "holo-visor" } as never)).frame).toBe("none");
	});
});
