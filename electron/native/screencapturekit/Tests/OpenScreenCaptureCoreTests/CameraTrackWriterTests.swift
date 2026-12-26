import AVFoundation
import XCTest
@testable import OpenScreenCaptureCore

final class CameraTimelineTests: XCTestCase {
	private func at(_ ms: Double) -> CMTime { CMTime(seconds: 5000 + ms / 1000, preferredTimescale: 1_000_000_000) }

	func testFramesBeforeTheTakeAreHeldAndTheNewestOneStartsTheFile() {
		var timeline = CameraTimeline()
		XCTAssertEqual(timeline.decide(at(-60)), .hold)
		XCTAssertEqual(timeline.decide(at(-27)), .hold)
		timeline.begin(at: at(0))
		XCTAssertEqual(timeline.decide(at(-27)), .start)
		timeline.record(at(-27))
		XCTAssertEqual(timeline.decide(at(6)), .append)
		XCTAssertEqual(timeline.offsetMs!, -27, accuracy: 0.001)
	}

	func testALateCameraIsPlacedWhereItArrived() {
		var timeline = CameraTimeline()
		timeline.begin(at: at(0))
		XCTAssertNil(timeline.offsetMs)
		XCTAssertEqual(timeline.decide(at(1840)), .start)
		timeline.record(at(1840))
		XCTAssertEqual(timeline.offsetMs!, 1840, accuracy: 0.001)
	}

	func testTheOriginIsSetOnce() {
		var timeline = CameraTimeline()
		timeline.begin(at: at(0))
		timeline.begin(at: at(900))
		timeline.record(at(10))
		XCTAssertEqual(timeline.offsetMs!, 10, accuracy: 0.001)
	}

	func testAFrameThatDoesNotAdvanceIsRefused() {
		var timeline = CameraTimeline()
		timeline.begin(at: at(0))
		timeline.record(at(33))
		XCTAssertEqual(timeline.decide(at(33)), .refuse)
		XCTAssertEqual(timeline.decide(at(32)), .refuse)
		XCTAssertEqual(timeline.decide(at(34)), .append)
		XCTAssertEqual(timeline.refusedFrames, 2)
	}
}

final class CameraTrackWriterTests: XCTestCase {
	private func frame(at seconds: Double) throws -> CMSampleBuffer {
		var image: CVPixelBuffer?
		CVPixelBufferCreate(
			nil, 320, 180, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
			[kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &image
		)
		var format: CMVideoFormatDescription?
		CMVideoFormatDescriptionCreateForImageBuffer(allocator: nil, imageBuffer: image!, formatDescriptionOut: &format)
		var timing = CMSampleTimingInfo(
			duration: .invalid,
			presentationTimeStamp: CMTime(seconds: seconds, preferredTimescale: 1_000_000_000),
			decodeTimeStamp: .invalid
		)
		var sample: CMSampleBuffer?
		CMSampleBufferCreateReadyWithImageBuffer(
			allocator: nil, imageBuffer: image!, formatDescription: format!,
			sampleTiming: &timing, sampleBufferOut: &sample
		)
		return try XCTUnwrap(sample)
	}

	private func timestamps(of url: URL) async throws -> [Double] {
		let asset = AVURLAsset(url: url)
		let track = try await asset.loadTracks(withMediaType: .video)[0]
		let reader = try AVAssetReader(asset: asset)
		let output = AVAssetReaderTrackOutput(track: track, outputSettings: nil)
		reader.add(output)
		reader.startReading()
		var times: [Double] = []
		while let sample = output.copyNextSampleBuffer() {
			if CMSampleBufferGetNumSamples(sample) > 0 {
				times.append(CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sample)))
			}
		}
		return times.sorted()
	}

	/// The point of the whole file: file time plus the reported offset is capture time.
	func testFileTimesPlusTheOffsetAreCaptureTimes() async throws {
		let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID()).mp4")
		defer { try? FileManager.default.removeItem(at: url) }
		var started: Double?
		let writer = CameraTrackWriter(url: url, fps: 30) { offsetMs, width, height in
			started = offsetMs
			XCTAssertEqual([width, height], [320, 180])
		}
		// A camera whose rate is not a round number, warming up before the take starts.
		let captured = (0..<60).map { 1000 + Double($0) / 29.3 }
		let origin = 1000.41
		for time in captured {
			if time > origin, started == nil {
				writer.beginTimeline(at: CMTime(seconds: origin, preferredTimescale: 1_000_000_000))
			}
			writer.ingest(try frame(at: time))
			try await Task.sleep(nanoseconds: 3_000_000)
		}
		let end = captured.last! + 0.05
		let finished = await writer.finish(at: CMTime(seconds: end, preferredTimescale: 1_000_000_000))
		let summary = try XCTUnwrap(finished)
		XCTAssertNil(writer.failure)
		XCTAssertEqual(summary.offsetMs, try XCTUnwrap(started))
		XCTAssertLessThanOrEqual(summary.offsetMs, 0)
		XCTAssertGreaterThan(summary.offsetMs, -1000 / 29.3)

		let expected = captured.filter { $0 >= origin + summary.offsetMs / 1000 - 1e-6 }
		let written = try await timestamps(of: url)
		XCTAssertEqual(written.count + summary.droppedFrames, expected.count)
		for (file, capture) in zip(written, expected) where summary.droppedFrames == 0 {
			XCTAssertEqual(file + summary.offsetMs / 1000, capture - origin, accuracy: 0.0005)
		}
	}

	func testATakeWithNoCameraFrameLeavesNoSummary() async {
		let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID()).mp4")
		let writer = CameraTrackWriter(url: url, fps: 30) { _, _, _ in XCTFail("nothing was written") }
		writer.beginTimeline(at: CMTime(seconds: 1, preferredTimescale: 1000))
		let summary = await writer.finish(at: CMTime(seconds: 2, preferredTimescale: 1000))
		XCTAssertNil(summary)
		XCTAssertFalse(FileManager.default.fileExists(atPath: url.path))
	}
}

final class CameraFormatTests: XCTestCase {
	private let faceTime = [
		CameraFormat(width: 640, height: 480, maxFps: 30), CameraFormat(width: 1280, height: 720, maxFps: 30),
	]
	private let iPhone = [
		CameraFormat(width: 1280, height: 720, maxFps: 60), CameraFormat(width: 1920, height: 1080, maxFps: 30),
		CameraFormat(width: 1920, height: 1440, maxFps: 30),
	]

	func testTheLargestWideFormatInsideTheRequestWins() {
		XCTAssertEqual(bestCameraFormat(faceTime, width: 3840, height: 2160, fps: 30), 1)
		XCTAssertEqual(bestCameraFormat(iPhone, width: 3840, height: 2160, fps: 30), 1)
		XCTAssertEqual(bestCameraFormat(iPhone, width: 1280, height: 720, fps: 30), 0)
	}

	func testARateNoFormatReachesLeavesTheCameraAlone() {
		XCTAssertNil(bestCameraFormat(faceTime, width: 1920, height: 1080, fps: 60))
	}

	func testACameraLargerThanTheRequestGivesItsSmallest() {
		XCTAssertEqual(bestCameraFormat(iPhone, width: 640, height: 360, fps: 30), 0)
	}

	func testBitrateFollowsTheDeliveredSize() {
		XCTAssertEqual(cameraVideoBitrate(width: 1280, height: 720), 4_976_640)
		XCTAssertEqual(cameraVideoBitrate(width: 1920, height: 1080), 11_197_440)
	}
}
