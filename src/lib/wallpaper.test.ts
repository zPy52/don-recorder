import { describe, expect, it } from "vitest";
import { DEFAULT_WALLPAPER, parseAgentWallpaper, readWallpaper } from "./wallpaper";

describe("readWallpaper", () => {
	it("keeps a plain colour", () => {
		expect(readWallpaper("#1a1a2e")).toBe("#1a1a2e");
		expect(readWallpaper("  #ABC ")).toBe("#ABC");
		expect(readWallpaper("rgb(16, 32, 255)")).toBe("#1020ff");
		expect(readWallpaper("rgba(1 2 3 / 0.5)")).toBe("#010203");
	});

	it("keeps an image the user supplied, as a path the compositor can open", () => {
		expect(readWallpaper("/Users/ana/my wallpapers/desk.jpg")).toBe(
			"/Users/ana/my wallpapers/desk.jpg",
		);
		expect(readWallpaper("file:///Users/ana/a%20b.png")).toBe("/Users/ana/a b.png");
		expect(readWallpaper("file:///C:/pics/a.png")).toBe("C:/pics/a.png");
		expect(readWallpaper("data:image/png;base64,AAAA")).toBe("data:image/png;base64,AAAA");
	});

	it.each([
		"/wallpapers/wallpaper11.jpg",
		"file:///Applications/Openscreen.app/Contents/resources/wallpapers/wallpaper3.jpg",
		"file:///opt/openscreen/resources/assets/wallpapers/wallpaper3.jpg",
		"linear-gradient(135deg, #eaebed, #bcc0c6)",
		"radial-gradient(circle, red, blue)",
		"url(noise.png), linear-gradient(#000, #fff)",
		"rgb(300, 0, 0)",
		"red",
		"",
		undefined,
		7,
	])("reads %s as black", (value) => {
		expect(readWallpaper(value)).toBe(DEFAULT_WALLPAPER);
	});
});

describe("parseAgentWallpaper", () => {
	it("takes colours and embedded images only", () => {
		expect(parseAgentWallpaper("rgb(0,0,0)")).toBe("#000000");
		expect(parseAgentWallpaper("data:image/png;base64,AAAA")).toBe("data:image/png;base64,AAAA");
		for (const value of ["/etc/passwd", "https://a.b/c.png", "linear-gradient(red, blue)"]) {
			expect(() => parseAgentWallpaper(value)).toThrow(/must be a colour/);
		}
	});
});
