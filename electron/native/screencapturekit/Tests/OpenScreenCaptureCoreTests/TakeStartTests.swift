import CoreMedia
import XCTest

import OpenScreenCaptureCore

final class TakeStartTests: XCTestCase {
	private func at(_ value: Double) -> CMTime {
		CMTime(seconds: value, preferredTimescale: 1_000_000_000)
	}

	func testATakeThatIsNotHeldWritesEveryFrameAtItsOwnTime() {
		var start = TakeStart(held: false)
		XCTAssertFalse(start.isHeld)
		XCTAssertEqual(start.place(at(10)), .write(at(10)))
		// A stray `go` moves nothing.
		start.begin(at: at(20))
		XCTAssertEqual(start.place(at(10.1)), .write(at(10.1)))
	}

	func testNothingIsWrittenBeforeGo() {
		var start = TakeStart(held: true)
		for index in 0..<180 {
			XCTAssertEqual(start.place(at(10 + Double(index) / 60)), .keep)
		}
		XCTAssertTrue(start.isHeld)
	}

	func testTheKeptFrameOpensTheTakeAtGo() {
		var start = TakeStart(held: true)
		XCTAssertEqual(start.place(at(10)), .keep)
		start.begin(at: at(13))
		XCTAssertFalse(start.isHeld)
		XCTAssertEqual(start.place(at(10)), .write(at(13)))
		XCTAssertEqual(start.place(at(13.02)), .write(at(13.02)))
	}

	func testFramesInFlightAtGoFollowItInOrder() {
		var start = TakeStart(held: true)
		start.begin(at: at(13))
		var gate = VideoTimestampGate()
		for time in [10, 12.98, 12.999, 13.02, 13.04] {
			guard case .write(let placed) = start.place(at(time)) else { return XCTFail("kept \(time)") }
			XCTAssertGreaterThanOrEqual(CMTimeCompare(placed, at(13)), 0)
			XCTAssertEqual(gate.check(placed), .admit)
			gate.record(placed)
		}
	}

	/// `go` came before the stream had anything: the take opens when the first frame arrives.
	func testAHelperThatWasNotReadyOpensWithItsFirstFrame() {
		var start = TakeStart(held: true)
		start.begin(at: at(13))
		XCTAssertEqual(start.place(at(14.5)), .write(at(14.5)))
	}

	func testOnlyTheFirstGoCounts() {
		var start = TakeStart(held: true)
		start.begin(at: at(13))
		start.begin(at: at(15))
		XCTAssertEqual(start.place(at(12)), .write(at(13)))
	}

	/// The camera is the one track that may open with a frame from just before `go`.
	func testTheCameraOpensWithTheFrameThatWasCurrentAtGo() {
		var camera = CameraTimeline()
		for index in 0..<90 {
			XCTAssertEqual(camera.decide(at(10 + Double(index) / 30)), .hold)
		}
		camera.begin(at: at(13))
		XCTAssertEqual(camera.decide(at(12.99)), .start)
		camera.record(at(12.99))
		XCTAssertEqual(camera.offsetMs ?? 0, -10, accuracy: 0.001)
	}
}
