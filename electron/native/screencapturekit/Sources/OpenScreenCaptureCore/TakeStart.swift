import CoreMedia

/// Where a take's timeline opens, and when each screen frame around that instant belongs in it.
///
/// A take that is not held opens with the first frame the stream delivers. A held one has its
/// stream, microphone and camera running before anyone wants them recorded, and opens at `go`.
/// ScreenCaptureKit sends a frame only when something changes, so on a still screen none may
/// follow `go`: the newest one from before it is what the screen still shows, and opens the take
/// with the time of `go`.
public struct TakeStart {
	public enum Placement: Equatable {
		/// Before `go`: keep this frame, it may become the first one. Nothing is written.
		case keep
		/// Write the frame with this time.
		case write(CMTime)
	}

	/// The track's own resolution, so two frames this far apart stay two frames.
	private static let step = CMTime(value: 1, timescale: 600)

	public private(set) var isHeld: Bool
	/// The first time still free. Set at `go`, cleared by the first frame captured after it.
	private var earliest: CMTime?

	public init(held: Bool) {
		isHeld = held
	}

	/// `go`. Only the first one counts, and only for a held take.
	public mutating func begin(at now: CMTime) {
		guard isHeld else { return }
		isHeld = false
		earliest = now
	}

	/// A frame captured before `go` can be delivered after it. It is newer than the kept one, so
	/// it is written too, right behind it: dropped, a screen that then stays still would show
	/// the older picture until something moves.
	public mutating func place(_ time: CMTime) -> Placement {
		if isHeld { return .keep }
		guard let earliest, time.isNumeric else { return .write(time) }
		if CMTimeCompare(time, earliest) >= 0 {
			self.earliest = nil
			return .write(time)
		}
		self.earliest = CMTimeAdd(earliest, Self.step)
		return .write(earliest)
	}
}
