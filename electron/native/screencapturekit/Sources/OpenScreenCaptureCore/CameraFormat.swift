import Foundation

public struct CameraFormat: Equatable {
	public let width: Int
	public let height: Int
	public let maxFps: Double

	public init(width: Int, height: Int, maxFps: Double) {
		self.width = width
		self.height = height
		self.maxFps = maxFps
	}
}

/// The largest format inside `width` x `height` that keeps up with `fps`, 16:9 first since that
/// is the shape asked for. A camera with nothing that small gives its smallest. Nil when no
/// format reaches the rate: the camera is then left as it is.
public func bestCameraFormat(_ formats: [CameraFormat], width: Int, height: Int, fps: Int) -> Int? {
	// 29.97 counts as 30.
	let usable = formats.indices.filter { formats[$0].maxFps >= Double(fps) - 0.5 }
	func isWide(_ format: CameraFormat) -> Bool { format.width * 9 == format.height * 16 }
	func area(_ index: Int) -> Int { formats[index].width * formats[index].height }
	let inside = usable.filter { formats[$0].width <= width && formats[$0].height <= height }
	guard !inside.isEmpty else { return usable.min { area($0) < area($1) } }
	let wide = inside.filter { isWide(formats[$0]) }
	return (wide.isEmpty ? inside : wide).max { area($0) < area($1) }
}
