/** What a project shows behind the recording unless its edit.json says otherwise. */
export const DEFAULT_WALLPAPER = "#000000";

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB_RE = /^rgba?\(\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*(?:[,/].*)?\)$/i;
const EMBEDDED_IMAGE_RE = /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/;
/** The pictures older builds shipped, as they stored them: bundled path or install path. */
const RETIRED_RE = /(?:^|\/(?:public|resources|assets))\/wallpapers\/wallpaper\d+\.jpg$/i;

function readColor(value: string): string | null {
	if (HEX_COLOR_RE.test(value)) return value;
	const channels = RGB_RE.exec(value)?.slice(1, 4).map(Number);
	if (!channels || channels.some((channel) => channel > 255)) return null;
	return `#${channels.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * A stored background as the compositor takes it: a `#` colour, or an image as a path or a
 * data URL. The gradients and pictures of older builds are gone, and read as black.
 */
export function readWallpaper(value: unknown): string {
	if (typeof value !== "string") return DEFAULT_WALLPAPER;
	const trimmed = value.trim();
	const color = readColor(trimmed);
	if (color) return color;
	if (RETIRED_RE.test(trimmed)) return DEFAULT_WALLPAPER;
	if (trimmed.startsWith("file://")) {
		try {
			// `/C:/pictures/a.jpg` on Windows: the slash before the drive is not part of the path.
			return decodeURIComponent(new URL(trimmed).pathname).replace(/^\/(?=[A-Za-z]:\/)/, "");
		} catch {
			return DEFAULT_WALLPAPER;
		}
	}
	return /^(?:\/|[A-Za-z]:[\\/]|data:image\/)/.test(trimmed) ? trimmed : DEFAULT_WALLPAPER;
}

/**
 * A background the agent may set. Only self-contained values: a path or a URL would let a
 * model read files from the disk or the network.
 */
export function parseAgentWallpaper(value: string): string {
	const trimmed = value.trim();
	const color = readColor(trimmed);
	if (color) return color;
	if (EMBEDDED_IMAGE_RE.test(trimmed)) return trimmed;
	throw new TypeError("must be a colour (#rrggbb or rgb()) or a base64 PNG or JPEG data URL.");
}
