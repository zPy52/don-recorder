import { createId } from "@/lib/ai-edition/document/ids";
import { insertAssetClip } from "@/lib/ai-edition/document/timeline";
import { createEmptyDocument, ensureDocument } from "@/lib/ai-edition/schema";
import { EDGE_TO_EDGE_FRAME, NEW_PROJECT_CURSOR_SIZE } from "@/lib/projectDefaults";
import type { RecordingSession } from "@/lib/recordingSession";

type VideoSize = { width: number; height: number; durationMs: number };

/** A CLI take doesn't visit the editor to seed its clip or size its camera. */
export async function makeTakeDocument(
	session: RecordingSession,
	elapsedMs: number,
	probe: (file: string) => Promise<VideoSize>,
) {
	const [screen, camera] = await Promise.all([
		probe(session.screenVideoPath).catch(() => null),
		session.webcamVideoPath ? probe(session.webcamVideoPath).catch(() => null) : null,
	]);
	const durationSec = (session.screenDurationMs || screen?.durationMs || elapsedMs) / 1000;
	if (!Number.isFinite(durationSec) || durationSec <= 0)
		throw new Error("Cannot determine the duration of " + session.screenVideoPath);
	const label = session.screenVideoPath.split(/[\\/]/).pop() || "Recording";
	const doc = createEmptyDocument({
		projectId: createId("proj"),
		title: label.replace(/\.[^.]+$/, "") || "Recording",
		createdAt: new Date(session.createdAt).toISOString(),
	});
	const assetId = createId("asset");
	doc.project.primaryAssetId = assetId;
	doc.assets.push({
		id: assetId,
		kind: "video",
		label,
		originalPath: session.screenVideoPath,
		durationSec,
		video: screen
			? { width: screen.width, height: screen.height, codec: "unknown", fps: 0 }
			: undefined,
		cameraTrack: session.webcamVideoPath
			? {
					sourcePath: session.webcamVideoPath,
					startMs: 0,
					offsetMs: Math.round(session.webcamOffsetMs ?? 0),
					visible: true,
					...(camera && camera.width > 0 && camera.height > 0
						? { width: camera.width, height: camera.height }
						: {}),
				}
			: null,
	});
	doc.legacyEditor = {
		...EDGE_TO_EDGE_FRAME,
		aspectRatio: "auto",
		cursorSize: NEW_PROJECT_CURSOR_SIZE,
		webcamReactiveZoom: false,
		autoFocusAll: false,
		autoZoomEnabled: false,
	};
	return ensureDocument(
		insertAssetClip(doc, 0, {
			id: createId("clip"),
			assetId,
			sourceStartSec: 0,
			sourceEndSec: durationSec,
			origin: "system",
			reason: "Recorded take",
		}),
	);
}
