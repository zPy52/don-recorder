import AVFoundation
import CoreMedia
import Foundation
import OpenScreenCaptureCore

/// The camera, captured in this process so its frames carry the same host clock as
/// ScreenCaptureKit's video and audio.
///
/// It used to be a `MediaRecorder` in the app's window, joined to the screen file by a guess at
/// when each of the two had started. That guess was wrong by 0.2 to several seconds, because the
/// WebM's time zero is the first frame its software encoder finishes, not the call that started
/// it. macOS lets several apps read one camera, so the window keeps its own preview stream.
final class CameraCapture: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
	enum CameraError: Error, CustomStringConvertible {
		case permissionDenied
		case notFound(String)
		case unusable(String)

		var description: String {
			switch self {
			case .permissionDenied: return "Camera permission is required to record the camera."
			case .notFound(let name): return "The camera \(name) was not found."
			case .unusable(let reason): return "The camera could not be opened: \(reason)."
			}
		}
	}

	private let session = AVCaptureSession()
	private let queue: DispatchQueue
	private let onFrame: (CMSampleBuffer) -> Void
	private let onInterrupted: (String) -> Void
	private let firstFrame = DispatchSemaphore(value: 0)
	private var hasFrame = false
	private var observers: [NSObjectProtocol] = []

	/// `onFrame` runs on `queue`, with the frame's capture time on the host clock.
	init(
		queue: DispatchQueue,
		onFrame: @escaping (CMSampleBuffer) -> Void,
		onInterrupted: @escaping (String) -> Void
	) {
		self.queue = queue
		self.onFrame = onFrame
		self.onInterrupted = onInterrupted
	}

	/// Opens the camera. Frames follow on `queue`; `waitForFirstFrame` says when.
	func start(deviceID: String?, deviceName: String?, width: Int, height: Int, fps: Int) throws {
		let input: AVCaptureInput
		var device: AVCaptureDevice?
		if ProcessInfo.processInfo.environment["DON_CAMERA_TEST_SOURCE"] == "screen" {
			// For scripts/av-sync on a machine with no camera to spare: the display, through
			// AVFoundation and everything below it, in the camera's place.
			guard let display = AVCaptureScreenInput(displayID: CGMainDisplayID()) else {
				throw CameraError.unusable("no display for the test source")
			}
			display.minFrameDuration = CMTime(value: 1, timescale: CMTimeScale(max(1, fps)))
			display.scaleFactor = 0.4
			input = display
		} else {
			try Self.ensurePermission()
			let camera = try Self.resolve(deviceID: deviceID, deviceName: deviceName)
			input = try AVCaptureDeviceInput(device: camera)
			device = camera
		}

		let output = AVCaptureVideoDataOutput()
		output.videoSettings = [
			kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
		]
		// The encoder is hardware: a frame that waits a moment is worth more than a hole.
		output.alwaysDiscardsLateVideoFrames = false
		output.setSampleBufferDelegate(self, queue: queue)

		session.beginConfiguration()
		guard session.canAddInput(input), session.canAddOutput(output) else {
			session.commitConfiguration()
			throw CameraError.unusable("the capture session refused it")
		}
		session.addInput(input)
		session.addOutput(output)
		if let device { Self.chooseFormat(device, width: width, height: height, fps: fps) }
		session.commitConfiguration()
		observe(device)
		session.startRunning()
		guard session.isRunning else {
			stop()
			throw CameraError.unusable("the capture session did not start")
		}
	}

	/// False when the camera has delivered nothing by the deadline. It may still do so later.
	func waitForFirstFrame(seconds: Double) -> Bool {
		firstFrame.wait(timeout: .now() + seconds) == .success
	}

	func stop() {
		observers.forEach(NotificationCenter.default.removeObserver)
		observers = []
		if session.isRunning { session.stopRunning() }
	}

	func captureOutput(
		_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection
	) {
		if !hasFrame {
			hasFrame = true
			firstFrame.signal()
		}
		guard let stamped = onHostClock(sampleBuffer) else { return }
		onFrame(stamped)
	}

	/// A session usually runs on the host clock, and then this changes nothing. When it follows
	/// a device's own clock instead, the frame's time is moved to the host's.
	private func onHostClock(_ sampleBuffer: CMSampleBuffer) -> CMSampleBuffer? {
		let host = CMClockGetHostTimeClock()
		let clock: CMClock?
		if #available(macOS 12.3, *) { clock = session.synchronizationClock } else { clock = session.masterClock }
		guard let clock, !CFEqual(clock, host) else { return sampleBuffer }
		let time = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
		var timing = CMSampleTimingInfo(
			duration: CMSampleBufferGetDuration(sampleBuffer),
			presentationTimeStamp: CMSyncConvertTime(time, from: clock, to: host),
			decodeTimeStamp: .invalid
		)
		var copy: CMSampleBuffer?
		let status = CMSampleBufferCreateCopyWithNewTiming(
			allocator: kCFAllocatorDefault, sampleBuffer: sampleBuffer,
			sampleTimingEntryCount: 1, sampleTimingArray: &timing, sampleBufferOut: &copy
		)
		return status == noErr ? copy : nil
	}

	private func observe(_ device: AVCaptureDevice?) {
		let center = NotificationCenter.default
		observers.append(center.addObserver(
			forName: .AVCaptureSessionRuntimeError, object: session, queue: nil
		) { [onInterrupted] note in
			let error = note.userInfo?[AVCaptureSessionErrorKey] as? Error
			onInterrupted(error.map { $0.localizedDescription } ?? "the capture session failed")
		})
		guard let device else { return }
		observers.append(center.addObserver(
			forName: .AVCaptureDeviceWasDisconnected, object: device, queue: nil
		) { [onInterrupted] _ in
			onInterrupted("\(device.localizedName) was disconnected")
		})
	}

	private static func ensurePermission() throws {
		switch AVCaptureDevice.authorizationStatus(for: .video) {
		case .authorized:
			return
		case .notDetermined:
			let answered = DispatchSemaphore(value: 0)
			AVCaptureDevice.requestAccess(for: .video) { _ in answered.signal() }
			_ = answered.wait(timeout: .now() + 30)
			guard AVCaptureDevice.authorizationStatus(for: .video) == .authorized else {
				throw CameraError.permissionDenied
			}
		default:
			throw CameraError.permissionDenied
		}
	}

	/// The app names a camera by the browser's id and label, like a microphone. A camera that was
	/// asked for and is not here is an error, never a different camera.
	private static func resolve(deviceID: String?, deviceName: String?) throws -> AVCaptureDevice {
		let devices = AVCaptureDevice.devices(for: .video)
		if let id = resolveCaptureDeviceID(
			deviceID: deviceID, deviceName: deviceName,
			devices: devices.map { (id: $0.uniqueID, name: $0.localizedName) }
		), let device = AVCaptureDevice(uniqueID: id) {
			return device
		}
		let wanted = [deviceName, deviceID].compactMap { $0 }.first { !$0.isEmpty }
		if let wanted { throw CameraError.notFound("“\(wanted)”") }
		guard let device = AVCaptureDevice.default(for: .video) else {
			throw CameraError.notFound("this Mac should use")
		}
		return device
	}

	/// The format closest to the size asked for that runs at `fps`, set only when the camera is
	/// not on one of that size already: a camera's format is shared with every app reading it.
	private static func chooseFormat(_ device: AVCaptureDevice, width: Int, height: Int, fps: Int) {
		let formats = device.formats.map { format -> CameraFormat in
			let size = CMVideoFormatDescriptionGetDimensions(format.formatDescription)
			return CameraFormat(
				width: Int(size.width), height: Int(size.height),
				maxFps: format.videoSupportedFrameRateRanges.map(\.maxFrameRate).max() ?? 0
			)
		}
		guard let index = bestCameraFormat(formats, width: width, height: height, fps: fps) else { return }
		let active = CMVideoFormatDescriptionGetDimensions(device.activeFormat.formatDescription)
		let isActive = Int(active.width) == formats[index].width && Int(active.height) == formats[index].height
		guard !isActive, (try? device.lockForConfiguration()) != nil else { return }
		device.activeFormat = device.formats[index]
		device.unlockForConfiguration()
	}
}
