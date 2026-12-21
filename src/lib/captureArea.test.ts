import { describe, expect, it } from "vitest";
import { dragArea, drawArea, isValidArea, MIN_AREA } from "./captureArea";

describe("Display-local capture selection", () => {
	const box = { x: 100, y: 120, width: 600, height: 350 };
	const screen = { width: 1024, height: 768 };
	it("accepts only whole, in-bounds coordinates and rejects degenerate areas", () => {
		expect(isValidArea(box, screen)).toBe(true);
		for (const bad of [
			{ x: -1 },
			{ x: 500 },
			{ y: 420 },
			{ height: 1 },
			{ width: NaN },
			{ y: 0.25 },
		]) {
			expect(isValidArea({ ...box, ...bad }, screen)).toBe(false);
		}
	});
	it("draws in either direction and snaps to the screen boundaries", () => {
		expect(drawArea(700.1, 470.3, 100.1, 120.2, 1024, 768)).toEqual(box);
		expect(drawArea(0, 0, 2000, 900, 1024, 768)).toEqual({ x: 0, y: 0, ...screen });
		expect(drawArea(200, 200, -40, -10, 1024, 768)).toEqual({
			x: 0,
			y: 0,
			width: 200,
			height: 200,
		});
		expect(drawArea(100, 100, 120, 110, 1024, 768)).toBeNull();
	});
	it("keeps all handles and keyboard nudges within the selected display", () => {
		for (const handle of ["n", "s", "e", "w", "ne", "nw", "se", "sw", "move"]) {
			for (const dx of [-2000, -10, 0, 1500])
				for (const dy of [-1000, 3, 2000]) {
					const value = dragArea(box, handle, dx, dy, screen.width, screen.height);
					expect(isValidArea(value, screen)).toBe(true);
					if (handle === "move") expect(value).toMatchObject({ width: 600, height: 350 });
				}
		}
		expect(dragArea(box, "nw", 800, 800, 1024, 768)).toEqual({
			x: 700 - MIN_AREA,
			y: 470 - MIN_AREA,
			width: MIN_AREA,
			height: MIN_AREA,
		});
	});
});
