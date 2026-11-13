import ExpoModulesCore
import AVFoundation

public class LiveAudioModule: Module {
  private var observer: NSObjectProtocol?
  private var enabled = false

  private func route() {
    let session = AVAudioSession.sharedInstance()
    if enabled && session.currentRoute.outputs.contains(where: { $0.portType == .builtInReceiver }) {
      try? session.overrideOutputAudioPort(.speaker)
    }
  }

  public func definition() -> ModuleDefinition {
    Name("LiveAudio")
    Function("setSpeaker") { (on: Bool) in
      self.enabled = on
      let session = AVAudioSession.sharedInstance()
      if on {
        try? session.setCategory(.playAndRecord, mode: .videoChat, options: [.defaultToSpeaker, .allowBluetooth, .allowBluetoothA2DP])
        try? session.setActive(true)
        if self.observer == nil {
          self.observer = NotificationCenter.default.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { [weak self] _ in self?.route() }
        }
        self.route()
      } else {
        if let observer = self.observer { NotificationCenter.default.removeObserver(observer) }
        self.observer = nil
        try? session.overrideOutputAudioPort(.none)
      }
    }
  }
}
