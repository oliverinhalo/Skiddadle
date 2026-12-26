import ActivityKit
import Capacitor
import UIKit

/// The game on the lock screen and in the Dynamic Island. The website decides what it says. See live.ts.
@objc(LivePlugin)
public class LivePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LivePlugin"
    public let jsName = "Live"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "show", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "end", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "floating", returnType: CAPPluginReturnPromise)
    ]

    /// `LiveView` as the website sends it, with times in milliseconds.
    private struct View: Decodable {
        let side: String
        let title: String
        let detail: String
        let clock: String
        let startedAt: Double
        let endsAt: Double
        let pingAt: Double
        let pausedAt: Double
        let urgent: Bool
    }

    /// Without news for this long the lock screen says so, because the app has probably been closed.
    private static let lasts: TimeInterval = 4 * 60
    private var state: Any?
    private var renew: Timer?
    /// Swiping it away should last until the next game.
    private var started = false
    /// Changes go to the system one at a time, so that an old one never lands on top of a newer one.
    private var last: Task<Void, Never>?

    override public func load() {
        guard #available(iOS 16.2, *) else { return }
        // Anything still there is from before the app was closed.
        clear()
        NotificationCenter.default.addObserver(self, selector: #selector(closing), name: UIApplication.willTerminateNotification, object: nil)
    }

    @objc func show(_ call: CAPPluginCall) {
        guard #available(iOS 16.2, *) else { return call.resolve() }
        guard let view = try? call.decode(View.self) else { return call.reject("That is not something to show.") }
        let date = { (ms: Double) in Date(timeIntervalSince1970: ms / 1000) }
        DispatchQueue.main.async {
            self.state = LiveAttributes.ContentState(
                side: view.side, title: view.title, detail: view.detail, clock: view.clock,
                startedAt: date(view.startedAt), endsAt: date(view.endsAt),
                pingAt: view.pingAt > 0 ? date(view.pingAt) : nil,
                pausedAt: view.pausedAt > 0 ? date(view.pausedAt) : nil,
                urgent: view.urgent
            )
            self.post()
            call.resolve()
        }
    }

    @objc func end(_ call: CAPPluginCall) {
        guard #available(iOS 16.2, *) else { return call.resolve() }
        DispatchQueue.main.async {
            self.clear()
            call.resolve()
        }
    }

    /// iPhones only let videos float.
    @objc func floating(_ call: CAPPluginCall) {
        call.resolve()
    }

    @available(iOS 16.2, *)
    private func post() {
        guard let state = state as? LiveAttributes.ContentState else { return }
        let content = ActivityContent(state: state, staleDate: Date().addingTimeInterval(Self.lasts))
        if let activity = Activity<LiveAttributes>.activities.first(where: { $0.activityState == .active || $0.activityState == .stale }) {
            queue { await activity.update(content) }
        } else if !started {
            // Only allowed while the app is in front, and if the person lets this app have them. If not, the next change tries again.
            started = (try? Activity.request(attributes: LiveAttributes(), content: content)) != nil
        }
        renew?.invalidate()
        renew = Timer.scheduledTimer(withTimeInterval: 60, repeats: false) { [weak self] _ in self?.post() }
    }

    @available(iOS 16.2, *)
    private func clear() {
        renew?.invalidate()
        renew = nil
        state = nil
        started = false
        queue {
            for activity in Activity<LiveAttributes>.activities { await activity.end(nil, dismissalPolicy: .immediate) }
        }
    }

    private func queue(_ work: @escaping @Sendable () async -> Void) {
        last = Task { [last] in
            await last?.value
            await work()
        }
    }

    /// The app is being closed for good. There is a moment to take it off the lock screen, so wait for that.
    @objc private func closing() {
        guard #available(iOS 16.2, *) else { return }
        let done = DispatchSemaphore(value: 0)
        Task.detached {
            for activity in Activity<LiveAttributes>.activities { await activity.end(nil, dismissalPolicy: .immediate) }
            done.signal()
        }
        _ = done.wait(timeout: .now() + 2)
    }
}
