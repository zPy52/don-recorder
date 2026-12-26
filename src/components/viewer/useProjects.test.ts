import { expect, it } from "vitest";
import { droppedProjectFile } from "./useProjects";

it("finds the project file among dropped files and leaves media alone", () => {
	const files = ["take.mp4", "edit.json"].map((name) => ({ name }) as File);
	expect(droppedProjectFile(files)?.name).toBe("edit.json");
	expect(droppedProjectFile(files.slice(0, 1))).toBeUndefined();
});
