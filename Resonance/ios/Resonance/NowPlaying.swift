import MediaPlayer
import UIKit

/// Lock Screen, Control Center, Dynamic Island, AirPods and CarPlay controls.
final class NowPlaying {
    static let shared = NowPlaying()
    private var info: [String: Any] = [:]
    private var artKey = ""
    private var lastTick = Date.distantPast

    private init() {}

    func setupCommands() {
        let c = MPRemoteCommandCenter.shared()
        let E = AudioEngine.shared
        c.playCommand.addTarget { _ in E.remotePlay(); return .success }
        c.pauseCommand.addTarget { _ in E.remotePause(); return .success }
        c.togglePlayPauseCommand.addTarget { _ in E.remoteToggle(); return .success }
        c.nextTrackCommand.addTarget { _ in E.remoteNext(); return .success }
        c.previousTrackCommand.addTarget { _ in E.remotePrevious(); return .success }
        c.changePlaybackPositionCommand.addTarget { ev in
            guard let e = ev as? MPChangePlaybackPositionCommandEvent else { return .commandFailed }
            E.remoteSeek(e.positionTime); return .success
        }
        [c.skipForwardCommand, c.skipBackwardCommand, c.seekForwardCommand, c.seekBackwardCommand,
         c.ratingCommand, c.likeCommand, c.dislikeCommand, c.bookmarkCommand].forEach { $0.isEnabled = false }
        UIApplication.shared.beginReceivingRemoteControlEvents()
    }

    func setMeta(title: String, artist: String, album: String, artURL: String) {
        info[MPMediaItemPropertyTitle] = title
        info[MPMediaItemPropertyArtist] = artist
        info[MPMediaItemPropertyAlbumTitle] = album
        info[MPNowPlayingInfoPropertyMediaType] = MPNowPlayingInfoMediaType.audio.rawValue
        if artURL != artKey {
            artKey = artURL
            info.removeValue(forKey: MPMediaItemPropertyArtwork)
            if let u = URL(string: artURL) {
                URLSession.shared.dataTask(with: u) { [weak self] d, _, _ in
                    guard let d = d, let img = UIImage(data: d) else { return }
                    DispatchQueue.main.async {
                        guard let self = self, self.artKey == artURL else { return }
                        self.info[MPMediaItemPropertyArtwork] = MPMediaItemArtwork(boundsSize: img.size) { _ in img }
                        self.push()
                    }
                }.resume()
            }
        }
        push()
    }

    func update(elapsed: Double, rate: Double, duration: Double) {
        info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = elapsed
        info[MPNowPlayingInfoPropertyPlaybackRate] = rate
        info[MPNowPlayingInfoPropertyDefaultPlaybackRate] = 1.0
        if duration > 0 { info[MPMediaItemPropertyPlaybackDuration] = duration }
        push()
        MPNowPlayingInfoCenter.default().playbackState = rate > 0 ? .playing : .paused
    }

    /// The system extrapolates from elapsed + rate; correcting every few seconds keeps it honest.
    func tick(elapsed: Double) {
        guard Date().timeIntervalSince(lastTick) > 5 else { return }
        lastTick = Date()
        info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = elapsed
        push()
    }

    func clear() {
        info.removeAll(); artKey = ""
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        MPNowPlayingInfoCenter.default().playbackState = .stopped
    }

    private func push() { MPNowPlayingInfoCenter.default().nowPlayingInfo = info }
}
