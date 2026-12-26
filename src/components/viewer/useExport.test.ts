import { describe, expect, it } from "vitest";
import { type AxcutDocument, createEmptyDocument, documentSchema } from "@/lib/ai-edition/schema";
import { exportSizes } from "./useExport";

function take(width: number, height: number): AxcutDocument {
	const doc = createEmptyDocument({ title: "Take", projectId: "take" });
	return documentSchema.parse({
		...doc,
		assets: [
			{
				id: "screen",
				kind: "video",
				label: "screen.mp4",
				originalPath: "/tmp/screen.mp4",
				video: { width, height },
			},
		],
		timeline: {
			...doc.timeline,
			clips: [
				{
					id: "clip",
					assetId: "screen",
					sourceStartSec: 0,
					sourceEndSec: 5,
					timelineStartSec: 0,
					timelineEndSec: 5,
					origin: "user",
				},
			],
		},
	});
}

describe("exportSizes", () => {
	it("offers each size below the source, then the source", () => {
		const sizes = exportSizes(take(2880, 1800), 60);
		expect(sizes.map((size) => size.label)).toEqual(["720p", "1080p", "Source"]);
		expect(sizes[2]).toMatchObject({ width: 2880, height: 1800 });
	});

	it("never offers to enlarge a small take", () => {
		expect(exportSizes(take(1280, 720), 30).map((size) => size.label)).toEqual(["Source"]);
	});
});
