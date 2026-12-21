import CoreGraphics

/// A display selection in points. ScreenCaptureKit takes a display-local rectangle.
/// The cursor sampler uses global desktop coordinates, including negative origins.
public struct CaptureArea {
	public let sourceRect: CGRect
	public let captureFrame: CGRect

	public init?(localRect: CGRect, displayFrame: CGRect) {
		let x = localRect.origin.x
		let y = localRect.origin.y
		let width = localRect.size.width
		let height = localRect.size.height
		guard [x, y, width, height].allSatisfy({ $0.isFinite && $0.rounded() == $0 }),
			x >= 0, y >= 0, width >= 48, height >= 48,
			x + width <= displayFrame.width, y + height <= displayFrame.height
		else { return nil }

		sourceRect = localRect
		captureFrame = localRect.offsetBy(dx: displayFrame.minX, dy: displayFrame.minY)
	}
}
