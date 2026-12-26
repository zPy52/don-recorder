import AVFoundation
import CoreMedia
import CoreVideo
import Foundation

/// Bits per second for the camera's H.264 track, from the size the camera really delivered:
/// 5 Mbit/s at 720p30 and 11 Mbit/s at 1080p30, so a 40-minute 720p take is about 1.5 GB.
public func cameraVideoBitrate(width: Int, height: Int, fps: Int = 30) -> Int {
	min(30_000_000, max(2_000_000, Int(Double(width * height * max(1, fps)) * 0.18)))
}

/// Where the camera file starts, and which frames belong in it.
///
/// The screen's first written frame is time zero of the take (`origin`). The camera is already
/// running by then, so the newest frame from before `origin` is kept and becomes the file's
/// first one: the camera then has a picture at time zero, and its file starts within one frame
/// of the screen's. Everything here is on the recorder's timeline: host clock minus pauses.
public struct CameraTimeline {
	public enum Decision: Equatable {
		/// Before the take started: keep this frame, it may become the first one.
		case hold
		/// Start the file with this frame.
		case start
		case append
		/// Time did not move forward. `VideoTimestampGate` says why one can arrive.
		case refuse
	}

	private var gate = VideoTimestampGate()
	public private(set) var origin: CMTime?
	public private(set) var firstFrame: CMTime?
	public var refusedFrames: Int { gate.rejectedCount }

	public init() {}

	public mutating func begin(at origin: CMTime) {
		guard self.origin == nil, origin.isNumeric else { return }
		self.origin = origin
	}

	public mutating func decide(_ time: CMTime) -> Decision {
		guard origin != nil else { return .hold }
		guard case .admit = gate.check(time) else { return .refuse }
		return firstFrame == nil ? .start : .append
	}

	/// Call with a frame's time just before the writer receives it.
	public mutating func record(_ time: CMTime) {
		firstFrame = firstFrame ?? time
		gate.record(time)
	}

	/// Where the camera file's first frame sits on the screen file's timeline, in milliseconds:
	/// the document's `cameraTrack.offsetMs`. Negative when the camera's first frame is older.
	public var offsetMs: Double? {
		guard let origin, let firstFrame else { return nil }
		return CMTimeGetSeconds(CMTimeSubtract(firstFrame, origin)) * 1000
	}
}

/// Writes the camera to its own H.264 file, timed by the frames' capture timestamps.
///
/// Not thread-safe by design: every call belongs on the recorder's serial camera queue.
public final class CameraTrackWriter {
	public struct Summary {
		public let path: String
		public let offsetMs: Double
		public let frames: Int
		public let droppedFrames: Int
	}

	private let url: URL
	private let fps: Int
	/// Told once, when the file's first frame is written: the offset, the width and the height.
	private let onStart: (Double, Int, Int) -> Void
	private var timeline = CameraTimeline()
	private var held: (buffer: CMSampleBuffer, time: CMTime)?
	private var writer: AVAssetWriter?
	private var input: AVAssetWriterInput?
	private var frames = 0
	private var droppedFrames = 0
	private var isFinished = false
	public private(set) var failure: Error?

	public init(url: URL, fps: Int, onStart: @escaping (Double, Int, Int) -> Void) {
		self.url = url
		self.fps = max(1, fps)
		self.onStart = onStart
	}

	/// The screen's first frame has been written, at `origin`.
	public func beginTimeline(at origin: CMTime) {
		timeline.begin(at: origin)
		if let held {
			self.held = nil
			ingest(held.buffer)
		}
	}

	/// `sampleBuffer` must already carry its time on the recorder's timeline.
	public func ingest(_ sampleBuffer: CMSampleBuffer) {
		guard !isFinished, failure == nil, CMSampleBufferDataIsReady(sampleBuffer),
			let image = CMSampleBufferGetImageBuffer(sampleBuffer)
		else { return }
		let time = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
		switch timeline.decide(time) {
		case .hold:
			held = (sampleBuffer, time)
			return
		case .refuse:
			return
		case .start:
			do {
				try start(width: CVPixelBufferGetWidth(image), height: CVPixelBufferGetHeight(image), at: time)
			} catch {
				failure = error
				return
			}
			// The file's time zero is this frame, whether or not the writer takes it at once.
			timeline.record(time)
			onStart(timeline.offsetMs ?? 0, CVPixelBufferGetWidth(image), CVPixelBufferGetHeight(image))
			awaitReadiness()
		case .append:
			timeline.record(time)
		}
		guard let writer, let input else { return }
		guard writer.status == .writing else {
			failure = writer.error
			return
		}
		guard input.isReadyForMoreMediaData else {
			droppedFrames += 1
			return
		}
		if input.append(sampleBuffer) {
			frames += 1
		} else {
			droppedFrames += 1
			failure = writer.error
		}
	}

	/// A writer that has just started can need a moment. Its first frame is worth one: without
	/// it the file would open on a gap.
	private func awaitReadiness() {
		let deadline = Date().addingTimeInterval(0.25)
		while input?.isReadyForMoreMediaData == false, Date() < deadline {
			Thread.sleep(forTimeInterval: 0.002)
		}
	}

	private func start(width: Int, height: Int, at time: CMTime) throws {
		if writer != nil { return }
		try? FileManager.default.removeItem(at: url)
		let writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
		// As the screen's writer does: a helper that dies leaves a file that still opens.
		writer.movieFragmentInterval = CMTime(seconds: 1, preferredTimescale: 600)
		let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
			AVVideoCodecKey: AVVideoCodecType.h264,
			AVVideoWidthKey: width & ~1,
			AVVideoHeightKey: height & ~1,
			// Another app can switch the camera's format mid-take: fit, never stretch.
			AVVideoScalingModeKey: AVVideoScalingModeResizeAspect,
			AVVideoCompressionPropertiesKey: [
				AVVideoAverageBitRateKey: cameraVideoBitrate(width: width, height: height, fps: fps),
				AVVideoExpectedSourceFrameRateKey: fps,
				// No B-frames with fragments, for the reason `setupWriter` in the recorder gives.
				AVVideoAllowFrameReorderingKey: false,
				AVVideoMaxKeyFrameIntervalKey: fps,
				AVVideoMaxKeyFrameIntervalDurationKey: 1,
			] as [String: Any],
		])
		input.expectsMediaDataInRealTime = true
		input.mediaTimeScale = 90_000
		guard writer.canAdd(input) else {
			throw CocoaError(.fileWriteUnknown)
		}
		writer.add(input)
		guard writer.startWriting() else {
			throw writer.error ?? CocoaError(.fileWriteUnknown)
		}
		writer.startSession(atSourceTime: time)
		self.writer = writer
		self.input = input
	}

	/// Ends the file at `end`, the time the screen file ends at. Nil when no frame was written.
	public func finish(at end: CMTime) async -> Summary? {
		isFinished = true
		held = nil
		guard let writer, let input, frames > 0, let offsetMs = timeline.offsetMs else {
			writer?.cancelWriting()
			return nil
		}
		if writer.status == .writing {
			if let first = timeline.firstFrame, CMTimeCompare(end, first) > 0 {
				writer.endSession(atSourceTime: end)
			}
			input.markAsFinished()
			await writer.finishWriting()
		}
		if writer.status != .completed {
			// What was written up to the failure is still on disk, in fragments.
			failure = failure ?? writer.error
		}
		return Summary(
			path: url.path, offsetMs: offsetMs, frames: frames,
			droppedFrames: droppedFrames + timeline.refusedFrames
		)
	}
}
