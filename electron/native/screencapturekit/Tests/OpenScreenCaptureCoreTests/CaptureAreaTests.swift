import CoreGraphics
import XCTest

import OpenScreenCaptureCore

final class CaptureAreaTests: XCTestCase {
	let monitor = CGRect(x: -1440, y: -240, width: 1440, height: 900)

	func testRetinaRegionKeepsTheFilterAndCursorInPoints() throws {
		let box = CGRect(x: 90, y: 110, width: 602, height: 350)
		let area = try XCTUnwrap(CaptureArea(localRect: box, displayFrame: monitor))
		XCTAssertEqual(area.sourceRect, box)
		XCTAssertEqual(area.captureFrame, CGRect(x: -1350, y: -130, width: 602, height: 350))
		let output = captureOutputSize(
			contentSize: area.sourceRect.size,
			pointPixelScale: 2,
			maxWidth: 3840,
			maxHeight: 2160
		)
		XCTAssertEqual(output.width, 1204)
		XCTAssertEqual(output.height, 700)
	}

	func testEntireScreenAndMinimumSizeAtBottomRightAreValid() {
		let full = CGRect(origin: .zero, size: monitor.size)
		XCTAssertEqual(CaptureArea(localRect: full, displayFrame: monitor)?.captureFrame, monitor)
		let last = CGRect(x: 1392, y: 852, width: 48, height: 48)
		XCTAssertEqual(CaptureArea(localRect: last, displayFrame: monitor)?.sourceRect, last)
	}

	func testAStaleOrInvalidSelectionCannotFallBackToSharingTheDisplay() {
		for invalid in [
			CGRect(x: -1, y: 20, width: 640, height: 360),
			CGRect(x: 20, y: 0, width: 0, height: 360),
			CGRect(x: 20, y: 0, width: 320, height: 47),
			CGRect(x: 20, y: 0, width: 320, height: -200),
			CGRect(x: 20.25, y: 0, width: 320, height: 200),
			CGRect(x: 20, y: 0, width: 1421, height: 360),
			CGRect(x: 20, y: 541, width: 640, height: 360),
		] {
			XCTAssertNil(CaptureArea(localRect: invalid, displayFrame: monitor))
		}
	}
}
